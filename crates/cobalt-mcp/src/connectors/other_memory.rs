//! Detect active entries in known user config files. Fixes re-read those files and
//! accept only IDs generated from entries that still match the detector.

use sha2::{Digest, Sha256};

use super::*;

pub const CHECK_ID: &str = "other_memory_systems";

#[derive(Debug)]
pub struct MemorySystem {
    pub client: AiClient,
    pub path: PathBuf,
    pub name: String,
    /// The enclosing config scope, such as a Claude Code project path.
    pub scope: Option<String>,
    kind: EntryKind,
}

#[derive(Clone, Copy, Debug)]
enum EntryKind {
    JsonServer,
    TomlServer,
    ClaudePlugin,
    CodexPlugin,
}

impl MemorySystem {
    pub fn check_id(&self) -> String {
        let identity = json!([
            self.client,
            self.path.to_string_lossy(),
            self.scope,
            self.name,
            matches!(self.kind, EntryKind::ClaudePlugin | EntryKind::CodexPlugin),
        ]);
        let hash = Sha256::digest(identity.to_string());
        format!("{CHECK_ID}.{}", hex::encode(hash))
    }
}

fn has_word(text: &str, words: &[&str]) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| {
            words
                .iter()
                .any(|candidate| word.eq_ignore_ascii_case(candidate))
        })
}

fn matches_memory(text: &str) -> bool {
    has_word(
        text,
        &[
            "memory",
            "mem0",
            "mem0ai",
            "claudemem",
            "zep",
            "zepai",
            "letta",
            "openmemory",
            "supermemory",
            "graphiti",
            "memento",
        ],
    ) || text.to_ascii_lowercase().contains("claude-mem")
}

fn memory_entry<'a>(
    name: &str,
    command: Option<&str>,
    mut args: impl Iterator<Item = &'a str>,
    url: Option<&str>,
) -> bool {
    if has_word(name, &[SERVER_KEY])
        || command.is_some_and(|cmd| {
            cmd.rsplit(['/', '\\']).next().is_some_and(|exe| {
                exe.eq_ignore_ascii_case(SERVER_KEY) || exe.eq_ignore_ascii_case("cobalt.exe")
            })
        })
    {
        return false;
    }
    matches_memory(name)
        || command.is_some_and(matches_memory)
        || args.any(matches_memory)
        || url
            .and_then(|url| url.split(['?', '#']).next())
            .is_some_and(matches_memory)
}

fn json_servers(doc: &Value) -> impl Iterator<Item = (Option<&str>, &Value)> {
    std::iter::once((None, doc)).chain(
        doc.get("projects")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(scope, value)| (Some(scope.as_str()), value)),
    )
}

fn inspect_json(doc: &Value, cfg: &ClientConfig) -> Vec<MemorySystem> {
    let mut systems = Vec::new();
    for (scope, container) in json_servers(doc) {
        if scope.is_some() && cfg.client != AiClient::ClaudeCode {
            continue;
        }
        let excluded = container
            .get("disabledMcpServers")
            .and_then(Value::as_array);
        let gemini_excluded = (cfg.client == AiClient::GeminiCli)
            .then(|| doc.pointer("/mcp/excluded").and_then(Value::as_array))
            .flatten();
        for (name, server) in container
            .get("mcpServers")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if !server.is_object()
                || server.get("disabled").and_then(Value::as_bool) == Some(true)
                || server.get("enabled").and_then(Value::as_bool) == Some(false)
                || excluded
                    .into_iter()
                    .chain(gemini_excluded)
                    .flatten()
                    .any(|value| value.as_str() == Some(name))
            {
                continue;
            }
            let args = server
                .get("args")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str);
            let url = server
                .get("url")
                .or_else(|| server.get("httpUrl"))
                .and_then(Value::as_str);
            if memory_entry(
                name,
                server.get("command").and_then(Value::as_str),
                args,
                url,
            ) {
                systems.push(MemorySystem {
                    client: cfg.client,
                    path: cfg.path.clone(),
                    name: name.clone(),
                    scope: scope.map(str::to_owned),
                    kind: EntryKind::JsonServer,
                });
            }
        }
    }
    if cfg.client == AiClient::ClaudeCode {
        for (name, enabled) in doc
            .get("enabledPlugins")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            // The portion after @ names the marketplace, not the plugin.
            let plugin = name.split('@').next().unwrap_or(name);
            if enabled.as_bool() == Some(true)
                && memory_entry(plugin, None, std::iter::empty(), None)
            {
                systems.push(MemorySystem {
                    client: cfg.client,
                    path: cfg.path.clone(),
                    name: name.clone(),
                    scope: None,
                    kind: EntryKind::ClaudePlugin,
                });
            }
        }
    }
    systems
}

fn inspect_toml(doc: &toml_edit::DocumentMut, cfg: &ClientConfig) -> Vec<MemorySystem> {
    let mut systems = Vec::new();
    if let Some(servers) = doc
        .get("mcp_servers")
        .and_then(toml_edit::Item::as_table_like)
    {
        for (name, server) in servers.iter() {
            if !server.is_table_like()
                || server.get("enabled").and_then(toml_edit::Item::as_bool) == Some(false)
            {
                continue;
            }
            let string = |key| server.get(key).and_then(toml_edit::Item::as_str);
            let args = server
                .get("args")
                .and_then(toml_edit::Item::as_array)
                .into_iter()
                .flatten()
                .filter_map(toml_edit::Value::as_str);
            if memory_entry(name, string("command"), args, string("url")) {
                systems.push(MemorySystem {
                    client: cfg.client,
                    path: cfg.path.clone(),
                    name: name.into(),
                    scope: None,
                    kind: EntryKind::TomlServer,
                });
            }
        }
    }
    if let Some(plugins) = doc.get("plugins").and_then(toml_edit::Item::as_table_like) {
        for (name, plugin) in plugins.iter() {
            let plugin_name = name.split('@').next().unwrap_or(name);
            if plugin.get("enabled").and_then(toml_edit::Item::as_bool) == Some(true)
                && memory_entry(plugin_name, None, std::iter::empty(), None)
            {
                systems.push(MemorySystem {
                    client: cfg.client,
                    path: cfg.path.clone(),
                    name: name.to_owned(),
                    scope: None,
                    kind: EntryKind::CodexPlugin,
                });
            }
        }
    }
    systems
}

fn configs(dirs: &PlatformDirs) -> impl Iterator<Item = ClientConfig> + '_ {
    AiClient::ALL
        .iter()
        .map(|&client| client_config(client, dirs))
        .chain([ClientConfig {
            client: AiClient::ClaudeCode,
            path: dirs.home.join(".claude/settings.json"),
            format: ConfigFormat::Json,
            detect_dir: dirs.home.join(".claude"),
        }])
}

enum Document {
    Json(Value),
    Toml(toml_edit::DocumentMut),
}

impl Document {
    fn read(cfg: &ClientConfig) -> Result<Option<(String, Self)>> {
        let raw = match std::fs::read_to_string(&cfg.path) {
            Ok(raw) if !raw.trim().is_empty() => raw,
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let doc = match cfg.format {
            ConfigFormat::Json => Self::Json(serde_json::from_str(&raw)?),
            ConfigFormat::Toml => Self::Toml(
                raw.parse()
                    .map_err(|_| CobaltError::InvalidInput("invalid TOML".into()))?,
            ),
        };
        Ok(Some((raw, doc)))
    }

    fn inspect(&self, cfg: &ClientConfig) -> Vec<MemorySystem> {
        match self {
            Self::Json(doc) => inspect_json(doc, cfg),
            Self::Toml(doc) => inspect_toml(doc, cfg),
        }
    }

    fn disable(&mut self, system: &MemorySystem) -> Result<String> {
        match self {
            Self::Json(doc) => {
                match system.kind {
                    EntryKind::ClaudePlugin => doc["enabledPlugins"][&system.name] = json!(false),
                    _ => {
                        let container = match &system.scope {
                            Some(scope) => &mut doc["projects"][scope],
                            None => doc,
                        };
                        if let Some(servers) = container
                            .get_mut("mcpServers")
                            .and_then(Value::as_object_mut)
                        {
                            servers.remove(&system.name);
                        }
                    }
                }
                Ok(serde_json::to_string_pretty(doc)? + "\n")
            }
            Self::Toml(doc) => {
                let section = if matches!(system.kind, EntryKind::CodexPlugin) {
                    "plugins"
                } else {
                    "mcp_servers"
                };
                doc[section][&system.name]["enabled"] = toml_edit::value(false);
                Ok(doc.to_string())
            }
        }
    }
}

/// Unreadable files are reported independently, so one broken config does not hide other clients.
pub fn scan_memory_systems(dirs: &PlatformDirs) -> (Vec<MemorySystem>, Vec<String>) {
    let mut findings = Vec::new();
    let mut unreadable = Vec::new();
    for cfg in configs(dirs) {
        match Document::read(&cfg) {
            Ok(Some((_, doc))) => findings.extend(doc.inspect(&cfg)),
            Ok(None) => {}
            Err(_) => unreadable.push(format!("{} ({})", cfg.path.display(), cfg.client)),
        }
    }
    (findings, unreadable)
}

pub fn disable_memory_system(dirs: &PlatformDirs, check_id: &str) -> Result<PathBuf> {
    let _edit = CONFIG_EDIT.lock().unwrap_or_else(|p| p.into_inner());
    let single_id;
    let check_id = if check_id == CHECK_ID {
        let (systems, unreadable) = scan_memory_systems(dirs);
        let [system] = systems.as_slice() else {
            return Err(CobaltError::Conflict(
                "select one memory system entry in Doctor".into(),
            ));
        };
        if !unreadable.is_empty() {
            return Err(CobaltError::Conflict(
                "select one memory system entry in Doctor".into(),
            ));
        }
        single_id = system.check_id();
        &single_id
    } else {
        check_id
    };
    for cfg in configs(dirs) {
        let Ok(Some((raw, mut doc))) = Document::read(&cfg) else {
            continue;
        };
        if let Some(system) = doc
            .inspect(&cfg)
            .into_iter()
            .find(|s| s.check_id() == check_id)
        {
            let updated = doc.disable(&system)?;
            if std::fs::read_to_string(&cfg.path)? != raw {
                return Err(CobaltError::Conflict(format!(
                    "{} changed during the fix",
                    cfg.path.display()
                )));
            }
            let backup = write_backup(&cfg.path, raw.as_bytes())?;
            write_atomic(&cfg.path, &updated)?;
            return Ok(backup);
        }
    }
    Err(CobaltError::NotFound(
        "memory system entry; run Doctor again".into(),
    ))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn fixture(dirs: &PlatformDirs, relative: &str, contents: &str) -> PathBuf {
        let path = dirs.home.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, contents).unwrap();
        path
    }

    #[test]
    fn finds_active_servers_and_plugins_and_fixes_only_the_selected_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = PlatformDirs {
            home: tmp.path().into(),
            app_config: tmp.path().join("app"),
        };
        let claude = fixture(
            &dirs,
            ".claude.json",
            r#"{
            "mcpServers": {
                "cobalt": {"command": "cobalt", "args": ["--mcp-stdio"]},
                "notes": {"command": "npx", "args": ["@modelcontextprotocol/server-memory"]}
            },
            "projects": { "/work/demo": {
                "mcpServers": {"basic-memory": {"command": "uvx"}, "zep": {"command":"zep"}},
                "disabledMcpServers": ["zep"]
            }}
        }"#,
        );
        let settings = fixture(
            &dirs,
            ".claude/settings.json",
            r#"{
            "enabledPlugins": {"claude-mem@community": true, "mem0@store": false, "lint@memory": true}
        }"#,
        );
        let codex = fixture(
            &dirs,
            ".codex/config.toml",
            r#"# Keep this comment.
[mcp_servers.archive]
command = "uvx"
args = ["basic-memory", "mcp"]
[mcp_servers.mem0]
command = "mem0"
enabled = false
[plugins."letta@community"]
enabled = true
"#,
        );
        fixture(
            &dirs,
            ".gemini/settings.json",
            r#"{
            "mcp": {"excluded": ["memory"]},
            "mcpServers": {"memory": {"command":"npx"}, "letta": {"httpUrl":"https://mcp.example.com"}}
        }"#,
        );
        fixture(
            &dirs,
            ".cursor/mcp.json",
            r#"{
            "mcpServers": {"openmemory": {"url":"https://mcp.example.org"},
                           "cobalt-alias": {"command":"/bin/cobalt", "args":["memory"]}}
        }"#,
        );
        fixture(&dirs, ".codeium/windsurf/mcp_config.json", "{broken");

        let (findings, unreadable) = scan_memory_systems(&dirs);
        assert_eq!(unreadable.len(), 1);
        let find = |name: &str| findings.iter().find(|system| system.name == name).unwrap();
        assert_eq!(findings.len(), 7);
        assert_eq!(find("basic-memory").scope.as_deref(), Some("/work/demo"));
        assert_eq!(find("letta").client, AiClient::GeminiCli);
        assert_eq!(find("openmemory").client, AiClient::Cursor);
        assert!(disable_memory_system(&dirs, CHECK_ID).is_err());

        let original_claude = std::fs::read_to_string(&claude).unwrap();
        let backup = disable_memory_system(&dirs, &find("notes").check_id()).unwrap();
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), original_claude);
        assert!(
            backup
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".claude.json.bak-")
        );
        let updated = std::fs::read_to_string(&claude).unwrap();
        let other_backup = disable_memory_system(&dirs, &find("basic-memory").check_id()).unwrap();
        assert_ne!(backup, other_backup);
        assert_eq!(std::fs::read_to_string(other_backup).unwrap(), updated);
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&claude).unwrap()).unwrap();
        assert!(doc["mcpServers"].get("notes").is_none());
        assert!(doc["mcpServers"].get("cobalt").is_some());
        assert_eq!(
            doc["projects"]["/work/demo"]["mcpServers"],
            json!({"zep":{"command":"zep"}})
        );
        assert!(disable_memory_system(&dirs, &find("notes").check_id()).is_err());

        for name in ["archive", "claude-mem@community", "letta@community"] {
            disable_memory_system(&dirs, &find(name).check_id()).unwrap();
        }
        let raw = std::fs::read_to_string(codex).unwrap();
        let toml: toml_edit::DocumentMut = raw.parse().unwrap();
        assert!(raw.starts_with("# Keep this comment."));
        assert_eq!(
            toml["mcp_servers"]["archive"]["enabled"].as_bool(),
            Some(false)
        );
        assert_eq!(
            toml["plugins"]["letta@community"]["enabled"].as_bool(),
            Some(false)
        );
        let settings: Value =
            serde_json::from_str(&std::fs::read_to_string(settings).unwrap()).unwrap();
        assert_eq!(
            settings["enabledPlugins"],
            json!({"claude-mem@community": false, "mem0@store": false, "lint@memory": true})
        );
        assert_eq!(scan_memory_systems(&dirs).0.len(), 2);
    }
}
