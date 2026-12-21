//! Tamper-evident dispute evidence storage — Issues #1081, #1076.
//!
//! A player's dispute screenshot is validated (size, declared content type,
//! and magic bytes) and hashed with SHA-256 *before* it is written to
//! object storage. The hash is persisted in `match_disputes` alongside the
//! S3 key, so anyone can later re-download the object, re-hash it, and
//! compare: a mismatch means the stored file was swapped after the fact.

use crate::api_error::ApiError;
use crate::config::StorageConfig;
use chrono::Utc;
use sha2::{Digest, Sha256};
use std::time::Duration;
use uuid::Uuid;

/// Actix `PayloadConfig` limit for evidence uploads (10 MB).
pub const MAX_EVIDENCE_BYTES: usize = 10 * 1024 * 1024;

pub const ALLOWED_CONTENT_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "video/mp4",
    "application/json",
];

fn base_content_type(content_type: &str) -> &str {
    content_type.split(';').next().unwrap_or("").trim()
}

/// Reject anything other than the supported evidence MIME types with 422
/// and the list of allowed types.
pub fn validate_content_type(content_type: &str) -> Result<(), ApiError> {
    if ALLOWED_CONTENT_TYPES.contains(&base_content_type(content_type)) {
        Ok(())
    } else {
        Err(ApiError::ValidationError(format!(
            "Unsupported content type '{}'; expected one of: {}",
            base_content_type(content_type),
            ALLOWED_CONTENT_TYPES.join(", ")
        )))
    }
}

/// Reject a payload larger than [`MAX_EVIDENCE_BYTES`] (10 MB) with 422.
pub fn validate_evidence_size(len: usize) -> Result<(), ApiError> {
    if len > MAX_EVIDENCE_BYTES {
        Err(ApiError::ValidationError(format!(
            "Evidence file is {len} bytes, which exceeds the {MAX_EVIDENCE_BYTES}-byte (10 MB) limit; allowed types: {}",
            ALLOWED_CONTENT_TYPES.join(", ")
        )))
    } else {
        Ok(())
    }
}

/// Detect the MIME type of raw evidence bytes from their magic header or structure.
pub fn detect_mime_type(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF] {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        "video/mp4"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"%PDF") {
        "application/pdf"
    } else if !bytes.is_empty() && serde_json::from_slice::<serde_json::Value>(bytes).is_ok() {
        "application/json"
    } else {
        "application/octet-stream"
    }
}

/// Verify the file's magic bytes match the declared `Content-Type` (#1076) —
/// stops e.g. a PDF renamed to `evidence.png` from being accepted on the
/// header alone.
pub fn validate_magic_bytes(content_type: &str, bytes: &[u8]) -> Result<(), ApiError> {
    let matches = match base_content_type(content_type) {
        "image/png" => bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/jpeg" => bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF],
        "video/mp4" => bytes.len() >= 12 && &bytes[4..8] == b"ftyp",
        "application/json" => {
            !bytes.is_empty() && serde_json::from_slice::<serde_json::Value>(bytes).is_ok()
        }
        _ => false,
    };
    if matches {
        Ok(())
    } else {
        Err(ApiError::ValidationError(format!(
            "File contents do not match the declared content type '{}'; allowed types: {}",
            base_content_type(content_type),
            ALLOWED_CONTENT_TYPES.join(", ")
        )))
    }
}

/// Validate an evidence upload (size, declared MIME type, and magic bytes)
/// before any storage I/O is performed, logging rejected uploads with the
/// user ID, file size, and detected MIME type.
pub fn validate_evidence_upload(
    user_id: Uuid,
    content_type: &str,
    bytes: &[u8],
) -> Result<(), ApiError> {
    let result = validate_evidence_size(bytes.len())
        .and_then(|()| validate_content_type(content_type))
        .and_then(|()| validate_magic_bytes(content_type, bytes));

    if let Err(ref err) = result {
        let detected_mime = detect_mime_type(bytes);
        tracing::warn!(
            user_id = %user_id,
            file_size = bytes.len(),
            declared_mime = %base_content_type(content_type),
            detected_mime = %detected_mime,
            reason = %err,
            "Rejected dispute evidence upload"
        );
    }

    result
}

/// Validate evidence bytes and store them in `store` only if validation passes.
/// Returns `(object_key, sha256_hex)`.
pub async fn store_validated_evidence(
    store: &dyn EvidenceStore,
    user_id: Uuid,
    match_id: Uuid,
    content_type: &str,
    bytes: &[u8],
) -> Result<(String, String), ApiError> {
    validate_evidence_upload(user_id, content_type, bytes)?;

    let hash_hex = hash_evidence(bytes);
    let normalized_type = base_content_type(content_type);
    let key = evidence_object_key(user_id, match_id, normalized_type, &hash_hex);
    store.put(&key, normalized_type, bytes).await?;
    Ok((key, hash_hex))
}

/// SHA-256 hex digest of the raw evidence bytes (#1081). Stored in
/// `match_disputes.evidence_hash` and returned from `GET .../dispute` so a
/// player can independently verify their upload was not tampered with.
pub fn hash_evidence(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

const BASE58_ALPHABET: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

pub fn base58_encode(data: &[u8]) -> String {
    let mut zeroes = 0;
    while zeroes < data.len() && data[zeroes] == 0 {
        zeroes += 1;
    }

    let mut size = (data.len() - zeroes) * 138 / 100 + 1;
    let mut b58 = vec![0u8; size];

    for &byte in &data[zeroes..] {
        let mut carry = byte as u32;
        let mut i = 0;
        for c in b58.iter_mut().rev() {
            if carry == 0 && i >= size {
                break;
            }
            carry += 256 * (*c as u32);
            *c = (carry % 58) as u8;
            carry /= 58;
            i += 1;
        }
        size = i;
    }

    let mut result = String::new();
    for _ in 0..zeroes {
        result.push('1');
    }
    for &val in b58.iter().skip_while(|&&x| x == 0) {
        result.push(BASE58_ALPHABET[val as usize] as char);
    }
    result
}

/// Compute content-addressed IPFS CIDv0 for evidence screenshot (#1423).
pub fn compute_ipfs_cid(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    let mut multihash = Vec::with_capacity(34);
    multihash.push(0x12); // sha2-256 code
    multihash.push(0x20); // 32-byte digest length
    multihash.extend_from_slice(&hash);
    base58_encode(&multihash)
}

/// Compare recomputed CID with expected CID to verify evidence authenticity (#1423).
pub fn verify_ipfs_cid(bytes: &[u8], expected_cid: &str) -> bool {
    let computed = compute_ipfs_cid(bytes);
    computed == expected_cid.trim()
}

/// Abstraction for pinning files to an IPFS node (#1423).
#[async_trait::async_trait]
pub trait IpfsPinner: Send + Sync {
    async fn pin(&self, bytes: &[u8], file_name: &str) -> Result<String, ApiError>;
}

/// Real HTTP client pinning to an IPFS node API (e.g. Kubo /api/v0/add).
pub struct HttpIpfsPinner {
    node_url: String,
    http: reqwest::Client,
}

impl HttpIpfsPinner {
    pub fn new(node_url: String) -> Self {
        Self {
            node_url: node_url.trim_end_matches('/').to_string(),
            http: reqwest::Client::new(),
        }
    }
}

#[async_trait::async_trait]
impl IpfsPinner for HttpIpfsPinner {
    async fn pin(&self, bytes: &[u8], file_name: &str) -> Result<String, ApiError> {
        let url = format!("{}/api/v0/add", self.node_url);
        let part = reqwest::multipart::Part::bytes(bytes.to_vec())
            .file_name(file_name.to_string());
        let form = reqwest::multipart::Form::new().part("file", part);

        let response = self
            .http
            .post(&url)
            .multipart(form)
            .send()
            .await
            .map_err(|e| ApiError::ServiceUnavailable(format!("IPFS node unreachable: {e}")))?;

        if !response.status().is_success() {
            return Err(ApiError::ServiceUnavailable(format!(
                "IPFS node rejected upload with status {}",
                response.status()
            )));
        }

        #[derive(serde::Deserialize)]
        struct IpfsAddResponse {
            #[serde(rename = "Hash")]
            hash: Option<String>,
            #[serde(rename = "cid")]
            cid: Option<String>,
        }

        let body: IpfsAddResponse = response
            .json()
            .await
            .map_err(|e| ApiError::ServiceUnavailable(format!("Invalid IPFS response: {e}")))?;

        body.hash.or(body.cid).ok_or_else(|| {
            ApiError::ServiceUnavailable("No CID returned by IPFS node".to_string())
        })
    }
}

/// Mock IPFS pinner for tests and offline environments.
pub struct MockIpfsPinner {
    pub should_fail: bool,
}

impl MockIpfsPinner {
    pub fn new(should_fail: bool) -> Self {
        Self { should_fail }
    }
}

#[async_trait::async_trait]
impl IpfsPinner for MockIpfsPinner {
    async fn pin(&self, bytes: &[u8], _file_name: &str) -> Result<String, ApiError> {
        if self.should_fail {
            Err(ApiError::ServiceUnavailable("Mock IPFS error".to_string()))
        } else {
            Ok(compute_ipfs_cid(bytes))
        }
    }
}

/// Pin evidence to IPFS, falling back to S3-only and logging a warning on failure (#1423).
pub async fn pin_evidence_with_fallback(
    pinner: Option<&std::sync::Arc<dyn IpfsPinner>>,
    bytes: &[u8],
    file_name: &str,
) -> Option<String> {
    if let Some(pinner) = pinner {
        match pinner.pin(bytes, file_name).await {
            Ok(cid) => {
                tracing::info!(cid = %cid, file_name = %file_name, "Pinned evidence to IPFS");
                Some(cid)
            }
            Err(e) => {
                tracing::warn!(error = %e, file_name = %file_name, "IPFS pinning failed, falling back to S3-only");
                None
            }
        }
    } else {
        None
    }
}

fn extension_for(content_type: &str) -> &'static str {
    match base_content_type(content_type) {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "video/mp4" => "mp4",
        "application/json" => "json",
        _ => "bin",
    }
}

/// S3 object key namespaced `{user_id}/{match_id}/{hash}.{ext}` (#1076) —
/// scoping by user and match rules out path traversal or one player
/// overwriting another's evidence, and keying by hash makes a duplicate
/// upload of the same bytes idempotent.
pub fn evidence_object_key(user_id: Uuid, match_id: Uuid, content_type: &str, hash_hex: &str) -> String {
    format!(
        "{user_id}/{match_id}/{hash_hex}.{}",
        extension_for(content_type)
    )
}

// ─── Object storage ────────────────────────────────────────────────────────

/// Abstraction over "put these bytes at this key" so the upload handler and
/// its tests do not depend on a live S3/MinIO endpoint.
#[async_trait::async_trait]
pub trait EvidenceStore: Send + Sync {
    async fn put(&self, key: &str, content_type: &str, bytes: &[u8]) -> Result<(), ApiError>;

    /// Store an object whose bytes carry a content coding such as `gzip`.
    ///
    /// The coding travels with the object so a later read can decode it. The
    /// default implementation stores the bytes as-is and ignores the coding,
    /// which keeps stores that never compress — and in-memory test doubles —
    /// working without change (#1529).
    async fn put_encoded(
        &self,
        key: &str,
        content_type: &str,
        encoding: Option<&str>,
        bytes: &[u8],
    ) -> Result<(), ApiError> {
        let _ = encoding;
        self.put(key, content_type, bytes).await
    }

    /// Retrieve the raw bytes stored at `key` (#1281). Used by the anti-cheat
    /// screenshot pipeline to re-hash and analyse evidence that was uploaded
    /// earlier, without trusting anything the caller supplies beyond the key.
    async fn get(&self, key: &str) -> Result<Vec<u8>, ApiError>;

    /// Remove the object at `key`. Used by the telemetry retention sweeper to
    /// purge expired recordings. Deleting a key that is already gone succeeds,
    /// so a re-run after a partial failure is safe.
    async fn delete(&self, key: &str) -> Result<(), ApiError>;
}

/// How many times, and how patiently, an upload is retried before it is
/// reported as failed.
///
/// The delay doubles per attempt (exponential backoff), which gives a transient
/// S3/MinIO outage or a network blip time to clear without a retry storm.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryPolicy {
    pub max_attempts: u32,
    pub base_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 3,
            base_delay: Duration::from_millis(200),
        }
    }
}

impl RetryPolicy {
    pub fn new(max_attempts: u32, base_delay: Duration) -> Self {
        Self {
            // At least one attempt always runs, even if a caller passes 0.
            max_attempts: max_attempts.max(1),
            base_delay,
        }
    }

    /// Delay before attempt number `attempt` (1-based).
    fn delay_before(&self, attempt: u32) -> Duration {
        let exponent = attempt.saturating_sub(1).min(6);
        self.base_delay * 2u32.pow(exponent)
    }
}

/// Whether an error is worth retrying. Only a dependency being unavailable
/// qualifies — a rejected payload or a validation failure will fail identically
/// on every attempt and must be surfaced immediately.
fn is_transient(error: &ApiError) -> bool {
    matches!(
        error,
        ApiError::ServiceUnavailable(_) | ApiError::DependencyUnavailable { .. }
    )
}

/// Upload `bytes` to `key`, retrying transient (network/5xx) failures with
/// exponential backoff.
///
/// This is the upload path used for gameplay telemetry: a recording is precious
/// evidence that the client cannot easily re-send, so a single dropped
/// connection must not lose it. Non-transient errors short-circuit.
pub async fn put_with_retry(
    store: &dyn EvidenceStore,
    key: &str,
    content_type: &str,
    bytes: &[u8],
    policy: RetryPolicy,
) -> Result<(), ApiError> {
    put_encoded_with_retry(store, key, content_type, None, bytes, policy).await
}

/// Same as [`put_with_retry`], for a body that carries a content coding.
///
/// The coding (e.g. `gzip`) is passed to the store so it can be recorded as
/// object metadata; retries repeat the identical request (#1529).
pub async fn put_encoded_with_retry(
    store: &dyn EvidenceStore,
    key: &str,
    content_type: &str,
    encoding: Option<&str>,
    bytes: &[u8],
    policy: RetryPolicy,
) -> Result<(), ApiError> {
    let mut attempt = 1;
    loop {
        match store.put_encoded(key, content_type, encoding, bytes).await {
            Ok(()) => return Ok(()),
            Err(error) if attempt >= policy.max_attempts || !is_transient(&error) => {
                if attempt > 1 {
                    tracing::warn!(
                        key, attempt, error = %error,
                        "Object upload failed after retries"
                    );
                }
                return Err(error);
            }
            Err(error) => {
                let delay = policy.delay_before(attempt);
                tracing::warn!(
                    key, attempt, max_attempts = policy.max_attempts,
                    delay_ms = delay.as_millis() as u64, error = %error,
                    "Object upload failed; retrying"
                );
                tokio::time::sleep(delay).await;
                attempt += 1;
            }
        }
    }
}

/// Real S3/MinIO-compatible store: a single-shot `PUT` signed with AWS
/// SigV4, built from the `sha2`/`reqwest` crates already used elsewhere in
/// this backend so no new dependency is needed for signing.
pub struct S3EvidenceStore {
    endpoint: String,
    region: String,
    bucket: String,
    access_key: String,
    secret_key: String,
    http: reqwest::Client,
}

impl S3EvidenceStore {
    pub fn new(config: &StorageConfig) -> Self {
        Self {
            endpoint: config.s3_endpoint.trim_end_matches('/').to_string(),
            // SigV4 requires a region to derive the signing key. MinIO ignores
            // it, but AWS does not, so it is configurable via `S3_REGION` and
            // defaults to the value every current deployment target accepts.
            region: config.s3_region.clone(),
            bucket: config.s3_bucket.clone(),
            access_key: config.s3_access_key.clone(),
            secret_key: config.s3_secret_key.clone(),
            http: reqwest::Client::new(),
        }
    }
}

/// SHA-256 of the empty string, the SigV4 payload hash for a bodyless
/// request (e.g. `GET`).
const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

impl S3EvidenceStore {
    /// Build the SigV4 `Authorization` header and the request URL for a
    /// path-style request against this store. Shared by `put` and `get` so
    /// both sign identically.
    fn sign(&self, method: &str, key: &str, payload_hash: &str) -> (String, String, String, String) {
        let url = format!("{}/{}/{}", self.endpoint, self.bucket, key);
        let host = url
            .split("//")
            .nth(1)
            .and_then(|rest| rest.split('/').next())
            .unwrap_or_default()
            .to_string();

        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();

        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";
        let canonical_request = format!(
            "{method}\n/{}/{key}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}",
            self.bucket
        );
        let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
            hex::encode(Sha256::digest(canonical_request.as_bytes()))
        );
        let signing_key = derive_signing_key(&self.secret_key, &date_stamp, &self.region, "s3");
        let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes()));

        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );

        (url, host, amz_date, authorization)
    }

    /// Single PUT implementation; `encoding` becomes the object's
    /// `Content-Encoding` metadata (#1529).
    async fn put_with_encoding(
        &self,
        key: &str,
        content_type: &str,
        encoding: Option<&str>,
        bytes: &[u8],
    ) -> Result<(), ApiError> {
        let payload_hash = hex::encode(Sha256::digest(bytes));
        let (url, host, amz_date, authorization) = self.sign("PUT", key, &payload_hash);

        let mut request = self
            .http
            .put(&url)
            .header("host", host)
            .header("x-amz-content-sha256", payload_hash)
            .header("x-amz-date", amz_date)
            .header("Authorization", authorization)
            .header("Content-Type", content_type);

        if let Some(encoding) = encoding {
            request = request.header("Content-Encoding", encoding);
        }

        let response = request
            .body(bytes.to_vec())
            .send()
            .await
            .map_err(|e| ApiError::ServiceUnavailable(format!("Evidence storage upload failed: {e}")))?;

        if !response.status().is_success() {
            return Err(ApiError::ServiceUnavailable(format!(
                "Evidence storage rejected upload with status {}",
                response.status()
            )));
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl EvidenceStore for S3EvidenceStore {
    async fn put(&self, key: &str, content_type: &str, bytes: &[u8]) -> Result<(), ApiError> {
        self.put_with_encoding(key, content_type, None, bytes).await
    }

    async fn put_encoded(
        &self,
        key: &str,
        content_type: &str,
        encoding: Option<&str>,
        bytes: &[u8],
    ) -> Result<(), ApiError> {
        self.put_with_encoding(key, content_type, encoding, bytes)
            .await
    }

    async fn get(&self, key: &str) -> Result<Vec<u8>, ApiError> {
        let (url, host, amz_date, authorization) = self.sign("GET", key, EMPTY_SHA256);

        let response = self
            .http
            .get(&url)
            .header("host", host)
            .header("x-amz-content-sha256", EMPTY_SHA256)
            .header("x-amz-date", amz_date)
            .header("Authorization", authorization)
            .send()
            .await
            .map_err(|e| ApiError::ServiceUnavailable(format!("Evidence storage fetch failed: {e}")))?;

        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(ApiError::not_found("Evidence object not found"));
        }
        if !response.status().is_success() {
            return Err(ApiError::ServiceUnavailable(format!(
                "Evidence storage rejected fetch with status {}",
                response.status()
            )));
        }

        response
            .bytes()
            .await
            .map(|bytes| bytes.to_vec())
            .map_err(|e| ApiError::ServiceUnavailable(format!("Evidence storage read failed: {e}")))
    }

    async fn delete(&self, key: &str) -> Result<(), ApiError> {
        let (url, host, amz_date, authorization) = self.sign("DELETE", key, EMPTY_SHA256);

        let response = self
            .http
            .delete(&url)
            .header("host", host)
            .header("x-amz-content-sha256", EMPTY_SHA256)
            .header("x-amz-date", amz_date)
            .header("Authorization", authorization)
            .send()
            .await
            .map_err(|e| ApiError::ServiceUnavailable(format!("Object storage delete failed: {e}")))?;

        // 404 means the object is already gone, which is the desired end state —
        // treating it as success keeps the retention sweep idempotent.
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(());
        }
        if !response.status().is_success() {
            return Err(ApiError::ServiceUnavailable(format!(
                "Object storage rejected delete with status {}",
                response.status()
            )));
        }
        Ok(())
    }
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

fn derive_signing_key(secret: &str, date_stamp: &str, region: &str, service: &str) -> [u8; 32] {
    let k_date = hmac_sha256(format!("AWS4{secret}").as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    hmac_sha256(&k_service, b"aws4_request")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    #[test]
    fn accepts_allowed_content_types_only() {
        assert!(validate_content_type("image/png").is_ok());
        assert!(validate_content_type("image/jpeg").is_ok());
        assert!(validate_content_type("video/mp4").is_ok());
        assert!(validate_content_type("application/json").is_ok());

        let err = validate_content_type("application/pdf").unwrap_err();
        assert!(matches!(err, ApiError::ValidationError(_)));
        let msg = err.to_string();
        assert!(msg.contains("image/png"));
        assert!(msg.contains("image/jpeg"));
        assert!(msg.contains("video/mp4"));
        assert!(msg.contains("application/json"));

        assert!(validate_content_type("image/webp").is_err());
    }

    #[test]
    fn rejects_oversized_payload() {
        assert_eq!(MAX_EVIDENCE_BYTES, 10 * 1024 * 1024);
        assert!(validate_evidence_size(MAX_EVIDENCE_BYTES).is_ok());
        let err = validate_evidence_size(MAX_EVIDENCE_BYTES + 1).unwrap_err();
        assert!(matches!(err, ApiError::ValidationError(_)));
    }

    #[test]
    fn magic_bytes_must_match_declared_type() {
        let mut png_bytes = PNG_MAGIC.to_vec();
        png_bytes.extend_from_slice(b"rest of file");
        assert!(validate_magic_bytes("image/png", &png_bytes).is_ok());

        let jpeg_bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        assert!(validate_magic_bytes("image/jpeg", &jpeg_bytes).is_ok());

        let mp4_bytes = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00".to_vec();
        assert!(validate_magic_bytes("video/mp4", &mp4_bytes).is_ok());

        let json_bytes = br#"{"match_id":"123","score":42}"#.to_vec();
        assert!(validate_magic_bytes("application/json", &json_bytes).is_ok());

        // A PDF (`%PDF`) renamed to declare image/png must be rejected.
        let fake = b"%PDF-1.4 not actually a png".to_vec();
        assert!(validate_magic_bytes("image/png", &fake).is_err());
        assert!(validate_magic_bytes("application/json", b"not json").is_err());
    }

    #[tokio::test]
    async fn store_validated_evidence_validates_before_storage_io() {
        let store = FlakyStore::new(0, || ApiError::ServiceUnavailable("unused".into()));
        let user_id = Uuid::from_u128(10);
        let match_id = Uuid::from_u128(20);

        // Oversized payload must be rejected before touching the store.
        let mut oversized = PNG_MAGIC.to_vec();
        oversized.resize(MAX_EVIDENCE_BYTES + 1, 0);
        let err = store_validated_evidence(&store, user_id, match_id, "image/png", &oversized)
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::ValidationError(_)));
        assert_eq!(store.attempts(), 0, "storage I/O must not run on oversized file");

        // Unsupported MIME type must be rejected before touching the store.
        let pdf = b"%PDF-1.4 test".to_vec();
        let err = store_validated_evidence(&store, user_id, match_id, "application/pdf", &pdf)
            .await
            .unwrap_err();
        assert!(matches!(err, ApiError::ValidationError(_)));
        assert!(err.to_string().contains("video/mp4"));
        assert_eq!(store.attempts(), 0, "storage I/O must not run on unsupported MIME type");

        // Valid payload succeeds and performs storage I/O.
        let json = br#"{"event":"dispute"}"#;
        let (key, _hash) =
            store_validated_evidence(&store, user_id, match_id, "application/json", json)
                .await
                .expect("valid JSON evidence should be stored");
        assert!(key.ends_with(".json"));
        assert_eq!(store.attempts(), 1);
    }

    #[test]
    fn hash_is_deterministic_and_detects_tampering() {
        let original = b"screenshot-bytes-v1".to_vec();
        let tampered = b"screenshot-bytes-v2".to_vec();

        let hash_a = hash_evidence(&original);
        let hash_b = hash_evidence(&original);
        assert_eq!(hash_a, hash_b, "re-hashing identical bytes must match");

        let hash_tampered = hash_evidence(&tampered);
        assert_ne!(
            hash_a, hash_tampered,
            "re-hashing a modified file must produce a different digest"
        );
    }

    #[test]
    fn object_key_is_namespaced_by_user_and_match() {
        let user_id = Uuid::from_u128(1);
        let match_id = Uuid::from_u128(2);
        let key = evidence_object_key(user_id, match_id, "image/png", "abc123");
        assert_eq!(key, format!("{user_id}/{match_id}/abc123.png"));
    }

    struct InMemoryStore {
        objects: std::sync::Mutex<std::collections::HashMap<String, Vec<u8>>>,
    }

    #[async_trait::async_trait]
    impl EvidenceStore for InMemoryStore {
        async fn put(&self, key: &str, _content_type: &str, bytes: &[u8]) -> Result<(), ApiError> {
            self.objects
                .lock()
                .unwrap()
                .insert(key.to_string(), bytes.to_vec());
            Ok(())
        }

        async fn get(&self, key: &str) -> Result<Vec<u8>, ApiError> {
            self.objects
                .lock()
                .unwrap()
                .get(key)
                .cloned()
                .ok_or_else(|| ApiError::not_found("Evidence object not found"))
        }

        async fn delete(&self, key: &str) -> Result<(), ApiError> {
            // Mirrors S3: deleting a missing key is a no-op, not an error.
            self.objects.lock().unwrap().remove(key);
            Ok(())
        }
    }

    /// Store that fails the first `fail_times` uploads, then succeeds —
    /// stands in for a transient MinIO/network outage.
    struct FlakyStore {
        fail_times: std::sync::atomic::AtomicU32,
        attempts: std::sync::atomic::AtomicU32,
        error: fn() -> ApiError,
    }

    impl FlakyStore {
        fn new(fail_times: u32, error: fn() -> ApiError) -> Self {
            Self {
                fail_times: std::sync::atomic::AtomicU32::new(fail_times),
                attempts: std::sync::atomic::AtomicU32::new(0),
                error,
            }
        }

        fn attempts(&self) -> u32 {
            self.attempts.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    #[async_trait::async_trait]
    impl EvidenceStore for FlakyStore {
        async fn put(&self, _key: &str, _content_type: &str, _bytes: &[u8]) -> Result<(), ApiError> {
            use std::sync::atomic::Ordering;
            self.attempts.fetch_add(1, Ordering::SeqCst);
            if self.fail_times.load(Ordering::SeqCst) > 0 {
                self.fail_times.fetch_sub(1, Ordering::SeqCst);
                return Err((self.error)());
            }
            Ok(())
        }

        async fn get(&self, _key: &str) -> Result<Vec<u8>, ApiError> {
            Err(ApiError::not_found("not used"))
        }

        async fn delete(&self, _key: &str) -> Result<(), ApiError> {
            Ok(())
        }
    }

    /// No-sleep retry policy so the retry tests stay fast.
    fn instant_policy(max_attempts: u32) -> RetryPolicy {
        RetryPolicy::new(max_attempts, Duration::from_millis(0))
    }

    #[tokio::test]
    async fn upload_retries_transient_failures_until_it_succeeds() {
        let store = FlakyStore::new(2, || ApiError::ServiceUnavailable("minio down".into()));

        put_with_retry(
            &store,
            "telemetry/k",
            "application/json",
            b"payload",
            instant_policy(3),
        )
        .await
        .expect("third attempt should succeed");

        assert_eq!(store.attempts(), 3);
    }

    #[tokio::test]
    async fn upload_gives_up_after_the_attempt_budget() {
        let store = FlakyStore::new(10, || ApiError::ServiceUnavailable("minio down".into()));

        let error = put_with_retry(
            &store,
            "telemetry/k",
            "application/json",
            b"payload",
            instant_policy(3),
        )
        .await
        .expect_err("should surface the failure");

        assert!(matches!(error, ApiError::ServiceUnavailable(_)));
        assert_eq!(store.attempts(), 3, "must not exceed max_attempts");
    }

    #[tokio::test]
    async fn upload_does_not_retry_a_rejected_payload() {
        let store = FlakyStore::new(10, || ApiError::ValidationError("bad payload".into()));

        let error = put_with_retry(
            &store,
            "telemetry/k",
            "application/json",
            b"payload",
            instant_policy(3),
        )
        .await
        .expect_err("validation failures are terminal");

        assert!(matches!(error, ApiError::ValidationError(_)));
        assert_eq!(store.attempts(), 1, "non-transient errors must not be retried");
    }

    #[tokio::test]
    async fn upload_then_rehash_detects_tamper_in_store() {
        let store = InMemoryStore {
            objects: std::sync::Mutex::new(std::collections::HashMap::new()),
        };
        let user_id = Uuid::from_u128(1);
        let match_id = Uuid::from_u128(2);
        let bytes = {
            let mut v = PNG_MAGIC.to_vec();
            v.extend_from_slice(b"original evidence");
            v
        };
        let hash_at_upload = hash_evidence(&bytes);
        let key = evidence_object_key(user_id, match_id, "image/png", &hash_at_upload);
        store.put(&key, "image/png", &bytes).await.unwrap();

        // Honest re-read: hash still matches.
        let stored = store.objects.lock().unwrap().get(&key).cloned().unwrap();
        assert_eq!(hash_evidence(&stored), hash_at_upload);

        // Simulate an admin swapping the S3 object in place.
        store
            .objects
            .lock()
            .unwrap()
            .insert(key.clone(), b"replaced file contents".to_vec());
        let tampered = store.objects.lock().unwrap().get(&key).cloned().unwrap();
        assert_ne!(
            hash_evidence(&tampered),
            hash_at_upload,
            "tamper must be detectable by re-hashing"
        );
    }

    #[tokio::test]
    async fn ipfs_cid_computation_and_verification() {
        let bytes = b"dispute-screenshot-payload-evidence";
        let cid = compute_ipfs_cid(bytes);
        assert!(cid.starts_with("Qm"), "CIDv0 must start with Qm, got {cid}");
        assert_eq!(cid.len(), 46, "CIDv0 string length should be 46 characters");
        assert!(verify_ipfs_cid(bytes, &cid));
        assert!(!verify_ipfs_cid(b"tampered-payload", &cid));
    }

    #[tokio::test]
    async fn ipfs_pinning_success_and_fallback_on_failure() {
        let bytes = b"dispute-screenshot-payload-evidence";

        // Mock success
        let success_pinner: Arc<dyn IpfsPinner> = Arc::new(MockIpfsPinner::new(false));
        let cid = pin_evidence_with_fallback(Some(&success_pinner), bytes, "evidence.png").await;
        assert!(cid.is_some());
        let cid = cid.unwrap();
        assert!(verify_ipfs_cid(bytes, &cid));

        // Mock failure falls back silently to S3-only
        let fail_pinner: Arc<dyn IpfsPinner> = Arc::new(MockIpfsPinner::new(true));
        let fallback_cid = pin_evidence_with_fallback(Some(&fail_pinner), bytes, "evidence.png").await;
        assert!(fallback_cid.is_none(), "Pinning failure must fall back without returning err");
    }
}
