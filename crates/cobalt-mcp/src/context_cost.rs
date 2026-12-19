use std::path::Path;

use cobalt_core::config::ClientPermission;
use cobalt_core::connectors::{ClientContextCost, ContextCost};
use cobalt_core::enums::AiClient;
use cobalt_core::error::Result;
use cobalt_core::mcp::ResumeHandoffOutput;
use cobalt_core::model::Project;

use crate::capture::format_session_context;
use crate::capture_install::session_start_hook;
use crate::connectors::PlatformDirs;
use crate::project::Resolved;
use crate::{Daemon, render};

impl Daemon {
    /// Measures MCP's serialized tools/list result and the text that SessionStart would inject.
    /// Previewing a handoff leaves it available for the next session.
    pub async fn context_cost(
        &self,
        dirs: &PlatformDirs,
        cwd: Option<&str>,
    ) -> Result<ContextCost> {
        let project = self.context_cost_project(cwd).await?;
        let resolved = project.map_or(Resolved::Global, |project| Resolved::Project {
            project,
            created: false,
        });

        let schema_tokens = self.tokens.count(&self.mcp_tools_list().to_string());
        let config = self.config.get();
        let active_hooks: Vec<_> = AiClient::ALL
            .iter()
            .map(|&client| {
                config.capture.session_context
                    && session_start_hook(dirs, client).is_some_and(|client_name| {
                        cobalt_core::config::resolve_client_permission(
                            &config.mcp.client_permissions,
                            client_name,
                        ) != ClientPermission::None
                    })
            })
            .collect();
        let context_tokens = if active_hooks.contains(&true) {
            self.tokens
                .count(&self.preview_session_context(&resolved).await?)
        } else {
            0
        };
        let clients = AiClient::ALL
            .iter()
            .zip(active_hooks)
            .map(|(&client, enabled)| {
                let session_start_tokens = if enabled { context_tokens } else { 0 };
                ClientContextCost {
                    client,
                    tool_schema_tokens: schema_tokens,
                    session_start_tokens,
                    total_tokens: schema_tokens + session_start_tokens,
                }
            })
            .collect();
        let project = resolved.to_output();
        Ok(ContextCost {
            project_id: project.as_ref().map(|p| p.id),
            project_name: project.map(|p| p.name),
            clients,
        })
    }

    async fn context_cost_project(&self, cwd: Option<&str>) -> Result<Option<Project>> {
        if let Some(cwd) = cwd.filter(|cwd| Path::new(cwd).is_absolute())
            && let Some(project) = self
                .find_project_at_path(cwd)
                .await?
                .filter(|p| !p.is_archived)
        {
            return Ok(Some(project));
        }
        let store = self.store();
        let current = *self
            .context_project
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(id) = current
            && let Some(project) = store.get_project(id).await?.filter(|p| !p.is_archived)
        {
            return Ok(Some(project));
        }
        match store.most_used_project().await? {
            Some(id) => store.get_project(id).await,
            None => Ok(None),
        }
    }

    async fn preview_session_context(&self, resolved: &Resolved) -> Result<String> {
        let store = self.store();
        let id = resolved.project_id();
        let laws = store.list_core_rules(id).await?;
        let preferences = store.list_preferences(id).await?;
        let mut parts = Vec::new();
        let rules = self
            .project_rules_output(resolved, laws, preferences)
            .await?;
        if !rules.core_laws.is_empty()
            || !rules.preferences.is_empty()
            || !rules.project_notes.is_empty()
        {
            parts.push(render::project_rules(&rules));
        }
        if let Some(handoff) = store.peek_handoff(id).await? {
            parts.push(
                render::resume_handoff(&ResumeHandoffOutput {
                    handoff: Some(handoff),
                }) + render::HANDOFF_TAKE_HINT,
            );
        }
        Ok(format_session_context(parts))
    }
}
