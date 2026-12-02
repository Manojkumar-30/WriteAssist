use async_trait::async_trait;
use reqwest::{Client, StatusCode, Url, redirect};
use serde::Deserialize;
use std::time::Duration;
use wa_contracts::{Category, EngineInfo, Suggestion, TextRange};
use wa_core::{GrammarProvider, ProviderError};

const MAX_ALTERNATIVES: usize = 5;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

/// Parses a base URL, rejecting anything that is not plain HTTP on loopback.
pub fn loopback_url(base: &str) -> Result<Url, ProviderError> {
    let denied = |why: &str| ProviderError::NotAllowed(why.to_owned());
    let url = Url::parse(base).map_err(|_| denied("the server address is not a valid URL"))?;
    if url.scheme() != "http" {
        return Err(denied("only http:// loopback servers are supported"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(denied("credentials in the URL are not allowed"));
    }
    match url.host_str() {
        Some("127.0.0.1" | "localhost" | "[::1]") => Ok(url),
        _ => Err(denied(
            "the grammar server must be on this computer (loopback)",
        )),
    }
}

pub struct LanguageTool {
    base: Url,
    http: Client,
}

#[derive(Deserialize)]
struct Response {
    matches: Vec<Match>,
}

#[derive(Deserialize)]
struct Match {
    message: String,
    offset: u32,
    length: u32,
    #[serde(default)]
    replacements: Vec<Replacement>,
    rule: Rule,
}

#[derive(Deserialize)]
struct Replacement {
    value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rule {
    id: String,
    #[serde(default)]
    issue_type: String,
    category: RuleCategory,
}

#[derive(Deserialize)]
struct RuleCategory {
    id: String,
}

fn category(rule: &Rule) -> Category {
    if rule.id.contains("REPEAT") || rule.issue_type == "duplication" {
        return Category::Repetition;
    }
    if rule.issue_type == "misspelling" {
        return Category::Spelling;
    }
    match rule.category.id.as_str() {
        "TYPOS" => Category::Spelling,
        "PUNCTUATION" | "TYPOGRAPHY" => Category::Punctuation,
        "CASING" => Category::Capitalization,
        "REDUNDANCY" => Category::Conciseness,
        "STYLE" | "PLAIN_ENGLISH" => Category::Clarity,
        _ if rule.issue_type == "style" => Category::Clarity,
        _ => Category::Grammar,
    }
}

/// Converts a LanguageTool response. Offsets are already UTF-16 (Java strings);
/// matches whose range does not fit `text` are discarded.
fn parse(text: &str, body: &[u8]) -> Result<Vec<Suggestion>, ProviderError> {
    let response: Response =
        serde_json::from_slice(body).map_err(|e| ProviderError::Malformed(e.to_string()))?;
    Ok(response
        .matches
        .into_iter()
        .filter_map(|m| {
            let range = TextRange {
                start: m.offset,
                end: m.offset.checked_add(m.length)?,
            };
            let original = wa_text::slice(text, range).ok()?.to_owned();
            let category = category(&m.rule);
            let alternatives: Vec<String> = m
                .replacements
                .into_iter()
                .take(MAX_ALTERNATIVES)
                .map(|r| r.value)
                .collect();
            Some(Suggestion {
                id: format!("languagetool:{}:{}-{}", m.rule.id, range.start, range.end),
                range,
                original,
                replacement: alternatives.first().cloned(),
                alternatives,
                category,
                explanation: m.message,
                engine: EngineInfo {
                    provider: "languagetool".into(),
                    rule_id: Some(m.rule.id),
                    model: None,
                },
            })
        })
        .collect())
}

fn transport(error: reqwest::Error) -> ProviderError {
    if error.is_timeout() {
        ProviderError::Timeout
    } else {
        // `without_url` keeps request details out of messages that may be logged.
        ProviderError::Unavailable(error.without_url().to_string())
    }
}

impl LanguageTool {
    pub fn new(base: &str) -> Result<Self, ProviderError> {
        let base = loopback_url(base)?;
        let http = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            // The first check after a server start loads language data and can be slow.
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(transport)?;
        Ok(Self { base, http })
    }

    fn endpoint(&self, path: &str) -> Result<Url, ProviderError> {
        self.base
            .join(path)
            .map_err(|e| ProviderError::NotAllowed(e.to_string()))
    }

    async fn read(mut response: reqwest::Response) -> Result<Vec<u8>, ProviderError> {
        match response.status() {
            StatusCode::OK => {}
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(ProviderError::Authentication);
            }
            status => return Err(ProviderError::Unavailable(format!("HTTP {status}"))),
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(transport)? {
            if body.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err(ProviderError::Malformed("response too large".into()));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}

#[async_trait]
impl GrammarProvider for LanguageTool {
    fn id(&self) -> &'static str {
        "languagetool"
    }

    async fn check(&self, text: &str, language: &str) -> Result<Vec<Suggestion>, ProviderError> {
        let response = self
            .http
            .post(self.endpoint("v2/check")?)
            .form(&[("text", text), ("language", language)])
            .send()
            .await
            .map_err(transport)?;
        parse(text, &Self::read(response).await?)
    }

    async fn health(&self) -> Result<(), ProviderError> {
        let response = self
            .http
            .get(self.endpoint("v2/languages")?)
            .send()
            .await
            .map_err(transport)?;
        let body = Self::read(response).await?;
        serde_json::from_slice::<Vec<serde_json::Value>>(&body)
            .map(drop)
            .map_err(|e| ProviderError::Malformed(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Serves one canned HTTP response on an ephemeral loopback port.
    async fn serve_once(status: &str, body: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let reply = format!(
            "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 8192];
            let _ = socket.read(&mut buffer).await;
            socket.write_all(reply.as_bytes()).await.unwrap();
            let _ = socket.shutdown().await;
        });
        url
    }

    const MATCH: &str = r#"{"matches":[
      {"message":"Spelling","offset":3,"length":3,"replacements":[{"value":"the"},{"value":"ten"}],
       "rule":{"id":"MORFOLOGIK_RULE_EN_US","issueType":"misspelling","category":{"id":"TYPOS"}}},
      {"message":"bogus","offset":90,"length":2,"replacements":[],
       "rule":{"id":"X","category":{"id":"GRAMMAR"}}}]}"#;

    #[tokio::test]
    async fn maps_matches_with_utf16_offsets() {
        let url = serve_once("200 OK", MATCH).await;
        let out = LanguageTool::new(&url)
            .unwrap()
            .check("😀 teh", "en-US")
            .await
            .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].original, "teh");
        assert_eq!(out[0].replacement.as_deref(), Some("the"));
        assert_eq!(out[0].category, Category::Spelling);
    }

    #[tokio::test]
    async fn reports_malformed_and_failed_responses() {
        let url = serve_once("200 OK", "<html>").await;
        let result = LanguageTool::new(&url).unwrap().check("a", "en-US").await;
        assert!(matches!(result, Err(ProviderError::Malformed(_))));
        let url = serve_once("500 Internal Server Error", "").await;
        let result = LanguageTool::new(&url).unwrap().health().await;
        assert!(matches!(result, Err(ProviderError::Unavailable(_))));
    }

    #[tokio::test]
    async fn reports_offline_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let result = LanguageTool::new(&url).unwrap().health().await;
        assert!(matches!(
            result,
            Err(ProviderError::Unavailable(_) | ProviderError::Timeout)
        ));
    }

    #[test]
    fn refuses_non_loopback_addresses() {
        for bad in [
            "https://api.languagetool.org",
            "http://192.168.1.10:8081",
            "http://127.0.0.1.evil.com",
            "http://user:pw@127.0.0.1:8081",
            "file:///c:/x",
            "nonsense",
        ] {
            assert!(loopback_url(bad).is_err(), "{bad}");
        }
        for good in [
            "http://127.0.0.1:8081",
            "http://localhost:8081",
            "http://[::1]:8081",
        ] {
            assert!(loopback_url(good).is_ok(), "{good}");
        }
    }
}
