use std::collections::{BTreeMap, BTreeSet};
use std::error::Error as _;
use std::io;
use std::time::{Duration, SystemTime};

use async_trait::async_trait;
use cobalt_core::assistant::{DEFAULT_GEMINI_MODEL, ProviderConfig, ProviderKind};
use cobalt_core::error::{CobaltError, Result};
use reqwest::header::{HeaderValue, RETRY_AFTER};
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep, timeout, timeout_at};
use zeroize::Zeroizing;

const MAX_FRAME: usize = 2 * 1024 * 1024;
const MAX_ROUND: usize = 8 * 1024 * 1024;
const MAX_CALLS: usize = 32;
const MAX_HTTP_ERROR_CHARS: usize = 300;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const EVENT_TIMEOUT: Duration = Duration::from_secs(60);
pub(crate) const TEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RETRIES: u8 = 3;
const CATALOG_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
}

#[derive(Debug, Clone)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Default)]
pub struct Reply {
    pub text: String,
    pub calls: Vec<Call>,
    // Gemini thought signatures and their placement must survive the tool round trip.
    gemini_parts: Vec<Value>,
    gemini_history: Vec<Value>,
    thinking: String,
    reasoning_details: BTreeMap<u64, Value>,
}

impl Reply {
    pub fn from_text(text: String) -> Self {
        Self {
            text,
            ..Self::default()
        }
    }

    pub(crate) fn with_gemini_history(mut self, contents: Vec<Value>) -> Self {
        self.gemini_history = contents;
        self
    }

    pub(crate) fn sanitize(&mut self, provider: &dyn Provider) {
        self.text = provider.scrub(&self.text);
        self.thinking = provider.scrub(&self.thinking);
        for detail in self.reasoning_details.values_mut() {
            for field in ["text", "summary"] {
                if let Some(text) = detail.get_mut(field) {
                    scrub_json(provider, text);
                }
            }
        }
        for call in &mut self.calls {
            scrub_json(provider, &mut call.arguments);
        }
        for part in &mut self.gemini_parts {
            if let Some(text) = part.get_mut("text") {
                scrub_json(provider, text);
            }
            if let Some(args) = part
                .get_mut("functionCall")
                .and_then(|call| call.get_mut("args"))
            {
                scrub_json(provider, args);
            }
        }
    }
}

fn scrub_json(provider: &dyn Provider, value: &mut Value) {
    match value {
        Value::String(text) => {
            *text = if cobalt_core::ids::id_from_str(text).is_ok() {
                provider.redact_key(text)
            } else {
                provider.scrub(text)
            };
        }
        Value::Array(items) => items.iter_mut().for_each(|item| scrub_json(provider, item)),
        Value::Object(object) => {
            // Inspect field assignments too, so structured password/token inputs cannot bypass
            // the scrubber's context-dependent rules.
            for (key, value) in object {
                if let Value::String(text) = value
                    && cobalt_core::ids::id_from_str(text).is_err()
                {
                    let field = format!("{key}={text}");
                    let cleaned = provider.scrub(&field);
                    *text = cleaned
                        .strip_prefix(&format!("{key}="))
                        .map_or_else(|| provider.scrub(text), str::to_owned);
                } else {
                    scrub_json(provider, value);
                }
            }
        }
        _ => {}
    }
}

#[derive(Debug, Clone)]
pub enum Turn {
    User(String),
    Assistant(Reply),
    Results(Vec<(Call, Value)>),
}

pub type TextSink<'a> = dyn FnMut(&str) + Send + 'a;
pub type RetrySink<'a> = dyn FnMut(u8) + Send + 'a;

#[async_trait]
pub trait Provider: Send + Sync {
    fn is_remote(&self) -> bool;

    fn name(&self) -> &str {
        "assistant provider"
    }

    fn redact_key(&self, text: &str) -> String {
        text.to_owned()
    }

    fn scrub(&self, text: &str) -> String {
        let text = self.redact_key(text);
        if self.is_remote() {
            cobalt_core::scrubber::scrub(&text).text
        } else {
            text
        }
    }

    fn gemini_endpoint(&self) -> Option<&str> {
        None
    }

    async fn stream_with_status(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
        _retrying: &mut RetrySink<'_>,
    ) -> Result<Reply> {
        self.stream(system, turns, tools, text).await
    }

    async fn stream(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply>;
}

pub struct HttpProvider {
    client: Client,
    config: ProviderConfig,
    url: Url,
    remote: bool,
    key: Option<Zeroizing<String>>,
}

fn failure(detail: impl Into<String>) -> CobaltError {
    CobaltError::Daemon(format!("assistant provider: {}", detail.into()))
}

fn transport(_: reqwest::Error) -> CobaltError {
    failure("network request failed")
}

pub(crate) fn timeout_error(name: &str, phase: &str) -> CobaltError {
    CobaltError::Timeout(format!("provider {name} timed out during {phase}"))
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

fn base_url(config: &ProviderConfig) -> Result<Url> {
    if config.name.trim().is_empty() || config.name.chars().count() > 120 {
        return Err(CobaltError::InvalidInput(
            "provider name must contain 1–120 characters".into(),
        ));
    }
    if config.model.trim().is_empty()
        || config.model.chars().count() > 250
        || config.model.chars().any(char::is_control)
    {
        return Err(CobaltError::InvalidInput("invalid provider model".into()));
    }
    let fallback = match config.kind {
        ProviderKind::Ollama => "http://127.0.0.1:11434",
        ProviderKind::Anthropic => "https://api.anthropic.com/v1",
        ProviderKind::OpenAi => "https://api.openai.com/v1",
        ProviderKind::Gemini => "https://generativelanguage.googleapis.com/v1beta",
        ProviderKind::OpenAiCompatible => "",
    };
    let base = config.base_url.as_deref().unwrap_or(fallback);
    let mut url = Url::parse(base)
        .map_err(|_| CobaltError::InvalidInput("invalid provider base URL".into()))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(CobaltError::InvalidInput(
            "base URL must use HTTP(S) without credentials, query or fragment".into(),
        ));
    }
    if url.path() == "/" && config.kind == ProviderKind::Gemini {
        url.set_path("/v1beta");
    }
    Ok(url)
}

pub(crate) fn set_model_default(config: &mut ProviderConfig) {
    if config.kind == ProviderKind::Gemini && config.model.trim().is_empty() {
        config.model = DEFAULT_GEMINI_MODEL.to_owned();
    }
}

fn gemini_model_id(name: &str) -> &str {
    name.strip_prefix("models/").unwrap_or(name)
}

fn endpoint(config: &ProviderConfig) -> Result<Url> {
    let mut url = base_url(config)?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| CobaltError::InvalidInput("invalid provider base URL path".into()))?;
        path.pop_if_empty();
        match config.kind {
            ProviderKind::Ollama => {
                path.extend(["api", "chat"]);
            }
            ProviderKind::Anthropic => {
                path.push("messages");
            }
            ProviderKind::OpenAi | ProviderKind::OpenAiCompatible => {
                path.extend(["chat", "completions"]);
            }
            ProviderKind::Gemini => {
                let model = gemini_model_id(&config.model);
                if model.is_empty() || model.contains('/') {
                    return Err(CobaltError::InvalidInput(
                        "invalid Gemini model name".into(),
                    ));
                }
                path.extend(["models", &format!("{model}:streamGenerateContent")]);
            }
        }
    }
    if config.kind == ProviderKind::Gemini {
        url.query_pairs_mut().append_pair("alt", "sse");
    }
    Ok(url)
}

async fn response_body(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport)? {
        if chunk.len() > limit - body.len() {
            return Err(failure("response exceeds the size limit"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn provider_message(body: &[u8]) -> String {
    let raw = String::from_utf8_lossy(body);
    if let Ok(value) = serde_json::from_str::<Value>(&raw) {
        for field in [
            &value["error"]["message"],
            &value["error"],
            &value["message"],
            &value,
        ] {
            if let Some(message) = field.as_str().filter(|message| !message.trim().is_empty()) {
                return message.to_owned();
            }
        }
    }
    raw.into_owned()
}

fn truncate(text: &mut String, limit: usize) {
    if let Some((index, _)) = text.char_indices().nth(limit) {
        text.truncate(index);
    }
}

impl HttpProvider {
    pub fn validate(config: &ProviderConfig) -> Result<()> {
        endpoint(config).map(drop)
    }

    pub fn new(mut config: ProviderConfig, key: Option<Zeroizing<String>>) -> Result<Self> {
        set_model_default(&mut config);
        let url = endpoint(&config)?;
        let remote = !loopback(&url);
        if key.is_some() && remote && url.scheme() != "https" {
            return Err(CobaltError::InvalidInput(
                "remote providers with API keys must use HTTPS".into(),
            ));
        }
        if key.is_none()
            && remote
            && matches!(
                config.kind,
                ProviderKind::Anthropic | ProviderKind::OpenAi | ProviderKind::Gemini
            )
        {
            return Err(CobaltError::InvalidInput(
                "this provider requires an API key".into(),
            ));
        }
        let mut client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(CONNECT_TIMEOUT);
        if !remote {
            client = client.no_proxy();
        }
        let client = client.build().map_err(transport)?;
        Ok(Self {
            client,
            config,
            url,
            remote,
            key,
        })
    }

    pub async fn test(&self) -> Result<()> {
        self.test_until(Instant::now() + TEST_TIMEOUT, &mut |_| {})
            .await
    }

    pub(crate) async fn test_until(
        &self,
        deadline: Instant,
        retrying: &mut RetrySink<'_>,
    ) -> Result<()> {
        self.stream_reply(
            "Reply with OK.",
            &[Turn::User("Connection test. Reply with OK.".into())],
            &[],
            &mut |_| {},
            retrying,
            Some(deadline),
        )
        .await?;
        Ok(())
    }

    fn timeout(&self, phase: &str) -> CobaltError {
        timeout_error(&self.redact_key(self.name()), phase)
    }

    fn authenticate(&self, mut request: RequestBuilder) -> Result<RequestBuilder> {
        let kind = self.config.kind;
        if kind == ProviderKind::Anthropic {
            request = request.header("anthropic-version", "2023-06-01");
        }
        if let Some(key) = &self.key {
            request = match kind {
                ProviderKind::Anthropic | ProviderKind::Gemini => {
                    let mut value = HeaderValue::from_str(key).map_err(|_| {
                        CobaltError::InvalidInput("invalid provider API key".into())
                    })?;
                    value.set_sensitive(true);
                    let header = if kind == ProviderKind::Anthropic {
                        "x-api-key"
                    } else {
                        "x-goog-api-key"
                    };
                    request.header(header, value)
                }
                _ => request.bearer_auth(key.as_str()),
            };
        }
        Ok(request)
    }

    async fn send(&self, request: RequestBuilder) -> Result<Response> {
        let response = self.authenticate(request)?.send().await.map_err(|error| {
            if error.is_timeout() {
                self.timeout("connect")
            } else {
                transport(error)
            }
        })?;
        if response.status().is_success() {
            return Ok(response);
        }
        Err(self.http_error(response).await)
    }

    async fn http_error(&self, response: Response) -> CobaltError {
        let status = response.status().as_u16();
        let (kind, error): (&str, fn(String) -> CobaltError) = match status {
            401 | 403 => (
                "invalid or unauthorized API key",
                CobaltError::ProviderUnauthorized,
            ),
            404 => ("model or URL not found", CobaltError::ProviderNotFound),
            429 => (
                "quota or rate limit exceeded",
                CobaltError::ProviderRateLimited,
            ),
            500..=599 => ("provider unavailable", CobaltError::ProviderUnavailable),
            _ => ("request failed", CobaltError::Daemon),
        };
        let mut message = format!("assistant provider: HTTP {status}, {kind}");
        if status == 404 {
            let mut model = self.redact_key(&self.config.model);
            if model.chars().count() > 180 {
                truncate(&mut model, 179);
                model.push('…');
            }
            message.push_str(&format!(" (model “{model}”)"));
        }
        if let Ok(Ok(body)) =
            tokio::time::timeout(Duration::from_secs(5), response_body(response, MAX_FRAME)).await
        {
            let detail = self.redact_http_message(&provider_message(&body));
            let detail = detail.split_whitespace().collect::<Vec<_>>().join(" ");
            if !detail.is_empty() {
                message.push_str(": ");
                message.push_str(&detail);
            }
        }
        let limit = match status {
            401 | 403 | 404 | 429 | 500..=599 => MAX_HTTP_ERROR_CHARS,
            _ => MAX_HTTP_ERROR_CHARS - "daemon error: ".len(),
        };
        truncate(&mut message, limit);
        error(message)
    }

    fn redact_http_message(&self, message: &str) -> String {
        let mut message = self.redact_key(message);
        if let Some(key) = &self.key {
            let encoded: String = url::form_urlencoded::byte_serialize(key.as_bytes()).collect();
            if encoded != key.as_str() {
                message = message.replace(&encoded, "[REDACTED:provider_key]");
            }
            if let Ok(quoted) = serde_json::to_string(key.as_str())
                && let Some(escaped) = quoted.strip_prefix('"').and_then(|s| s.strip_suffix('"'))
                && escaped != key.as_str()
            {
                message = message.replace(escaped, "[REDACTED:provider_key]");
            }
        }
        message
    }

    pub async fn list_models(&self) -> Result<Vec<String>> {
        timeout(CATALOG_TIMEOUT, self.model_catalog())
            .await
            .map_err(|_| self.timeout("model listing (overall)"))?
    }

    async fn model_catalog(&self) -> Result<Vec<String>> {
        let kind = self.config.kind;
        let mut url = base_url(&self.config)?;
        if kind == ProviderKind::Anthropic && url.path() == "/" {
            url.set_path("/v1");
        }
        let mut path = url
            .path_segments_mut()
            .map_err(|_| CobaltError::InvalidInput("invalid provider base URL path".into()))?;
        path.pop_if_empty();
        let (field, id_field) = match kind {
            ProviderKind::Ollama => {
                path.extend(["api", "tags"]);
                ("models", "name")
            }
            ProviderKind::Gemini => {
                path.push("models");
                ("models", "name")
            }
            _ => {
                path.push("models");
                ("data", "id")
            }
        };
        drop(path);

        let mut models = BTreeSet::new();
        let mut seen_cursors = BTreeSet::new();
        let mut request_url = url.clone();
        loop {
            let response = self.send(self.client.get(request_url)).await?;
            let body = response_body(response, MAX_ROUND).await?;
            let page: Value =
                serde_json::from_slice(&body).map_err(|_| failure("malformed model list JSON"))?;
            let entries = page[field]
                .as_array()
                .ok_or_else(|| failure("missing model list"))?;
            for entry in entries {
                let mut id = &entry[id_field];
                if kind == ProviderKind::Gemini {
                    if !entry["supportedGenerationMethods"]
                        .as_array()
                        .is_some_and(|methods| {
                            methods.iter().any(|method| method == "generateContent")
                        })
                    {
                        continue;
                    }
                } else if kind == ProviderKind::Ollama && id.as_str().is_none() {
                    id = &entry["model"];
                }
                let id = required_str(id, "model identifier")?;
                let id = if kind == ProviderKind::Gemini {
                    gemini_model_id(id)
                } else {
                    id
                };
                if !id.is_empty()
                    && !self
                        .key
                        .as_ref()
                        .is_some_and(|key| id.contains(key.as_str()))
                {
                    models.insert(id.to_owned());
                }
            }
            let (parameter, cursor) = match kind {
                ProviderKind::Gemini => (
                    "pageToken",
                    page["nextPageToken"]
                        .as_str()
                        .filter(|token| !token.is_empty()),
                ),
                ProviderKind::Anthropic if page["has_more"] == true => (
                    "after_id",
                    Some(required_str(&page["last_id"], "model list cursor")?),
                ),
                _ => break,
            };
            let Some(cursor) = cursor else { break };
            if !seen_cursors.insert(cursor.to_owned()) {
                return Err(failure("provider repeated the model list cursor"));
            }
            request_url = url.clone();
            request_url.query_pairs_mut().append_pair(parameter, cursor);
        }
        models.retain(|id| !lacks_chat_tool_calls(kind, id));
        if kind == ProviderKind::Ollama {
            let mut usable = Vec::with_capacity(models.len());
            for id in models {
                if self.ollama_supports_tools(&url, &id).await {
                    usable.push(id);
                }
            }
            return Ok(usable);
        }
        Ok(models.into_iter().collect())
    }

    /// The assistant always sends tools, and Ollama rejects them for models without the
    /// "tools" capability. Unknown answers (older Ollama, network hiccup) keep the model.
    async fn ollama_supports_tools(&self, tags_url: &Url, model: &str) -> bool {
        // `tags_url` ends in /api/tags; the same server answers /api/show.
        let mut url = tags_url.clone();
        let Ok(mut path) = url.path_segments_mut() else {
            return true;
        };
        path.pop_if_empty().pop().push("show");
        drop(path);
        let Ok(response) = self
            .send(self.client.post(url).json(&json!({ "model": model })))
            .await
        else {
            return true;
        };
        let Ok(body) = response_body(response, MAX_ROUND).await else {
            return true;
        };
        let Ok(info) = serde_json::from_slice::<Value>(&body) else {
            return true;
        };
        info["capabilities"]
            .as_array()
            .is_none_or(|caps| caps.iter().any(|cap| cap == "tools"))
    }
}

/// Models that exist but cannot call tools through the endpoint Cobalt uses
/// (OpenAI documents tool calls for these only on the Responses API).
fn lacks_chat_tool_calls(kind: ProviderKind, id: &str) -> bool {
    if !matches!(kind, ProviderKind::OpenAi | ProviderKind::OpenAiCompatible) {
        return false;
    }
    let id = id.strip_prefix("openai/").unwrap_or(id);
    ["gpt-6-luna", "gpt-6.1-terra"].iter().any(|family| {
        id == *family
            || id.starts_with(&format!("{family}-"))
            || id.starts_with(&format!("{family}:"))
    })
}

#[async_trait]
impl Provider for HttpProvider {
    fn is_remote(&self) -> bool {
        self.remote
    }

    fn name(&self) -> &str {
        &self.config.name
    }

    fn redact_key(&self, text: &str) -> String {
        if let Some(key) = &self.key {
            text.replace(key.as_str(), "[REDACTED:provider_key]")
        } else {
            text.to_owned()
        }
    }

    fn gemini_endpoint(&self) -> Option<&str> {
        (self.config.kind == ProviderKind::Gemini).then_some(self.url.as_str())
    }

    async fn stream(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
    ) -> Result<Reply> {
        self.stream_with_status(system, turns, tools, text, &mut |_| {})
            .await
    }

    async fn stream_with_status(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
        retrying: &mut RetrySink<'_>,
    ) -> Result<Reply> {
        let reply = self
            .stream_reply(system, turns, tools, text, retrying, None)
            .await?;
        if reply.text.trim().is_empty() && reply.calls.is_empty() {
            return Err(failure("provider returned no text or tool calls"));
        }
        Ok(reply)
    }
}

fn connection_lost_before_headers(error: &reqwest::Error) -> bool {
    let mut cause = error.source();
    while let Some(error) = cause {
        if error.downcast_ref::<io::Error>().is_some_and(|error| {
            matches!(
                error.kind(),
                io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted
            )
        }) || error
            .downcast_ref::<hyper::Error>()
            .is_some_and(hyper::Error::is_incomplete_message)
        {
            return true;
        }
        cause = error.source();
    }
    false
}

fn retry_delay(response: Option<&Response>, attempt: u8) -> Duration {
    let retry_after = response
        .and_then(|response| response.headers().get(RETRY_AFTER))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .parse::<u64>()
                .ok()
                .map(Duration::from_secs)
                .or_else(|| {
                    httpdate::parse_http_date(value)
                        .ok()
                        .map(|date| date.duration_since(SystemTime::now()).unwrap_or_default())
                })
        })
        .unwrap_or_default();
    let backoff = Duration::from_secs(1 << (attempt - 1));
    let jitter = Duration::from_millis(rand::random_range(0..=250));
    (backoff + jitter).max(retry_after)
}

impl HttpProvider {
    fn headers_timeout(&self) -> CobaltError {
        let name = self.redact_key(self.name());
        let model = self.redact_key(&self.config.model);
        CobaltError::Timeout(format!(
            "provider {name} timed out waiting for response headers. Model “{model}” may be unavailable. Pick another model from list_provider_models."
        ))
    }

    async fn open_stream(
        &self,
        body: &Value,
        retrying: &mut RetrySink<'_>,
        test_deadline: Option<Instant>,
    ) -> Result<(Response, Instant)> {
        for retries in 0..=MAX_RETRIES {
            let event_deadline = Instant::now() + EVENT_TIMEOUT;
            let deadline = test_deadline.map_or(event_deadline, |end| end.min(event_deadline));
            let request = self.authenticate(self.client.post(self.url.clone()).json(body))?;
            let result = timeout_at(deadline, request.send())
                .await
                .map_err(|_| self.headers_timeout())?;
            let delay = match &result {
                Ok(response) if response.status().is_success() => {
                    return result
                        .map(|response| (response, event_deadline))
                        .map_err(transport);
                }
                Ok(response)
                    if matches!(
                        response.status(),
                        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
                    ) && retries < MAX_RETRIES =>
                {
                    retry_delay(Some(response), retries + 1)
                }
                Err(error) if retries < MAX_RETRIES && connection_lost_before_headers(error) => {
                    retry_delay(None, retries + 1)
                }
                _ => Duration::ZERO,
            };

            // Only retry when we can respect the delay within the test budget.
            if delay.is_zero()
                || test_deadline
                    .is_some_and(|end| delay >= end.saturating_duration_since(Instant::now()))
            {
                return Err(match result {
                    Ok(response) => timeout_at(deadline, self.http_error(response))
                        .await
                        .map_err(|_| {
                            self.timeout(if test_deadline.is_some() {
                                "connection test (overall)"
                            } else {
                                "HTTP error response"
                            })
                        })?,
                    Err(error) if error.is_timeout() => self.timeout("connect"),
                    Err(error) => transport(error),
                });
            }

            drop(result);
            retrying(retries + 1);
            sleep(delay).await;
        }
        Err(failure("retry loop ended without a response"))
    }

    async fn stream_reply(
        &self,
        system: &str,
        turns: &[Turn],
        tools: &[Tool],
        text: &mut TextSink<'_>,
        retrying: &mut RetrySink<'_>,
        test_deadline: Option<Instant>,
    ) -> Result<Reply> {
        let kind = self.config.kind;
        let body = request(&self.config, system, turns, tools);
        let (response, deadline) = self.open_stream(&body, retrying, test_deadline).await?;
        let mut decoder = Decoder::default();
        let key = self.key.as_ref().map(|key| key.as_str());
        let mut filter = OutputFilter {
            key,
            pending: String::new(),
        };
        let stream = frames(self, response, deadline, |frame| {
            decoder.frame(kind, frame, &mut |chunk| filter.push(chunk, text))
        });
        let result = if let Some(end) = test_deadline {
            timeout_at(end, stream)
                .await
                .map_err(|_| self.timeout("connection test (overall)"))?
        } else {
            stream.await
        };
        filter.finish(text);
        result?;
        let mut reply = decoder.finish(kind)?;
        if let Some(key) = key {
            if reply
                .calls
                .iter()
                .any(|call| call.id.contains(key) || call.name.contains(key))
            {
                return Err(failure("tool metadata contains the configured credential"));
            }
            reply.text = self.redact_key(&reply.text);
        }
        Ok(reply)
    }
}

struct OutputFilter<'a> {
    key: Option<&'a str>,
    pending: String,
}

impl OutputFilter<'_> {
    fn push(&mut self, chunk: &str, emit: &mut TextSink<'_>) {
        let Some(key) = self.key else {
            emit(chunk);
            return;
        };
        self.pending.push_str(chunk);
        while let Some(start) = self.pending.find(key) {
            emit(&self.pending[..start]);
            emit("[REDACTED:provider_key]");
            self.pending.drain(..start + key.len());
        }
        let keep = self
            .pending
            .char_indices()
            .find_map(|(index, _)| key.starts_with(&self.pending[index..]).then_some(index))
            .unwrap_or(self.pending.len());
        if keep > 0 {
            emit(&self.pending[..keep]);
            self.pending.drain(..keep);
        }
    }

    fn finish(&mut self, emit: &mut TextSink<'_>) {
        if !self.pending.is_empty() {
            emit(&self.pending);
        }
    }
}

fn request(config: &ProviderConfig, system: &str, turns: &[Turn], tools: &[Tool]) -> Value {
    let model = &config.model;
    let mut messages = Vec::new();
    let kind = config.kind;
    if matches!(
        kind,
        ProviderKind::Ollama | ProviderKind::OpenAi | ProviderKind::OpenAiCompatible
    ) {
        messages.push(json!({"role":"system", "content":system}));
    }
    for turn in turns {
        match kind {
            ProviderKind::Anthropic => messages.push(anthropic_turn(turn)),
            ProviderKind::Gemini => match turn {
                Turn::Assistant(reply) if !reply.gemini_history.is_empty() => {
                    messages.extend(reply.gemini_history.iter().cloned());
                }
                _ => messages.push(gemini_turn(turn)),
            },
            _ => open_turn(turn, kind == ProviderKind::Ollama, &mut messages),
        }
    }
    let mut body = match kind {
        ProviderKind::Anthropic => {
            json!({"model": model, "system": system, "messages": messages, "stream": true, "max_tokens": 16000})
        }
        ProviderKind::Gemini => {
            json!({"systemInstruction": {"parts":[{"text":system}]}, "contents": messages,
            "generationConfig": {"candidateCount":1}})
        }
        _ => json!({"model": model, "messages": messages, "stream": true}),
    };
    if !tools.is_empty() {
        let defs: Vec<_> = tools.iter().map(|tool| match kind {
            ProviderKind::Anthropic => json!({"name":tool.name,"description":tool.description,"input_schema":tool.parameters}),
            ProviderKind::Gemini => json!({"name":tool.name,"description":tool.description,"parametersJsonSchema":tool.parameters}),
            _ => json!({"type":"function","function":{"name":tool.name,"description":tool.description,"parameters":tool.parameters}}),
        }).collect();
        body["tools"] = if kind == ProviderKind::Gemini {
            json!([{"functionDeclarations": defs}])
        } else {
            json!(defs)
        };
    }
    body
}

fn open_turn(turn: &Turn, ollama: bool, messages: &mut Vec<Value>) {
    match turn {
        Turn::User(text) => messages.push(json!({"role":"user","content":text})),
        Turn::Assistant(reply) => {
            let mut message = json!({"role":"assistant","content":reply.text});
            if !reply.reasoning_details.is_empty() {
                message["reasoning_details"] =
                    json!(reply.reasoning_details.values().collect::<Vec<_>>());
            } else if !reply.thinking.is_empty() {
                message[if ollama {
                    "thinking"
                } else {
                    "reasoning_content"
                }] = json!(reply.thinking);
            }
            if !reply.calls.is_empty() {
                message["tool_calls"] =
                    json!(reply.calls.iter().enumerate().map(|(index, call)| {
                    if ollama {
                        json!({"type":"function","function":{"index":index,"name":call.name,"arguments":call.arguments}})
                    } else {
                        json!({"id":call.id, "type":"function","function":{
                            "name":call.name, "arguments":call.arguments.to_string()
                        }})
                    }
                }).collect::<Vec<_>>());
            }
            messages.push(message);
        }
        Turn::Results(results) => messages.extend(results.iter().map(|(call, result)| {
            if ollama {
                json!({"role":"tool","tool_name":call.name,"content":result.to_string()})
            } else {
                json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()})
            }
        })),
    }
}

fn anthropic_turn(turn: &Turn) -> Value {
    match turn {
        Turn::User(text) => json!({"role":"user","content":text}),
        Turn::Assistant(reply) => {
            let mut content = Vec::new();
            if !reply.text.is_empty() {
                content.push(json!({"type":"text","text":reply.text}));
            }
            content.extend(reply.calls.iter().map(|call|
                json!({"type":"tool_use","id":call.id,"name":call.name,"input":call.arguments})));
            json!({"role":"assistant","content":content})
        }
        Turn::Results(results) => {
            let content: Vec<_> = results
                .iter()
                .map(|(call, result)| {
                    json!({
                        "type":"tool_result","tool_use_id":call.id,"content":result.to_string(),
                        "is_error":result.get("error").is_some()
                    })
                })
                .collect();
            json!({"role":"user","content":content})
        }
    }
}

pub(crate) fn gemini_turn(turn: &Turn) -> Value {
    match turn {
        Turn::User(text) => json!({"role":"user","parts":[{"text":text}]}),
        Turn::Assistant(reply) if reply.gemini_parts.is_empty() => {
            json!({"role":"model","parts":[{"text":reply.text}]})
        }
        Turn::Assistant(reply) => json!({"role":"model","parts":reply.gemini_parts}),
        Turn::Results(results) => {
            let parts: Vec<_> = results
                .iter()
                .map(|(call, result)| {
                    let mut response = json!({"name":call.name,"response":result});
                    // Older Gemini models omit call IDs on the wire.
                    if !call.id.starts_with("gemini-local-") {
                        response["id"] = json!(call.id);
                    }
                    json!({"functionResponse":response})
                })
                .collect();
            json!({"role":"user","parts":parts})
        }
    }
}

#[derive(Default)]
struct CallParts {
    id: String,
    name: String,
    fragments: String,
    arguments: Option<Value>,
}

#[derive(Default)]
struct Decoder {
    reply: Reply,
    calls: BTreeMap<u64, CallParts>,
    done: bool,
}

impl Decoder {
    fn content(&mut self, value: &Value, emit: &mut dyn FnMut(&str)) {
        if let Some(text) = value.as_str().filter(|text| !text.is_empty()) {
            self.reply.text.push_str(text);
            emit(text);
        }
    }

    fn frame(
        &mut self,
        kind: ProviderKind,
        frame: &str,
        emit: &mut dyn FnMut(&str),
    ) -> Result<bool> {
        if frame == "[DONE]" {
            self.done = true;
            return Ok(true);
        }
        let value: Value =
            serde_json::from_str(frame).map_err(|_| failure("malformed stream JSON"))?;
        if value.get("error").is_some() || value["type"] == "error" {
            return Err(failure("server returned a streaming error"));
        }
        match kind {
            ProviderKind::Ollama => self.ollama(&value, emit)?,
            ProviderKind::Anthropic => self.anthropic(&value, emit)?,
            ProviderKind::Gemini => self.gemini(&value, emit)?,
            _ => self.openai(&value, emit)?,
        }
        if self.calls.len() > MAX_CALLS {
            return Err(failure("too many tool calls in one response"));
        }
        Ok(self.done)
    }

    fn ollama(&mut self, value: &Value, emit: &mut dyn FnMut(&str)) -> Result<()> {
        let message = &value["message"];
        self.content(&message["content"], emit);
        self.reply
            .thinking
            .push_str(message["thinking"].as_str().unwrap_or_default());
        if let Some(calls) = message["tool_calls"].as_array() {
            for call in calls {
                let index = self.calls.len() as u64;
                self.calls.insert(
                    index,
                    CallParts {
                        id: format!("ollama-{index}"),
                        name: required_str(&call["function"]["name"], "tool name")?.into(),
                        arguments: Some(call["function"]["arguments"].clone()),
                        ..CallParts::default()
                    },
                );
            }
        }
        self.done = value["done"] == true;
        if self.done && value["done_reason"] == "length" {
            return Err(failure("model reached its output limit"));
        }
        Ok(())
    }

    fn openai(&mut self, value: &Value, emit: &mut dyn FnMut(&str)) -> Result<()> {
        if let Some(choice) = value["choices"].get(0) {
            self.content(&choice["delta"]["content"], emit);
            let delta = &choice["delta"];
            self.reply.thinking.push_str(
                delta["reasoning_content"]
                    .as_str()
                    .or_else(|| delta["reasoning"].as_str())
                    .unwrap_or_default(),
            );
            if let Some(details) = delta["reasoning_details"].as_array() {
                for (position, detail) in details.iter().enumerate() {
                    if let Some(detail) = detail.as_object() {
                        let index = detail
                            .get("index")
                            .and_then(Value::as_u64)
                            .unwrap_or(position as u64);
                        let saved = self
                            .reply
                            .reasoning_details
                            .entry(index)
                            .or_insert_with(|| json!({}));
                        for (key, value) in detail.iter().filter(|(_, value)| !value.is_null()) {
                            if matches!(key.as_str(), "text" | "summary" | "data" | "signature")
                                && let (Some(previous), Some(delta)) =
                                    (saved[key].as_str(), value.as_str())
                            {
                                saved[key] = json!(format!("{previous}{delta}"));
                            } else {
                                saved[key] = value.clone();
                            }
                        }
                    }
                }
            }
            if let Some(calls) = choice["delta"]["tool_calls"].as_array() {
                for call in calls {
                    let index = call["index"]
                        .as_u64()
                        .ok_or_else(|| failure("missing tool call index"))?;
                    let parts = self.calls.entry(index).or_default();
                    parts.id.push_str(call["id"].as_str().unwrap_or_default());
                    parts
                        .name
                        .push_str(call["function"]["name"].as_str().unwrap_or_default());
                    parts
                        .fragments
                        .push_str(call["function"]["arguments"].as_str().unwrap_or_default());
                }
            }
            if let Some(reason) = choice["finish_reason"].as_str() {
                if !matches!(reason, "stop" | "tool_calls") {
                    return Err(failure("model did not finish the response"));
                }
                self.done = true;
            }
        }
        Ok(())
    }

    fn anthropic(&mut self, value: &Value, emit: &mut dyn FnMut(&str)) -> Result<()> {
        let index = value["index"].as_u64().unwrap_or_default();
        match value["type"].as_str() {
            Some("content_block_start") => {
                let part = &value["content_block"];
                self.content(&part["text"], emit);
                if part["type"] == "tool_use" {
                    self.calls.insert(
                        index,
                        CallParts {
                            id: required_str(&part["id"], "tool ID")?.into(),
                            name: required_str(&part["name"], "tool name")?.into(),
                            arguments: Some(part["input"].clone()),
                            ..CallParts::default()
                        },
                    );
                }
            }
            Some("content_block_delta") => {
                self.content(&value["delta"]["text"], emit);
                if let Some(fragment) = value["delta"]["partial_json"].as_str() {
                    let parts = self
                        .calls
                        .get_mut(&index)
                        .ok_or_else(|| failure("missing tool call block"))?;
                    parts.fragments.push_str(fragment);
                }
            }
            Some("message_delta") => {
                if let Some(reason) = value["delta"]["stop_reason"].as_str()
                    && !matches!(reason, "end_turn" | "tool_use" | "stop_sequence")
                {
                    return Err(failure("model did not finish the response"));
                }
            }
            Some("message_stop") => self.done = true,
            _ => {}
        }
        Ok(())
    }

    fn gemini(&mut self, value: &Value, emit: &mut dyn FnMut(&str)) -> Result<()> {
        if value["promptFeedback"]["blockReason"].is_string() {
            return Err(failure("provider blocked the prompt"));
        }
        if let Some(candidate) = value["candidates"].get(0) {
            if let Some(parts) = candidate["content"]["parts"].as_array() {
                for part in parts {
                    if part["thought"] != true {
                        self.content(&part["text"], emit);
                    }
                    if let Some(call) = part["functionCall"].as_object() {
                        let index = self.calls.len() as u64;
                        self.calls.insert(
                            index,
                            CallParts {
                                id: call
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .map_or_else(|| format!("gemini-local-{index}"), str::to_owned),
                                name: required_str(&part["functionCall"]["name"], "tool name")?
                                    .into(),
                                arguments: Some(
                                    call.get("args").cloned().unwrap_or_else(|| json!({})),
                                ),
                                ..CallParts::default()
                            },
                        );
                    }
                    self.reply.gemini_parts.push(part.clone());
                }
            }
            if let Some(reason) = candidate["finishReason"]
                .as_str()
                .filter(|reason| *reason != "FINISH_REASON_UNSPECIFIED")
            {
                if reason != "STOP" {
                    return Err(failure("model did not finish the response"));
                }
                self.done = true;
            }
        }
        Ok(())
    }

    fn finish(mut self, kind: ProviderKind) -> Result<Reply> {
        if !self.done && kind != ProviderKind::Gemini {
            return Err(failure("stream closed before completion"));
        }
        for parts in self.calls.into_values() {
            if parts.id.is_empty() || parts.name.is_empty() {
                return Err(failure("incomplete tool call"));
            }
            let arguments = if parts.fragments.is_empty() {
                parts.arguments.unwrap_or_else(|| json!({}))
            } else {
                serde_json::from_str(&parts.fragments)
                    .map_err(|_| failure("malformed tool arguments"))?
            };
            if !arguments.is_object() {
                return Err(failure("tool arguments must be an object"));
            }
            self.reply.calls.push(Call {
                id: parts.id,
                name: parts.name,
                arguments,
            });
        }
        Ok(self.reply)
    }
}

fn required_str<'a>(value: &'a Value, label: &str) -> Result<&'a str> {
    value
        .as_str()
        .filter(|text| !text.is_empty())
        .ok_or_else(|| failure(format!("missing {label}")))
}

struct Framing {
    lines: Vec<u8>,
    event: String,
    ndjson: bool,
}

impl Framing {
    fn line(
        &mut self,
        bytes: &[u8],
        consume: &mut impl FnMut(&str) -> Result<bool>,
    ) -> Result<bool> {
        if bytes.len() > MAX_FRAME {
            return Err(failure("stream line exceeds the size limit"));
        }
        let line = std::str::from_utf8(bytes)
            .map_err(|_| failure("invalid UTF-8 stream"))?
            .trim_end_matches('\r');
        if self.ndjson {
            return if line.trim().is_empty() {
                Ok(false)
            } else {
                consume(line)
            };
        }
        if line.is_empty() {
            return self.flush(consume);
        }
        if let Some(data) = line.strip_prefix("data:") {
            if !self.event.is_empty() {
                self.event.push('\n');
            }
            self.event.push_str(data.strip_prefix(' ').unwrap_or(data));
        }
        if self.event.len() > MAX_FRAME {
            return Err(failure("stream frame exceeds the size limit"));
        }
        Ok(false)
    }

    fn flush(&mut self, consume: &mut impl FnMut(&str) -> Result<bool>) -> Result<bool> {
        let frame = std::mem::take(&mut self.event);
        if frame.trim().is_empty() {
            Ok(false)
        } else {
            consume(&frame)
        }
    }

    fn push(
        &mut self,
        bytes: &[u8],
        consume: &mut impl FnMut(&str) -> Result<bool>,
    ) -> Result<bool> {
        let mut parts = bytes.split_inclusive(|byte| *byte == b'\n');
        for part in parts.by_ref() {
            if let Some(line) = part.strip_suffix(b"\n") {
                if self.lines.is_empty() {
                    if self.line(line, consume)? {
                        return Ok(true);
                    }
                } else {
                    self.lines.extend_from_slice(line);
                    let line = std::mem::take(&mut self.lines);
                    if self.line(&line, consume)? {
                        return Ok(true);
                    }
                }
            } else {
                self.lines.extend_from_slice(part);
            }
            if self.lines.len() > MAX_FRAME {
                return Err(failure("stream line exceeds the size limit"));
            }
        }
        Ok(false)
    }
}

async fn frames(
    provider: &HttpProvider,
    mut response: Response,
    mut deadline: Instant,
    mut consume: impl FnMut(&str) -> Result<bool>,
) -> Result<()> {
    let mut framing = Framing {
        lines: Vec::new(),
        event: String::new(),
        ndjson: provider.config.kind == ProviderKind::Ollama,
    };
    let mut bytes = 0;
    let mut phase = "first event";
    while let Some(chunk) = timeout_at(deadline, response.chunk())
        .await
        .map_err(|_| provider.timeout(phase))?
        .map_err(transport)?
    {
        bytes += chunk.len();
        if bytes > MAX_ROUND {
            return Err(failure("response exceeds the size limit"));
        }
        if framing.push(&chunk, &mut |frame| {
            phase = "idle between events";
            deadline = Instant::now() + EVENT_TIMEOUT;
            consume(frame)
        })? {
            return Ok(());
        }
    }
    let tail = std::mem::take(&mut framing.lines);
    if !tail.is_empty() {
        framing.line(&tail, &mut consume)?;
    }
    framing.flush(&mut consume)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(kind: ProviderKind) -> ProviderConfig {
        ProviderConfig {
            name: "Example".into(),
            model: "model".into(),
            kind,
            base_url: None,
        }
    }

    #[test]
    fn urls_distinguish_local_and_remote_and_reject_embedded_credentials() {
        let ollama = endpoint(&config(ProviderKind::Ollama)).unwrap();
        assert!(loopback(&ollama));
        assert_eq!(ollama.path(), "/api/chat");
        let gemini = endpoint(&config(ProviderKind::Gemini)).unwrap();
        assert_eq!(gemini.path(), "/v1beta/models/model:streamGenerateContent");
        assert_eq!(gemini.query(), Some("alt=sse"));
        let mut custom = config(ProviderKind::OpenAiCompatible);
        assert!(endpoint(&custom).is_err());
        custom.base_url = Some("http://[::1]:1234/v1/".into());
        let local = endpoint(&custom).unwrap();
        assert!(loopback(&local));
        assert_eq!(local.path(), "/v1/chat/completions");
        custom.base_url = Some("https://example.com/v1?key=secret".into());
        assert!(endpoint(&custom).is_err());
    }

    fn replay(kind: ProviderKind, reply: Reply) -> Value {
        let results = reply
            .calls
            .iter()
            .cloned()
            .map(|call| (call, json!({"ok":true})))
            .collect();
        request(
            &config(kind),
            "system",
            &[Turn::Assistant(reply), Turn::Results(results)],
            &[],
        )
    }

    fn decode(kind: ProviderKind, frames: &[Value]) -> Reply {
        let mut decoder = Decoder::default();
        for frame in frames {
            decoder
                .frame(kind, &frame.to_string(), &mut |_| {})
                .expect("valid provider fixture");
        }
        decoder.finish(kind).expect("valid provider fixture")
    }

    #[test]
    fn openai_sse_reassembles_parallel_calls_across_arbitrary_byte_chunks() {
        let kind = ProviderKind::OpenAiCompatible;
        let frames = [
            json!({"choices":[{"delta":{"content":"Hola 🍊"}}]}),
            json!({"choices":[{"delta":{"tool_calls":[
                {"index":1,"id":"b","function":{"name":"stats","arguments":"{}"}},
                {"index":0,"id":"a","function":{"name":"search_memory","arguments":"{\"que"}}
            ]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ry\":\"oranges\"}"}}]},"finish_reason":"tool_calls"}]}),
        ];
        let bytes: String = frames
            .iter()
            .map(|event| format!("event: chunk\r\ndata: {event}\r\n\r\n"))
            .collect();
        let mut framing = Framing {
            lines: Vec::new(),
            event: String::new(),
            ndjson: false,
        };
        let mut decoder = Decoder::default();
        let mut output = String::new();
        for chunk in bytes.as_bytes().chunks(3) {
            framing
                .push(chunk, &mut |frame| {
                    decoder.frame(kind, frame, &mut |text| output.push_str(text))
                })
                .unwrap();
        }
        let reply = decoder.finish(kind).unwrap();
        assert_eq!(output, "Hola 🍊");
        assert_eq!(reply.calls[0].arguments, json!({"query":"oranges"}));
        let request = replay(kind, reply);
        assert_eq!(request["messages"][2]["tool_call_id"], "a");
        assert_eq!(request["messages"][3]["tool_call_id"], "b");
    }

    #[test]
    fn anthropic_replays_tool_results_and_rejects_truncated_streams() {
        let kind = ProviderKind::Anthropic;
        let frames = [
            json!({"type":"content_block_start","index":0,"content_block":{
                "type":"tool_use","id":"c","name":"stats","input":{}}}),
            json!({"type":"content_block_delta","index":0,"delta":{
                "type":"input_json_delta","partial_json":"{\"category\":\"note\"}"}}),
            json!({"type":"message_stop"}),
        ];
        assert!(Decoder::default().finish(kind).is_err());
        let request = replay(kind, decode(kind, &frames));
        assert_eq!(
            request["messages"][0]["content"][0]["input"]["category"],
            "note"
        );
        assert_eq!(request["messages"][1]["content"][0]["tool_use_id"], "c");
    }

    #[test]
    fn ollama_replays_native_tool_names_and_thinking() {
        let kind = ProviderKind::Ollama;
        let frames = [
            json!({"message":{"thinking":"Checking","tool_calls":[{
                "function":{"name":"stats","arguments":{}}
            }]}}),
            json!({"done":true}),
        ];
        let request = replay(kind, decode(kind, &frames));
        assert_eq!(request["messages"][1]["thinking"], "Checking");
        assert_eq!(
            request["messages"][1]["tool_calls"][0]["function"]["arguments"],
            json!({})
        );
        assert_eq!(request["messages"][2]["tool_name"], "stats");
    }

    #[test]
    fn gemini_replays_thought_signatures_and_response_ids() {
        let kind = ProviderKind::Gemini;
        let part =
            json!({"functionCall":{"id":"d","name":"stats","args":{}},"thoughtSignature":"opaque"});
        let frames = [
            json!({"candidates":[{"content":{"parts":[part.clone()]}}]}),
            json!({"candidates":[{"finishReason":"STOP"}]}),
        ];
        let request = replay(kind, decode(kind, &frames));
        assert_eq!(request["contents"][0]["parts"][0], part);
        assert_eq!(
            request["contents"][1]["parts"][0]["functionResponse"]["id"],
            "d"
        );
    }

    #[test]
    fn configured_key_is_redacted_across_stream_chunks() {
        let mut filter = OutputFilter {
            key: Some("shared-key"),
            pending: String::new(),
        };
        let mut result = String::new();
        let mut emit = |s: &str| result.push_str(s);
        filter.push("Key is sha", &mut emit);
        filter.push("red-", &mut emit);
        filter.push("key, sh", &mut emit);
        filter.finish(&mut emit);
        assert_eq!(result, "Key is [REDACTED:provider_key], sh");
    }
}
