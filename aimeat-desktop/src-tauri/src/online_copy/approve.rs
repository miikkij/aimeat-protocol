// The person allows this computer to back up their online AIMEAT.
//
// The app makes a random verifier, opens the server's approval page in the person's browser with the
// verifier's SHA-256, and listens on this computer's own loopback address. The page sends a one-time
// code there after the person pressed Allow, and the app exchanges the code and the verifier for a
// key. Someone who only sees the page's address, or only the code, gets nothing.
//
// The key opens the backup of that one account and nothing else. It stays in this module's callers:
// no command returns it to the page.

use super::{api, http_client, sha256_base64url, Connection};
use reqwest::{Method, Url};
use serde_json::json;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const MAX_REQUEST: usize = 8192;
/// The longest time one connection may take to send its request.
const REQUEST_LIMIT: Duration = Duration::from_secs(5);

/// 32 random bytes as base64url, for the verifier and the state.
fn random_text() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| "RANDOM_UNAVAILABLE")?;
    Ok(super::base64url(&bytes))
}

/// This computer's name as the person knows it, one line of visible characters.
pub fn computer_name() -> String {
    let raw = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).ok()
        .filter(|n| !n.trim().is_empty())
        .or_else(|| std::process::Command::new("hostname").output().ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()))
        .unwrap_or_default();
    let clean: String = raw.chars().filter(|c| c.is_alphanumeric() || " -_.".contains(*c)).take(60).collect();
    if clean.trim().is_empty() { "AIMEAT Desktop".into() } else { clean.trim().to_string() }
}

/// What the approval page sent back.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Answer { Denied, Code { code: String, owner: String, id: String } }

fn word(text: &str, max: usize, extra: &str) -> bool {
    !text.is_empty() && text.len() <= max && text.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// Read the answer out of one request line, when it is the page's answer to this very request.
pub(super) fn answer_of(request: &str, port: u16, state: &str) -> Option<Answer> {
    let mut lines = request.lines();
    let target = lines.next()?.strip_prefix("GET ")?.split(' ').next()?;
    // A page on another name that resolves to this computer sends its own name as the host.
    let host = lines.find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("host")).map(|(_, v)| v.trim()))?;
    if host != format!("127.0.0.1:{port}") || !target.starts_with("/?") { return None; }
    let url = Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if value("state")? != state { return None; }
    if value("error").is_some() { return Some(Answer::Denied); }
    let (code, owner, id) = (value("code")?, value("owner")?, value("id")?);
    (word(&code, 100, "-_") && word(&owner, 64, "-_.") && word(&id, 40, "_")).then_some(Answer::Code { code, owner, id })
}

/// What one connection sends, for at most REQUEST_LIMIT: the person's own answer waits behind it.
fn read_request(stream: &mut TcpStream, cancel: &AtomicBool) -> String {
    let _ = stream.set_nonblocking(false);
    // Short waits, so that a cancel is seen between them.
    let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
    let started = Instant::now();
    let mut bytes = Vec::new();
    let mut part = [0u8; 1024];
    while bytes.len() < MAX_REQUEST && !bytes.windows(4).any(|w| w == b"\r\n\r\n") {
        if started.elapsed() >= REQUEST_LIMIT || cancel.load(Ordering::SeqCst) { break; }
        match stream.read(&mut part) {
            Ok(n) if n > 0 => bytes.extend_from_slice(&part[..n]),
            Err(e) if [ErrorKind::WouldBlock, ErrorKind::TimedOut, ErrorKind::Interrupted].contains(&e.kind()) => {}
            _ => break,
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Wait for the page's answer. Any other request to the port gets 404 and changes nothing.
pub(super) fn wait_for_answer(listener: &TcpListener, state: &str, cancel: &AtomicBool, limit: Duration) -> Result<(TcpStream, Answer), String> {
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let started = Instant::now();
    while started.elapsed() < limit {
        if cancel.load(Ordering::SeqCst) { return Err("CANCELLED".into()); }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let request = read_request(&mut stream, cancel);
                if let Some(answer) = answer_of(&request, port, state) { return Ok((stream, answer)); }
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(format!("LISTEN_FAILED: {e}")),
        }
    }
    Err("APPROVAL_TIMEOUT".into())
}

/// The browser returns to the server's page, which says in the person's language what happened.
fn send_back(mut stream: TcpStream, base_url: &str, done: &str) {
    let answer = format!("HTTP/1.1 302 Found\r\nLocation: {base_url}/v1/backup-computers/approve?done={done}\r\nReferrer-Policy: no-referrer\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    let _ = stream.write_all(answer.as_bytes());
    let _ = stream.flush();
}

/// Ask the person in the browser, and return the connection with its key.
pub async fn ask(base_url: &str, lang: &str, cancel: &'static AtomicBool, limit: Duration,
    open: impl FnOnce(&str) -> Result<(), String>) -> Result<Connection, String> {
    let client = http_client()?;
    let page = format!("{base_url}/v1/backup-computers/approve");
    let there = client.get(&page).send().await.map_err(|_| "SERVER_UNREACHABLE")?;
    if there.status().as_u16() == 404 { return Err("SERVER_TOO_OLD".into()); }
    if !there.status().is_success() { return Err("SERVER_UNREACHABLE".into()); }

    let (verifier, state, name) = (random_text()?, random_text()?, computer_name());
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("LISTEN_FAILED: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let mut url = Url::parse(&page).map_err(|_| "ADDRESS_INVALID")?;
    url.query_pairs_mut().append_pair("name", &name).append_pair("challenge", &sha256_base64url(verifier.as_bytes()))
        .append_pair("port", &port.to_string()).append_pair("state", &state).append_pair("lang", lang);
    open(url.as_str())?;

    let (stream, answer) = tauri::async_runtime::spawn_blocking(move || wait_for_answer(&listener, &state, cancel, limit))
        .await.map_err(|e| e.to_string())??;
    let Answer::Code { code, owner, id } = answer else {
        send_back(stream, base_url, "no");
        return Err("DENIED".into());
    };
    let exchanged = api(&client, Method::POST, &format!("{base_url}/v1/backup-computers/{owner}/{id}/key"), None,
        Some(&json!({ "code": code, "code_verifier": verifier }))).await;
    let key = exchanged.as_ref().ok().and_then(|b| b.pointer("/data/key")).and_then(|k| k.as_str()).map(str::to_string);
    send_back(stream, base_url, if key.is_some() { "yes" } else { "failed" });
    match key {
        Some(key) => Ok(Connection { base_url: base_url.into(), owner, id, name, key, connected_at: chrono::Utc::now().to_rfc3339() }),
        None => Err(exchanged.err().unwrap_or_else(|| "SERVER_ANSWER".into())),
    }
}
