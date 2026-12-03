//! Runs grammar analysis per field with latest-wins cancellation, bounded
//! concurrency and a small in-memory cache. Nothing here persists or logs text.

use crate::{GrammarProvider, ProviderError, rank};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use wa_contracts::{AnalysisResult, PROTOCOL_VERSION, Suggestion, TextSnapshot};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AnalyseError {
    #[error("a newer revision of this field superseded the request")]
    Superseded,
    #[error("unsupported protocol version {0}")]
    ProtocolVersion(u32),
    #[error("too many analyses are already waiting")]
    Busy,
    #[error("text exceeds {0} UTF-16 units")]
    TooLarge(u32),
    #[error(transparent)]
    Provider(#[from] ProviderError),
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_text_units: u32,
    pub concurrency: usize,
    pub cache_entries: usize,
    pub tracked_fields: usize,
    /// Requests running or waiting for the engine before new ones are refused.
    pub max_queued: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_text_units: 20_000,
            concurrency: 2,
            cache_entries: 32,
            tracked_fields: 128,
            max_queued: 16,
        }
    }
}

type CacheKey = (String, String);

#[derive(Default)]
struct State {
    inflight: HashMap<String, (u64, CancellationToken)>,
    cache: VecDeque<(CacheKey, Vec<Suggestion>)>,
}

pub struct Orchestrator {
    provider: Arc<dyn GrammarProvider>,
    permits: Semaphore,
    limits: Limits,
    state: Mutex<State>,
    queued: AtomicUsize,
}

/// Releases a queue slot even when the owning future is cancelled.
struct Slot<'a>(&'a AtomicUsize);

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Orchestrator {
    pub fn new(provider: Arc<dyn GrammarProvider>, limits: Limits) -> Self {
        Self {
            provider,
            permits: Semaphore::new(limits.concurrency.max(1)),
            limits,
            state: Mutex::new(State::default()),
            queued: AtomicUsize::new(0),
        }
    }

    pub fn provider(&self) -> &Arc<dyn GrammarProvider> {
        &self.provider
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Registers `revision` as the newest for a field, cancelling older work.
    fn begin(&self, key: &str, revision: u64) -> Result<CancellationToken, AnalyseError> {
        let mut state = self.state();
        if let Some((newest, token)) = state.inflight.get(key) {
            if *newest > revision {
                return Err(AnalyseError::Superseded);
            }
            token.cancel();
        }
        if state.inflight.len() >= self.limits.tracked_fields && !state.inflight.contains_key(key) {
            let oldest = state.inflight.keys().next().cloned();
            if let Some((_, token)) = oldest.and_then(|k| state.inflight.remove(&k)) {
                token.cancel();
            }
        }
        let token = CancellationToken::new();
        state
            .inflight
            .insert(key.to_owned(), (revision, token.clone()));
        Ok(token)
    }

    pub async fn analyse(
        &self,
        snapshot: &TextSnapshot,
        dictionary: &HashSet<String>,
    ) -> Result<AnalysisResult, AnalyseError> {
        if snapshot.protocol_version != PROTOCOL_VERSION {
            return Err(AnalyseError::ProtocolVersion(snapshot.protocol_version));
        }
        if wa_text::utf16_len(&snapshot.text) > self.limits.max_text_units {
            return Err(AnalyseError::TooLarge(self.limits.max_text_units));
        }
        let field = &snapshot.field;
        let key = format!(
            "{:?}\u{1f}{}\u{1f}{}",
            field.source, field.app_id, field.field_id
        );
        let token = self.begin(&key, snapshot.revision)?;

        let raw = if snapshot.text.trim().is_empty() {
            Vec::new()
        } else {
            tokio::select! {
                biased;
                () = token.cancelled() => return Err(AnalyseError::Superseded),
                result = self.check_cached(&snapshot.text, &snapshot.language) => result?,
            }
        };
        if token.is_cancelled() {
            return Err(AnalyseError::Superseded);
        }
        Ok(AnalysisResult {
            protocol_version: PROTOCOL_VERSION,
            field: field.clone(),
            revision: snapshot.revision,
            suggestions: rank(&snapshot.text, raw, dictionary),
        })
    }

    async fn check_cached(
        &self,
        text: &str,
        language: &str,
    ) -> Result<Vec<Suggestion>, AnalyseError> {
        let key = (language.to_owned(), text.to_owned());
        if let Some((_, hit)) = self.state().cache.iter().find(|(k, _)| *k == key) {
            return Ok(hit.clone());
        }
        let slot = Slot(&self.queued);
        if self.queued.fetch_add(1, Ordering::SeqCst) >= self.limits.max_queued {
            return Err(AnalyseError::Busy);
        }
        let _slot = slot;
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| ProviderError::Unavailable("shutting down".into()))?;
        let result = self.provider.check(text, language).await?;
        let mut state = self.state();
        state.cache.push_back((key, result.clone()));
        while state.cache.len() > self.limits.cache_entries {
            state.cache.pop_front();
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ranking::tests::make;
    use async_trait::async_trait;
    use std::time::Duration;
    use wa_contracts::{Category, FieldIdentity, FieldSource};

    #[derive(Default)]
    struct Fake {
        calls: AtomicUsize,
        fail: bool,
    }

    #[async_trait]
    impl GrammarProvider for Fake {
        fn id(&self) -> &'static str {
            "fake"
        }
        async fn check(&self, text: &str, _: &str) -> Result<Vec<Suggestion>, ProviderError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                return Err(ProviderError::Unavailable("offline".into()));
            }
            if text.starts_with("slow") {
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
            Ok(vec![make(0, 4, &text[0..4], Category::Grammar)])
        }
        async fn health(&self) -> Result<(), ProviderError> {
            Ok(())
        }
    }

    fn snapshot(revision: u64, text: &str) -> TextSnapshot {
        TextSnapshot {
            protocol_version: PROTOCOL_VERSION,
            field: FieldIdentity {
                source: FieldSource::Editor,
                app_id: "writeassist".into(),
                domain: None,
                field_id: "main".into(),
            },
            revision,
            text: text.into(),
            selection: None,
            language: "en-US".into(),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn newer_revision_cancels_older_request() {
        let o = Arc::new(Orchestrator::new(
            Arc::new(Fake::default()),
            Limits::default(),
        ));
        let older = tokio::spawn({
            let o = o.clone();
            async move { o.analyse(&snapshot(1, "slow text"), &HashSet::new()).await }
        });
        tokio::task::yield_now().await;
        let newer = o
            .analyse(&snapshot(2, "fast text"), &HashSet::new())
            .await
            .unwrap();
        assert_eq!(newer.revision, 2);
        assert_eq!(older.await.unwrap(), Err(AnalyseError::Superseded));
        let late = o.analyse(&snapshot(1, "fast text"), &HashSet::new()).await;
        assert_eq!(late, Err(AnalyseError::Superseded));
    }

    #[tokio::test(start_paused = true)]
    async fn queue_is_bounded_and_slots_are_returned() {
        let limits = Limits {
            max_queued: 1,
            ..Limits::default()
        };
        let o = Arc::new(Orchestrator::new(Arc::new(Fake::default()), limits));
        let mut slow = snapshot(1, "slow text");
        slow.field.field_id = "other".into();
        let running = tokio::spawn({
            let o = o.clone();
            async move { o.analyse(&slow, &HashSet::new()).await }
        });
        tokio::task::yield_now().await;
        assert_eq!(
            o.analyse(&snapshot(1, "fast text"), &HashSet::new()).await,
            Err(AnalyseError::Busy)
        );
        running.abort();
        let _ = running.await;
        assert!(
            o.analyse(&snapshot(2, "fast text"), &HashSet::new())
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn caches_identical_text() {
        let fake = Arc::new(Fake::default());
        let o = Orchestrator::new(fake.clone(), Limits::default());
        o.analyse(&snapshot(1, "same text"), &HashSet::new())
            .await
            .unwrap();
        o.analyse(&snapshot(2, "same text"), &HashSet::new())
            .await
            .unwrap();
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn surfaces_provider_failure_and_limits() {
        let fake = Arc::new(Fake {
            fail: true,
            ..Fake::default()
        });
        let o = Orchestrator::new(
            fake,
            Limits {
                max_text_units: 10,
                ..Limits::default()
            },
        );
        assert!(matches!(
            o.analyse(&snapshot(1, "short"), &HashSet::new()).await,
            Err(AnalyseError::Provider(ProviderError::Unavailable(_)))
        ));
        assert_eq!(
            o.analyse(&snapshot(2, "much too long text"), &HashSet::new())
                .await,
            Err(AnalyseError::TooLarge(10))
        );
        let mut wrong = snapshot(3, "ok");
        wrong.protocol_version = 99;
        assert_eq!(
            o.analyse(&wrong, &HashSet::new()).await,
            Err(AnalyseError::ProtocolVersion(99))
        );
    }
}
