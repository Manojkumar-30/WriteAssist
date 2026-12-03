//! Length-prefixed JSON frames: a little-endian `u32` followed by that many bytes.
//! This is the browsers' native messaging framing, reused on the named pipe.

use serde::Serialize;
use serde::de::DeserializeOwned;
use std::io;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

fn invalid(why: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.to_owned())
}

/// Returns `Ok(None)` on a clean end of stream. A frame longer than `limit` is an
/// error before anything is allocated.
pub async fn read<R: AsyncRead + Unpin>(
    reader: &mut R,
    limit: usize,
) -> io::Result<Option<Vec<u8>>> {
    let mut header = [0u8; 4];
    let first = reader.read(&mut header).await?;
    if first == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut header[first..]).await?;
    let length = u32::from_le_bytes(header) as usize;
    if length > limit {
        return Err(invalid("frame exceeds the size limit"));
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).await?;
    Ok(Some(body))
}

pub async fn write<W: AsyncWrite + Unpin>(
    writer: &mut W,
    body: &[u8],
    limit: usize,
) -> io::Result<()> {
    if body.len() > limit {
        return Err(invalid("frame exceeds the size limit"));
    }
    let mut frame = Vec::with_capacity(body.len() + 4);
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(body);
    writer.write_all(&frame).await?;
    writer.flush().await
}

pub async fn read_json<T: DeserializeOwned, R: AsyncRead + Unpin>(
    reader: &mut R,
    limit: usize,
) -> io::Result<T> {
    let body = read(reader, limit)
        .await?
        .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?;
    serde_json::from_slice(&body).map_err(|_| invalid("unexpected message"))
}

pub async fn write_json<T: Serialize, W: AsyncWrite + Unpin>(
    writer: &mut W,
    value: &T,
    limit: usize,
) -> io::Result<()> {
    let body = serde_json::to_vec(value).map_err(|_| invalid("unserialisable message"))?;
    write(writer, &body, limit).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn round_trips_and_enforces_limits() {
        let mut buffer = Vec::new();
        write(&mut buffer, b"hello", 10).await.unwrap();
        assert!(write(&mut buffer, &[0; 11], 10).await.is_err());
        let mut input = buffer.as_slice();
        assert_eq!(read(&mut input, 10).await.unwrap().unwrap(), b"hello");
        assert!(read(&mut input, 10).await.unwrap().is_none());
        // A hostile length prefix must be refused without allocating it.
        let mut huge: &[u8] = &u32::MAX.to_le_bytes();
        assert!(read(&mut huge, 10).await.is_err());
        let mut truncated: &[u8] = &[5, 0, 0, 0, 1];
        assert!(read(&mut truncated, 10).await.is_err());
    }
}
