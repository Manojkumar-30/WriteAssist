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
use wa_storage::{BlockKind, Settings, Store};

const LANGUAGES: &[&str] = &["auto", "en-US", "en-GB", "de-DE", "fr", "es"];
const MAX_SUGGESTIONS: usize = 200;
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

    /// Analyses the built-in editor.
    pub async fn analyse(
        &self,
        text: String,
        revision: u64,
    ) -> Result<AnalysisResult, CommandError> {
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
        let language = self.store().settings().map_err(storage)?.language;
        let snapshot = TextSnapshot {
            protocol_version: PROTOCOL_VERSION,
            field: identity,
            revision,
            text,
            selection: None,
            language,
        };
        self.check(snapshot, &descriptor).await
    }

    /// The single path to the engine. The pause switch, blocklists and field rules
    /// are enforced here, so no caller (editor or browser) can go around them.
    pub async fn check(
        &self,
        snapshot: TextSnapshot,
        descriptor: &FieldDescriptor,
    ) -> Result<AnalysisResult, CommandError> {
        if self.paused() {
            return Err(CommandError::new("paused", "Checking is paused."));
        }
        let (dictionary, ignored) = {
            let store = self.store();
            let policy = store.policy().map_err(storage)?;
            if let Decision::Deny(reason) = evaluate(&snapshot.field, descriptor, &policy) {
                return Err(CommandError::new("blocked", format!("Blocked: {reason:?}")));
            }
            (
                store.dictionary_set().map_err(storage)?,
                store.ignored_rules().map_err(storage)?,
            )
        };
        let outcome = self.engine().analyse(&snapshot, &dictionary).await;
        if matches!(
            outcome,
            Err(AnalyseError::Provider(ProviderError::Unavailable(_)))
        ) {
            self.recover_runtime().await;
        }
        let mut result = outcome.map_err(|e| match e {
            AnalyseError::Superseded => CommandError::new("superseded", e),
            AnalyseError::Busy => CommandError::new("busy", e),
            AnalyseError::TooLarge(_) => CommandError::new("tooLarge", e),
            AnalyseError::Provider(p) => provider(p),
            other => CommandError::new("input", other),
        })?;
        result.suggestions.retain(|s| {
            s.engine
                .rule_id
                .as_ref()
                .is_none_or(|rule| !ignored.contains(rule))
        });
        result.suggestions.truncate(MAX_SUGGESTIONS);
        self.store().increment("checks", 1).map_err(storage)?;
        Ok(result)
    }

    pub fn set_site_blocked(&self, domain: &str, blocked: bool) -> Result<(), CommandError> {
        let domain = domain.trim().to_ascii_lowercase();
        let hostname = !domain.is_empty()
            && domain
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-.[]:".contains(&b));
        if !hostname {
            return Err(CommandError::new("input", "That is not a website name."));
        }
        let store = self.store();
        if blocked {
            store.add_block(BlockKind::Domain, &domain)
        } else {
            store.remove_block(BlockKind::Domain, &domain)
        }
        .map_err(storage)
    }

    /// The only settings a browser may change.
    pub fn set_preferences(
        &self,
        language: Option<String>,
        debounce_ms: Option<u32>,
    ) -> Result<(), CommandError> {
        let store = self.store();
        let mut settings = store.settings().map_err(storage)?;
        if let Some(language) = language {
            if !LANGUAGES.contains(&language.as_str()) {
                return Err(CommandError::new("input", "Unsupported language."));
            }
            settings.language = language;
        }
        if let Some(debounce) = debounce_ms {
            settings.debounce_ms = debounce;
        }
        store.save_settings(&settings).map_err(storage)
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
    async fn browser_requests_obey_field_rules_and_site_blocks() {
        let service = service();
        let snapshot = |domain: &str| TextSnapshot {
            protocol_version: PROTOCOL_VERSION,
            field: FieldIdentity {
                source: FieldSource::Browser,
                app_id: "chrome".into(),
                domain: Some(domain.into()),
                field_id: "d:1".into(),
            },
            revision: 1,
            text: "text".into(),
            selection: None,
            language: "en-US".into(),
        };
        let textarea = FieldDescriptor {
            kind: "textarea".into(),
            is_password: Some(false),
            ..Default::default()
        };
        let password = FieldDescriptor {
            kind: "input".into(),
            input_type: Some("password".into()),
            is_password: Some(true),
            ..Default::default()
        };
        let kind = |r: Result<AnalysisResult, CommandError>| r.unwrap_err().kind;
        assert_eq!(
            kind(service.check(snapshot("a.test"), &password).await),
            "blocked"
        );
        service.set_site_blocked("A.test", true).unwrap();
        assert_eq!(
            kind(service.check(snapshot("sub.a.test"), &textarea).await),
            "blocked"
        );
        service.set_site_blocked("a.test", false).unwrap();
        assert_eq!(
            kind(service.check(snapshot("a.test"), &textarea).await),
            "grammar"
        );
        assert!(service.set_site_blocked("not a host", true).is_err());
        assert!(service.set_preferences(Some("xx".into()), None).is_err());
        assert!(service.set_preferences(None, Some(10)).is_err());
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
