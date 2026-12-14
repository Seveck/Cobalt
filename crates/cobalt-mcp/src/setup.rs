//! One-step AI setup (contract v1.48.0): the MCP entry plus everything else the AI supports
//! (global instructions, session hooks). Used by `cobalt --connect <ai>`, by the connector
//! switch and, once per AI, when an AI connects on its own with only half of it.

use std::path::Path;

use cobalt_core::enums::{AiClient, CaptureIntegration};
use cobalt_core::error::Result;

use crate::capture_install;
use crate::connectors::{self, PlatformDirs};

/// The parts that complete a connection, in the order they are turned on.
const PARTS: [CaptureIntegration; 2] = [
    CaptureIntegration::GlobalInstructions,
    CaptureIntegration::SessionHooks,
];

/// What a setup changed. Parts that were already on are not listed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SetupReport {
    /// The MCP entry was added or repaired.
    pub connected: bool,
    pub enabled: Vec<CaptureIntegration>,
}

impl SetupReport {
    pub fn changed(&self) -> bool {
        self.connected || !self.enabled.is_empty()
    }
}

/// Parts this AI supports on this machine that are still off.
pub fn missing_parts(client: AiClient, dirs: &PlatformDirs, exe: &Path) -> Vec<CaptureIntegration> {
    capture_install::client_statuses(dirs, exe)
        .into_iter()
        .filter(|s| s.client == Some(client) && s.supported && !s.enabled)
        .map(|s| s.integration)
        .filter(|integration| PARTS.contains(integration))
        .collect()
}

/// The AI has the MCP entry only: none of its supported parts is on. That is an AI that
/// connected itself; one with some part on reflects a choice the user made, kept as is.
pub fn only_connected(client: AiClient, dirs: &PlatformDirs, exe: &Path) -> bool {
    let parts: Vec<_> = capture_install::client_statuses(dirs, exe)
        .into_iter()
        .filter(|s| s.client == Some(client) && s.supported && PARTS.contains(&s.integration))
        .collect();
    !parts.is_empty() && parts.iter().all(|s| !s.enabled)
}

/// Turns on the parts that are missing (not the MCP entry).
pub fn complete_missing(client: AiClient, dirs: &PlatformDirs, exe: &Path) -> Result<SetupReport> {
    let mut report = SetupReport::default();
    for integration in missing_parts(client, dirs, exe) {
        capture_install::toggle_client(integration, client, true, dirs, exe)?;
        report.enabled.push(integration);
    }
    Ok(report)
}

/// Connects the AI completely: its MCP entry (added or repaired) and every supported part.
pub fn connect_fully(client: AiClient, dirs: &PlatformDirs, exe: &Path) -> Result<SetupReport> {
    let status = connectors::status(client, dirs, exe);
    let connected = if status.connected && !status.broken {
        false
    } else {
        connectors::toggle(client, true, dirs, exe)?;
        true
    };
    let mut report = complete_missing(client, dirs, exe)?;
    report.connected = connected;
    Ok(report)
}

/// Removes the AI's MCP entry and the parts Cobalt installed for it.
pub fn disconnect_fully(
    client: AiClient,
    dirs: &PlatformDirs,
    exe: &Path,
) -> Result<cobalt_core::connectors::ConnectorToggleResult> {
    for integration in PARTS {
        let on = capture_install::client_statuses(dirs, exe)
            .into_iter()
            .any(|s| s.client == Some(client) && s.integration == integration && s.enabled);
        if on {
            capture_install::toggle_client(integration, client, false, dirs, exe)?;
        }
    }
    connectors::toggle(client, false, dirs, exe)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn dirs(root: &Path) -> PlatformDirs {
        PlatformDirs {
            home: root.join("home"),
            app_config: root.join("cfg"),
        }
    }

    #[test]
    fn connects_everything_once_and_disconnects_cleanly() {
        let root = tempfile::tempdir().unwrap();
        let d = dirs(root.path());
        // Claude Code is "installed": its config folder exists.
        std::fs::create_dir_all(d.home.join(".claude")).unwrap();
        let exe = root.path().join("cobalt");
        std::fs::write(&exe, "").unwrap();

        let first = connect_fully(AiClient::ClaudeCode, &d, &exe).unwrap();
        assert!(first.connected);
        assert_eq!(first.enabled, PARTS.to_vec());
        assert!(connectors::status(AiClient::ClaudeCode, &d, &exe).connected);
        assert!(missing_parts(AiClient::ClaudeCode, &d, &exe).is_empty());

        // Again: nothing to do, nothing rewritten.
        let again = connect_fully(AiClient::ClaudeCode, &d, &exe).unwrap();
        assert!(!again.changed());

        // An AI that connected itself has only the MCP entry: completing adds the rest.
        disconnect_fully(AiClient::ClaudeCode, &d, &exe).unwrap();
        assert!(!connectors::status(AiClient::ClaudeCode, &d, &exe).connected);
        assert_eq!(
            missing_parts(AiClient::ClaudeCode, &d, &exe),
            PARTS.to_vec()
        );
        connectors::toggle(AiClient::ClaudeCode, true, &d, &exe).unwrap();
        assert!(only_connected(AiClient::ClaudeCode, &d, &exe));
        let completed = complete_missing(AiClient::ClaudeCode, &d, &exe).unwrap();
        assert!(!completed.connected);
        assert_eq!(completed.enabled, PARTS.to_vec());
        assert!(!only_connected(AiClient::ClaudeCode, &d, &exe));

        // A part the user turned off while another stays on is a choice: not "only connected".
        capture_install::toggle_client(
            CaptureIntegration::SessionHooks,
            AiClient::ClaudeCode,
            false,
            &d,
            &exe,
        )
        .unwrap();
        assert!(!only_connected(AiClient::ClaudeCode, &d, &exe));
    }
}
