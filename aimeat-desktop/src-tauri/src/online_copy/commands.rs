// What the page can ask for. One piece of work runs at a time (a permission, a copy or an import),
// its state is in online_status and goes to the page as `online-copy` events, and it goes on when
// the person leaves the page. The scheduled copy runs through the same function as the button.

use super::fetch::{self, Progress, Work};
use super::import::{self, Import, ImportReport};
use super::{api, approve, code_of, copies, copy_of, folder_beside, http_client, load, save, Connection, CopyRecord, Schedule, COPY_FILE};
use crate::backup_archive::{self, SecretString};
use crate::node_manager;
use chrono::{DateTime, Utc};
use reqwest::{Method, Url};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const EVENT: &str = "online-copy";
const APPROVAL_LIMIT: Duration = Duration::from_secs(300);
const PAUSE: Duration = Duration::from_secs(5);
/// How often the schedule is looked at, and how long a failed attempt is left alone.
const SCHEDULE_LOOK: Duration = Duration::from_secs(1800);
const RETRY_HOURS: i64 = 6;
pub(super) const SCHEDULE_DAYS: [u16; 3] = [1, 7, 30];

#[derive(Clone, Serialize)]
pub struct Running { pub kind: String, pub progress: Progress }

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);
/// The state file is read, changed and written back under this lock.
static STATE: Mutex<()> = Mutex::new(());

/// The connection as a page may see it: everything but the key.
#[derive(Serialize)]
pub struct ConnectionView { pub address: String, pub owner: String, pub name: String, pub connected_at: String }

#[derive(Serialize)]
pub struct OnlineStatus {
    pub connection: Option<ConnectionView>,
    pub parts: Option<Vec<String>>,
    pub schedule: Schedule,
    pub copies: Vec<CopyRecord>,
    pub folder: String,
    pub running: Option<Running>,
}

#[derive(Serialize)]
pub struct CopyMade { pub copy: CopyRecord, pub warning: Option<String> }

fn folder(app: &AppHandle) -> Result<PathBuf, String> { folder_beside(&node_manager::data_dir(app)?) }

fn change(app: &AppHandle, change: impl FnOnce(&mut super::Stored)) -> Result<(), String> {
    let _guard = STATE.lock().map_err(|e| e.to_string())?;
    let folder = folder(app)?;
    let mut stored = load(&folder)?;
    change(&mut stored);
    save(&folder, &stored)
}

fn connection(app: &AppHandle) -> Result<Connection, String> {
    load(&folder(app)?)?.connection.ok_or_else(|| "NOT_CONNECTED".into())
}

/// Holds the one place for work. Dropped, it frees the place and tells the page to read the status.
struct Busy(AppHandle);

impl Busy {
    fn begin(app: &AppHandle, kind: &str) -> Result<Self, String> {
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        if running.is_some() { return Err("BUSY".into()); }
        CANCEL.store(false, Ordering::SeqCst);
        *running = Some(Running { kind: kind.into(), progress: Progress::default() });
        drop(running);
        let _ = app.emit(EVENT, ());
        Ok(Self(app.clone()))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if let Ok(mut running) = RUNNING.lock() { *running = None; }
        let _ = self.0.emit(EVENT, ());
    }
}

/// Keeps the newest progress, and tells the page at most four times a second.
fn reporter(app: &AppHandle) -> impl Fn(Progress) + Send + Sync {
    let app = app.clone();
    let told: Mutex<(String, Option<Instant>)> = Mutex::new((String::new(), None));
    move |progress: Progress| {
        if let Ok(mut running) = RUNNING.lock() {
            if let Some(running) = running.as_mut() { running.progress = progress.clone(); }
        }
        if let Ok(mut told) = told.lock() {
            let due = told.0 != progress.step || told.1.is_none_or(|t| t.elapsed() > Duration::from_millis(250));
            if due {
                *told = (progress.step.clone(), Some(Instant::now()));
                let _ = app.emit(EVENT, &progress);
            }
        }
    }
}

#[tauri::command]
pub fn online_status(app: AppHandle) -> Result<OnlineStatus, String> {
    let folder = folder(&app)?;
    let stored = load(&folder)?;
    Ok(OnlineStatus {
        connection: stored.connection.map(|c| ConnectionView { address: c.base_url, owner: c.owner, name: c.name, connected_at: c.connected_at }),
        parts: stored.parts, schedule: stored.schedule, copies: copies(&folder),
        folder: folder.to_string_lossy().into_owned(),
        running: RUNNING.lock().map_err(|e| e.to_string())?.clone(),
    })
}

/// The address the key may be used at: https, or plain http on this computer alone.
pub(super) fn server_address(raw: &str) -> Result<String, String> {
    let base = crate::connectors::parse_address(raw)?.base_url;
    let url = Url::parse(&base).map_err(|_| "ADDRESS_INVALID")?;
    let host = url.host_str().unwrap_or("");
    let own = host == "localhost" || host.ends_with(".localhost") || host == "127.0.0.1" || host == "[::1]";
    if url.scheme() != "https" && !own { return Err("ADDRESS_INSECURE".into()); }
    Ok(base)
}

/// The Windows shell wants the call on the window's own thread, and this command is not on it.
fn open_in_browser(app: &AppHandle, url: &str) -> Result<(), String> {
    let (tell, told) = std::sync::mpsc::channel();
    let url = url.to_string();
    app.run_on_main_thread(move || { let _ = tell.send(crate::opener::open_url(&url)); }).map_err(|e| e.to_string())?;
    told.recv_timeout(Duration::from_secs(30)).map_err(|_| "Failed to open browser")?
}

#[tauri::command]
pub async fn online_connect(app: AppHandle, address: String, lang: String) -> Result<(), String> {
    let base = server_address(&address)?;
    let busy = Busy::begin(&app, "connect")?;
    if load(&folder(&app)?)?.connection.is_some() { return Err("ALREADY_CONNECTED".into()); }
    let made = approve::ask(&base, &lang, &CANCEL, APPROVAL_LIMIT, |url| open_in_browser(&app, url)).await?;
    change(&app, |s| { s.connection = Some(made); s.parts = None; })?;
    drop(busy);
    crate::desktop_lifecycle::show_main_window(&app);
    Ok(())
}

/// Forget the key here and at the server. True when the server could not be told: the person then
/// removes this computer on the server's own page.
#[tauri::command]
pub async fn online_disconnect(app: AppHandle) -> Result<bool, String> {
    let _busy = Busy::begin(&app, "disconnect")?;
    let connection = connection(&app)?;
    let told = api(&http_client()?, Method::DELETE, &connection.endpoint(""), Some(&connection.key), None).await;
    change(&app, |s| { s.connection = None; s.parts = None; s.schedule = Schedule::default(); })?;
    // A key the server refuses is removed there already.
    Ok(told.is_err_and(|e| code_of(&e) != "SIGNED_OUT"))
}

#[tauri::command]
pub async fn online_plan(app: AppHandle) -> Result<Value, String> { fetch::plan(&connection(&app)?).await }

async fn make(app: &AppHandle, parts: Option<Vec<String>>, password: Option<SecretString>) -> Result<CopyMade, String> {
    let _busy = Busy::begin(app, "copy")?;
    let (folder, connection, progress) = (folder(app)?, connection(app)?, reporter(app));
    let work = Work { folder: &folder, connection: &connection, parts, password, cancel: &CANCEL, progress: &progress, pause: PAUSE };
    let (copy, warning) = fetch::make_copy(&work).await?;
    Ok(CopyMade { copy, warning })
}

#[tauri::command]
pub async fn online_make_copy(app: AppHandle, parts: Vec<String>, password: Option<String>) -> Result<CopyMade, String> {
    let password = password.filter(|p| !p.is_empty()).map(SecretString::from);
    change(&app, |s| s.parts = Some(parts.clone()))?;
    let made = make(&app, Some(parts), password).await?;
    change(&app, |s| s.schedule.last_error = None)?;
    Ok(made)
}

#[tauri::command]
pub fn online_cancel() { CANCEL.store(true, Ordering::SeqCst); }

#[tauri::command]
pub fn online_delete_copy(app: AppHandle, id: String) -> Result<(), String> {
    let _busy = Busy::begin(&app, "delete")?;
    let (path, _) = copy_of(&folder(&app)?, &id)?;
    std::fs::remove_dir_all(path).map_err(|e| format!("DISK: {e}"))
}

#[tauri::command]
pub fn online_open_folder(app: AppHandle) -> Result<(), String> {
    let folder = folder(&app)?;
    backup_archive::private_folder(&folder)?;
    crate::opener::open_folder(&folder)
}

#[tauri::command]
pub fn online_set_schedule(app: AppHandle, enabled: bool, days: u16) -> Result<(), String> {
    if !SCHEDULE_DAYS.contains(&days) { return Err("SCHEDULE_DAYS".into()); }
    if enabled { connection(&app)?; }
    change(&app, |s| {
        s.schedule.enabled = enabled;
        s.schedule.days = days;
        s.schedule.last_attempt = None;
        s.schedule.last_error = None;
    })
}

#[tauri::command]
pub async fn online_import(app: AppHandle, id: String, port: u16, token: String, password: Option<String>) -> Result<ImportReport, String> {
    node_manager::ensure_own_node(port)?;
    let busy = Busy::begin(&app, "import")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = busy;
        let (path, mut record) = copy_of(&folder(&app)?, &id)?;
        let password = password.map(SecretString::from);
        let progress = reporter(&app);
        let report = import::run(&Import {
            folder: &path, record: &record, password: password.as_ref(), base_url: format!("http://127.0.0.1:{port}"),
            session: token, cancel: &CANCEL, progress: &progress, pause: PAUSE,
        })?;
        record.imported_at = Some(Utc::now().to_rfc3339());
        let bytes = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
        backup_archive::write_state(&path.join(COPY_FILE), &bytes)?;
        Ok(report)
    }).await.map_err(|e| e.to_string())?
}

// ── The schedule ────────────────────────────────────────────────────

fn since(now: DateTime<Utc>, text: Option<&str>) -> Option<chrono::Duration> {
    text.and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| now - t.with_timezone(&Utc))
}

/// Whether a scheduled copy is due: the newest copy is old enough, and no attempt failed just now.
/// A time in the future is a clock that was changed, and counts as long ago.
pub(super) fn due(now: DateTime<Utc>, schedule: &Schedule, newest: Option<&str>) -> bool {
    let old = |text: Option<&str>, limit: chrono::Duration| since(now, text).is_none_or(|age| age >= limit || age < chrono::Duration::zero());
    schedule.enabled && old(newest, chrono::Duration::days(schedule.days.into()))
        && old(schedule.last_attempt.as_deref(), chrono::Duration::hours(RETRY_HOURS))
}

fn scheduled_look(app: &AppHandle) -> Result<(), String> {
    let folder = folder(app)?;
    let stored = load(&folder)?;
    let Some(connection) = stored.connection else { return Ok(()) };
    let newest = copies(&folder).into_iter().find(|c| c.base_url == connection.base_url && c.owner == connection.owner).map(|c| c.created_at);
    if !due(Utc::now(), &stored.schedule, newest.as_deref()) { return Ok(()); }
    let outcome = tauri::async_runtime::block_on(make(app, stored.parts, None));
    // Other work was going on: this was no attempt, and the next look tries again.
    if outcome.as_ref().is_err_and(|e| e == "BUSY") { return Ok(()); }
    change(app, |s| {
        s.schedule.last_attempt = Some(Utc::now().to_rfc3339());
        s.schedule.last_error = outcome.err();
    })?;
    let _ = app.emit(EVENT, ());
    Ok(())
}

/// Started once with the app. It does nothing while the schedule is off.
pub fn start_schedule(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            // An unreadable state is shown by online_status when the person opens the page.
            let _ = scheduled_look(&app);
            std::thread::sleep(SCHEDULE_LOOK);
        }
    });
}
