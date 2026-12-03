//! Mutual challenge-response. Both ends prove knowledge of the per-session token
//! without sending it, so a process that merely occupies a stale pipe name learns
//! nothing and receives no text.

use crate::frame;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::io;
use tokio::io::{AsyncRead, AsyncWrite};

const LIMIT: usize = 512;
pub const TOKEN_BYTES: usize = 32;

#[derive(Clone, PartialEq, Eq)]
pub struct Token(pub(crate) [u8; TOKEN_BYTES]);

impl std::fmt::Debug for Token {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Token(redacted)")
    }
}

impl Token {
    pub fn random() -> io::Result<Self> {
        random().map(Self)
    }

    pub fn to_hex(&self) -> String {
        hex(&self.0)
    }

    pub fn from_hex(text: &str) -> Option<Self> {
        unhex(text).map(Self)
    }
}

pub(crate) fn random() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(bytes)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    nonce: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ServerProof {
    nonce: String,
    proof: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ClientProof {
    proof: String,
}

fn mac(token: &Token, role: &str, client: &str, server: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(&token.0).expect("any key length is valid");
    for part in [role, client, server] {
        mac.update(part.as_bytes());
        mac.update(&[0]);
    }
    mac
}

fn denied() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "authentication failed")
}

fn verify(expected: Hmac<Sha256>, proof: &str) -> io::Result<()> {
    let proof = unhex(proof).ok_or_else(denied)?;
    expected.verify_slice(&proof).map_err(|_| denied())
}

pub async fn client<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    token: &Token,
) -> io::Result<()> {
    let mine = hex(&random()?);
    frame::write_json(
        stream,
        &Challenge {
            nonce: mine.clone(),
        },
        LIMIT,
    )
    .await?;
    let server: ServerProof = frame::read_json(stream, LIMIT).await?;
    verify(mac(token, "server", &mine, &server.nonce), &server.proof)?;
    let proof = hex(&mac(token, "client", &mine, &server.nonce)
        .finalize()
        .into_bytes());
    frame::write_json(stream, &ClientProof { proof }, LIMIT).await
}

pub async fn server<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    token: &Token,
) -> io::Result<()> {
    let theirs: Challenge = frame::read_json(stream, LIMIT).await?;
    let mine = hex(&random()?);
    let proof = hex(&mac(token, "server", &theirs.nonce, &mine)
        .finalize()
        .into_bytes());
    frame::write_json(
        stream,
        &ServerProof {
            nonce: mine.clone(),
            proof,
        },
        LIMIT,
    )
    .await?;
    let client: ClientProof = frame::read_json(stream, LIMIT).await?;
    verify(mac(token, "client", &theirs.nonce, &mine), &client.proof)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pair(a: &Token, b: &Token) -> (io::Result<()>, io::Result<()>) {
        let (mut x, mut y) = tokio::io::duplex(4096);
        let (a, b) = (a.clone(), b.clone());
        let server = tokio::spawn(async move { server(&mut y, &b).await });
        let client = client(&mut x, &a).await;
        drop(x);
        (client, server.await.unwrap())
    }

    #[tokio::test]
    async fn matching_tokens_succeed_and_others_fail_on_both_sides() {
        let token = Token::random().unwrap();
        let (c, s) = pair(&token, &token).await;
        assert!(c.is_ok() && s.is_ok());
        let (c, s) = pair(&token, &Token::random().unwrap()).await;
        assert!(c.is_err() && s.is_err());
    }

    #[test]
    fn token_hex_is_strict_and_never_debug_printed() {
        let token = Token::random().unwrap();
        assert_eq!(Token::from_hex(&token.to_hex()), Some(token.clone()));
        assert_eq!(Token::from_hex("abc"), None);
        assert!(!format!("{token:?}").contains(&token.to_hex()));
    }
}
