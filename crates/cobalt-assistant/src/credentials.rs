use std::sync::Arc;

use cobalt_core::assistant::{AssistantProvider, ProviderConfig};
use cobalt_core::error::{CobaltError, Result};
use cobalt_core::ids::{Id, new_id};
use cobalt_core::vault::Vault;
use cobalt_store::SqliteStore;
use cobalt_store::assistant::AssistantCredential;
use tokio::sync::Mutex;
use tokio::time::{Instant, timeout_at};
use zeroize::Zeroizing;

use crate::provider::{HttpProvider, RetrySink, TEST_TIMEOUT, set_model_default, timeout_error};

pub struct Providers {
    store: SqliteStore,
    vault: Arc<Vault>,
    changes: Mutex<()>,
}

impl Providers {
    pub fn new(store: SqliteStore, vault: Arc<Vault>) -> Self {
        Self {
            store,
            vault,
            changes: Mutex::new(()),
        }
    }

    pub async fn model(&self, id: Option<Id>) -> Result<(Id, HttpProvider)> {
        let _guard = self.changes.lock().await;
        let (provider, credential) = self.store.assistant_provider(id).await?;
        self.build_model(provider, credential).await
    }

    pub async fn test(&self, id: Id) -> Result<()> {
        self.test_with_status(id, &mut |_| {}).await
    }

    pub async fn test_with_status(&self, id: Id, retrying: &mut RetrySink<'_>) -> Result<()> {
        let deadline = Instant::now() + TEST_TIMEOUT;
        let provider = {
            let (guard, provider, credential) = timeout_at(deadline, async {
                let guard = self.changes.lock().await;
                let (provider, credential) = self.store.assistant_provider(Some(id)).await?;
                Ok::<_, CobaltError>((guard, provider, credential))
            })
            .await
            .map_err(|_| timeout_error(&id.to_string(), "connection test (provider lookup)"))??;
            let name = provider.config.name.clone();
            let (_, provider) = timeout_at(deadline, self.build_model(provider, credential))
                .await
                .map_err(|_| timeout_error(&name, "connection test (credential lookup)"))??;
            drop(guard);
            provider
        };
        provider.test_until(deadline, retrying).await
    }

    async fn build_model(
        &self,
        provider: AssistantProvider,
        credential: Option<AssistantCredential>,
    ) -> Result<(Id, HttpProvider)> {
        let id = provider.id;
        let vault = self.vault.clone();
        let key = blocking(move || match credential {
            None => Ok(None),
            Some(AssistantCredential::Keyring(key)) => read_keyring(key).map(Some),
            Some(AssistantCredential::Vault { ciphertext, nonce }) => {
                let bytes = Zeroizing::new(vault.decrypt(&aad(id), &ciphertext, &nonce)?);
                let key = std::str::from_utf8(&bytes).map_err(|_| {
                    CobaltError::Integrity("invalid assistant vault credential".into())
                })?;
                Ok(Some(Zeroizing::new(key.to_owned())))
            }
        })
        .await?;
        Ok((id, HttpProvider::new(provider.config, key)?))
    }

    pub async fn save(
        &self,
        id: Option<Id>,
        mut config: ProviderConfig,
        activate: bool,
    ) -> Result<AssistantProvider> {
        config.name = cobalt_core::scrubber::scrub(config.name.trim()).text;
        config.model = config.model.trim().to_owned();
        set_model_default(&mut config);
        if let Some(url) = &mut config.base_url {
            *url = url.trim().trim_end_matches('/').to_owned();
        }
        HttpProvider::validate(&config)?;
        let _guard = self.changes.lock().await;
        let (provider, detached) = self
            .store
            .assistant_save_provider(id, config, activate)
            .await?;
        cleanup(detached).await;
        Ok(provider)
    }

    pub async fn delete(&self, id: Id) -> Result<()> {
        let _guard = self.changes.lock().await;
        cleanup(self.store.assistant_delete_provider(id).await?).await;
        Ok(())
    }

    pub async fn set_key(&self, id: Id, key: Option<Zeroizing<String>>) -> Result<()> {
        let _guard = self.changes.lock().await;
        let (provider, _) = self.store.assistant_provider(Some(id)).await?;
        let credential = match key {
            None => None,
            Some(key) => {
                if key.is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic())
                {
                    return Err(CobaltError::InvalidInput("invalid provider API key".into()));
                }
                if provider.config.name.contains(key.as_str())
                    || provider.config.model.contains(key.as_str())
                    || provider
                        .config
                        .base_url
                        .as_ref()
                        .is_some_and(|url| url.contains(key.as_str()))
                {
                    return Err(CobaltError::InvalidInput(
                        "remove the API key from the provider fields".into(),
                    ));
                }
                let vault = self.vault.clone();
                Some(
                    blocking(move || {
                        let key_id = new_id();
                        if write_keyring(key_id, &key) {
                            return Ok(AssistantCredential::Keyring(key_id));
                        }
                        let (ciphertext, nonce) = vault.encrypt(&aad(id), key.as_bytes())?;
                        Ok(AssistantCredential::Vault { ciphertext, nonce })
                    })
                    .await?,
                )
            }
        };
        match self
            .store
            .assistant_set_credential(id, credential.clone())
            .await
        {
            Ok(previous) => {
                cleanup(previous).await;
                Ok(())
            }
            Err(error) => {
                cleanup(credential).await;
                Err(error)
            }
        }
    }
}

fn aad(id: Id) -> Vec<u8> {
    format!("cobalt-assistant-provider:{id}").into_bytes()
}

async fn cleanup(credential: Option<AssistantCredential>) {
    if let Some(AssistantCredential::Keyring(id)) = credential
        && let Err(error) = blocking(move || delete_keyring(id)).await
    {
        tracing::warn!(%error, "could not delete detached assistant keyring entry");
    }
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| CobaltError::Internal(error.to_string()))?
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
fn entry(id: Id) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("Cobalt Assistant", &id.to_string())
}

fn unavailable() -> CobaltError {
    CobaltError::Crypto(
        "assistant OS keyring credential unavailable; set the provider key again".into(),
    )
}

fn write_keyring(id: Id, key: &str) -> bool {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        entry(id).and_then(|entry| entry.set_password(key)).is_ok()
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (id, key);
        false
    }
}

fn read_keyring(id: Id) -> Result<Zeroizing<String>> {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        entry(id)
            .and_then(|entry| entry.get_password())
            .map(Zeroizing::new)
            .map_err(|_| unavailable())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = id;
        Err(unavailable())
    }
}

fn delete_keyring(id: Id) -> Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        match entry(id).and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(unavailable()),
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = id;
        Err(unavailable())
    }
}

#[cfg(test)]
mod tests {
    use cobalt_core::assistant::ProviderKind;
    use cobalt_core::vault::KdfParams;

    use super::*;

    #[tokio::test]
    async fn provider_with_vault_credentials_requires_the_unlocked_vault() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteStore::open_at(dir.path().join("test.db"))
            .await
            .unwrap();
        let vault = Arc::new(Vault::open_with_params(
            dir.path().join("vault.json"),
            5,
            KdfParams {
                m_cost: 8192,
                t_cost: 1,
                p_cost: 1,
            },
        ));
        let providers = Providers::new(store.clone(), vault.clone());
        let provider = providers
            .save(
                None,
                ProviderConfig {
                    name: "Vault provider".into(),
                    model: "test-model".into(),
                    kind: ProviderKind::OpenAi,
                    base_url: None,
                },
                true,
            )
            .await
            .unwrap();

        let password = "vault-test-password";
        let key = "private-test-credential";
        vault.setup(password).unwrap();
        let (ciphertext, nonce) = vault.encrypt(&aad(provider.id), key.as_bytes()).unwrap();
        assert!(
            !ciphertext
                .windows(key.len())
                .any(|part| part == key.as_bytes())
        );
        assert!(vault.decrypt(&aad(new_id()), &ciphertext, &nonce).is_err());
        store
            .assistant_set_credential(
                provider.id,
                Some(AssistantCredential::Vault { ciphertext, nonce }),
            )
            .await
            .unwrap();
        assert!(providers.model(None).await.is_ok());
        vault.lock();
        assert!(matches!(
            providers.model(None).await,
            Err(CobaltError::VaultLocked)
        ));
        assert!(store.assistant_list_providers().await.unwrap().providers[0].has_key);
        providers.set_key(provider.id, None).await.unwrap();
        assert!(!store.assistant_list_providers().await.unwrap().providers[0].has_key);
    }
}
