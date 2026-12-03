//! Application logic, independent of Tauri so it can be tested directly.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, Instant};
use wa_contracts::{
    AnalysisResult, FieldDescriptor, FieldIdentity, FieldSource, PROTOCOL_VERSION, TextSnapshot,
};
use wa_core::{AnalyseError, Limits, Orchestrator, ProviderError};
use wa_grammar::{LanguageTool, Runtime, loopback_url};
use wa_privacy::{Decision, evaluate};
use wa_storage::{Settings, Store};

const MAX_RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(300);

/// Decides whether a grammar server that died may be started again.
#[derive(Default)]
struct Supervisor {
    wanted: bool,
    restarts: Vec<Instant>,
}

impl Supervisor {
    fn permit(&mut self, now: Instant) -> bool {
        self.restarts
            .retain(|t| now.duration_since(*t) < RESTART_WINDOW);
        let allowed = self.wanted && self.restarts.len() < MAX_RESTARTS;
        if allowed {
            self.restarts.push(now);
        }
        allowed
    }
}

#[derive(Debug, Serialize)]
pub struct CommandError {
    pub kind: &'static str,
    pub message: String,
}

impl CommandError {
    pub fn new(kind: &'static str, message: impl ToString) -> Self {
        Self {
            kind,
            message: message.to_string(),
        }
    }
}

pub fn storage(error: wa_storage::StorageError) -> CommandError {
    CommandError::new("storage", error)
}

fn provider(error: ProviderError) -> CommandError {
    let message = match &error {
        ProviderError::Unavailable(_) | ProviderError::Timeout => {
            "LanguageTool is not responding. Check Settings or the Help page.".to_owned()
        }
        other => other.to_string(),
    };
    CommandError::new("grammar", message)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub paused: bool,
    pub grammar_ready: bool,
    pub detail: String,
    pub runtime_running: bool,
    pub version: &'static str,
    pub data_directory: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StatEvent {
    Accepted,
    Dismissed,
}

pub struct Service {
    store: Mutex<Store>,
    engine: RwLock<Arc<Orchestrator>>,
    runtime: tokio::sync::Mutex<Runtime>,
    supervisor: Mutex<Supervisor>,
    paused: AtomicBool,
    data_directory: PathBuf,
}

fn engine(url: &str) -> Result<Arc<Orchestrator>, ProviderError> {
    Ok(Arc::new(Orchestrator::new(
        Arc::new(LanguageTool::new(url)?),
        Limits::default(),
    )))
}

impl Service {
    pub fn new(store: Store, data_directory: &Path) -> Result<Self, CommandError> {
        let url = store.settings().map_err(storage)?.language_tool_url;
        let engine = engine(&url)
            .or_else(|_| engine(&Settings::default().language_tool_url))
            .map_err(provider)?;
        Ok(Self {
            store: Mutex::new(store),
            engine: RwLock::new(engine),
            runtime: Default::default(),
            supervisor: Default::default(),
            paused: AtomicBool::new(false),
            data_directory: data_directory.to_owned(),
        })
    }

    pub fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn engine(&self) -> Arc<Orchestrator> {
        self.engine
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    /// Analyses the built-in editor. The privacy decision runs here too, so no
    /// caller can reach the engine around the pause switch or blocklists.
    pub async fn analyse(
        &self,
        text: String,
        revision: u64,
    ) -> Result<AnalysisResult, CommandError> {
        if self.paused() {
            return Err(CommandError::new("paused", "Checking is paused."));
        }
        let identity = FieldIdentity {
            source: FieldSource::Editor,
            app_id: "writeassist".into(),
            domain: None,
            field_id: "main-editor".into(),
        };
        let descriptor = FieldDescriptor {
            kind: "textarea".into(),
            is_password: Some(false),
            ..Default::default()
        };
        let (settings, dictionary) = {
            let store = self.store();
            let policy = store.policy().map_err(storage)?;
            if let Decision::Deny(reason) = evaluate(&identity, &descriptor, &policy) {
                return Err(CommandError::new("blocked", format!("Blocked: {reason:?}")));
            }
            (
                store.settings().map_err(storage)?,
                store.dictionary_set().map_err(storage)?,
            )
        };
        let snapshot = TextSnapshot {
            protocol_version: PROTOCOL_VERSION,
            field: identity,
            revision,
            text,
            selection: None,
            language: settings.language,
        };
        let outcome = self.engine().analyse(&snapshot, &dictionary).await;
        if matches!(
            outcome,
            Err(AnalyseError::Provider(ProviderError::Unavailable(_)))
        ) {
            self.recover_runtime().await;
        }
        let result = outcome.map_err(|e| match e {
            AnalyseError::Superseded => CommandError::new("superseded", e),
            AnalyseError::Busy => CommandError::new("busy", e),
            AnalyseError::TooLarge(_) => CommandError::new("tooLarge", e),
            AnalyseError::Provider(p) => provider(p),
            other => CommandError::new("input", other),
        })?;
        self.store().increment("checks", 1).map_err(storage)?;
        Ok(result)
    }

    pub async fn status(&self) -> Status {
        let health = self.engine().provider().health().await;
        let runtime_running = self.runtime.lock().await.is_running();
        let grammar_ready = health.is_ok();
        let detail = match health {
            Ok(()) => "LanguageTool is running on this computer.".to_owned(),
            Err(_) if runtime_running => "LanguageTool is starting…".to_owned(),
            Err(e) => provider(e).message,
        };
        Status {
            paused: self.paused(),
            grammar_ready,
            detail,
            runtime_running,
            version: env!("CARGO_PKG_VERSION"),
            data_directory: self.data_directory.display().to_string(),
        }
    }

    pub async fn save_settings(&self, settings: Settings) -> Result<(), CommandError> {
        let next = engine(&settings.language_tool_url).map_err(provider)?;
        let previous = {
            let store = self.store();
            let previous = store.settings().map_err(storage)?;
            store.save_settings(&settings).map_err(storage)?;
            previous
        };
        *self.engine.write().unwrap_or_else(|e| e.into_inner()) = next;
        let restart = (
            &previous.language_tool_dir,
            &previous.java_path,
            &previous.language_tool_url,
        ) != (
            &settings.language_tool_dir,
            &settings.java_path,
            &settings.language_tool_url,
        );
        if restart {
            self.stop_runtime().await;
            if !settings.language_tool_dir.trim().is_empty() {
                self.start_runtime().await?;
            }
        }
        Ok(())
    }

    fn supervisor(&self) -> MutexGuard<'_, Supervisor> {
        self.supervisor.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub async fn start_runtime(&self) -> Result<(), CommandError> {
        let settings = self.store().settings().map_err(storage)?;
        let directory = settings.language_tool_dir.trim();
        if directory.is_empty() {
            return Err(CommandError::new(
                "runtime",
                "Choose the LanguageTool folder first.",
            ));
        }
        let port = loopback_url(&settings.language_tool_url)
            .map_err(provider)?
            .port_or_known_default()
            .unwrap_or(8081);
        self.supervisor().wanted = true;
        // The lock makes concurrent callers (tabs, browsers) share one process.
        self.runtime
            .lock()
            .await
            .start(&settings.java_path, Path::new(directory), port)
            .map(drop)
            .map_err(|e| CommandError::new("runtime", e))
    }

    /// Restarts a server we were running that has since died, a few times at most.
    async fn recover_runtime(&self) {
        if self.runtime.lock().await.is_running() || !self.supervisor().permit(Instant::now()) {
            return;
        }
        // A failure here shows up in the status text.
        let _ = self.start_runtime().await;
    }

    pub async fn stop_runtime(&self) {
        self.supervisor().wanted = false;
        self.runtime.lock().await.stop().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wa_storage::BlockKind;

    fn service() -> Service {
        let store = Store::in_memory().unwrap();
        // Port 9 (discard) has no listener, which stands in for an offline engine.
        store
            .save_settings(&Settings {
                language_tool_url: "http://127.0.0.1:9".into(),
                ..Settings::default()
            })
            .unwrap();
        Service::new(store, Path::new(".")).unwrap()
    }

    #[tokio::test]
    async fn pause_and_blocklist_stop_analysis_before_the_engine() {
        let service = service();
        service.set_paused(true);
        assert_eq!(
            service.analyse("text".into(), 1).await.unwrap_err().kind,
            "paused"
        );
        service.set_paused(false);
        service
            .store()
            .add_block(BlockKind::App, "writeassist")
            .unwrap();
        assert_eq!(
            service.analyse("text".into(), 2).await.unwrap_err().kind,
            "blocked"
        );
    }

    #[tokio::test]
    async fn offline_engine_is_reported_not_fatal() {
        let service = service();
        assert_eq!(
            service.analyse("text".into(), 1).await.unwrap_err().kind,
            "grammar"
        );
        assert!(!service.status().await.grammar_ready);
        assert!(
            service
                .analyse("   ".into(), 2)
                .await
                .unwrap()
                .suggestions
                .is_empty()
        );
    }

    #[test]
    fn restarts_are_limited_and_only_when_wanted() {
        let now = Instant::now();
        let mut supervisor = Supervisor::default();
        assert!(!supervisor.permit(now));
        supervisor.wanted = true;
        assert!((0..MAX_RESTARTS).all(|_| supervisor.permit(now)));
        assert!(!supervisor.permit(now));
        assert!(supervisor.permit(now + RESTART_WINDOW));
    }

    #[tokio::test]
    async fn remote_servers_cannot_be_saved() {
        let service = service();
        let settings = Settings {
            language_tool_url: "http://example.com:8081".into(),
            ..Settings::default()
        };
        assert!(service.save_settings(settings).await.is_err());
        assert_eq!(
            service.store().settings().unwrap().language_tool_url,
            "http://127.0.0.1:9"
        );
    }
}
