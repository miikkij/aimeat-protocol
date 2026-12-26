// AIMEAT Desktop — copies of the person's online AIMEAT on this computer.
//
// The person allows this computer once in their browser (approve.rs). After that the app asks the
// server for the account's own export, downloads it and checks every file (fetch.rs), and can bring
// what a copy holds into the AIMEAT on this computer (import.rs). commands.rs is what the page calls.
//
// WHERE THEY ARE. The copies are in a folder BESIDE the Desktop data folder, not in it: a Desktop
// backup must not grow by every copy, and restoring one must not remove them. Only this account can
// read the folder. The key to the online account is in it too, in state.json, and no command gives
// it to a page. The app never deletes a finished copy by itself.
//
// Errors are `CODE: detail`; the page has the words for each code.

mod approve;
pub mod commands;
mod fetch;
mod import;

use crate::backup_archive;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// What a finished copy says about itself, in its own folder.
const COPY_FILE: &str = "copy.json";
const STATE_FILE: &str = "state.json";
const MAX_STATE: u64 = 1024 * 1024;

/// The permission this computer has. It has no Debug on purpose: the key must not reach a log.
#[derive(Clone, Serialize, Deserialize)]
pub struct Connection {
    pub base_url: String,
    pub owner: String,
    pub id: String,
    pub name: String,
    key: String,
    pub connected_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CopyFile { pub file: String, pub bytes: u64, pub sha256: String, pub encrypted: bool }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CopyRecord {
    pub id: String,
    pub created_at: String,
    pub base_url: String,
    pub owner: String,
    pub parts: Vec<String>,
    pub bytes: u64,
    pub encrypted: bool,
    pub files: Vec<CopyFile>,
    pub imported_at: Option<String>,
}

/// A copy at regular times. Off until the person turns it on.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Schedule {
    pub enabled: bool,
    pub days: u16,
    pub last_attempt: Option<String>,
    pub last_error: Option<String>,
}

impl Default for Schedule {
    fn default() -> Self { Self { enabled: false, days: 7, last_attempt: None, last_error: None } }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    connection: Option<Connection>,
    /// The parts the person chose last, which a scheduled copy takes too.
    parts: Option<Vec<String>>,
    schedule: Schedule,
}

// ── The folder ──────────────────────────────────────────────────────

/// Beside the data folder, named after it, so a review profile has its own.
fn folder_beside(data_dir: &Path) -> Result<PathBuf, String> {
    let name = data_dir.file_name().ok_or("DISK: the data folder has no name")?.to_string_lossy();
    Ok(data_dir.with_file_name(format!("{name}-online-copies")))
}

fn read_small(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("DISK: {e}")),
    };
    let mut bytes = Vec::new();
    file.take(MAX_STATE + 1).read_to_end(&mut bytes).map_err(|e| format!("DISK: {e}"))?;
    if bytes.len() as u64 > MAX_STATE { return Err("DISK: the file is too large".into()); }
    Ok(Some(bytes))
}

fn load(folder: &Path) -> Result<Stored, String> {
    match read_small(&folder.join(STATE_FILE))? {
        Some(bytes) => serde_json::from_slice(&bytes).map_err(|_| "STATE_UNREADABLE".into()),
        None => Ok(Stored::default()),
    }
}

/// Written to a new file that takes the old one's place, so a power cut leaves one of the two whole.
fn save(folder: &Path, stored: &Stored) -> Result<(), String> {
    backup_archive::private_folder(folder)?;
    let next = folder.join("state.json.tmp");
    let _ = fs::remove_file(&next);
    let bytes = serde_json::to_vec_pretty(stored).map_err(|e| e.to_string())?;
    backup_archive::write_state(&next, &bytes)?;
    fs::rename(&next, folder.join(STATE_FILE)).map_err(|e| format!("DISK: {e}"))
}

/// The finished copies, newest first. A folder without a readable record is not one.
fn copies(folder: &Path) -> Vec<CopyRecord> {
    let mut list: Vec<CopyRecord> = fs::read_dir(folder).into_iter().flatten().flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()) && !e.file_name().to_string_lossy().ends_with(".partial"))
        .filter_map(|e| {
            let record: CopyRecord = serde_json::from_slice(&read_small(&e.path().join(COPY_FILE)).ok()??).ok()?;
            (e.file_name().to_string_lossy() == record.id).then_some(record)
        }).collect();
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    list
}

fn copy_of(folder: &Path, id: &str) -> Result<(PathBuf, CopyRecord), String> {
    let record = copies(folder).into_iter().find(|c| c.id == id).ok_or("NO_COPY")?;
    Ok((folder.join(&record.id), record))
}

// ── HTTP ────────────────────────────────────────────────────────────

fn builder() -> reqwest::ClientBuilder {
    // A redirect would take the key to an address the person did not allow.
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .user_agent("AIMEAT-Desktop").connect_timeout(Duration::from_secs(15))
}

/// To the online AIMEAT, through the system's proxy when it has one.
fn http_client() -> Result<reqwest::Client, String> {
    builder().timeout(Duration::from_secs(120)).build().map_err(|e| e.to_string())
}

/// To the AIMEAT on this computer, which no proxy can reach.
fn local_client() -> Result<reqwest::Client, String> {
    crate::local_http::direct(builder()).timeout(Duration::from_secs(120)).build().map_err(|e| e.to_string())
}

/// A download has no time limit of its own, only a limit on silence.
fn http_download_client() -> Result<reqwest::Client, String> {
    builder().read_timeout(Duration::from_secs(60)).build().map_err(|e| e.to_string())
}

/// One request with a JSON answer. A refusal becomes `CODE: message` with the server's own code.
async fn api(client: &reqwest::Client, method: Method, url: &str, key: Option<&str>, body: Option<&Value>) -> Result<Value, String> {
    let mut request = client.request(method, url);
    if let Some(key) = key { request = request.bearer_auth(key); }
    if let Some(body) = body { request = request.json(body); }
    let response = request.send().await.map_err(|_| "SERVER_UNREACHABLE")?;
    let status = response.status().as_u16();
    if [429, 502, 503, 504].contains(&status) { return Err("SERVER_BUSY".into()); }
    let text = response.text().await.map_err(|_| "SERVER_UNREACHABLE")?;
    let answer: Option<Value> = serde_json::from_str(&text).ok();
    if (200..300).contains(&status) { return answer.ok_or_else(|| "SERVER_ANSWER".into()); }
    if status == 401 { return Err("SIGNED_OUT".into()); }
    let part = |name: &str| answer.as_ref().and_then(|a| a.pointer(&format!("/error/{name}"))).and_then(|v| v.as_str());
    match part("code") {
        Some(code) => Err(format!("{code}: {}", part("message").unwrap_or(""))),
        None => Err(format!("SERVER_ANSWER: HTTP {status}")),
    }
}

fn code_of(error: &str) -> &str { error.split(':').next().unwrap_or(error).trim() }

// ── Small helpers ───────────────────────────────────────────────────

/// The sizes together. A server or a file says them, so a sum too large to count stays the largest number.
fn total_of(sizes: impl Iterator<Item = u64>) -> u64 { sizes.fold(0, u64::saturating_add) }

fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() { out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char); }
    }
    out
}

fn sha256_base64url(bytes: &[u8]) -> String { base64url(&Sha256::digest(bytes)) }

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(test)]
#[path = "live_tests.rs"]
mod live_tests;
