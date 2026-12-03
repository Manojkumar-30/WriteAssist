//! Starts and stops a user-installed LanguageTool server. Nothing is downloaded here.
//!
//! Ownership rule: only a process this runtime spawned is ever terminated. A server
//! already listening on the port is used as it is and left alone.

use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};

const SERVER_JAR: &str = "languagetool-server.jar";

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("{SERVER_JAR} was not found in {0}")]
    MissingJar(PathBuf),
    #[error("could not start Java ({0}). Install Java 17 or newer.")]
    Spawn(std::io::Error),
    #[error("could not take ownership of the Java process ({0})")]
    Supervision(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Started {
    /// This runtime owns a server process.
    Owned,
    /// Something else already listens on the port; nothing was spawned.
    External,
}

/// A spawned process together with whatever guarantees its descendants die with us.
struct Owned {
    child: Child,
    /// Windows closes this handle even if WriteAssist crashes, which ends every
    /// process in the job, including a JVM started by a `java` launcher shim.
    #[cfg(windows)]
    _job: win32job::Job,
}

impl Owned {
    fn spawn(mut command: Command) -> Result<Self, RuntimeError> {
        command.kill_on_drop(true);
        #[cfg(windows)]
        {
            let supervision = |e: win32job::JobError| RuntimeError::Supervision(e.to_string());
            let mut limits = win32job::ExtendedLimitInfo::new();
            limits.limit_kill_on_job_close();
            let job = win32job::Job::create_with_limit_info(&limits).map_err(supervision)?;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let child = command.spawn().map_err(RuntimeError::Spawn)?;
            // Assigned immediately, before a launcher has had time to start its JVM.
            // On failure `child` is dropped, which kills it.
            let handle = child
                .raw_handle()
                .ok_or_else(|| RuntimeError::Supervision("the process already exited".into()))?;
            job.assign_process(handle as isize).map_err(supervision)?;
            Ok(Self { child, _job: job })
        }
        #[cfg(not(windows))]
        {
            let child = command.spawn().map_err(RuntimeError::Spawn)?;
            Ok(Self { child })
        }
    }

    async fn stop(self) {
        let Self {
            mut child,
            #[cfg(windows)]
            _job,
        } = self;
        #[cfg(windows)]
        drop(_job);
        let _ = child.kill().await;
    }
}

fn port_in_use(port: u16) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok()
}

#[derive(Default)]
pub struct Runtime {
    owned: Option<Owned>,
}

impl Runtime {
    /// Without `--public`, LanguageTool listens on loopback only.
    /// Must be called from within a Tokio runtime.
    pub fn start(
        &mut self,
        java: &str,
        directory: &Path,
        port: u16,
    ) -> Result<Started, RuntimeError> {
        if self.is_running() {
            return Ok(Started::Owned);
        }
        self.owned = None;
        if !directory.join(SERVER_JAR).is_file() {
            return Err(RuntimeError::MissingJar(directory.to_owned()));
        }
        if port_in_use(port) {
            return Ok(Started::External);
        }
        let mut command = Command::new(java);
        command
            .current_dir(directory)
            .args(["-Xms128m", "-Xmx768m", "-cp", SERVER_JAR])
            .arg("org.languagetool.server.HTTPServer")
            .args(["--port", &port.to_string()])
            .stdin(Stdio::null())
            // Output is discarded so user text can never reach a log through it.
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        self.owned = Some(Owned::spawn(command)?);
        Ok(Started::Owned)
    }

    pub fn is_running(&mut self) -> bool {
        self.owned
            .as_mut()
            .is_some_and(|o| matches!(o.child.try_wait(), Ok(None)))
    }

    pub async fn stop(&mut self) {
        if let Some(owned) = self.owned.take() {
            owned.stop().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    async fn grandchild() -> (Owned, tokio::process::ChildStdout) {
        use tokio::io::AsyncReadExt;
        let mut command = Command::new("cmd");
        command
            .args(["/C", "ping -n 60 127.0.0.1"])
            .stdout(Stdio::piped());
        let mut owned = Owned::spawn(command).unwrap();
        let mut output = owned.child.stdout.take().unwrap();
        // Wait until the grandchild is producing output.
        output.read_exact(&mut [0u8; 1]).await.unwrap();
        (owned, output)
    }

    /// The pipe only closes once every process holding it has exited.
    #[cfg(windows)]
    async fn assert_closes(mut output: tokio::process::ChildStdout) {
        use tokio::io::AsyncReadExt;
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(10), output.read_to_end(&mut rest))
            .await
            .expect("a grandchild process survived")
            .unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_also_ends_grandchildren() {
        let (owned, output) = grandchild().await;
        owned.stop().await;
        assert_closes(output).await;
    }

    /// Simulates a crash: no stop call, only the handles being closed.
    #[cfg(windows)]
    #[tokio::test]
    async fn losing_the_job_handle_ends_grandchildren() {
        let (owned, output) = grandchild().await;
        let Owned { child, _job } = owned;
        std::mem::forget(child);
        drop(_job);
        assert_closes(output).await;
    }

    #[tokio::test]
    async fn an_external_server_is_used_and_never_replaced() {
        let directory = std::env::temp_dir().join(format!("wa-runtime-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join(SERVER_JAR), b"").unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut runtime = Runtime::default();
        let started = runtime.start("no-such-java", &directory, port).unwrap();
        assert_eq!(started, Started::External);
        assert!(!runtime.is_running());
        runtime.stop().await;
        assert!(port_in_use(port), "the external server must survive stop");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn missing_installation_is_reported() {
        let mut runtime = Runtime::default();
        let result = runtime.start("java", Path::new("does-not-exist"), 8081);
        assert!(matches!(result, Err(RuntimeError::MissingJar(_))));
        assert!(!runtime.is_running());
    }
}
