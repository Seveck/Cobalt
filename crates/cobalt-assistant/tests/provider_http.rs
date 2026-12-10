use std::sync::Arc;
use std::time::Duration;

use cobalt_assistant::provider::{HttpProvider, Provider, Tool, Turn};
use cobalt_assistant::{Assistant, AssistantEvents, SendRequest};
use cobalt_core::assistant::{
    AssistantDelta, AssistantDeltaKind, AssistantGraphAction, AssistantMessageStatus,
    ProviderConfig, ProviderKind,
};
use cobalt_core::error::CobaltError;
use cobalt_core::ids::new_id;
use cobalt_store::SqliteStore;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{advance, pause, timeout};
use zeroize::Zeroizing;

const KEY: &str = "fixture-provider-key";
const GEMINI_THOUGHT: &str = concat!(
    "data: {\"candidates\":[{\"content\":{\"parts\":[",
    "{\"thought\":true,\"text\":\"Hidden reasoning\"},{\"text\":\"\"}]}}]}\r\n\r\n",
);
const GEMINI_STOP: &str = "data: {\"candidates\":[{\"finishReason\":\"STOP\"}]}\r\n\r\n";

struct MockRequest {
    line: String,
    headers: String,
    body: Vec<u8>,
}

async fn read_request(socket: &mut BufReader<TcpStream>) -> MockRequest {
    let mut line = String::new();
    socket
        .read_line(&mut line)
        .await
        .expect("read request line");
    let mut headers = String::new();
    let mut length = 0;
    loop {
        let mut header = String::new();
        let bytes = socket
            .read_line(&mut header)
            .await
            .expect("read request header");
        assert!(bytes > 0);
        if header == "\r\n" {
            break;
        }
        let header = header.to_ascii_lowercase();
        if let Some(value) = header.strip_prefix("content-length:") {
            length = value.trim().parse().expect("parse request content length");
        }
        headers.push_str(&header);
    }
    let mut body = vec![0; length];
    socket
        .read_exact(&mut body)
        .await
        .expect("read request body");
    MockRequest {
        line: line.trim_end().to_owned(),
        headers,
        body,
    }
}

async fn mock_http(replies: Vec<(u16, String)>) -> (String, JoinHandle<Vec<MockRequest>>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock provider");
    let base = format!("http://{}", listener.local_addr().expect("mock address"));
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for (status, reply) in replies {
            let (socket, _) = listener.accept().await.expect("accept mock request");
            let mut socket = BufReader::new(socket);
            requests.push(read_request(&mut socket).await);
            let response = format!(
                "HTTP/1.1 {status} Mock\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            );
            socket
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .expect("write mock response");
        }
        requests
    });
    (base, task)
}

async fn stalled_http(prefix: &'static str) -> (String, JoinHandle<TcpStream>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind stalled mock provider");
    let base = format!("http://{}", listener.local_addr().expect("mock address"));
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.expect("accept mock request");
        let mut socket = BufReader::new(socket);
        read_request(&mut socket).await;
        let mut socket = socket.into_inner();
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\n")
            .await
            .expect("write mock response headers");
        socket
            .write_all(prefix.as_bytes())
            .await
            .expect("write mock response prefix");
        socket
    });
    (base, server)
}

fn provider(kind: ProviderKind, base: String, model: &str) -> HttpProvider {
    HttpProvider::new(
        ProviderConfig {
            name: "Mock provider".to_owned(),
            model: model.to_owned(),
            kind,
            base_url: Some(base),
        },
        Some(Zeroizing::new(KEY.to_owned())),
    )
    .expect("build mock provider client")
}

#[tokio::test]
async fn gemini_accepts_clean_eof_and_ignores_thought_and_empty_text_parts() {
    let tail = r#"data: {"candidates":[{"content":{"parts":[{"text":"Visible"}]}}]}"#;
    let (base, mock) = mock_http(vec![
        (200, GEMINI_THOUGHT.to_owned()),
        (200, format!("data:  \r\n\r\n{GEMINI_THOUGHT}{tail}")),
    ])
    .await;
    let provider = provider(ProviderKind::Gemini, base, "gemini-flash-latest");
    provider.test().await.unwrap();
    let mut output = Vec::new();
    let reply = provider
        .stream("", &[], &[], &mut |text| output.push(text.to_owned()))
        .await
        .unwrap();
    assert_eq!(output, ["Visible"]);
    assert_eq!(reply.text, "Visible");
    mock.await.unwrap();
}

#[tokio::test]
async fn terminal_events_complete_even_while_the_http_body_is_open() {
    let cases = [
        (ProviderKind::Gemini, GEMINI_STOP),
        (ProviderKind::OpenAi, "data: [DONE]\n\n"),
        (ProviderKind::OpenAiCompatible, "data: [DONE]\n\n"),
        (
            ProviderKind::Anthropic,
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ),
        (ProviderKind::Ollama, "{\"done\":true}\n"),
    ];
    for (kind, body) in cases {
        let (base, server) = stalled_http(body).await;
        let provider = provider(kind, base, "fixture-model");
        let test = tokio::spawn(async move { provider.test().await });
        let _socket = server.await.unwrap();
        timeout(Duration::from_secs(2), test)
            .await
            .expect("terminal event should end the test")
            .unwrap()
            .unwrap();
    }
}

fn assert_timeout(error: CobaltError, phase: &str) {
    let payload = serde_json::to_value(error).expect("serialize timeout payload");
    assert_eq!(payload["kind"], "timeout");
    let message = payload["message"].as_str().expect("timeout message");
    assert!(message.contains("Mock provider"), "{message}");
    assert!(message.contains(phase), "{message}");
}

#[tokio::test]
async fn connection_test_reaches_its_overall_timeout_with_thought_only() {
    let (base, server) = stalled_http(GEMINI_THOUGHT).await;
    let provider = provider(ProviderKind::Gemini, base, "gemini-flash-latest");
    let test = tokio::spawn(async move { provider.test().await });
    let _socket = server.await.unwrap();
    pause();
    advance(Duration::from_secs(29)).await;
    assert!(!test.is_finished());
    advance(Duration::from_secs(2)).await;
    assert_timeout(
        test.await.unwrap().unwrap_err(),
        "connection test (overall)",
    );
}

#[tokio::test]
async fn connect_timeout_bounds_a_stalled_tls_handshake() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("https://{}", listener.local_addr().unwrap());
    let provider = provider(ProviderKind::Gemini, base, "gemini-flash-latest");
    let test = tokio::spawn(async move { provider.test().await });
    let (mut socket, _) = listener.accept().await.unwrap();
    // Read the first TLS byte to ensure the client is waiting on the handshake.
    socket.read_u8().await.unwrap();
    pause();
    advance(Duration::from_secs(9)).await;
    assert!(!test.is_finished());
    advance(Duration::from_secs(2)).await;
    assert_timeout(test.await.unwrap().unwrap_err(), "connect");
}

#[tokio::test]
async fn chat_distinguishes_first_event_timeout_from_idle_timeout() {
    const TEXT: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Partial answer\"}}]}\n\n";
    for (prefix, phase) in [
        (": keep-alive\n\n", "first event"),
        (TEXT, "idle between events"),
    ] {
        let (base, server) = stalled_http(prefix).await;
        let provider = provider(ProviderKind::OpenAi, base, "fixture-model");
        let (tx, rx) = oneshot::channel();
        let stream = tokio::spawn(async move {
            let mut tx = Some(tx);
            provider
                .stream("", &[], &[], &mut |text| {
                    if let Some(tx) = tx.take() {
                        tx.send(text.to_owned()).unwrap();
                    }
                })
                .await
        });
        let _socket = server.await.unwrap();
        if prefix == TEXT {
            assert_eq!(rx.await.unwrap(), "Partial answer");
        }
        pause();
        advance(Duration::from_secs(59)).await;
        assert!(!stream.is_finished());
        advance(Duration::from_secs(2)).await;
        assert_timeout(stream.await.unwrap().unwrap_err(), phase);
        tokio::time::resume();
    }
}

struct EventSink(mpsc::UnboundedSender<AssistantDelta>);

impl AssistantEvents for EventSink {
    fn delta(&self, event: AssistantDelta) {
        let _ = self.0.send(event);
    }

    fn graph(&self, _: AssistantGraphAction) {}
}

#[tokio::test]
async fn cancelling_chat_closes_the_http_connection_and_keeps_partial_text() {
    let (base, server) =
        stalled_http("data: {\"choices\":[{\"delta\":{\"content\":\"Partial answer\"}}]}\n\n")
            .await;
    let provider = provider(ProviderKind::OpenAi, base, "fixture-model");
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("test.db"))
        .await
        .unwrap();
    let assistant = Assistant::new(store);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let started = assistant
        .send(
            SendRequest {
                conversation_id: None,
                project_id: None,
                content: "Hello".to_owned(),
            },
            new_id(),
            Arc::new(provider),
            Arc::new(EventSink(tx)),
        )
        .await
        .unwrap();
    let mut socket = timeout(Duration::from_secs(3), server)
        .await
        .unwrap()
        .unwrap();
    let first = timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(first.event, AssistantDeltaKind::Text { .. }));
    assert!(assistant.cancel(started.conversation_id).await);
    let mut buffer = [0; 1];
    assert_eq!(
        timeout(Duration::from_secs(2), socket.read(&mut buffer))
            .await
            .expect("cancelling should close the HTTP connection")
            .unwrap(),
        0
    );
    let terminal = timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    let AssistantDeltaKind::Error { message } = terminal.event else {
        panic!("expected cancellation");
    };
    assert_eq!(message.status, AssistantMessageStatus::Cancelled);
    assert_eq!(message.content, "Partial answer");
}

#[tokio::test]
async fn gemini_test_provider_exposes_model_and_google_404_message() {
    let (base, mock) = mock_http(vec![(
        404,
        json!({"error":{"message":format!("Model is unavailable in this project for {KEY}")}})
            .to_string(),
    )])
    .await;
    let provider = provider(ProviderKind::Gemini, base, "gemini-2.5-flash");
    let payload = serde_json::to_value(provider.test().await.unwrap_err()).unwrap();
    assert_eq!(payload["kind"], "provider_not_found");
    let message = payload["message"].as_str().unwrap();
    assert!(message.contains("HTTP 404"));
    assert!(message.contains("gemini-2.5-flash"));
    assert!(message.contains("Model is unavailable in this project"));
    assert!(!message.contains(KEY));

    let requests = mock.await.unwrap();
    assert_eq!(
        requests[0].line,
        "POST /v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse HTTP/1.1"
    );
    assert!(
        requests[0]
            .headers
            .contains(&format!("x-goog-api-key: {KEY}"))
    );
    let body: Value = serde_json::from_slice(&requests[0].body).unwrap();
    assert_eq!(body["contents"][0]["role"], "user");
    assert!(body.get("tools").is_none());
}

#[tokio::test]
async fn gemini_streams_a_prefixed_alias_with_function_declarations() {
    let sse = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"OK\"}]},\"finishReason\":\"STOP\"}]}\n\n";
    let (base, mock) = mock_http(vec![(200, sse.to_owned())]).await;
    let provider = provider(
        ProviderKind::Gemini,
        format!("{base}/v1beta/"),
        "models/gemini-flash-latest",
    );
    let schema = json!({"type":"object","properties":{"query":{"type":"string"}}});
    let reply = provider
        .stream(
            "System instructions",
            &[Turn::User("Hello".to_owned())],
            &[Tool {
                name: "search_memory",
                description: "Find memories",
                parameters: schema.clone(),
            }],
            &mut |_| {},
        )
        .await
        .unwrap();
    assert_eq!(reply.text, "OK");
    let requests = mock.await.unwrap();
    let request = &requests[0];
    assert_eq!(
        request.line,
        "POST /v1beta/models/gemini-flash-latest:streamGenerateContent?alt=sse HTTP/1.1"
    );
    assert!(request.headers.contains("content-type: application/json"));
    assert!(!request.headers.contains("authorization:"));
    let body: Value = serde_json::from_slice(&request.body).unwrap();
    assert_eq!(
        body["systemInstruction"]["parts"][0]["text"],
        "System instructions"
    );
    assert_eq!(
        body["contents"],
        json!([{"role":"user","parts":[{"text":"Hello"}]}])
    );
    assert_eq!(
        body["tools"],
        json!([{"functionDeclarations":[{
            "name":"search_memory","description":"Find memories","parametersJsonSchema":schema
        }]}])
    );
}

#[tokio::test]
async fn catalog_uses_each_providers_endpoint_and_authentication() {
    let catalogs = [
        (
            ProviderKind::Ollama,
            "",
            vec![
                (
                    "GET /api/tags",
                    json!({"models":[{"name":"z:latest"},{"model":"a:latest"},{"name":"old:latest"}]}),
                ),
                // Models without the "tools" capability can't run the assistant.
                (
                    "POST /api/show",
                    json!({"capabilities":["completion","tools"]}),
                ),
                (
                    "POST /api/show",
                    json!({"modelfile":"no capabilities field"}),
                ),
                (
                    "POST /api/show",
                    json!({"capabilities":["completion","vision"]}),
                ),
            ],
            "authorization: bearer",
            vec!["a:latest", "old:latest"],
        ),
        (
            ProviderKind::OpenAi,
            "/v1/",
            vec![(
                "GET /v1/models",
                json!({"data":[{"id":"gpt-example"},{"id":"gpt-6-luna"},{"id":"gpt-6.1-terra"}]}),
            )],
            "authorization: bearer",
            vec!["gpt-example"],
        ),
        (
            ProviderKind::OpenAiCompatible,
            "/proxy/v1/",
            vec![(
                "GET /proxy/v1/models",
                json!({"data":[{"id":"custom/model"},{"id":"openai/gpt-6-luna"}]}),
            )],
            "authorization: bearer",
            vec!["custom/model"],
        ),
        (
            ProviderKind::Anthropic,
            "",
            vec![
                (
                    "GET /v1/models",
                    json!({"data":[{"id":"claude-b"}],"has_more":true,"last_id":"claude-b"}),
                ),
                (
                    "GET /v1/models?after_id=claude-b",
                    json!({"data":[{"id":"claude-a"}],"has_more":false}),
                ),
            ],
            "x-api-key:",
            vec!["claude-a", "claude-b"],
        ),
        (
            ProviderKind::Gemini,
            "/v1beta",
            vec![
                (
                    "GET /v1beta/models",
                    json!({"models":[
                    {"name":"models/embed","supportedGenerationMethods":["embedContent"]},
                    {"name":"models/gemini-flash-latest","supportedGenerationMethods":["generateContent"]}
                ],"nextPageToken":"a+b/="}),
                ),
                (
                    "GET /v1beta/models?pageToken=a%2Bb%2F%3D",
                    json!({"models":[
                        {"name":"models/gemini-flash-latest","supportedGenerationMethods":["generateContent"]},
                        {"name":"models/gemini-2.5-flash","supportedGenerationMethods":["generateContent","countTokens"]}
                    ]}),
                ),
            ],
            "x-goog-api-key:",
            vec!["gemini-2.5-flash", "gemini-flash-latest"],
        ),
    ];
    for (kind, prefix, pages, header, expected_models) in catalogs {
        let (base, mock) = mock_http(
            pages
                .iter()
                .map(|(_, json)| (200, json.to_string()))
                .collect(),
        )
        .await;
        let provider = provider(kind, format!("{base}{prefix}"), "fixture-model");
        assert_eq!(provider.list_models().await.unwrap(), expected_models);
        let requests = mock.await.unwrap();
        assert_eq!(requests.len(), pages.len());
        for (request, (expected_line, _)) in requests.iter().zip(pages) {
            assert_eq!(request.line, format!("{expected_line} HTTP/1.1"));
            assert!(request.headers.contains(&format!("{header} {KEY}\r\n")));
            if expected_line.starts_with("GET ") {
                assert!(request.body.is_empty());
            }
            if kind == ProviderKind::Anthropic {
                assert!(
                    request
                        .headers
                        .contains("anthropic-version: 2023-06-01\r\n")
                );
            }
        }
    }
}

#[tokio::test]
async fn http_errors_are_typed_and_bounded_for_streams_and_catalogs() {
    let cases = [
        (
            401,
            ProviderKind::OpenAi,
            "provider_unauthorized",
            "invalid or unauthorized API key",
        ),
        (
            403,
            ProviderKind::Anthropic,
            "provider_unauthorized",
            "invalid or unauthorized API key",
        ),
        (
            404,
            ProviderKind::Ollama,
            "provider_not_found",
            "model or URL not found",
        ),
        (
            429,
            ProviderKind::OpenAiCompatible,
            "provider_rate_limited",
            "quota or rate limit exceeded",
        ),
        (
            503,
            ProviderKind::Gemini,
            "provider_unavailable",
            "provider unavailable",
        ),
        (400, ProviderKind::OpenAi, "daemon", "request failed"),
    ];
    for (status, kind, expected_kind, category) in cases {
        // Plain text, nested JSON, Ollama's string error, and a top-level message.
        let explanation = format!("Fixture detail {KEY}\n{}", "é".repeat(400));
        let body = match kind {
            ProviderKind::Ollama => json!({"error":explanation}).to_string(),
            ProviderKind::OpenAi => json!({"message":explanation}).to_string(),
            ProviderKind::OpenAiCompatible => explanation,
            _ => json!({"error":{"message":explanation}}).to_string(),
        };
        let requests = if matches!(status, 429 | 503) { 5 } else { 2 };
        let (base, mock) = mock_http(vec![(status, body); requests]).await;
        let provider = provider(kind, base, "fixture-model");
        for error in [
            provider.test().await.unwrap_err(),
            provider.list_models().await.unwrap_err(),
        ] {
            let payload = serde_json::to_value(error).unwrap();
            assert_eq!(payload["kind"], expected_kind);
            let message = payload["message"].as_str().unwrap();
            assert!(message.contains(&format!("HTTP {status}")));
            assert!(message.contains(category));
            assert!(message.contains("Fixture detail [REDACTED:provider_key]"));
            assert!(!message.contains(KEY));
            assert_eq!(message.chars().count(), 300);
            if status == 404 {
                assert!(message.contains("fixture-model"));
            }
        }
        assert_eq!(mock.await.unwrap().len(), requests);
    }
}

#[tokio::test]
async fn http_error_redacts_encoded_keys_and_keeps_detail_for_long_model_ids() {
    let key = "fixture/key\"value";
    let encoded = "fixture%2Fkey%22value";
    let body = json!({"detail":format!("Check the model for {key} or {encoded}")}).to_string();
    let (base, mock) = mock_http(vec![(404, body)]).await;
    let model = format!("long-model-{}", "x".repeat(235));
    let provider = HttpProvider::new(
        ProviderConfig {
            name: "Mock provider".to_owned(),
            model,
            kind: ProviderKind::OpenAiCompatible,
            base_url: Some(base),
        },
        Some(Zeroizing::new(key.to_owned())),
    )
    .unwrap();
    let message = provider.test().await.unwrap_err().to_string();
    assert!(message.contains("long-model-"));
    assert!(message.contains("Check the model"));
    assert!(!message.contains("fixture"));
    assert!(message.chars().count() <= 300);
    assert_eq!(mock.await.unwrap().len(), 1);
}

const GEMINI_OK: &str = concat!(
    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"OK\"}]}}]}\r\n\r\n",
    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"\",",
    "\"thoughtSignature\":\"opaque+text/signature==\"}]},\"finishReason\":\"STOP\"}]}\r\n\r\n",
);

#[tokio::test]
async fn gemini_replays_signed_tool_and_text_parts_from_sqlite_history() {
    let tool_parts = json!([
        {"thought":true,"text":"Hidden reasoning","thoughtSignature":"opaque+thought/signature=="},
        {"functionCall":{"id":"call-1","name":"unknown_fixture_tool","args":{}},"thoughtSignature":"opaque+call/signature=="},
        {"functionCall":{"name":"another_fixture_tool","args":{}}}
    ]);
    let tool_frame = json!({"candidates":[{"content":{"parts":tool_parts},"finishReason":"STOP"}]});
    let (base, mock) = mock_http(vec![
        (429, "Rate limited".into()),
        (200, format!("data: {tool_frame}\n\n")),
        (200, GEMINI_OK.into()),
        (200, GEMINI_OK.into()),
    ])
    .await;
    let provider = Arc::new(provider(ProviderKind::Gemini, base, ""));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let mut conversation = None;
    let provider_id = new_id();
    for prompt in ["Use a tool", "Continue"] {
        // A fresh engine and store connection must recover the provider history from SQLite.
        let assistant = Assistant::new(SqliteStore::open_at(path.clone()).await.unwrap());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let started = assistant
            .send(
                SendRequest {
                    conversation_id: conversation,
                    project_id: None,
                    content: prompt.into(),
                },
                provider_id,
                provider.clone(),
                Arc::new(EventSink(tx)),
            )
            .await
            .unwrap();
        let mut text = Vec::new();
        if conversation.is_none() {
            let event = rx.recv().await.unwrap();
            assert_eq!(event.message_id, started.message_id);
            assert!(matches!(
                event.event,
                AssistantDeltaKind::Retrying { attempt: 1 }
            ));
        }
        loop {
            let delta = timeout(Duration::from_secs(5), rx.recv())
                .await
                .unwrap()
                .unwrap();
            match delta.event {
                AssistantDeltaKind::Text { text: chunk } => text.push(chunk),
                AssistantDeltaKind::Done { message } => {
                    assert_eq!(message.content, "OK");
                    break;
                }
                AssistantDeltaKind::Error { message } => panic!("{:?}", message.error),
                _ => {}
            }
        }
        assert_eq!(text, ["OK"]);
        conversation = Some(started.conversation_id);
    }

    let requests = mock.await.unwrap();
    assert!(requests[0].line.contains("models/gemini-3.5-flash-lite:"));
    assert_eq!(requests[0].body, requests[1].body);
    let tool_followup: Value = serde_json::from_slice(&requests[2].body).unwrap();
    assert_eq!(
        tool_followup["contents"][1],
        json!({"role":"model","parts":tool_parts})
    );
    let tool_responses = &tool_followup["contents"][2];
    assert_eq!(
        tool_responses["parts"][0]["functionResponse"]["id"],
        "call-1"
    );
    assert!(
        tool_responses["parts"][1]["functionResponse"]
            .get("id")
            .is_none()
    );

    let next_user_turn: Value = serde_json::from_slice(&requests[3].body).unwrap();
    let contents = &next_user_turn["contents"];
    assert_eq!(contents[1], tool_followup["contents"][1]);
    assert_eq!(contents[2], *tool_responses);
    assert_eq!(
        contents[3],
        json!({"role":"model","parts":[{"text":"OK"},{"text":"","thoughtSignature":"opaque+text/signature=="}]})
    );
    assert_eq!(
        contents[4],
        json!({"role":"user","parts":[{"text":"Continue"}]})
    );
}

#[tokio::test]
async fn provider_connection_test_retries_reset_and_overload_with_backoff() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let mut arrival = Vec::new();
        let success = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{GEMINI_OK}",
            GEMINI_OK.len()
        );
        for attempt in 0..4 {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(socket);
            read_request(&mut socket).await;
            arrival.push(tokio::time::Instant::now());
            let response = match attempt {
                0 => {
                    socket.get_mut().set_zero_linger().unwrap();
                    continue;
                }
                1 => {
                    let date = httpdate::fmt_http_date(
                        std::time::SystemTime::now() + Duration::from_secs(4),
                    );
                    format!("HTTP/1.1 503 Unavailable\r\nRetry-After: {date}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                }
                2 => "HTTP/1.1 429 Busy\r\nRetry-After: 5\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
                _ => success.clone(),
            };
            socket
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .unwrap();
        }
        arrival
    });
    let dir = tempfile::tempdir().unwrap();
    let store = SqliteStore::open_at(dir.path().join("test.db"))
        .await
        .unwrap();
    let vault = cobalt_core::vault::Vault::open(dir.path(), 0);
    let providers = cobalt_assistant::Providers::new(store, Arc::new(vault));
    let saved = providers
        .save(
            None,
            ProviderConfig {
                name: "Mock provider".into(),
                kind: ProviderKind::Gemini,
                base_url: Some(base),
                model: String::new(),
            },
            true,
        )
        .await
        .unwrap();
    assert_eq!(saved.config.model, "gemini-3.5-flash-lite");
    let mut attempts = Vec::new();
    providers
        .test_with_status(saved.id, &mut |attempt| attempts.push(attempt))
        .await
        .unwrap();
    assert_eq!(attempts, [1, 2, 3]);
    let arrival = server.await.unwrap();
    let delays: Vec<_> = arrival.windows(2).map(|pair| pair[1] - pair[0]).collect();
    assert!(delays[0] >= Duration::from_secs(1));
    assert!(delays[1] >= Duration::from_secs(3));
    assert!(delays[2] >= Duration::from_secs(5));
}

#[tokio::test]
async fn connection_test_skips_retry_after_that_exceeds_budget() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let mut socket = BufReader::new(socket);
        read_request(&mut socket).await;
        socket
            .get_mut()
            .write_all(b"HTTP/1.1 503 Busy\r\nRetry-After: 60\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    });
    let provider = provider(ProviderKind::Gemini, base, "");
    let error = timeout(Duration::from_secs(3), provider.test())
        .await
        .unwrap()
        .unwrap_err();
    assert!(matches!(error, CobaltError::ProviderUnavailable(_)));
    server.await.unwrap();
}

#[tokio::test]
async fn connection_test_without_headers_suggests_another_model() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let provider = provider(ProviderKind::Gemini, base, "gemini-flash-latest");
    let test = tokio::spawn(async move { provider.test().await });
    let (socket, _) = listener.accept().await.unwrap();
    let mut socket = BufReader::new(socket);
    read_request(&mut socket).await;
    pause();
    advance(Duration::from_secs(29)).await;
    assert!(!test.is_finished());
    advance(Duration::from_secs(2)).await;
    let error = test.await.unwrap().unwrap_err();
    assert!(matches!(error, CobaltError::Timeout(_)));
    let message = error.to_string();
    assert!(message.contains("response headers"));
    assert!(message.contains("gemini-flash-latest"));
    assert!(message.contains("may be unavailable"));
    assert!(message.contains("list_provider_models"));
}
