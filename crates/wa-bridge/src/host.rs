//! The native messaging host: a strict relay between a browser's stdio and the
//! desktop app. It holds no engine, so any number of browsers share one runtime.

use crate::frame;
use crate::protocol::{
    BRIDGE_VERSION, ErrorCode, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, Reply, Request,
    RequestEnvelope, ResponseEnvelope, parse_request,
};
use async_trait::async_trait;
use std::collections::HashSet;
use std::io;
use tokio::io::{AsyncRead, AsyncWrite, ReadHalf, WriteHalf};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

const REPLAY_ID: &str = "host-hello";
const MAX_PENDING: usize = 64;

#[async_trait]
pub trait Desktop: Send + Sync {
    type Stream: AsyncRead + AsyncWrite + Send + 'static;
    /// Connects and authenticates.
    async fn connect(&self) -> io::Result<Self::Stream>;
    fn launch(&self) -> io::Result<()>;
}

struct Link<S> {
    writer: WriteHalf<S>,
    inbox: mpsc::Receiver<ResponseEnvelope>,
    reading: JoinHandle<()>,
}

impl<S> Drop for Link<S> {
    fn drop(&mut self) {
        self.reading.abort();
    }
}

async fn pump<S>(mut reader: ReadHalf<S>, sender: mpsc::Sender<ResponseEnvelope>)
where
    S: AsyncRead + Send,
{
    while let Ok(reply) = frame::read_json(&mut reader, MAX_RESPONSE_BYTES).await {
        if sender.send(reply).await.is_err() {
            break;
        }
    }
}

async fn open<D: Desktop>(desktop: &D, hello: Option<&Request>) -> io::Result<Link<D::Stream>> {
    let (reader, mut writer) = tokio::io::split(desktop.connect().await?);
    let (sender, inbox) = mpsc::channel(32);
    let reading = tokio::spawn(pump(reader, sender));
    if let Some(body) = hello {
        let replay = RequestEnvelope {
            v: BRIDGE_VERSION,
            id: REPLAY_ID.into(),
            body: body.clone(),
        };
        frame::write_json(&mut writer, &replay, MAX_REQUEST_BYTES).await?;
    }
    Ok(Link {
        writer,
        inbox,
        reading,
    })
}

async fn next<S>(link: &mut Option<Link<S>>) -> Option<ResponseEnvelope> {
    match link {
        Some(link) => link.inbox.recv().await,
        None => std::future::pending().await,
    }
}

/// Runs until the browser closes its end.
pub async fn run<I, O, D>(mut input: I, mut output: O, desktop: D) -> io::Result<()>
where
    I: AsyncRead + Unpin + Send + 'static,
    O: AsyncWrite + Unpin,
    D: Desktop,
{
    // Reading happens in its own task: a frame read is not cancel-safe.
    let (incoming, mut requests) = mpsc::channel::<Vec<u8>>(16);
    let reading = tokio::spawn(async move {
        loop {
            match frame::read(&mut input, MAX_REQUEST_BYTES).await {
                Ok(Some(bytes)) => {
                    if incoming.send(bytes).await.is_err() {
                        return Ok(());
                    }
                }
                Ok(None) => return Ok(()),
                Err(e) => return Err(e),
            }
        }
    });

    let mut link: Option<Link<D::Stream>> = None;
    let mut hello: Option<Request> = None;
    let mut pending: HashSet<String> = HashSet::new();
    loop {
        let replies: Vec<ResponseEnvelope> = tokio::select! {
            request = requests.recv() => {
                let Some(bytes) = request else { break };
                match parse_request(&bytes) {
                    Err(reply) => vec![reply],
                    Ok(envelope) if matches!(envelope.body, Request::LaunchApp {}) => {
                        vec![match desktop.launch() {
                            Ok(()) => ResponseEnvelope::ok(envelope.id, Reply::Done {}),
                            Err(_) => ResponseEnvelope::error(
                                envelope.id,
                                ErrorCode::DesktopUnavailable,
                                "WriteAssist could not be started",
                            ),
                        }]
                    }
                    Ok(envelope) => {
                        let is_hello = matches!(envelope.body, Request::Hello { .. });
                        if link.is_none() {
                            let replay = if is_hello { None } else { hello.as_ref() };
                            link = open(&desktop, replay).await.ok();
                        }
                        if is_hello {
                            hello = Some(envelope.body.clone());
                        }
                        let sent = match &mut link {
                            Some(l) if pending.len() < MAX_PENDING => {
                                pending.insert(envelope.id.clone());
                                frame::write_json(&mut l.writer, &envelope, MAX_REQUEST_BYTES)
                                    .await
                                    .is_ok()
                            }
                            _ => false,
                        };
                        if sent {
                            Vec::new()
                        } else {
                            link = None;
                            pending.insert(envelope.id);
                            fail_all(&mut pending)
                        }
                    }
                }
            }
            reply = next(&mut link) => match reply {
                Some(reply) if reply.id == REPLAY_ID => Vec::new(),
                Some(reply) => {
                    pending.remove(&reply.id);
                    vec![reply]
                }
                None => {
                    link = None;
                    fail_all(&mut pending)
                }
            },
        };
        for reply in replies {
            frame::write_json(&mut output, &reply, MAX_RESPONSE_BYTES).await?;
        }
    }
    reading.await.map_err(io::Error::other)?
}

fn fail_all(pending: &mut HashSet<String>) -> Vec<ResponseEnvelope> {
    pending
        .drain()
        .map(|id| {
            ResponseEnvelope::error(
                id,
                ErrorCode::DesktopUnavailable,
                "WriteAssist is not running",
            )
        })
        .collect()
}

/// True when `origin` (the browser's first argument) is listed in the host manifest.
pub fn origin_allowed(manifest: &str, origin: &str) -> bool {
    let well_formed = origin
        .strip_prefix("chrome-extension://")
        .and_then(|s| s.strip_suffix('/'))
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b)));
    well_formed
        && serde_json::from_str::<serde_json::Value>(manifest)
            .ok()
            .and_then(|m| m.get("allowed_origins")?.as_array().cloned())
            .is_some_and(|list| list.iter().any(|o| o.as_str() == Some(origin)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::Token;
    use crate::protocol::{BridgeError, Browser, Outcome};
    use crate::server::{Handler, serve_connection};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tokio::io::DuplexStream;

    struct Fake;

    #[async_trait]
    impl Handler for Fake {
        fn app_version(&self) -> &'static str {
            "test"
        }
        async fn handle(&self, _: Browser, _: Request) -> Result<Reply, BridgeError> {
            Ok(Reply::Done {})
        }
    }

    #[derive(Clone)]
    struct Switch(Arc<AtomicBool>);

    #[async_trait]
    impl Desktop for Switch {
        type Stream = DuplexStream;
        async fn connect(&self) -> io::Result<DuplexStream> {
            if !self.0.load(Ordering::SeqCst) {
                return Err(io::ErrorKind::NotFound.into());
            }
            let token = Token::random()?;
            let (mut client, server) = tokio::io::duplex(64 * 1024);
            let theirs = token.clone();
            tokio::spawn(async move { serve_connection(server, &theirs, Arc::new(Fake)).await });
            crate::auth::client(&mut client, &token).await?;
            Ok(client)
        }
        fn launch(&self) -> io::Result<()> {
            self.0.store(true, Ordering::SeqCst);
            Ok(())
        }
    }

    async fn call(pipe: &mut DuplexStream, id: &str, body: Request) -> Option<ErrorCode> {
        let envelope = RequestEnvelope {
            v: BRIDGE_VERSION,
            id: id.into(),
            body,
        };
        frame::write_json(pipe, &envelope, MAX_REQUEST_BYTES)
            .await
            .unwrap();
        let reply: ResponseEnvelope = frame::read_json(pipe, MAX_RESPONSE_BYTES).await.unwrap();
        assert_eq!(reply.id, id);
        match reply.outcome {
            Outcome::Error(e) => Some(e.code),
            Outcome::Ok(_) => None,
        }
    }

    #[tokio::test]
    async fn reports_offline_desktop_then_recovers_and_replays_hello() {
        let running = Switch(Arc::new(AtomicBool::new(false)));
        let (mut browser, ours) = tokio::io::duplex(64 * 1024);
        let (input, output) = tokio::io::split(ours);
        let host = tokio::spawn(run(input, output, running.clone()));
        let hello = Request::Hello {
            versions: vec![1],
            browser: Browser::Edge,
            extension_version: "0".into(),
        };
        assert_eq!(
            call(&mut browser, "1", hello).await,
            Some(ErrorCode::DesktopUnavailable)
        );
        assert_eq!(call(&mut browser, "2", Request::LaunchApp {}).await, None);
        // The earlier hello is replayed, so this is accepted without a new one.
        assert_eq!(call(&mut browser, "3", Request::Status {}).await, None);
        drop(browser);
        host.await.unwrap().unwrap();
    }

    #[test]
    fn only_listed_well_formed_origins_are_allowed() {
        let id = "a".repeat(32);
        let origin = format!("chrome-extension://{id}/");
        let manifest = format!(r#"{{"allowed_origins":["{origin}","https://evil.test/"]}}"#);
        assert!(origin_allowed(&manifest, &origin));
        assert!(!origin_allowed(&manifest, "https://evil.test/"));
        assert!(!origin_allowed(
            &manifest,
            &format!("chrome-extension://{}/", "b".repeat(32))
        ));
        assert!(!origin_allowed("not json", &origin));
    }
}
