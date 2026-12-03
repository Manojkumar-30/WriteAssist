//! Serves the browser protocol over the current user's named pipe.

use crate::service::{CommandError, Service};
use crate::tray;
use async_trait::async_trait;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use wa_bridge::protocol::{BridgeError, Browser, Page, Reply, Request};
use wa_bridge::server::{Handler, listen, serve};
use wa_bridge::session::Session;

struct Bridge(AppHandle);

#[async_trait]
impl Handler for Bridge {
    fn app_version(&self) -> &'static str {
        env!("CARGO_PKG_VERSION")
    }

    async fn handle(&self, browser: Browser, request: Request) -> Result<Reply, BridgeError> {
        let app = &self.0;
        match request {
            Request::ShowApp { page } => {
                tray::show(app);
                let name = match page {
                    Page::Overview => "Overview",
                    Page::Settings => "Settings",
                    Page::Help => "Help",
                };
                let _ = app.emit("navigate", name);
                Ok(Reply::Done {})
            }
            Request::SetPaused { paused } => {
                app.state::<Service>().set_paused(paused);
                tray::update(app, paused, None);
                let _ = app.emit("paused-changed", paused);
                Ok(Reply::Done {})
            }
            other => app.state::<Service>().browser_request(browser, other).await,
        }
    }
}

/// Opens the pipe and publishes its session file. Without it the desktop app still
/// works; the browser extension reports it as unreachable.
pub fn start(app: AppHandle, directory: PathBuf) {
    tauri::async_runtime::spawn(async move {
        let opened = Session::generate().and_then(|session| {
            let listener = listen(&session)?;
            session.write(&directory)?;
            Ok((listener, session))
        });
        if let Ok((listener, session)) = opened {
            serve(listener, session.token, Arc::new(Bridge(app))).await;
        }
    });
}

fn bridge_error(error: CommandError) -> BridgeError {
    use wa_bridge::protocol::ErrorCode;
    let code = match error.kind {
        "paused" => ErrorCode::Paused,
        "blocked" => ErrorCode::Blocked,
        "superseded" => ErrorCode::Superseded,
        "busy" => ErrorCode::Busy,
        "tooLarge" => ErrorCode::TooLarge,
        "grammar" => ErrorCode::Grammar,
        "input" => ErrorCode::InvalidRequest,
        _ => ErrorCode::Internal,
    };
    BridgeError::new(code, error.message)
}

impl Service {
    /// Browser requests that need no window or tray.
    pub async fn browser_request(
        &self,
        browser: Browser,
        request: Request,
    ) -> Result<Reply, BridgeError> {
        use wa_bridge::protocol::{ErrorCode, Preferences, StatusReply};
        use wa_contracts::FieldSource;
        let done = |r: Result<(), CommandError>| r.map(|()| Reply::Done {}).map_err(bridge_error);
        match request {
            Request::Status {} => {
                let status = self.status().await;
                let (settings, policy) = {
                    let store = self.store();
                    (store.settings(), store.policy())
                };
                let failed = |e: wa_storage::StorageError| {
                    BridgeError::new(ErrorCode::Internal, e.to_string())
                };
                let settings = settings.map_err(failed)?;
                Ok(Reply::Status(StatusReply {
                    app_version: status.version.to_owned(),
                    grammar_ready: status.grammar_ready,
                    paused: status.paused,
                    detail: status.detail,
                    preferences: Preferences {
                        language: settings.language,
                        debounce_ms: settings.debounce_ms,
                    },
                    blocked_domains: policy.map_err(failed)?.blocked_domains,
                }))
            }
            Request::Analyse {
                field,
                mut snapshot,
            } => {
                let identity = &mut snapshot.field;
                if identity.source != FieldSource::Browser
                    || identity.domain.as_deref().is_none_or(str::is_empty)
                {
                    return Err(BridgeError::new(
                        ErrorCode::InvalidRequest,
                        "a browser field with a domain is required",
                    ));
                }
                identity.app_id = browser.app_id().to_owned();
                self.check(snapshot, &field)
                    .await
                    .map(Reply::Analysis)
                    .map_err(bridge_error)
            }
            Request::SetSiteBlocked { domain, blocked } => {
                done(self.set_site_blocked(&domain, blocked))
            }
            Request::AddWord { word } => done(
                self.store()
                    .add_word(&word)
                    .map_err(crate::service::storage),
            ),
            Request::IgnoreRule { rule_id } => done(
                self.store()
                    .ignore_rule(&rule_id)
                    .map_err(crate::service::storage),
            ),
            Request::SetPreferences {
                language,
                debounce_ms,
            } => done(self.set_preferences(language, debounce_ms)),
            Request::Hello { .. }
            | Request::Cancel { .. }
            | Request::LaunchApp {}
            | Request::SetPaused { .. }
            | Request::ShowApp { .. } => Err(BridgeError::new(
                ErrorCode::InvalidRequest,
                "not handled here",
            )),
        }
    }
}
