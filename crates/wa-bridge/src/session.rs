//! How the native host finds the running desktop app: a file in the user's profile
//! naming a random pipe and its token. It is replaced on every desktop start.

use crate::auth::{Token, hex, random};
use serde::{Deserialize, Serialize};
use std::io;
use std::path::{Path, PathBuf};

pub const SESSION_FILE: &str = "ipc-session.json";
const APP_IDENTIFIER: &str = "io.github.writeassist.desktop";
const PIPE_PREFIX: &str = "writeassist-";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    pub pipe: String,
    pub token: Token,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    pipe: String,
    token: String,
}

/// The desktop data directory. Debug builds allow an override so tests never touch
/// real settings.
pub fn data_directory_override() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        std::env::var_os("WRITEASSIST_DATA_DIR").map(PathBuf::from)
    } else {
        None
    }
}

pub fn default_data_directory() -> Option<PathBuf> {
    data_directory_override()
        .or_else(|| std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(APP_IDENTIFIER)))
}

impl Session {
    pub fn generate() -> io::Result<Self> {
        Ok(Self {
            pipe: format!("{PIPE_PREFIX}{}", hex(&random()?[..16])),
            token: Token::random()?,
        })
    }

    pub fn write(&self, directory: &Path) -> io::Result<()> {
        let stored = Stored {
            pipe: self.pipe.clone(),
            token: self.token.to_hex(),
        };
        let temporary = directory.join("ipc-session.tmp");
        std::fs::write(&temporary, serde_json::to_vec(&stored)?)?;
        std::fs::rename(temporary, directory.join(SESSION_FILE))
    }

    pub fn read(directory: &Path) -> io::Result<Self> {
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid session file");
        let stored: Stored = serde_json::from_slice(&std::fs::read(directory.join(SESSION_FILE))?)?;
        let name_ok = stored
            .pipe
            .strip_prefix(PIPE_PREFIX)
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit()));
        if !name_ok {
            return Err(invalid());
        }
        Ok(Self {
            pipe: stored.pipe,
            token: Token::from_hex(&stored.token).ok_or_else(invalid)?,
        })
    }

    pub fn remove(directory: &Path) {
        let _ = std::fs::remove_file(directory.join(SESSION_FILE));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_rejects_foreign_pipe_names() {
        let directory = std::env::temp_dir().join(format!("wa-session-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let session = Session::generate().unwrap();
        session.write(&directory).unwrap();
        assert_eq!(Session::read(&directory).unwrap(), session);
        let forged = format!(
            r#"{{"pipe":"..\\other","token":"{}"}}"#,
            session.token.to_hex()
        );
        std::fs::write(directory.join(SESSION_FILE), forged).unwrap();
        assert!(Session::read(&directory).is_err());
        Session::remove(&directory);
        assert!(Session::read(&directory).is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
