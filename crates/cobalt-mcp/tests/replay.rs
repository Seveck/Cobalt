//! Phase 1 baseline: what an AI client actually receives from Cobalt over MCP.
//!
//! A deterministic replay (bag-of-words embedder, synthetic bilingual corpus, no model
//! download, no private data) that measures the final `tools/call` payloads: their token size,
//! whether the expected evidence is cited, stale-file warnings, off-topic abstention,
//! supersession, contradictions and repeats in one session. It prints one
//! `MCP_BASELINE {json}` line and compares it with `replay_baseline.json`:
//! - token p95 of the final responses may not grow more than 10 %;
//! - a case that passed in the baseline must keep passing (known gaps may start passing).
//!
//! Refresh the baseline only on purpose:
//! `COBALT_UPDATE_BASELINE=1 cargo test -p cobalt-mcp --test replay -- --nocapture`
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use cobalt_core::catalog::Catalog;
use cobalt_core::config_manager::ConfigManager;
use cobalt_core::engine::EmbeddingModelSpec;
use cobalt_core::enums::TokenEncoding;
use cobalt_core::error::Result;
use cobalt_core::traits::{Embedder, TokenCounter};
use cobalt_embeddings::TiktokenCounter;
use cobalt_mcp::socket::{SocketServer, connect_existing};
use cobalt_mcp::{Daemon, NullSink};
use cobalt_store::SqliteStore;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const BASELINE_FILE: &str = "tests/replay_baseline.json";
const TOKEN_GROWTH_ALLOWED: f64 = 1.10;

struct BagOfWords(EmbeddingModelSpec);

impl BagOfWords {
    fn vector(text: &str) -> Vec<f32> {
        let mut v = vec![0f32; 384];
        for word in text
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter(|w| w.len() > 2)
        {
            let h = word.bytes().fold(1469598103934665603u64, |h, b| {
                (h ^ u64::from(b)).wrapping_mul(1099511628211)
            });
            v[(h % 384) as usize] += 1.0;
        }
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        v.iter_mut().for_each(|x| *x /= n);
        v
    }
}

#[async_trait]
impl Embedder for BagOfWords {
    fn spec(&self) -> &EmbeddingModelSpec {
        &self.0
    }
    async fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|t| Self::vector(t)).collect())
    }
    async fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(Self::vector(text))
    }
}

/// One MCP session (= one AI client connection).
struct Client {
    stream: interprocess::local_socket::tokio::Stream,
    next: u64,
}

impl Client {
    async fn open(home: &Path) -> Self {
        Self::open_as(home, "replay-client").await
    }

    async fn open_as(home: &Path, name: &str) -> Self {
        let mut c = Self {
            stream: connect_existing(home).await.unwrap(),
            next: 0,
        };
        c.request(
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {},
                    "clientInfo": { "name": name, "version": "1" } }),
        )
        .await;
        c.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await;
        c
    }

    async fn send(&mut self, msg: Value) {
        let mut line = serde_json::to_vec(&msg).unwrap();
        line.push(b'\n');
        (&self.stream).write_all(&line).await.unwrap();
    }

    async fn recv(&mut self) -> Value {
        let mut buf = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            (&self.stream).read_exact(&mut byte).await.unwrap();
            if byte[0] == b'\n' {
                break;
            }
            buf.push(byte[0]);
        }
        serde_json::from_slice(&buf).unwrap()
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = self.next;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await;
        loop {
            let msg = self.recv().await;
            if msg.get("id") == Some(&json!(id)) {
                return msg;
            }
        }
    }

    async fn call(&mut self, tool: &str, args: Value) -> Value {
        self.request("tools/call", json!({ "name": tool, "arguments": args }))
            .await["result"]
            .clone()
    }
}

struct Replay {
    home: tempfile::TempDir,
    config: Arc<ConfigManager>,
    store: SqliteStore,
    project_dir: tempfile::TempDir,
    tokens: Arc<TiktokenCounter>,
    daemon: Arc<Daemon>,
    _socket: SocketServer,
}

impl Replay {
    async fn start() -> Self {
        let home = tempfile::tempdir().unwrap();
        let base = SqliteStore::open_at(home.path().join("cobalt.db"))
            .await
            .unwrap();
        let config = Arc::new(ConfigManager::load(Arc::new(base.clone())).await.unwrap());
        let base_for_tests = base.clone();
        let spec = Catalog::builtin()
            .unwrap()
            .model("multilingual-e5-small")
            .unwrap()
            .spec
            .clone();
        let tokens = Arc::new(TiktokenCounter::new(TokenEncoding::Cl100kBase));
        let store = base
            .with_sqlite_vec(Arc::new(BagOfWords(spec)), tokens.clone())
            .await
            .unwrap();
        let daemon = Daemon::new(
            Arc::new(store),
            config.clone(),
            tokens.clone(),
            home.path().to_path_buf(),
            Arc::new(NullSink),
        );
        let socket = SocketServer::start(daemon.clone()).await.unwrap();
        Self {
            home,
            config,
            store: base_for_tests,
            project_dir: tempfile::tempdir().unwrap(),
            tokens,
            daemon,
            _socket: socket,
        }
    }

    fn project(&self) -> String {
        self.project_dir.path().to_string_lossy().into_owned()
    }

    fn file(&self, name: &str) -> PathBuf {
        self.project_dir.path().join(name)
    }

    /// Tokens of the whole tool result as it goes on the wire (text + structured content).
    fn size(&self, result: &Value) -> usize {
        self.tokens.count(&result.to_string())
    }
}

fn ids(result: &Value) -> Vec<String> {
    result["structuredContent"]["results"]
        .as_array()
        .map(|hits| {
            hits.iter()
                .filter_map(|h| h["id"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn hit<'a>(result: &'a Value, id: &str) -> Option<&'a Value> {
    result["structuredContent"]["results"]
        .as_array()?
        .iter()
        .find(|h| h["id"] == id)
}

fn percentile(sorted: &[usize], p: f64) -> usize {
    if sorted.is_empty() {
        return 0;
    }
    let rank = ((p / 100.0) * (sorted.len() as f64 - 1.0)).round() as usize;
    sorted[rank.min(sorted.len() - 1)]
}

#[derive(Default)]
struct Report {
    cases: BTreeMap<String, bool>,
    sizes: Vec<usize>,
    notes: BTreeMap<String, Value>,
}

impl Report {
    fn case(&mut self, name: &str, pass: bool) {
        self.cases.insert(name.to_owned(), pass);
    }
}

async fn save(
    c: &mut Client,
    project: &str,
    content: &str,
    category: &str,
    extra: Value,
) -> String {
    let mut args = json!({ "content": content, "category": category, "project": project });
    if let (Some(args), Some(extra)) = (args.as_object_mut(), extra.as_object()) {
        args.extend(extra.clone());
    }
    let saved = c.call("save_memory", args).await;
    saved["structuredContent"]["memory_id"]
        .as_str()
        .unwrap_or_else(|| panic!("save failed: {saved}"))
        .to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mcp_replay_baseline() {
    let r = Replay::start().await;
    let project = r.project();
    let mut report = Report::default();
    let mut writer = Client::open(r.home.path()).await;

    // Schema cost paid by every client on every session.
    let tools = writer.request("tools/list", json!({})).await;
    let schema_tokens = r.tokens.count(&tools["result"].to_string());

    // Synthetic bilingual corpus.
    let filler = [
        (
            "The CI pipeline caches cargo registries between jobs to cut build minutes.",
            "decision",
        ),
        (
            "El frontend usa i18next con claves en es.json y en.json, siempre completas.",
            "decision",
        ),
        (
            "Snapshots are compressed with zstd level 3 before they are written to disk.",
            "decision",
        ),
        (
            "La interfaz debe animar todo movimiento con transiciones suaves.",
            "decision",
        ),
        (
            "Release builds strip debug symbols and enable LTO for smaller installers.",
            "decision",
        ),
        (
            "Los commits van en inglés, con autor neutral y sin datos personales.",
            "decision",
        ),
    ];
    for (content, category) in filler {
        save(&mut writer, &project, content, category, json!({})).await;
    }
    let identifier = save(
        &mut writer,
        &project,
        "Raise COBALT_INGEST_TIMEOUT_MS to 45000 when importing large PDF folders.",
        "decision",
        json!({}),
    )
    .await;
    let spanish = save(
        &mut writer,
        &project,
        "La base de datos se respalda cada noche en un archivo comprimido dentro de backups.",
        "decision",
        json!({}),
    )
    .await;
    std::fs::write(r.file("server.toml"), "port = 8080\nworkers = 4\n").unwrap();
    let file_backed = save(
        &mut writer,
        &project,
        "server.toml sets the HTTP port to 8080 and runs four workers.",
        "code",
        json!({ "original_file_path": r.file("server.toml").to_string_lossy() }),
    )
    .await;
    let old_cache = save(
        &mut writer,
        &project,
        "Session cache backend: we use Memcached for the session cache.",
        "decision",
        json!({}),
    )
    .await;
    let updated = writer
        .call(
            "update_memory",
            json!({ "memory_id": old_cache,
                    "new_content": "Session cache backend: we use Redis for the session cache.",
                    "reason": "Memcached was replaced by Redis." }),
        )
        .await;
    let new_cache = updated["structuredContent"]["memory_id"]
        .as_str()
        .unwrap_or(&old_cache)
        .to_owned();
    let deploy_a = save(
        &mut writer,
        &project,
        "Deploy target region for the API is eu-west-1.",
        "decision",
        json!({ "confidence": 0.9 }),
    )
    .await;
    let deploy_b = save(
        &mut writer,
        &project,
        "Deploy target region for the API is us-east-2.",
        "decision",
        json!({ "confidence": 0.5 }),
    )
    .await;

    let log_a = save(
        &mut writer,
        &project,
        "Log level for production is warn.",
        "decision",
        json!({}),
    )
    .await;
    let log_b = save(
        &mut writer,
        &project,
        "Log level for production is debug.",
        "decision",
        json!({}),
    )
    .await;

    // Each query runs in a fresh session unless the case is about repeats.
    let ask = |query: &'static str, budget: Option<u64>| {
        let home = r.home.path().to_path_buf();
        let project = project.clone();
        async move {
            let mut c = Client::open(&home).await;
            let mut args = json!({ "query": query, "project": project });
            if let Some(b) = budget {
                args["max_tokens"] = json!(b);
            }
            c.call("search_memory", args).await
        }
    };

    let res = ask("COBALT_INGEST_TIMEOUT_MS", None).await;
    report.sizes.push(r.size(&res));
    report.case(
        "exact_identifier_top1",
        ids(&res).first() == Some(&identifier),
    );
    report.case(
        "found_is_not_no_evidence",
        res["structuredContent"]["no_evidence"].is_null(),
    );
    report.case(
        "default_confidence_inferred",
        hit(&res, &identifier).is_some_and(|h| h["confidence"] == 0.7),
    );

    let res = ask("cada cuánto se respalda la base de datos", None).await;
    report.sizes.push(r.size(&res));
    report.case(
        "natural_spanish_top3",
        ids(&res).iter().take(3).any(|i| *i == spanish),
    );

    let res = ask("receta de pastel de chocolate con fresas", None).await;
    report.sizes.push(r.size(&res));
    let off_topic_hits = ids(&res).len();
    report.case("off_topic_abstains", off_topic_hits == 0);
    // Phase 4: the AI is told to say Cobalt had nothing (user requirement).
    report.case(
        "off_topic_tells_user",
        res["structuredContent"]["no_evidence"] == true
            && res["structuredContent"]["hint"]
                .as_str()
                .is_some_and(|h| h.contains("Tell the user") && h.contains("no record")),
    );
    report
        .notes
        .insert("off_topic_hits".into(), json!(off_topic_hits));

    let res = ask("which session cache backend do we use", None).await;
    report.sizes.push(r.size(&res));
    let found = ids(&res);
    let new_pos = found.iter().position(|i| *i == new_cache);
    let old_pos = found
        .iter()
        .position(|i| *i == old_cache && old_cache != new_cache);
    report.case(
        "superseded_newest_wins",
        new_pos.is_some() && old_pos.is_none_or(|o| new_pos < Some(o)),
    );

    let res = ask("deploy target region for the API", None).await;
    report.sizes.push(r.size(&res));
    let found = ids(&res);
    report.case(
        "contradiction_both_returned",
        found.contains(&deploy_a) && found.contains(&deploy_b),
    );
    let flagged = [&deploy_a, &deploy_b].iter().any(|id| {
        hit(&res, id).is_some_and(|h| !h["outranked_by"].is_null() || h["conflict"].is_string())
    });
    report.case("contradiction_flagged", flagged);
    // An older verified-ish note (0.9) beats a newer guess (0.5): settled, not unresolved.
    report.case(
        "contradiction_stronger_wins",
        hit(&res, &deploy_b).is_some_and(|h| h["outranked_by"] == deploy_a.as_str())
            && hit(&res, &deploy_b).is_some_and(|h| h["conflict_unresolved"].is_null()),
    );
    // With room for the IDs, the note names the missing side so it can be fetched.
    let mut named = false;
    for budget in [240_usize, 260, 280, 300, 320] {
        let res = ask("deploy target region for the API", Some(budget as u64)).await;
        let hint = res["structuredContent"]["hint"]
            .as_str()
            .unwrap_or_default();
        if hint.contains("fetch ids=[") {
            named = r.tokens.count(&res["structuredContent"].to_string()) <= budget
                && (hint.contains(&deploy_a) || hint.contains(&deploy_b));
            break;
        }
    }
    report.case("budget_cut_names_missing_id", named);
    // A budget cut that drops one side of the contradiction says so.
    let tight = ask("deploy target region for the API", Some(200)).await;
    let kept = ids(&tight);
    report.case(
        "budget_cut_contradiction_reported",
        (kept.contains(&deploy_a) && kept.contains(&deploy_b))
            || tight["structuredContent"]["hint"]
                .as_str()
                .is_some_and(|h| h.contains("contradict")),
    );

    // Two equally supported notes disagree: only recency decided, so the AI must ask.
    let res = ask("log level for production", None).await;
    report.sizes.push(r.size(&res));
    report.case(
        "same_tier_contradiction_unresolved",
        [&log_a, &log_b].iter().any(|id| {
            hit(&res, id)
                .is_some_and(|h| !h["outranked_by"].is_null() && h["conflict_unresolved"] == true)
        }),
    );

    // Stale source: the file changes after the memory was saved.
    std::fs::write(r.file("server.toml"), "port = 9090\nworkers = 8\n").unwrap();
    let res = ask("which HTTP port does server.toml use", None).await;
    report.sizes.push(r.size(&res));
    report.case(
        "stale_file_flagged",
        hit(&res, &file_backed).is_some_and(|h| h["file_changed"] == true),
    );
    // v1.47.0: a memory saved after the change describes the new version, so only the old one
    // is flagged (it used to inherit the document's older hash).
    let fresh = save(
        &mut Client::open(r.home.path()).await,
        &project,
        "server.toml now listens on port 9090 with eight workers.",
        "code",
        json!({ "original_file_path": r.file("server.toml").to_string_lossy() }),
    )
    .await;
    let res = ask("server.toml port workers", None).await;
    report.case(
        "memory_checked_against_its_own_file_version",
        hit(&res, &fresh).is_some_and(|h| h["file_changed"] != true && h["source_state"].is_null())
            && hit(&res, &file_backed).is_some_and(|h| h["file_changed"] == true),
    );

    // Budget: a broad query with the smallest allowed budget.
    let res = ask("decision", Some(200)).await;
    let budget_size = r.size(&res);
    report.sizes.push(budget_size);
    report.case("budget_200_respected_on_wire", budget_size <= 200);
    report.case(
        "budget_200_text_within",
        r.tokens.count(&res["content"].to_string()) <= 200,
    );
    report.case(
        "budget_200_structured_within",
        r.tokens.count(&res["structuredContent"].to_string()) <= 200,
    );
    report
        .notes
        .insert("budget_200_wire_tokens".into(), json!(budget_size));
    report.notes.insert(
        "budget_200_text_tokens".into(),
        json!(r.tokens.count(&res["content"].to_string())),
    );
    report.notes.insert(
        "budget_200_structured_tokens".into(),
        json!(r.tokens.count(&res["structuredContent"].to_string())),
    );
    report
        .notes
        .insert("budget_200_hits".into(), json!(ids(&res).len()));
    if std::env::var_os("COBALT_REPLAY_DUMP").is_some() {
        println!("BUDGET_DUMP {res}");
    }

    // Same session repeat (e.g. after the client compacted its context): is the evidence back?
    let mut session = Client::open(r.home.path()).await;
    let args = json!({ "query": "COBALT_INGEST_TIMEOUT_MS", "project": project });
    let first = session.call("search_memory", args.clone()).await;
    let again = session.call("search_memory", args).await;
    report.sizes.push(r.size(&first));
    report.sizes.push(r.size(&again));
    let repeat_hit = hit(&again, &identifier);
    report.case(
        "repeat_is_deduplicated",
        repeat_hit.is_some_and(|h| h["already_sent"] == true),
    );
    report.case(
        "repeat_can_refetch_evidence",
        repeat_hit.is_some_and(|h| h["content"].as_str().is_some_and(|c| c.contains("45000"))),
    );

    // Fetch the deduplicated evidence again by ID, in the same session.
    let refetch = session
        .call(
            "search_memory",
            json!({ "ids": [identifier], "project": project }),
        )
        .await;
    report.sizes.push(r.size(&refetch));
    report.case(
        "refetch_by_id",
        hit(&refetch, &identifier)
            .is_some_and(|h| h["content"].as_str().is_some_and(|c| c.contains("45000"))),
    );
    // IDs never reach across projects.
    let other_dir = tempfile::tempdir().unwrap();
    let foreign = save(
        &mut writer,
        &other_dir.path().to_string_lossy(),
        "Private note of another project about COBALT_INGEST_TIMEOUT_MS.",
        "decision",
        json!({}),
    )
    .await;
    let leak = session
        .call(
            "search_memory",
            json!({ "ids": [foreign], "project": project }),
        )
        .await;
    report.case("refetch_respects_project", hit(&leak, &foreign).is_none());

    // Phase 3: an agent working in a linked git worktree of the project.
    let main = dunce::canonicalize(r.project_dir.path()).unwrap();
    let worktree_dir = tempfile::tempdir().unwrap();
    let wt = dunce::canonicalize(worktree_dir.path())
        .unwrap()
        .join("agent-wt");
    let admin = main.join(".git/worktrees/agent-wt");
    std::fs::create_dir_all(&admin).unwrap();
    std::fs::create_dir_all(&wt).unwrap();
    std::fs::write(admin.join("commondir"), "../..\n").unwrap();
    std::fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    let home_path = r.home.path().to_path_buf();
    let wt_save = |name: &'static str, main_text: &'static str, content: &'static str| {
        let main = main.clone();
        let project = project.clone();
        let home = home_path.clone();
        async move {
            std::fs::write(main.join(name), main_text).unwrap();
            let mut c = Client::open(&home).await;
            save(
                &mut c,
                &project,
                content,
                "code",
                json!({ "original_file_path": main.join(name).to_string_lossy() }),
            )
            .await
        }
    };
    let same = wt_save(
        "limits.toml",
        "max_upload_mb = 50\n",
        "limits.toml caps uploads at 50 MB.",
    )
    .await;
    let diverged = wt_save(
        "router.rs",
        "fn route() { v1() }\n",
        "router.rs sends every request to the v1 handler.",
    )
    .await;
    let gone = wt_save(
        "legacy.rs",
        "fn legacy() {}\n",
        "legacy.rs keeps the legacy importer entry point.",
    )
    .await;
    std::fs::write(wt.join("limits.toml"), "max_upload_mb = 50\n").unwrap();
    std::fs::write(wt.join("router.rs"), "fn route() { v2() }\n").unwrap();
    let wt_path = wt.to_string_lossy().into_owned();
    let ask_wt = |query: &'static str| {
        let home = r.home.path().to_path_buf();
        let wt_path = wt_path.clone();
        async move {
            Client::open(&home)
                .await
                .call(
                    "search_memory",
                    json!({ "query": query, "project": wt_path }),
                )
                .await
        }
    };
    let res = ask_wt("limits.toml caps uploads").await;
    report.sizes.push(r.size(&res));
    report.case(
        "worktree_same_file_no_warning",
        hit(&res, &same).is_some_and(|h| h["source_state"].is_null() && h["file_changed"] != true),
    );
    let res = ask_wt("router.rs request handler").await;
    report.sizes.push(r.size(&res));
    report.case(
        "worktree_diverged_flagged",
        hit(&res, &diverged).is_some_and(|h| {
            h["source_state"] == "modified"
                && h["file_path"]
                    .as_str()
                    .is_some_and(|p| p.starts_with(&wt_path))
        }),
    );
    let res = ask_wt("legacy importer entry point").await;
    report.sizes.push(r.size(&res));
    report.case(
        "worktree_missing_flagged",
        hit(&res, &gone).is_some_and(|h| h["source_state"] == "missing"),
    );
    // The same memories seen from the main checkout are still current there.
    let res = ask("router.rs request handler", None).await;
    report.case(
        "main_checkout_unaffected",
        hit(&res, &diverged).is_some_and(|h| h["source_state"].is_null()),
    );
    // Reading with an unknown project name must not create a project.
    let read = Client::open(r.home.path())
        .await
        .call(
            "list_project_rules",
            json!({ "project": "no-such-project-typo" }),
        )
        .await;
    report.case(
        "read_unknown_name_creates_nothing",
        read["structuredContent"]["project"]["created"] != true
            && read["structuredContent"]["project"]["name"] != "no-such-project-typo",
    );

    // Phase 5: two agents coordinate (optional tool, enabled after measuring tools/list).
    r.config
        .modify(|s| {
            s.mcp
                .optional_tools
                .push(cobalt_core::mcp::TOOL_COORDINATE.to_owned());
        })
        .await
        .unwrap();
    let mut agent_main = Client::open(r.home.path()).await;
    let mut agent_wt = Client::open(r.home.path()).await;
    let coord = |action: &str, extra: Value, place: &str| {
        let mut args = json!({ "action": action, "project": place });
        if let (Some(a), Some(e)) = (args.as_object_mut(), extra.as_object()) {
            a.extend(e.clone());
        }
        args
    };
    let main_place = main.to_string_lossy().into_owned();
    let granted = agent_main
        .call(
            "coordinate",
            coord(
                "claim",
                json!({ "scope": "path:src/router.rs", "text": "refactor routes" }),
                &main_place,
            ),
        )
        .await;
    let token = granted["structuredContent"]["claim"]["claim"]["token"]
        .as_str()
        .map(str::to_owned);
    report.case(
        "coord_claim_granted",
        granted["structuredContent"]["claim"]["outcome"] == "granted" && token.is_some(),
    );
    let blocked = agent_wt
        .call(
            "coordinate",
            coord("claim", json!({ "scope": "path:src" }), &wt_path),
        )
        .await;
    report.case(
        "coord_overlap_conflict",
        blocked["structuredContent"]["claim"]["outcome"] == "conflict"
            && blocked["structuredContent"]["claim"]["held_by"]["token"].is_null()
            && blocked["structuredContent"]["holder"]
                .as_str()
                .is_some_and(|h| h.contains("@agent-wt#")),
    );
    let other = agent_wt
        .call(
            "coordinate",
            coord("claim", json!({ "scope": "path:docs" }), &wt_path),
        )
        .await;
    report.case(
        "coord_independent_granted",
        other["structuredContent"]["claim"]["outcome"] == "granted",
    );
    let forged = agent_wt
        .call(
            "coordinate",
            coord(
                "release",
                json!({ "token": "00000000-0000-4000-8000-000000000000" }),
                &wt_path,
            ),
        )
        .await;
    report.case(
        "coord_foreign_token_rejected",
        forged["structuredContent"]["released"] == false,
    );
    let listed = agent_wt
        .call("coordinate", coord("list", json!({}), &wt_path))
        .await;
    report.case(
        "coord_list_hides_tokens",
        listed["structuredContent"]["claims"]
            .as_array()
            .is_some_and(|c| c.len() == 2 && c.iter().all(|c| c["token"].is_null())),
    );
    let released = agent_main
        .call(
            "coordinate",
            coord("release", json!({ "token": token }), &main_place),
        )
        .await;
    let retry = agent_wt
        .call(
            "coordinate",
            coord("claim", json!({ "scope": "path:src" }), &wt_path),
        )
        .await;
    report.case(
        "coord_release_frees",
        released["structuredContent"]["released"] == true
            && retry["structuredContent"]["claim"]["outcome"] == "granted",
    );
    agent_main
        .call(
            "coordinate",
            coord(
                "post",
                json!({ "kind": "decision", "text": "Routes move to v2.", "task": "router" }),
                &main_place,
            ),
        )
        .await;
    let first = agent_wt
        .call(
            "coordinate",
            coord("read", json!({ "cursor": 0 }), &wt_path),
        )
        .await;
    let cursor = first["structuredContent"]["board"]["next_cursor"]
        .as_i64()
        .unwrap_or(0);
    let again = agent_wt
        .call(
            "coordinate",
            coord("read", json!({ "cursor": cursor }), &wt_path),
        )
        .await;
    report.sizes.push(r.size(&first));
    report.case(
        "coord_board_cursor",
        first["structuredContent"]["board"]["entries"]
            .as_array()
            .is_some_and(|e| e.len() == 1 && e[0]["text"] == "Routes move to v2.")
            && again["structuredContent"]["board"]["entries"]
                .as_array()
                .is_none_or(Vec::is_empty),
    );
    // Phase 7: two sessions of one client in the same folder never share a claim.
    let mut twin = Client::open(r.home.path()).await;
    agent_main
        .call(
            "coordinate",
            coord("claim", json!({ "scope": "task:twin" }), &main_place),
        )
        .await;
    let second = twin
        .call(
            "coordinate",
            coord("claim", json!({ "scope": "TASK:Twin" }), &main_place),
        )
        .await;
    report.case(
        "coord_same_folder_sessions_conflict",
        second["structuredContent"]["claim"]["outcome"] == "conflict",
    );
    // v1.52.0: what one AI posts reaches the other in its next Cobalt answer, once.
    agent_main
        .call(
            "coordinate",
            coord(
                "post",
                json!({ "kind": "decision", "text": "Tags are stored lowercase." }),
                &main_place,
            ),
        )
        .await;
    let told = twin
        .call(
            "search_memory",
            json!({ "query": "tags lowercase", "project": main_place }),
        )
        .await;
    let again = twin
        .call(
            "search_memory",
            json!({ "query": "tags lowercase", "project": main_place }),
        )
        .await;
    report.case(
        "news_reaches_other_ai_once",
        told["structuredContent"]["cobalt_news"]
            .as_str()
            .is_some_and(|n| n.contains("Tags are stored lowercase."))
            && again["structuredContent"].get("cobalt_news").is_none(),
    );
    // Phase 7: a first read without cursor is about now, not about the oldest entries.
    for n in 1..=21 {
        agent_main
            .call(
                "coordinate",
                coord(
                    "post",
                    json!({ "kind": "note", "text": format!("note {n}") }),
                    &main_place,
                ),
            )
            .await;
    }
    let latest = twin
        .call("coordinate", coord("read", json!({}), &main_place))
        .await;
    report.case(
        "coord_first_read_is_latest",
        latest["structuredContent"]["board"]["entries"]
            .as_array()
            .is_some_and(|e| e.len() == 20 && e.last().is_some_and(|l| l["text"] == "note 21")),
    );

    let rules = Client::open(r.home.path())
        .await
        .call("list_project_rules", json!({ "project": project }))
        .await;
    let rules_tokens = r.size(&rules);

    // Phase 7: an AI with read-only permission never creates a project, even for a new folder.
    r.config
        .modify(|s| {
            s.mcp.client_permissions.insert(
                "reader".to_owned(),
                cobalt_core::config::ClientPermission::Read,
            );
        })
        .await
        .unwrap();
    let fresh = tempfile::tempdir().unwrap();
    let fresh_path = fresh.path().to_string_lossy().into_owned();
    let reader_res = Client::open_as(r.home.path(), "reader")
        .await
        .call(
            "search_memory",
            json!({ "query": "deploy region", "project": fresh_path }),
        )
        .await;
    let created = {
        use cobalt_core::traits::ProjectRepository;
        r.store
            .list_projects(true)
            .await
            .unwrap()
            .iter()
            .any(|p| p.project.root_path.as_deref() == Some(fresh_path.as_str()))
    };
    report.case(
        "read_only_client_creates_no_project",
        reader_res["structuredContent"].is_object() && !created,
    );

    // v1.45.0: a newer Cobalt found by the app is told to the AI; skipping it removes the line.
    r.daemon
        .set_update_notice(Some(cobalt_core::mcp::CobaltUpdateNotice {
            current: "0.1.1".into(),
            latest: "0.1.2".into(),
        }));
    let text_of = |v: &Value| v["content"][0]["text"].as_str().unwrap_or("").to_owned();
    let with_update = session
        .call("list_project_rules", json!({ "project": r.project() }))
        .await;
    r.daemon.set_update_notice(None);
    let without_update = session
        .call("list_project_rules", json!({ "project": r.project() }))
        .await;
    report.case(
        "update_notice_reaches_the_ai",
        with_update["structuredContent"]["cobalt_update"]["latest"] == "0.1.2"
            && text_of(&with_update).contains("UPDATE Cobalt 0.1.2 is available")
            && without_update["structuredContent"]
                .get("cobalt_update")
                .is_none()
            && !text_of(&without_update).contains("UPDATE"),
    );

    // Measured last: the law below would change every later answer.
    // Phase 7: a Nuclear Law that shares one word with the question is not evidence.
    let law = save(
        &mut writer,
        &project,
        "Invoices may only be stored in the encrypted vault.",
        "decision",
        json!({}),
    )
    .await;
    {
        use cobalt_core::traits::MemoryRepository;
        r.store
            .patch_memory(
                law.parse().unwrap(),
                cobalt_core::model::MemoryPatch {
                    is_core_pin: Some(true),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    }
    let res = ask("how often are invoices backed up to tape", None).await;
    report.case(
        "law_is_not_evidence",
        res["structuredContent"]["no_evidence"] == true,
    );

    if std::env::var_os("COBALT_REPLAY_DUMP").is_some() {
        println!("SIZES {:?}", report.sizes);
    }
    let mut sorted = report.sizes.clone();
    sorted.sort_unstable();
    let baseline = json!({
        "schema_tokens": schema_tokens,
        "rules_tokens": rules_tokens,
        "response_tokens_p50": percentile(&sorted, 50.0),
        "response_tokens_p95": percentile(&sorted, 95.0),
        "cases": report.cases,
        "notes": report.notes,
    });
    println!("MCP_BASELINE {baseline}");

    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(BASELINE_FILE);
    if std::env::var_os("COBALT_UPDATE_BASELINE").is_some() {
        std::fs::write(
            &path,
            serde_json::to_string_pretty(&baseline).unwrap() + "\n",
        )
        .unwrap();
        return;
    }
    let saved: Value = serde_json::from_str(
        &std::fs::read_to_string(&path)
            .expect("baseline missing: run with COBALT_UPDATE_BASELINE=1"),
    )
    .unwrap();
    let limit = (saved["response_tokens_p95"].as_f64().unwrap() * TOKEN_GROWTH_ALLOWED).ceil();
    assert!(
        (baseline["response_tokens_p95"].as_f64().unwrap()) <= limit,
        "response p95 grew past the baseline: {baseline}"
    );
    let schema_limit = (saved["schema_tokens"].as_f64().unwrap() * TOKEN_GROWTH_ALLOWED).ceil();
    assert!(
        baseline["schema_tokens"].as_f64().unwrap() <= schema_limit,
        "tools/list grew past the baseline: {baseline}"
    );
    for (name, passed) in saved["cases"].as_object().unwrap() {
        if passed == true {
            assert_eq!(
                baseline["cases"][name], true,
                "case `{name}` passed in the baseline and now fails: {baseline}"
            );
        }
    }
}
