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
        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_installation_is_reported() {
        let mut runtime = Runtime::default();
        let result = runtime.start("java", Path::new("does-not-exist"), 8081);
        assert!(matches!(result, Err(RuntimeError::MissingJar(_))));
        assert!(!runtime.is_running());
    }
}
