//! Starts and stops a user-installed LanguageTool server. Nothing is downloaded here.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::{Child, Command};

const SERVER_JAR: &str = "languagetool-server.jar";

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("{SERVER_JAR} was not found in {0}")]
    MissingJar(PathBuf),
    #[error("could not start Java ({0}). Install Java 17 or newer.")]
    Spawn(std::io::Error),
}

#[derive(Default)]
pub struct Runtime {
    child: Option<Child>,
}

impl Runtime {
    /// Without `--public`, LanguageTool listens on loopback only.
    pub fn start(&mut self, java: &str, directory: &Path, port: u16) -> Result<(), RuntimeError> {
        if self.is_running() {
            return Ok(());
        }
        if !directory.join(SERVER_JAR).is_file() {
            return Err(RuntimeError::MissingJar(directory.to_owned()));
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
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        self.child = Some(command.spawn().map_err(RuntimeError::Spawn)?);
        Ok(())
    }

    pub fn is_running(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }

    pub async fn stop(&mut self) {
        if let Some(child) = self.child.take() {
            kill_tree(child).await;
        }
    }
}

/// `java` is often a launcher that starts the real JVM as its own child (Oracle's
/// `javapath` shim does), so on Windows the whole process tree has to be ended.
async fn kill_tree(mut child: Child) {
    #[cfg(windows)]
    if let (Some(id), Some(root)) = (child.id(), std::env::var_os("SystemRoot")) {
        // Absolute path: never resolve a system tool through PATH.
        let _ = Command::new(Path::new(&root).join(r"System32\taskkill.exe"))
            .args(["/T", "/F", "/PID", &id.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .await;
    }
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_also_ends_grandchildren() {
        use tokio::io::AsyncReadExt;
        let mut child = Command::new("cmd")
            .args(["/C", "ping -n 60 127.0.0.1"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut output = child.stdout.take().unwrap();
        // Wait until the grandchild is producing output.
        output.read_exact(&mut [0u8; 1]).await.unwrap();
        kill_tree(child).await;
        // The pipe only closes once every process holding it has exited.
        let mut rest = Vec::new();
        let drained = output.read_to_end(&mut rest);
        tokio::time::timeout(std::time::Duration::from_secs(10), drained)
            .await
            .expect("a grandchild process survived")
            .unwrap();
    }

    #[test]
    fn missing_installation_is_reported() {
        let mut runtime = Runtime::default();
        let result = runtime.start("java", Path::new("does-not-exist"), 8081);
        assert!(matches!(result, Err(RuntimeError::MissingJar(_))));
        assert!(!runtime.is_running());
    }
}
