// Making one copy: the server writes the account into ZIP files, this app downloads and checks them.
//
// A copy counts as made only after every file has the size and the SHA-256 the server gave. Until
// then its folder ends in `.partial`, and the next attempt goes on from the bytes already there. The
// server's own files are removed afterwards, and only when this computer asked for them. When that
// removal did not arrive, or the files have other parts than the copy asked now, the next copy starts
// a new export in their place.

use super::{api, code_of, http_client, http_download_client, total_of, Connection, CopyFile, CopyRecord, COPY_FILE};
use crate::backup_archive::{self, SecretString};
use reqwest::{Method, Url};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// Free disk space left alone.
const DISK_RESERVE: u64 = 512 * 1024 * 1024;
/// Attempts in a row that bring no new byte before a download gives up.
const MAX_ATTEMPTS: u32 = 12;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Progress {
    /// server (it writes the files) · download · check · encrypt · import
    pub step: String,
    pub done: u64,
    pub total: u64,
    pub part: Option<String>,
}

pub struct Work<'a> {
    pub folder: &'a Path,
    pub connection: &'a Connection,
    pub parts: Option<Vec<String>>,
    pub password: Option<SecretString>,
    pub cancel: &'a AtomicBool,
    pub progress: &'a (dyn Fn(Progress) + Send + Sync),
    /// The wait between two looks at the server's work.
    pub pause: Duration,
}

impl Connection {
    pub(super) fn endpoint(&self, tail: &str) -> String {
        format!("{}/v1/backup-computers/{}/{}{}", self.base_url, self.owner, self.id, tail)
    }
}

/// The parts of the account with their sizes, as the server measured them.
pub async fn plan(connection: &Connection) -> Result<Value, String> {
    let body = api(&http_client()?, Method::GET, &connection.endpoint("/plan"), Some(&connection.key), None).await?;
    body.get("data").cloned().ok_or_else(|| "SERVER_ANSWER".into())
}

async fn current(connection: &Connection) -> Result<Option<Value>, String> {
    match api(&http_client()?, Method::GET, &connection.endpoint("/export"), Some(&connection.key), None).await {
        Ok(body) => Ok(body.pointer("/data/export").cloned()),
        Err(e) if code_of(&e) == "NO_EXPORT" => Ok(None),
        Err(e) => Err(e),
    }
}

fn text<'a>(v: &'a Value, name: &str) -> &'a str { v.get(name).and_then(|s| s.as_str()).unwrap_or("") }
fn number(v: &Value, name: &str) -> u64 { v.get(name).and_then(|n| n.as_u64()).unwrap_or(0) }

/// A name from the server that becomes a file or a folder name here.
fn safe_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 200 && !name.starts_with('.') && !name.ends_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

fn stop_if(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) { Err("CANCELLED".into()) } else { Ok(()) }
}

async fn wait(pause: Duration, cancel: &AtomicBool) -> Result<(), String> {
    let mut left = pause;
    while !left.is_zero() {
        stop_if(cancel)?;
        let step = left.min(Duration::from_millis(200));
        tauri::async_runtime::spawn_blocking(move || std::thread::sleep(step)).await.map_err(|e| e.to_string())?;
        left -= step;
    }
    stop_if(cancel)
}

/// Whether this computer's own export on the server belongs to another copy than the one asked now:
/// its copy is finished here already (only the removal of the server's files did not arrive), or it
/// has other parts. Without chosen parts, as in a schedule, it is the server's own choice of parts.
fn of_another_copy(work: &Work<'_>, export: &Value) -> bool {
    let id = text(export, "id");
    if text(export, "state") == "ready" && safe_name(id) && work.folder.join(id).exists() { return true; }
    let (Some(has), Some(asked)) = (export.get("parts").and_then(|p| p.as_array()), &work.parts) else { return false };
    let has: HashSet<&str> = has.iter().filter_map(|p| p.as_str()).collect();
    has != asked.iter().map(String::as_str).collect()
}

/// Ask the server for its files, or find the ones it already wrote for this copy.
async fn ready_export(work: &Work<'_>) -> Result<Value, String> {
    let mut export = current(work.connection).await?;
    let mut usable = export.as_ref().is_some_and(|e| ["queued", "running", "ready"].contains(&text(e, "state")));
    if usable && export.as_ref().is_some_and(|e| e.get("mine").and_then(|m| m.as_bool()) != Some(true)) {
        // The person asked for this one themselves, on the web. It is theirs to use and remove.
        return Err("OTHER_EXPORT".into());
    }
    if let Some(e) = export.as_ref().filter(|e| usable && of_another_copy(work, e)) {
        // A start replaces a ready export by itself, and is refused while one waits or is written.
        if text(e, "state") != "ready" {
            remove_export(work.connection).await.or_else(|e| if code_of(&e) == "NO_EXPORT" { Ok(()) } else { Err(e) })?;
        }
        usable = false;
    }
    if !usable {
        let body = match &work.parts { Some(parts) => json!({ "parts": parts }), None => json!({}) };
        let started = api(&http_client()?, Method::POST, &work.connection.endpoint("/export"), Some(&work.connection.key), Some(&body)).await?;
        export = started.pointer("/data/export").cloned();
    }
    let asked = export.as_ref().map(|e| text(e, "id").to_string()).unwrap_or_default();
    let mut failures = 0;
    loop {
        if let Some(e) = &export {
            if text(e, "id") != asked { return Err("EXPORT_GONE".into()); }
            match text(e, "state") {
                "ready" => return Ok(e.clone()),
                "failed" => return Err(format!("SERVER_FAILED: {}", text(e, "error"))),
                "queued" | "running" => (work.progress)(Progress {
                    step: "server".into(), done: e.pointer("/progress/bytes").and_then(|b| b.as_u64()).unwrap_or(0),
                    total: number(e, "estimate_bytes"), part: e.pointer("/progress/part").and_then(|p| p.as_str()).map(str::to_string),
                }),
                _ => return Err("EXPORT_GONE".into()),
            }
        } else { return Err("EXPORT_GONE".into()); }
        if let Err(cancelled) = wait(work.pause, work.cancel).await {
            let _ = remove_export(work.connection).await;
            return Err(cancelled);
        }
        match current(work.connection).await {
            Ok(next) => { failures = 0; export = next; }
            // The connection was away for a moment: the server goes on writing meanwhile.
            Err(e) if ["SERVER_UNREACHABLE", "SERVER_BUSY"].contains(&code_of(&e)) && failures < MAX_ATTEMPTS => failures += 1,
            Err(e) => return Err(e),
        }
    }
}

pub async fn remove_export(connection: &Connection) -> Result<(), String> {
    api(&http_client()?, Method::DELETE, &connection.endpoint("/export"), Some(&connection.key), None).await.map(|_| ())
}

/// The download address of one file, on the server this computer is connected to and no other.
fn download_url(connection: &Connection, file: &Value) -> Result<String, String> {
    let given = Url::parse(text(file, "url")).map_err(|_| "SERVER_ANSWER")?;
    let path = given.path();
    let at = path.find("/v1/exports/download/").ok_or("SERVER_ANSWER")?;
    Ok(format!("{}{}", connection.base_url, &path[at..]))
}

fn sha256_of(path: &Path, cancel: &AtomicBool) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("DISK: {e}"))?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        stop_if(cancel)?;
        let n = file.read(&mut buffer).map_err(|e| format!("DISK: {e}"))?;
        if n == 0 { break; }
        hash.update(&buffer[..n]);
    }
    Ok(super::hex(&hash.finalize()))
}

fn length_of(path: &Path) -> u64 { fs::metadata(path).map(|m| m.len()).unwrap_or(0) }

/// One request for the rest of a file. Ok(true) when the file has all its bytes.
async fn download_rest(client: &reqwest::Client, url: &str, target: &Path, bytes: u64, before: u64, total: u64, work: &Work<'_>) -> Result<bool, String> {
    let have = length_of(target);
    if have >= bytes { return Ok(true); }
    let mut request = client.get(url);
    if have > 0 { request = request.header("Range", format!("bytes={have}-")); }
    let mut response = request.send().await.map_err(|_| "SERVER_UNREACHABLE")?;
    match (response.status().as_u16(), have) {
        (206, _) | (200, 0) => {}
        (200, _) => { File::create(target).map_err(|e| format!("DISK: {e}"))?; }
        (401 | 404 | 410, _) => return Err("LINK_EXPIRED".into()),
        _ => return Err("SERVER_BUSY".into()),
    }
    let mut file = OpenOptions::new().create(true).append(true).open(target).map_err(|e| format!("DISK: {e}"))?;
    let mut have = length_of(target);
    while let Some(chunk) = response.chunk().await.map_err(|_| "SERVER_UNREACHABLE")? {
        stop_if(work.cancel)?;
        if have + chunk.len() as u64 > bytes { return Err("CHECK_FAILED".into()); }
        file.write_all(&chunk).map_err(|e| format!("DISK: {e}"))?;
        have += chunk.len() as u64;
        (work.progress)(Progress { step: "download".into(), done: before.saturating_add(have), total, part: None });
    }
    file.sync_all().map_err(|e| format!("DISK: {e}"))?;
    Ok(have == bytes)
}

/// Download one file and check it. A file that fails the check is downloaded once more from the start.
async fn fetch_file(work: &Work<'_>, export_id: &str, first: &Value, partial: &Path, before: u64, total: u64) -> Result<CopyFile, String> {
    let (name, bytes, sha256) = (text(first, "file").to_string(), number(first, "bytes"), text(first, "sha256").to_string());
    if !safe_name(&name) || !name.ends_with(".zip") || sha256.len() != 64 { return Err("SERVER_ANSWER".into()); }
    let target = partial.join(&name);
    let client = http_download_client()?;
    let mut url = download_url(work.connection, first)?;
    let (mut idle, mut checked_again) = (0, false);
    loop {
        stop_if(work.cancel)?;
        let had = length_of(&target);
        let outcome = download_rest(&client, &url, &target, bytes, before, total, work).await;
        match outcome {
            Ok(true) => {
                (work.progress)(Progress { step: "check".into(), done: before.saturating_add(bytes), total, part: None });
                if sha256_of(&target, work.cancel)? == sha256 { return Ok(CopyFile { file: name, bytes, sha256, encrypted: false }); }
                fs::remove_file(&target).map_err(|e| format!("DISK: {e}"))?;
                if checked_again { return Err("CHECK_FAILED".into()); }
                checked_again = true;
                continue;
            }
            Err(e) if code_of(&e) == "CHECK_FAILED" => {
                fs::remove_file(&target).map_err(|e| format!("DISK: {e}"))?;
                if checked_again { return Err(e); }
                checked_again = true;
                continue;
            }
            Err(e) if ["CANCELLED", "DISK"].contains(&code_of(&e)) => return Err(e),
            _ => {}
        }
        idle = if length_of(&target) > had { 0 } else { idle + 1 };
        if idle >= MAX_ATTEMPTS { return Err("SERVER_UNREACHABLE".into()); }
        wait(work.pause.saturating_mul(1 << idle.min(4)), work.cancel).await?;
        // A link works for an hour: ask for the export again and take its fresh one.
        match current(work.connection).await {
            Ok(Some(e)) if text(&e, "id") == export_id && text(&e, "state") == "ready" => {
                let same = e.get("files").and_then(|f| f.as_array()).and_then(|f| f.iter().find(|x| text(x, "sha256") == sha256).cloned());
                url = download_url(work.connection, &same.ok_or("EXPORT_GONE")?)?;
            }
            Ok(_) => return Err("EXPORT_GONE".into()),
            Err(e) if ["SERVER_UNREACHABLE", "SERVER_BUSY"].contains(&code_of(&e)) => {}
            Err(e) => return Err(e),
        }
    }
}

/// The file under a password, in the same format as Desktop's own backup. The open one is removed.
fn encrypt_file(folder: &Path, file: &mut CopyFile, password: &SecretString) -> Result<(), String> {
    let plain = folder.join(&file.file);
    let name = format!("{}.age", file.file);
    let sealed = folder.join(&name);
    let _ = fs::remove_file(&sealed);
    backup_archive::encrypt_file(&plain, &sealed, password)?;
    fs::remove_file(&plain).map_err(|e| format!("DISK: {e}"))?;
    file.sha256 = backup_archive::archive_digest(&sealed)?;
    file.bytes = length_of(&sealed);
    file.file = name;
    file.encrypted = true;
    Ok(())
}

/// The unfinished folders of all attempts.
fn partials(folder: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(folder).into_iter().flatten().flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".partial") && e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
}

/// Unfinished folders of other attempts hold nothing that can be used.
fn remove_other_partials(folder: &Path, keep: &Path) {
    for path in partials(folder).filter(|p| p != keep) { let _ = fs::remove_dir_all(path); }
}

pub async fn make_copy(work: &Work<'_>) -> Result<(CopyRecord, Option<String>), String> {
    if let Some(password) = &work.password { backup_archive::validate_backup_password(password)?; }
    fs::create_dir_all(work.folder).map_err(|e| format!("DISK: {e}"))?;
    // Before the server starts its work: is there room for what it measured?
    if current(work.connection).await?.is_none_or(|e| text(&e, "state") != "ready" || (e.get("mine").and_then(|m| m.as_bool()) == Some(true) && of_another_copy(work, &e))) {
        let plan = plan(work.connection).await?;
        let wanted = |p: &Value| match &work.parts { Some(list) => list.iter().any(|x| x == text(p, "id")), None => p.get("default").and_then(|d| d.as_bool()) == Some(true) };
        let need = total_of(plan.get("parts").and_then(|p| p.as_array()).into_iter().flatten().filter(|p| wanted(p)).map(|p| number(p, "bytes")));
        // What a broken-off download left here is removed when the new files are ready.
        let freed = total_of(partials(work.folder).flat_map(|p| fs::read_dir(p).into_iter().flatten().flatten()).map(|f| length_of(&f.path())));
        room_for(work.folder, need.saturating_sub(freed))?;
    }
    let export = ready_export(work).await?;
    let id = text(&export, "id").to_string();
    if !safe_name(&id) { return Err("SERVER_ANSWER".into()); }
    let files = export.get("files").and_then(|f| f.as_array()).cloned().unwrap_or_default();
    if files.is_empty() { return Err("SERVER_ANSWER".into()); }
    let total = total_of(files.iter().map(|f| number(f, "bytes")));
    let partial = work.folder.join(format!("{id}.partial"));
    let finished: PathBuf = work.folder.join(&id);
    if finished.exists() { return Err("COPY_EXISTS".into()); }
    remove_other_partials(work.folder, &partial);
    fs::create_dir_all(&partial).map_err(|e| format!("DISK: {e}"))?;
    let have = total_of(files.iter().map(|f| if safe_name(text(f, "file")) { length_of(&partial.join(text(f, "file"))) } else { 0 }));
    let largest = files.iter().map(|f| number(f, "bytes")).max().unwrap_or(0);
    // A password needs room for one file twice: the open one goes after the encrypted one is whole.
    room_for(work.folder, total.saturating_sub(have).saturating_add(if work.password.is_some() { largest } else { 0 }))?;

    let mut kept = Vec::new();
    let mut before = 0u64;
    for file in &files {
        kept.push(fetch_file(work, &id, file, &partial, before, total).await?);
        before = before.saturating_add(number(file, "bytes"));
    }
    if let Some(password) = &work.password {
        for (n, file) in kept.iter_mut().enumerate() {
            stop_if(work.cancel)?;
            (work.progress)(Progress { step: "encrypt".into(), done: n as u64, total: files.len() as u64, part: None });
            encrypt_file(&partial, file, password)?;
        }
    }
    let record = CopyRecord {
        id: id.clone(), created_at: chrono::Utc::now().to_rfc3339(), base_url: work.connection.base_url.clone(),
        owner: work.connection.owner.clone(),
        parts: export.get("parts").and_then(|p| p.as_array()).into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string)).collect(),
        bytes: total_of(kept.iter().map(|f| f.bytes)), encrypted: work.password.is_some(), files: kept, imported_at: None,
    };
    let bytes = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    backup_archive::write_state(&partial.join(COPY_FILE), &bytes)?;
    fs::rename(&partial, &finished).map_err(|e| format!("DISK: {e}"))?;
    // The copy is whole here. The server removes its files by itself later if this does not reach it.
    let warning = remove_export(work.connection).await.err().map(|_| "SERVER_FILES_REMAIN".to_string());
    Ok((record, warning))
}

pub(super) fn room_for(folder: &Path, need: u64) -> Result<(), String> {
    let free = fs4::available_space(folder).map_err(|e| format!("DISK: {e}"))?;
    if need.saturating_add(DISK_RESERVE) > free { return Err(format!("DISK_FULL: {need} {free}")); }
    Ok(())
}
