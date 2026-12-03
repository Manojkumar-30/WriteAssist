//! Desktop side of the pipe: authenticates, validates, bounds and cancels requests.

use crate::auth::{self, Token};
use crate::frame;
use crate::protocol::{
    BRIDGE_VERSION, BridgeError, Browser, ErrorCode, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, Reply,
    Request, ResponseEnvelope, parse_request,
};
use async_trait::async_trait;
use std::collections::HashMap;
use std::io;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Semaphore, mpsc};
use tokio::task::{AbortHandle, JoinSet};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_IN_FLIGHT: usize = 8;
pub const MAX_CONNECTIONS: usize = 16;

#[async_trait]
pub trait Handler: Send + Sync + 'static {
    fn app_version(&self) -> &'static str;
    async fn handle(&self, browser: Browser, request: Request) -> Result<Reply, BridgeError>;
}

/// Serves one authenticated connection until the peer closes or misbehaves.
pub async fn serve_connection<S, H>(mut stream: S, token: &Token, handler: Arc<H>) -> io::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    H: Handler,
{
    tokio::time::timeout(HANDSHAKE_TIMEOUT, auth::server(&mut stream, token))
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    let (mut reader, mut writer) = tokio::io::split(stream);
    let (replies, mut outbox) = mpsc::channel::<ResponseEnvelope>(32);
    let writing = tokio::spawn(async move {
        while let Some(reply) = outbox.recv().await {
            if frame::write_json(&mut writer, &reply, MAX_RESPONSE_BYTES)
                .await
                .is_err()
            {
                break;
            }
        }
    });

    let mut browser = None;
    // Dropping the set (peer gone) aborts every outstanding request.
    let mut tasks = JoinSet::new();
    let mut running: HashMap<String, AbortHandle> = HashMap::new();
    let result = loop {
        let bytes = match frame::read(&mut reader, MAX_REQUEST_BYTES).await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break Ok(()),
            Err(e) => break Err(e),
        };
        while tasks.try_join_next().is_some() {}
        running.retain(|_, task| !task.is_finished());
        let envelope = match parse_request(&bytes) {
            Ok(envelope) => envelope,
            Err(reply) => {
                let _ = replies.send(reply).await;
                continue;
            }
        };
        let id = envelope.id;
        let immediate = match envelope.body {
            Request::Hello {
                versions,
                browser: from,
                ..
            } => Some(if versions.contains(&BRIDGE_VERSION) {
                browser = Some(from);
                ResponseEnvelope::ok(
                    &id,
                    Reply::Welcome {
                        protocol: BRIDGE_VERSION,
                        app_version: handler.app_version().to_owned(),
                    },
                )
            } else {
                ResponseEnvelope::error(&id, ErrorCode::UnsupportedVersion, "no common version")
            }),
            _ if browser.is_none() => Some(ResponseEnvelope::error(
                &id,
                ErrorCode::InvalidRequest,
                "hello must come first",
            )),
            Request::Cancel { target } => {
                if let Some(task) = running.remove(&target) {
                    task.abort();
                    let cancelled =
                        ResponseEnvelope::error(&target, ErrorCode::Cancelled, "cancelled");
                    let _ = replies.send(cancelled).await;
                }
                Some(ResponseEnvelope::ok(&id, Reply::Done {}))
            }
            Request::LaunchApp {} => Some(ResponseEnvelope::ok(&id, Reply::Done {})),
            _ if running.len() >= MAX_IN_FLIGHT || running.contains_key(&id) => Some(
                ResponseEnvelope::error(&id, ErrorCode::Busy, "too many requests in flight"),
            ),
            request => {
                let (handler, replies, from) =
                    (handler.clone(), replies.clone(), browser.expect("checked"));
                let key = id.clone();
                let task = tasks.spawn(async move {
                    let reply = match handler.handle(from, request).await {
                        Ok(reply) => ResponseEnvelope::ok(key, reply),
                        Err(e) => ResponseEnvelope::error(key, e.code, e.message),
                    };
                    let _ = replies.send(reply).await;
                });
                running.insert(id.clone(), task);
                None
            }
        };
        if let Some(reply) = immediate {
            let _ = replies.send(reply).await;
        }
    };
    drop(tasks);
    drop(replies);
    let _ = writing.await;
    result
}

#[cfg(windows)]
mod pipe {
    use super::*;
    use crate::session::Session;
    use interprocess::local_socket::tokio::{Listener, Stream, prelude::*};
    use interprocess::local_socket::{GenericNamespaced, ListenerOptions, ToNsName};
    use interprocess::os::windows::local_socket::ListenerOptionsExt;
    use interprocess::os::windows::security_descriptor::SecurityDescriptor;

    /// Network logons are denied; only the owning user is allowed. Everyone else,
    /// including the default read access Windows would grant, gets nothing.
    const PIPE_SECURITY: &str = "D:P(D;;GA;;;NU)(A;;GA;;;OW)";

    pub fn listen(session: &Session) -> io::Result<Listener> {
        let sddl = widestring::U16CString::from_str(PIPE_SECURITY)
            .map_err(|e| io::Error::other(e.to_string()))?;
        ListenerOptions::new()
            .name(session.pipe.as_str().to_ns_name::<GenericNamespaced>()?)
            .security_descriptor(SecurityDescriptor::deserialize(&sddl)?)
            .create_tokio()
    }

    pub async fn connect(session: &Session) -> io::Result<Stream> {
        let name = session.pipe.as_str().to_ns_name::<GenericNamespaced>()?;
        let mut stream = Stream::connect(name).await?;
        tokio::time::timeout(HANDSHAKE_TIMEOUT, auth::client(&mut stream, &session.token))
            .await
            .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
        Ok(stream)
    }

    /// Accepts connections forever, with a bound on how many are served at once.
    pub async fn serve<H: Handler>(listener: Listener, token: Token, handler: Arc<H>) {
        let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        loop {
            let Ok(slot) = slots.clone().acquire_owned().await else {
                return;
            };
            let Ok(stream) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            };
            let (token, handler) = (token.clone(), handler.clone());
            tokio::spawn(async move {
                // Errors carry no user text and a failed peer is simply dropped.
                let _ = serve_connection(stream, &token, handler).await;
                drop(slot);
            });
        }
    }
}

#[cfg(windows)]
pub use interprocess::local_socket::tokio::Stream as PipeStream;
#[cfg(windows)]
pub use pipe::{connect, listen, serve};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Outcome, RequestEnvelope};
    use tokio::io::DuplexStream;

    struct Fake;

    #[async_trait]
    impl Handler for Fake {
        fn app_version(&self) -> &'static str {
            "test"
        }
        async fn handle(&self, _: Browser, request: Request) -> Result<Reply, BridgeError> {
            if matches!(request, Request::AddWord { .. }) {
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
            Ok(Reply::Done {})
        }
    }

    async fn connected() -> DuplexStream {
        let token = Token::random().unwrap();
        let (mut client, server) = tokio::io::duplex(64 * 1024);
        let theirs = token.clone();
        tokio::spawn(async move { serve_connection(server, &theirs, Arc::new(Fake)).await });
        auth::client(&mut client, &token).await.unwrap();
        client
    }

    async fn send(stream: &mut DuplexStream, id: &str, body: Request) {
        let envelope = RequestEnvelope {
            v: BRIDGE_VERSION,
            id: id.into(),
            body,
        };
        frame::write_json(stream, &envelope, MAX_REQUEST_BYTES)
            .await
            .unwrap();
    }

    async fn receive(stream: &mut DuplexStream) -> ResponseEnvelope {
        frame::read_json(stream, MAX_RESPONSE_BYTES).await.unwrap()
    }

    fn code(reply: &ResponseEnvelope) -> Option<ErrorCode> {
        match &reply.outcome {
            Outcome::Error(e) => Some(e.code),
            Outcome::Ok(_) => None,
        }
    }

    fn hello() -> Request {
        Request::Hello {
            versions: vec![BRIDGE_VERSION],
            browser: Browser::Chrome,
            extension_version: "0".into(),
        }
    }

    fn slow() -> Request {
        Request::AddWord { word: "w".into() }
    }

    #[tokio::test]
    async fn requires_hello_then_cancels_and_bounds_requests() {
        let mut s = connected().await;
        send(&mut s, "a", Request::Status {}).await;
        assert_eq!(
            code(&receive(&mut s).await),
            Some(ErrorCode::InvalidRequest)
        );
        send(&mut s, "h", hello()).await;
        assert_eq!(code(&receive(&mut s).await), None);

        send(&mut s, "slow", slow()).await;
        send(
            &mut s,
            "c",
            Request::Cancel {
                target: "slow".into(),
            },
        )
        .await;
        let first = receive(&mut s).await;
        assert_eq!(
            (first.id.as_str(), code(&first)),
            ("slow", Some(ErrorCode::Cancelled))
        );
        assert_eq!(receive(&mut s).await.id, "c");

        for i in 0..MAX_IN_FLIGHT {
            send(&mut s, &format!("s{i}"), slow()).await;
        }
        send(&mut s, "over", slow()).await;
        assert_eq!(code(&receive(&mut s).await), Some(ErrorCode::Busy));
    }

    #[tokio::test]
    async fn wrong_token_gets_no_service() {
        let (mut client, server) = tokio::io::duplex(4096);
        let task = tokio::spawn(async move {
            serve_connection(server, &Token::random().unwrap(), Arc::new(Fake)).await
        });
        assert!(
            auth::client(&mut client, &Token::random().unwrap())
                .await
                .is_err()
        );
        drop(client);
        assert!(task.await.unwrap().is_err());
    }

    /// Exercises the real pipe with its security descriptor.
    #[cfg(windows)]
    #[tokio::test]
    async fn named_pipe_round_trip() {
        let session = crate::session::Session::generate().unwrap();
        let listener = listen(&session).unwrap();
        tokio::spawn(serve(listener, session.token.clone(), Arc::new(Fake)));
        let mut stream = connect(&session).await.unwrap();
        let envelope = RequestEnvelope {
            v: BRIDGE_VERSION,
            id: "h".into(),
            body: hello(),
        };
        frame::write_json(&mut stream, &envelope, MAX_REQUEST_BYTES)
            .await
            .unwrap();
        let reply: ResponseEnvelope = frame::read_json(&mut stream, MAX_RESPONSE_BYTES)
            .await
            .unwrap();
        assert_eq!(code(&reply), None);
        let mut wrong = session.clone();
        wrong.token = Token::random().unwrap();
        assert!(connect(&wrong).await.is_err());
    }
}
