//! Local persistence. The schema has no column that can hold user documents:
//! only settings, dictionary words, blocklist entries and integer counters.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use wa_privacy::Policy;

const SCHEMA_VERSION: i64 = 2;
const MAX_RULE_CHARS: usize = 128;
const MAX_WORD_CHARS: usize = 64;

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("stored settings are invalid: {0}")]
    Settings(#[from] serde_json::Error),
    #[error("{0}")]
    Invalid(&'static str),
    #[error("the database was created by a newer version of WriteAssist")]
    NewerSchema,
}

type Result<T> = std::result::Result<T, StorageError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub language: String,
    pub language_tool_url: String,
    pub language_tool_dir: String,
    pub java_path: String,
    pub debounce_ms: u32,
    pub theme: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            language: "en-US".into(),
            language_tool_url: "http://127.0.0.1:8081".into(),
            language_tool_dir: String::new(),
            java_path: "java".into(),
            debounce_ms: 500,
            theme: "system".into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    App,
    Domain,
}

impl BlockKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Domain => "domain",
        }
    }
}

pub struct Store {
    db: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(db: Connection) -> Result<Self> {
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(StorageError::NewerSchema);
        }
        db.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS dictionary (word TEXT PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS blocklist (kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, value));
             CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS ignored_rules (rule TEXT PRIMARY KEY);
             PRAGMA user_version = 2;
             COMMIT;",
        )?;
        Ok(Self { db })
    }

    pub fn settings(&self) -> Result<Settings> {
        let json: Option<String> = self
            .db
            .query_row("SELECT json FROM settings WHERE id = 1", [], |r| r.get(0))
            .optional()?;
        Ok(match json {
            Some(json) => serde_json::from_str(&json)?,
            None => Settings::default(),
        })
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        if !(200..=3000).contains(&settings.debounce_ms) {
            return Err(StorageError::Invalid(
                "the typing delay must be between 200 and 3000 ms",
            ));
        }
        if !matches!(settings.theme.as_str(), "system" | "light" | "dark") {
            return Err(StorageError::Invalid("unknown theme"));
        }
        self.db.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET json = ?1",
            [serde_json::to_string(settings)?],
        )?;
        Ok(())
    }

    fn strings(&self, sql: &str, parameter: impl rusqlite::Params) -> Result<Vec<String>> {
        let mut statement = self.db.prepare(sql)?;
        let rows = statement.query_map(parameter, |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn entry(value: &str) -> Result<String> {
        let value = value.trim();
        if value.is_empty()
            || value.chars().count() > MAX_WORD_CHARS
            || value.chars().any(char::is_whitespace)
        {
            return Err(StorageError::Invalid(
                "enter a single word or name of up to 64 characters",
            ));
        }
        Ok(value.to_lowercase())
    }

    pub fn dictionary(&self) -> Result<Vec<String>> {
        self.strings("SELECT word FROM dictionary ORDER BY word", [])
    }

    pub fn dictionary_set(&self) -> Result<HashSet<String>> {
        Ok(self.dictionary()?.into_iter().collect())
    }

    pub fn add_word(&self, word: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR IGNORE INTO dictionary VALUES (?1)",
            [Self::entry(word)?],
        )?;
        Ok(())
    }

    pub fn remove_word(&self, word: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM dictionary WHERE word = ?1", [word])?;
        Ok(())
    }

    pub fn add_block(&self, kind: BlockKind, value: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR IGNORE INTO blocklist VALUES (?1, ?2)",
            params![kind.as_str(), Self::entry(value)?],
        )?;
        Ok(())
    }

    pub fn remove_block(&self, kind: BlockKind, value: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM blocklist WHERE kind = ?1 AND value = ?2",
            params![kind.as_str(), value],
        )?;
        Ok(())
    }

    pub fn ignored_rules(&self) -> Result<Vec<String>> {
        self.strings("SELECT rule FROM ignored_rules ORDER BY rule", [])
    }

    /// Rule identifiers are short ASCII codes, so this column cannot hold writing.
    pub fn ignore_rule(&self, rule: &str) -> Result<()> {
        let valid = !rule.is_empty()
            && rule.len() <= MAX_RULE_CHARS
            && rule
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.[]".contains(&b));
        if !valid {
            return Err(StorageError::Invalid("invalid rule identifier"));
        }
        self.db
            .execute("INSERT OR IGNORE INTO ignored_rules VALUES (?1)", [rule])?;
        Ok(())
    }

    pub fn restore_rule(&self, rule: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM ignored_rules WHERE rule = ?1", [rule])?;
        Ok(())
    }

    pub fn policy(&self) -> Result<Policy> {
        let sql = "SELECT value FROM blocklist WHERE kind = ?1 ORDER BY value";
        Ok(Policy {
            blocked_apps: self.strings(sql, [BlockKind::App.as_str()])?,
            blocked_domains: self.strings(sql, [BlockKind::Domain.as_str()])?,
            allow_private_context: false,
        })
    }

    pub fn increment(&self, name: &str, by: u64) -> Result<()> {
        self.db.execute(
            "INSERT INTO counters VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET value = value + ?2",
            params![name, i64::try_from(by).unwrap_or(i64::MAX)],
        )?;
        Ok(())
    }

    pub fn counters(&self) -> Result<BTreeMap<String, i64>> {
        let mut statement = self.db.prepare("SELECT name, value FROM counters")?;
        let rows = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_then_persist_and_validate() {
        let store = Store::in_memory().unwrap();
        assert_eq!(store.settings().unwrap(), Settings::default());
        let mut changed = Settings {
            debounce_ms: 450,
            ..Settings::default()
        };
        store.save_settings(&changed).unwrap();
        assert_eq!(store.settings().unwrap(), changed);
        changed.debounce_ms = 5;
        assert!(store.save_settings(&changed).is_err());
    }

    #[test]
    fn ignored_rules_accept_identifiers_only() {
        let store = Store::in_memory().unwrap();
        store.ignore_rule("EN_A_VS_AN").unwrap();
        assert!(store.ignore_rule("my private sentence").is_err());
        assert_eq!(store.ignored_rules().unwrap(), ["EN_A_VS_AN"]);
        store.restore_rule("EN_A_VS_AN").unwrap();
        assert!(store.ignored_rules().unwrap().is_empty());
    }

    #[test]
    fn dictionary_and_blocklists_survive_reopen() {
        let path = std::env::temp_dir().join(format!("wa-storage-test-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let store = Store::open(&path).unwrap();
            store.add_word("  Kubectl ").unwrap();
            store.add_word("kubectl").unwrap();
            store.add_block(BlockKind::Domain, "bank.com").unwrap();
            assert!(store.add_word("two words").is_err());
        }
        let store = Store::open(&path).unwrap();
        assert_eq!(store.dictionary().unwrap(), ["kubectl"]);
        assert_eq!(store.policy().unwrap().blocked_domains, ["bank.com"]);
        store.remove_word("kubectl").unwrap();
        store.increment("accepted", 2).unwrap();
        store.increment("accepted", 1).unwrap();
        assert_eq!(store.counters().unwrap()["accepted"], 3);
        assert!(store.dictionary().unwrap().is_empty());
        drop(store);
        std::fs::remove_file(path).unwrap();
    }
}
