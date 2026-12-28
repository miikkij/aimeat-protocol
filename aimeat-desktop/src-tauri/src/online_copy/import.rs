// Bringing a copy into the AIMEAT on this computer, through the same REST endpoints a person's own
// programs use. NOTHING THAT IS ALREADY THERE IS REPLACED: an existing file, app or note stays as it
// is and is counted as kept, so the import can be run again after a break.
//
// THE ORDER. Files first, because a note may refer to a file; then the newest version of each app;
// then the notes. What this AIMEAT has no place for stays in the copy and is counted: the notes of
// shared places, the apps' own spaces, what outside apps stored, and everything in account.json but
// its lists of files and apps (messages, tasks, bookkeeping).
//
// WHAT AN ITEM KEEPS. An app keeps its limit on who may open it when this AIMEAT can keep it, and a
// note ends when it would have ended online. A copy from before the server named these two is
// imported without them, and the report says so.
//
// WHAT AN AGENT HELD goes to the agent of the same name here, or to the person under
// `imported.<agent>.` (a note) or `imported/<agent>/` (a file).
//
// The page's sign-in lasts under an hour and an import may last longer, so it starts by making an
// access token of its own and ends by revoking it.

use super::fetch::Progress;
use super::{api, code_of, local_client, total_of, CopyRecord};
use crate::backup_archive::{self, ArchiveReader, SecretString};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const TOKEN_LABEL: &str = "AIMEAT Desktop: import of a copy";
const TOKEN_SECONDS: u64 = 48 * 3600;
/// Notes sent in one request, by count and by size (the server reads at most 5 MB of JSON).
const BATCH: usize = 200;
const BATCH_BYTES: usize = 2 * 1024 * 1024;
/// The server takes an app file of at most 30 MB from a backup.
const MAX_APP: u64 = 30 * 1024 * 1024;
/// The longest line of a notes file that is read. The server reads at most 5 MB of JSON in one
/// request, so it takes no note of this length, however its characters are written.
pub(super) const MAX_NOTE_LINE: usize = 64 * 1024 * 1024;
const MAX_PROBLEMS: usize = 200;
/// Waits for a busy server before giving up: ten minutes together.
const MAX_WAITS: u32 = 120;

type Zip = zip::ZipArchive<ArchiveReader>;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Count { pub added: u64, pub kept: u64, pub failed: u64 }

#[derive(Clone, Debug, Serialize)]
pub struct Problem { pub what: String, pub name: String, pub reason: String }

#[derive(Clone, Debug, Default, Serialize)]
pub struct ImportReport {
    pub notes: Count,
    pub files: Count,
    pub apps: Count,
    /// Notes of shared places (organisms), which exist only on the server they are on.
    pub shared_notes_left: u64,
    /// Settings, waiting jobs and notifications of the online server: they stay in the copy.
    pub server_records_left: u64,
    pub app_spaces_left: bool,
    /// Outside apps connected to the online account: what they stored there stays in the copy.
    pub outside_apps_left: Vec<String>,
    /// Notes whose time had run out: online they are deleted, so they stay in the copy.
    pub notes_ended: u64,
    /// The copy is from before the server said when a note ends, so the notes came without an end.
    pub note_ends_unknown: bool,
    /// Agents of the account that are not here: what they held is under `imported`.
    pub agents_not_here: Vec<String>,
    /// Apps that had an access code: they got a new one, shown in each app's settings.
    pub apps_with_new_code: Vec<String>,
    /// Apps only some people could open online, where this server cannot keep that limit.
    pub apps_access_not_kept: Vec<String>,
    /// Apps in a copy from before the server said who may open an app.
    pub apps_access_unknown: Vec<String>,
    pub problems: Vec<Problem>,
    pub problems_left_out: u64,
}

impl ImportReport {
    fn problem(&mut self, what: &str, name: &str, reason: &str) {
        if self.problems.len() < MAX_PROBLEMS {
            self.problems.push(Problem { what: what.into(), name: name.into(), reason: reason.into() });
        } else { self.problems_left_out += 1; }
    }

    fn outside_app(&mut self, app: &str) {
        if !self.outside_apps_left.iter().any(|a| a == app) { self.outside_apps_left.push(app.into()); }
    }
}

pub struct Import<'a> {
    pub folder: &'a Path,
    pub record: &'a CopyRecord,
    pub password: Option<&'a SecretString>,
    pub base_url: String,
    /// The page's own sign-in, used to make and to revoke the import's token.
    pub session: String,
    pub cancel: &'a AtomicBool,
    pub progress: &'a (dyn Fn(Progress) + Send + Sync),
    pub pause: Duration,
}

/// The two lists of account.json that name what the ZIP entries are. The rest is not read.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Account { ghii: Option<Ghii>, storage_files: Vec<FileFacts>, agents: Vec<AgentFacts>, published_apps: Vec<AppFacts> }
#[derive(Default, Deserialize)]
#[serde(default)]
struct Ghii { ghii: String }
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
struct FileFacts { key: String, mime_type: Option<String>, visibility: Option<String> }
#[derive(Default, Deserialize)]
#[serde(default)]
struct AgentFacts { gaii: String, storage_files: Vec<FileFacts> }
#[derive(Default, Deserialize)]
#[serde(default)]
struct AppFacts {
    owner_gaii: String, filename: String, name: Option<String>, description: Option<String>,
    latest_version: u64, mime_type: Option<String>, protected_by_access_code: bool, created_at: Option<String>,
    /// Who may open it. None in a copy from before the server named it.
    access: Option<String>,
}

struct Session<'a> { work: &'a Import<'a>, client: reqwest::Client, token: String, done: u64, total: u64 }

impl Session<'_> {
    /// One request. A busy server is waited for; every other refusal is the caller's to count.
    fn call(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value, String> {
        self.patiently(|| tauri::async_runtime::block_on(
            api(&self.client, method.clone(), &format!("{}{path}", self.work.base_url), Some(&self.token), body)))
    }

    fn patiently<T>(&self, attempt: impl Fn() -> Result<T, String>) -> Result<T, String> {
        let mut waits = 0;
        loop {
            stop_if(self.work.cancel)?;
            match attempt() {
                Err(e) if code_of(&e) == "SERVER_BUSY" && waits < MAX_WAITS => {
                    waits += 1;
                    std::thread::sleep(self.work.pause);
                }
                other => return other,
            }
        }
    }

    fn send_bytes(&self, method: Method, path: &str, mime: &str, bytes: &[u8]) -> Result<Value, String> {
        self.patiently(|| tauri::async_runtime::block_on(async {
            let response = self.client.request(method.clone(), format!("{}{path}", self.work.base_url))
                .bearer_auth(&self.token).header("Content-Type", mime).timeout(Duration::from_secs(1800))
                .body(bytes.to_vec()).send().await.map_err(|_| "SERVER_UNREACHABLE")?;
            let status = response.status().as_u16();
            if [429, 502, 503, 504].contains(&status) { return Err("SERVER_BUSY".to_string()); }
            let answer: Value = response.json().await.map_err(|_| "SERVER_ANSWER")?;
            if (200..300).contains(&status) { return Ok(answer); }
            // The upload address answers `message` at the top, the other endpoints under `error`.
            let message = answer.pointer("/error/message").or_else(|| answer.get("message")).and_then(|m| m.as_str());
            Err(message.map(str::to_string).unwrap_or_else(|| format!("HTTP {status}")))
        }))
    }

    fn step(&mut self, part: &str, bytes: u64) {
        self.done = self.done.saturating_add(bytes);
        (self.work.progress)(Progress { step: "import".into(), done: self.done.min(self.total), total: self.total, part: Some(part.into()) });
    }
}

fn stop_if(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) { Err("CANCELLED".into()) } else { Ok(()) }
}

/// Errors that end the import. Everything else is about one item, which is counted, and the rest goes on.
fn ends_it(error: &str) -> bool {
    ["CANCELLED", "SERVER_UNREACHABLE", "SERVER_BUSY", "SIGNED_OUT"].contains(&code_of(error))
}

/// The server's rule for a stored key as a path in the ZIP (services/owner-export/build.ts safePath).
pub(super) fn safe_path(key: &str) -> String {
    let parts: Vec<String> = key.split('/').filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .map(|s| s.chars().map(|c| if (c as u32) < 0x20 || "\\:*?\"<>|".contains(c) { '_' } else { c }).collect()).collect();
    if parts.is_empty() { "_".into() } else { parts.join("/") }
}

/// The server's rule for an agent's folder name (agentLabel in the same file).
fn agent_label(gaii: &str) -> String {
    let name: String = gaii.split('#').next().unwrap_or("").chars()
        .map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    if name.is_empty() { "agent".into() } else { name }
}

/// A level that means something here: a group or a shared place of the server does not.
fn level(visibility: Option<&str>) -> &str {
    match visibility { Some(v @ ("private" | "owner" | "members" | "public")) => v, _ => "private" }
}

pub fn run(work: &Import) -> Result<ImportReport, String> {
    (work.progress)(Progress { step: "import".into(), ..Default::default() });
    let mut volumes = Vec::new();
    for file in &work.record.files {
        stop_if(work.cancel)?;
        volumes.push(backup_archive::open_zip(&work.folder.join(&file.file), if file.encrypted { work.password } else { None })?);
    }
    let account = read_account(&mut volumes)?;
    let client = local_client()?;
    let made = tauri::async_runtime::block_on(api(&client, Method::POST, &format!("{}/v1/access/tokens", work.base_url),
        Some(&work.session), Some(&json!({ "label": TOKEN_LABEL, "grant_owner": true, "expires_in": TOKEN_SECONDS }))))?;
    let value = |name: &str| made.pointer(&format!("/data/{name}")).and_then(|v| v.as_str()).map(str::to_string).ok_or("SERVER_ANSWER");
    let (token, token_id) = (value("token")?, value("id")?);

    let total = total_of(volumes.iter_mut().map(bytes_to_import));
    let mut session = Session { work, client, token, done: 0, total };
    let outcome = bring_in(&mut session, &mut volumes, &account);
    // The import's own token revokes itself: the page's sign-in may have ended meanwhile.
    let revoked = tauri::async_runtime::block_on(api(&session.client, Method::DELETE,
        &format!("{}/v1/access/tokens/{token_id}", work.base_url), Some(&session.token), None));
    let mut report = outcome?;
    if let Err(e) = revoked { report.problem("token", TOKEN_LABEL, &e); }
    Ok(report)
}

fn bytes_to_import(zip: &mut Zip) -> u64 {
    total_of((0..zip.len()).filter_map(|i| zip.by_index_raw(i).ok().map(|e| (e.name().unwrap_or_default().into_owned(), e.size())))
        .filter(|(name, _)| name.starts_with("files/") || name.starts_with("memories/")).map(|(_, size)| size))
}

fn read_account(volumes: &mut [Zip]) -> Result<Account, String> {
    for zip in volumes {
        if let Ok(entry) = zip.by_name("account.json") {
            return serde_json::from_reader(BufReader::new(entry)).map_err(|_| "COPY_UNREADABLE".into());
        }
    }
    Err("COPY_UNREADABLE".into())
}

fn bring_in(session: &mut Session, volumes: &mut [Zip], account: &Account) -> Result<ImportReport, String> {
    let mut report = ImportReport::default();
    let here = agents_here(session)?;
    for agent in &account.agents {
        let label = agent_label(&agent.gaii);
        if !here.contains_key(&label) && !report.agents_not_here.contains(&label) { report.agents_not_here.push(label); }
    }
    import_files(session, volumes, account, &mut report)?;
    import_apps(session, volumes, account, &mut report)?;
    import_notes(session, volumes, &here, &mut report)?;
    report.app_spaces_left = volumes.iter().any(|z| z.file_names().flatten().any(|n| n.starts_with("app-spaces/")));
    Ok(report)
}

/// The account's agents on this computer, by the name their folder has in a copy.
fn agents_here(session: &Session) -> Result<HashMap<String, String>, String> {
    let answer = session.call(Method::GET, "/v1/agents", None)?;
    Ok(answer.pointer("/data/agents").and_then(|a| a.as_array()).into_iter().flatten()
        .filter_map(|a| a.get("gaii").and_then(|g| g.as_str())).map(|g| (agent_label(g), g.to_string())).collect())
}

// ── Files ───────────────────────────────────────────────────────────

fn import_files(session: &mut Session, volumes: &mut [Zip], account: &Account, report: &mut ImportReport) -> Result<(), String> {
    // ZIP entry → (the key here, its facts). Two keys can have one entry name: then neither is certain.
    let mut facts: HashMap<String, Option<(String, FileFacts)>> = HashMap::new();
    let mut note = |entry: String, key: String, f: &FileFacts| {
        facts.entry(entry).and_modify(|v| *v = None).or_insert_with(|| Some((key, f.clone())));
    };
    for f in &account.storage_files { note(format!("files/you/{}", safe_path(&f.key)), f.key.clone(), f); }
    for a in &account.agents {
        let label = agent_label(&a.gaii);
        for f in &a.storage_files { note(format!("files/agents/{label}/{}", safe_path(&f.key)), format!("imported/{label}/{}", f.key), f); }
    }
    let listed = session.call(Method::GET, "/v1/storage", None)?;
    let present: HashSet<&str> = listed.pointer("/data/files").and_then(|f| f.as_array()).into_iter().flatten()
        .filter_map(|f| f.get("key").and_then(|k| k.as_str())).collect();

    for zip in volumes {
        for i in 0..zip.len() {
            stop_if(session.work.cancel)?;
            let mut entry = zip.by_index(i).map_err(|_| "COPY_UNREADABLE")?;
            let (name, size) = (entry.name().map_err(|_| "COPY_UNREADABLE")?.into_owned(), entry.size());
            if !name.starts_with("files/") || entry.is_dir() { continue; }
            if let Some((app, _)) = name.strip_prefix("files/outside-apps/").and_then(|rest| rest.split_once('/')) {
                report.outside_app(app);
                session.step("files", size);
                continue;
            }
            let Some(Some((key, about))) = facts.get(&name) else {
                report.files.failed += 1;
                report.problem("file", &name, "NAME_NOT_CERTAIN");
                session.step("files", size);
                continue;
            };
            if present.contains(key.as_str()) { report.files.kept += 1; session.step("files", size); continue; }
            // The server says how large a file it takes before the file is unpacked into memory. The
            // ZIP reader itself refuses an entry that unpacks past the size it declares.
            let sent = upload_place(session, key, about).and_then(|place| {
                if place.limit.is_some_and(|limit| size > limit) { return Err("TOO_LARGE".into()); }
                let mut bytes = Vec::with_capacity(size.min(64 * 1024 * 1024) as usize);
                entry.read_to_end(&mut bytes).map_err(|_| "COPY_UNREADABLE")?;
                session.send_bytes(Method::PUT, &place.path, &place.mime, &bytes).map(|_| ())
            });
            match sent {
                Ok(()) => report.files.added += 1,
                Err(e) if e == "COPY_UNREADABLE" => return Err(e),
                Err(e) if ends_it(&e) => return Err(e),
                Err(e) => { report.files.failed += 1; report.problem("file", key, &e); }
            }
            session.step("files", size);
        }
    }
    Ok(())
}

/// Where the server takes one file, and the most bytes it takes there when it says so.
struct Place { path: String, mime: String, limit: Option<u64> }

/// An upload address, which takes the bytes of every type as they are.
fn upload_place(session: &Session, key: &str, about: &FileFacts) -> Result<Place, String> {
    let mime = about.mime_type.as_deref().filter(|m| !m.is_empty() && m.is_ascii()).unwrap_or("application/octet-stream");
    let asked = session.call(Method::POST, "/v1/storage", Some(&json!({
        "mode": "presigned", "key": key, "mime_type": mime, "visibility": level(about.visibility.as_deref()),
    })))?;
    let address = asked.pointer("/data/upload_url").and_then(|u| u.as_str()).and_then(|u| Url::parse(u).ok()).ok_or("SERVER_ANSWER")?;
    Ok(Place { path: address.path().into(), mime: mime.into(), limit: asked.pointer("/data/max_size_bytes").and_then(|n| n.as_u64()) })
}

// ── Apps ────────────────────────────────────────────────────────────

fn import_apps(session: &mut Session, volumes: &mut [Zip], account: &Account, report: &mut ImportReport) -> Result<(), String> {
    let ghii = account.ghii.as_ref().map(|g| g.ghii.as_str()).unwrap_or("");
    for app in &account.published_apps {
        stop_if(session.work.cancel)?;
        let owner = if app.owner_gaii == ghii { "you".to_string() } else { format!("agents/{}", agent_label(&app.owner_gaii)) };
        let name = safe_path(&app.filename);
        let path = format!("apps/{owner}/{name}/v{}/{name}", app.latest_version);
        let mut code = None;
        for zip in volumes.iter_mut() {
            let Ok(mut entry) = zip.by_name(&path) else { continue };
            if entry.size() > MAX_APP { break; }
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(|_| "COPY_UNREADABLE")?;
            code = Some(bytes);
            break;
        }
        let Some(code) = code else {
            // The person may have left the apps' code out of the copy: then there is nothing to say.
            if session.work.record.parts.iter().any(|p| p == "app_code") {
                report.apps.failed += 1;
                report.problem("app", &app.filename, "NOT_IN_COPY");
            }
            continue;
        };
        match restore_app(session, app, &code) {
            Ok(answer) => {
                let list = |n: &str| answer.pointer(&format!("/data/{n}")).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                if !list("apps_created").is_empty() {
                    report.apps.added += 1;
                    if app.access.is_none() { report.apps_access_unknown.push(app.filename.clone()); }
                }
                else if !list("apps_skipped").is_empty() { report.apps.kept += 1; }
                else { report.apps.failed += 1; }
                for e in list("errors") { report.problem("app", &app.filename, e.get("message").and_then(|m| m.as_str()).unwrap_or("")); }
                if !list("access_codes").is_empty() { report.apps_with_new_code.push(app.filename.clone()); }
                if !list("access_not_kept").is_empty() { report.apps_access_not_kept.push(app.filename.clone()); }
            }
            Err(e) if ends_it(&e) => return Err(e),
            Err(e) => { report.apps.failed += 1; report.problem("app", &app.filename, &e); }
        }
        session.step("apps", 0);
    }
    Ok(())
}

/// One app as the ZIP the server's own app backup is, so the server decides what it always decides.
fn restore_app(session: &Session, app: &AppFacts, code: &[u8]) -> Result<Value, String> {
    let file = &app.filename;
    let extension = if file.to_ascii_lowercase().ends_with(".html") { "html" } else { "bin" };
    let version = format!("versions/v{}.{extension}", app.latest_version);
    let about = json!({
        "filename": file, "name": app.name.as_deref().unwrap_or(file), "protected": app.protected_by_access_code,
        // The server keeps a limit it can keep and names the app when it cannot (`access_not_kept`).
        "access": app.access,
        "versions": [{
            "version": app.latest_version, "file": version, "size": code.len(), "createdAt": app.created_at,
            "mimeType": app.mime_type.as_deref().unwrap_or("text/html"),
            "manifest": { "name": app.name.as_deref().unwrap_or(file), "description": app.description.as_deref().unwrap_or(""),
                "version": "1.0.0", "category": "tool", "tags": [], "authorDisplay": "", "usesCortex": [] },
        }],
    });
    let manifest = json!({ "aimeatAppsBackup": "1.0", "exportedAt": session.work.record.created_at,
        "source": { "nodeId": session.work.record.base_url, "owner": session.work.record.owner },
        "apps": [{ "filename": file, "folder": format!("apps/{file}") }], "extensions": [] });
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    // Stored as it is: the server refuses an entry packed more than 200 times smaller.
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, bytes) in [("backup-manifest.json".to_string(), manifest.to_string().into_bytes()),
        (format!("apps/{file}/app.json"), about.to_string().into_bytes()), (format!("apps/{file}/{version}"), code.to_vec())] {
        zip.start_file(name, stored).and_then(|_| Ok(zip.write_all(&bytes)?)).map_err(|e| e.to_string())?;
    }
    let bytes = zip.finish().map_err(|e| e.to_string())?.into_inner();
    let seen = session.send_bytes(Method::POST, "/v1/apps/backup/inspect", "application/zip", &bytes)?;
    let ticket = seen.pointer("/data/backup_token").and_then(|t| t.as_str()).ok_or("SERVER_ANSWER")?;
    session.call(Method::POST, "/v1/apps/backup/restore", Some(&json!({
        "backup_token": ticket, "selections": [{ "filename": file, "conflict": "skip" }] })))
}

// ── Notes ───────────────────────────────────────────────────────────

/// Whose notes an entry holds: the person's (None) or the agent's with this folder name.
fn holder_of(entry: &str) -> Option<Option<String>> {
    let name = entry.strip_prefix("memories/")?.strip_suffix(".ndjson")?;
    // `you-0001`, `agents/<name>-0001`
    let (name, number) = name.rsplit_once('-')?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) { return None; }
    if name == "you" { return Some(None); }
    name.strip_prefix("agents/").map(|a| Some(a.to_string()))
}

/// The outside app whose notes an entry holds: `memories/outside-apps/<name>-0001.ndjson`.
fn outside_app_of(entry: &str) -> Option<&str> {
    Some(entry.strip_prefix("memories/outside-apps/")?.strip_suffix(".ndjson")?.rsplit_once('-')?.0)
}

/// The end of a note, as the hours it has left. A lifetime counts from the note's creation online,
/// and here the note is created now.
#[derive(Debug, PartialEq)]
enum End { None, In(f64), Passed }

fn end_of(record: &Value) -> End {
    let Some(hours) = record.get("ttl_hours").and_then(|h| h.as_f64()).filter(|h| *h > 0.0) else { return End::None };
    let age = record.get("created_at").and_then(|c| c.as_str()).and_then(|c| chrono::DateTime::parse_from_rfc3339(c).ok())
        .map(|made| (chrono::Utc::now() - made.with_timezone(&chrono::Utc)).num_seconds().max(0) as f64 / 3600.0);
    let left = hours - age.unwrap_or(0.0);
    if left > 0.0 { End::In(left) } else { End::Passed }
}

/// The next line, or its first part and `false` when it is longer than `limit`: then the rest of it
/// is read past and not held in memory.
fn next_line(reader: &mut impl BufRead, limit: usize) -> std::io::Result<(Vec<u8>, bool)> {
    let mut line = Vec::new();
    reader.by_ref().take(limit as u64 + 1).read_until(b'\n', &mut line)?;
    if line.len() <= limit || line.ends_with(b"\n") { return Ok((line, true)); }
    reader.skip_until(b'\n')?;
    Ok((line, false))
}

fn import_notes(session: &mut Session, volumes: &mut [Zip], here: &HashMap<String, String>, report: &mut ImportReport) -> Result<(), String> {
    for zip in volumes {
        for i in 0..zip.len() {
            let entry = zip.by_index(i).map_err(|_| "COPY_UNREADABLE")?;
            let file = entry.name().map_err(|_| "COPY_UNREADABLE")?.into_owned();
            if let Some(app) = outside_app_of(&file) {
                report.outside_app(app);
                session.step("notes", entry.size());
                continue;
            }
            let Some(holder) = holder_of(&file) else { continue };
            let agent = holder.as_ref().and_then(|h| here.get(h)).cloned();
            let prefix = match (&holder, &agent) { (Some(h), None) => format!("imported.{h}."), _ => String::new() };
            let mut reader = BufReader::with_capacity(256 * 1024, entry);
            let (mut batch, mut size) = (Vec::new(), 0);
            loop {
                let (line, whole) = next_line(&mut reader, MAX_NOTE_LINE).map_err(|_| "COPY_UNREADABLE")?;
                if !whole {
                    report.notes.failed += 1;
                    report.problem("note", &file, "TOO_LARGE");
                    continue;
                }
                let read = line.len();
                if (read == 0 || batch.len() >= BATCH || size + read > BATCH_BYTES) && !batch.is_empty() {
                    send_notes(session, std::mem::take(&mut batch), agent.as_deref(), report)?;
                    session.step("notes", size as u64);
                    size = 0;
                }
                if read == 0 { break; }
                size += read;
                if line.trim_ascii().is_empty() { continue; }
                let mut record: Value = serde_json::from_slice(&line).map_err(|_| "COPY_UNREADABLE")?;
                let key = record.get("key").and_then(|k| k.as_str()).unwrap_or("").to_string();
                if key.starts_with("organism.") { report.shared_notes_left += 1; continue; }
                if record.get("ttl_hours").is_none() { report.note_ends_unknown = true; }
                let hours = match end_of(&record) {
                    End::Passed => { report.notes_ended += 1; continue; }
                    End::In(hours) => Some(hours),
                    End::None => None,
                };
                let mut take = |name: &str| record.get_mut(name).map(Value::take).unwrap_or(Value::Null);
                let (value, tags, visibility) = (take("value"), take("tags"), take("visibility"));
                batch.push(json!({ "key": format!("{prefix}{key}"), "value": value, "tags": tags, "visibility": level(visibility.as_str()), "ttl_hours": hours }));
            }
            session.step("notes", size as u64);
        }
    }
    Ok(())
}

fn send_notes(session: &Session, entries: Vec<Value>, agent: Option<&str>, report: &mut ImportReport) -> Result<(), String> {
    let count = entries.len() as u64;
    let first = entries[0].get("key").and_then(|k| k.as_str()).unwrap_or("").to_string();
    let mut body = json!({ "entries": entries, "mode": "skip", "content_only": true });
    if let Some(agent) = agent { body["agent"] = agent.into(); }
    match session.call(Method::POST, "/v1/memory/import", Some(&body)) {
        Ok(answer) => {
            let data = answer.get("data").cloned().unwrap_or(Value::Null);
            let number = |n: &str| data.get(n).and_then(|v| v.as_u64()).unwrap_or(0);
            report.notes.added += number("created");
            report.notes.kept += number("skipped");
            report.server_records_left += number("left_out");
            for f in data.get("failed").and_then(|f| f.as_array()).into_iter().flatten() {
                let word = |n: &str| f.get(n).and_then(|v| v.as_str()).unwrap_or("");
                report.notes.failed += 1;
                report.problem("note", word("key"), word("reason"));
            }
            Ok(())
        }
        Err(e) if ends_it(&e) => Err(e),
        // One large note can be too large for this server's JSON limit: the rest of the batch goes alone.
        Err(_) if count > 1 => {
            let half = body["entries"].as_array_mut().map(|a| (a.split_off(a.len() / 2), std::mem::take(a))).unwrap_or_default();
            send_notes(session, half.1, agent, report)?;
            send_notes(session, half.0, agent, report)
        }
        Err(e) => { report.notes.failed += 1; report.problem("note", &first, &e); Ok(()) }
    }
}
