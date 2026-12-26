// AIMEAT Desktop: Claude Desktop's ordinary chat and the AIMEAT on this computer, with one button.
//
// Claude Desktop reads only programs from its settings file, never an address: with a `url` in it, it
// drops the whole list. So the entry names a program, the connector (`aimeat connect serve`) that
// ships inside this app, run by this app's own Node. The person installs nothing and opens no
// command line. They allow the connection in the browser, as for every other AI tool.
//
// WHERE THINGS ARE. `~/.aimeat-desktop/claude/<host-port>/` holds the permission (`home-<account>`, the
// connector's own folder) and connection.json. Each account has a folder of its own, because the
// connector refuses to choose between two accounts in one; `~/.aimeat-desktop/claude/` holds a copy of Node. They
// are in the home folder and not in AppData, because Windows can give a packaged Claude Desktop, and
// every program it starts, a private view of AppData.
//
// WHY A COPY OF NODE. Windows locks a program file while it runs, and Claude Desktop keeps the
// connector running. With the app's own node.exe in the entry, no update of this app could replace it.
use super::{address_is_this_computer, check_for_a_tool, config, is_same_node, parse_address, ConnectorAddress, ConnectorEntry, CONFIG_WRITE};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const KEY: &str = "mcpServers";
const AGENT: &str = "claude-desktop";
const HOME: &str = "home-";
const EVENT: &str = "claude-connect";
/// The line the connector writes for a program that reads its output (src/cli/connect/auth-events.ts).
const EVENT_LINE: &str = "AIMEAT-EVENT ";
/// The request itself is open for longer, but nobody waits at a button for half an hour.
const APPROVAL_LIMIT: Duration = Duration::from_secs(600);

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
/// Held while the copy of Node is written or removed.
static NODE_FILES: Mutex<()> = Mutex::new(());

/// The program Claude Desktop is to start: Node, and the server's entry file.
#[derive(Clone, Debug)]
pub(super) struct Program { pub node: PathBuf, pub entry: PathBuf }

/// The two places this module writes to. Tests give their own.
#[derive(Clone, Debug)]
pub(super) struct Place { pub root: PathBuf, pub settings: PathBuf }

#[derive(Serialize, Deserialize)]
struct Connection { address: String }

/// The folders Windows keeps for a Claude Desktop installed as a package. Empty for the other kinds.
fn packages(local_app_data: Option<PathBuf>) -> Vec<PathBuf> {
    let found = local_app_data.and_then(|local| fs::read_dir(local.join("Packages")).ok());
    found.into_iter().flatten().flatten().filter(|p| p.file_name().to_string_lossy().starts_with("Claude_")).map(|p| p.path()).collect()
}

/// Where Claude Desktop keeps its settings. A packaged install can have a private AppData folder, and
/// when that one holds a Claude folder, it is the one the program reads.
/// aimeat/src/cli/connect/clients/claude.ts applies the same rule.
fn settings_folder(app_data: Option<PathBuf>, local_app_data: Option<PathBuf>) -> Option<PathBuf> {
    packages(local_app_data).into_iter().map(|p| p.join("LocalCache").join("Roaming").join("Claude")).find(|p| p.is_dir())
        .or_else(|| app_data.map(|d| d.join("Claude")))
}

fn local_app_data() -> Option<PathBuf> { if cfg!(windows) { super::env_dir("LOCALAPPDATA") } else { None } }

pub(super) fn installed() -> bool {
    settings_folder(super::app_data_dir(), local_app_data()).is_some_and(|d| d.exists()) || !packages(local_app_data()).is_empty()
}

pub(super) fn place() -> Option<Place> {
    let settings = settings_folder(super::app_data_dir(), local_app_data())?.join("claude_desktop_config.json");
    // A Desktop started with its own data folder (a review or a test) keeps this in it too.
    let base = super::env_dir("AIMEAT_DESKTOP_DATA_DIR").or_else(super::home_dir)?;
    Some(Place { root: base.join(".aimeat-desktop").join("claude"), settings })
}

/// The app's own files, when they are at an address that lasts. A Linux AppImage and a macOS app
/// opened from its download run from a folder that is another one after the next start.
fn program(app: &AppHandle) -> Result<Program, String> {
    let (node, entry, _) = crate::node_manager::diagnostic_runtime(app)?;
    if !entry.is_file() || passing_folder(&entry) || std::env::var_os("APPIMAGE").is_some() { return Err("CLAUDE_APP_MOVES".into()); }
    let entry = fs::canonicalize(&entry).map(crate::node_manager::strip_verbatim).unwrap_or(entry);
    Ok(Program { node, entry })
}

fn passing_folder(path: &Path) -> bool {
    path.components().any(|c| matches!(c.as_os_str().to_str(), Some("AppTranslocation")) || c.as_os_str().to_string_lossy().starts_with(".mount_"))
}

fn slug(address: &ConnectorAddress) -> Option<String> {
    let url = Url::parse(&address.base_url).ok()?;
    let host: String = url.host_str()?.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    Some(format!("{}-{}", host.trim_matches('-'), url.port_or_known_default()?))
}

/// The connector's folder for one account. The name is typed by a person, so a digest stands for it.
fn account_home(folder: &Path, owner: &str) -> PathBuf {
    let digest = Sha256::digest(owner.to_lowercase().as_bytes());
    folder.join(format!("{HOME}{}", digest[..8].iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

fn is_home(path: &Path) -> bool { path.file_name().is_some_and(|n| n.to_string_lossy().starts_with(HOME)) }

fn node_copy(place: &Place) -> PathBuf { place.root.join(if cfg!(windows) { "node.exe" } else { "node" }) }

fn same_bytes(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (mut a, mut b) = (fs::File::open(a)?, fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() { return Ok(false); }
    let (mut left, mut right) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let read = a.read(&mut left)?;
        if read == 0 { return Ok(true); }
        b.read_exact(&mut right[..read])?;
        if left[..read] != right[..read] { return Ok(false); }
    }
}

/// Puts the app's Node beside the connection, or the newer one after an update. Windows lets a running
/// program be renamed but not replaced, so an old copy in use steps aside and goes at a later start.
pub(super) fn keep_node(place: &Place, node: &Path) -> Result<PathBuf, String> {
    // Development runs `node` from the PATH, and that one is no file of this app.
    if !node.is_absolute() { return Ok(node.to_path_buf()); }
    let failed = |e: std::io::Error| format!("CLAUDE_FILES: {e}");
    let _one = NODE_FILES.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(&place.root).map_err(failed)?;
    let copy = node_copy(place);
    drop_passing_copies(place);
    if copy.is_file() && same_bytes(node, &copy).unwrap_or(false) { return Ok(copy); }
    let stamp = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0);
    let fresh = place.root.join(format!("new-node-{stamp}"));
    if let Err(e) = fs::copy(node, &fresh) { let _ = fs::remove_file(&fresh); return Err(failed(e)); }
    if copy.exists() {
        if let Err(e) = fs::rename(&copy, place.root.join(format!("old-node-{stamp}"))) { let _ = fs::remove_file(&fresh); return Err(failed(e)); }
    }
    fs::rename(&fresh, &copy).map_err(failed)?;
    Ok(copy)
}

/// The copies that stepped aside, and the ones a crash or a closed app left half written.
fn drop_passing_copies(place: &Place) {
    for file in fs::read_dir(&place.root).into_iter().flatten().flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if name.starts_with("old-node-") || name.starts_with("new-node-") { let _ = fs::remove_file(file.path()); }
    }
}

/// For when no connection is left. Windows refuses this while Claude Desktop still runs the copy, and
/// then the next start of this app does it.
fn drop_node(place: &Place) {
    let _one = NODE_FILES.lock().unwrap_or_else(|e| e.into_inner());
    drop_passing_copies(place);
    let _ = fs::remove_file(node_copy(place));
    let _ = fs::remove_dir(&place.root); // only an empty folder goes
}

/// Removes the accounts' folders in `folder`, except the ones in `keep`.
fn drop_homes(folder: &Path, keep: &[PathBuf]) {
    for item in fs::read_dir(folder).into_iter().flatten().flatten() {
        // is_dir is false for a link, so nothing outside the folder is reached.
        let home = item.file_type().is_ok_and(|t| t.is_dir()) && is_home(&item.path());
        if home && !keep.contains(&item.path()) { let _ = fs::remove_dir_all(item.path()); }
    }
}

/// Removes every permission that no entry in Claude Desktop's settings names: the entry was deleted by
/// hand or never written, or Claude Desktop still ran the connector after the removal and it made its
/// folders again. Settings that cannot be read name nothing, so then everything stays.
fn drop_unused(place: &Place) {
    let Ok((_, settings)) = read_settings(place) else { return };
    let used = homes_in_use(place, &settings);
    for item in fs::read_dir(&place.root).into_iter().flatten().flatten() {
        if !item.file_type().is_ok_and(|t| t.is_dir()) { continue; }
        let folder = item.path();
        drop_homes(&folder, &used);
        if used.iter().any(|home| home.starts_with(&folder)) { continue; }
        let _ = fs::remove_file(folder.join("connection.json"));
        let _ = fs::remove_dir(&folder); // only an empty folder goes
    }
    if used.is_empty() { drop_node(place); }
}

/// At each start: what no connection uses goes, and after an update of this app the copy of Node follows.
pub fn refresh_after_update(app: &AppHandle) {
    let (Some(place), Ok(program)) = (place(), program(app)) else { return };
    if !place.root.is_dir() { return; }
    drop_unused(&place);
    if !node_copy(&place).is_file() { return; }
    std::thread::spawn(move || { let _ = keep_node(&place, &program.node); });
}

fn entry_value(node: &Path, entry: &Path, home: &Path) -> Value {
    json!({ "command": node.to_string_lossy(), "args": [entry.to_string_lossy(), "connect", "serve"], "env": { "AIMEAT_HOME": home.to_string_lossy() } })
}

fn read_settings(place: &Place) -> Result<(Option<String>, Value), String> {
    let text = config::read(&place.settings)?;
    match config::Config::parse(text.as_deref().unwrap_or(""), KEY)? {
        config::Config::Json(root) => Ok((text, root)),
        _ => Err("CONFIG_INVALID: expected JSON".into()),
    }
}

/// The connection an entry of ours belongs to: its AIMEAT_HOME is `<root>/<host-port>/home-<account>`.
fn ours(place: &Place, item: &Value) -> Option<(PathBuf, Connection)> {
    let home = PathBuf::from(item.pointer("/env/AIMEAT_HOME")?.as_str()?);
    let folder = home.parent()?;
    // file_name is None for a folder that ends in `..`, which would lead out of the root.
    folder.file_name()?;
    if folder.parent()? != place.root || !is_home(&home) { return None; }
    let connection = serde_json::from_str(&fs::read_to_string(folder.join("connection.json")).ok()?).ok()?;
    Some((folder.to_path_buf(), connection))
}

fn homes_in_use(place: &Place, settings: &Value) -> Vec<PathBuf> {
    let servers = settings.get(KEY).and_then(Value::as_object);
    servers.into_iter().flat_map(|s| s.values()).filter(|item| ours(place, item).is_some())
        .filter_map(|item| Some(PathBuf::from(item.pointer("/env/AIMEAT_HOME")?.as_str()?))).collect()
}

/// This module's own entries. Anything else in the file is another program's and is not reported.
/// `renew` says that the program the entry names is gone or is not this app's any more.
pub(super) fn entries(place: &Place, node_url: &str, program: Option<&Program>) -> Result<Vec<ConnectorEntry>, String> {
    let (_, root) = read_settings(place)?;
    let Some(servers) = root.get(KEY).and_then(Value::as_object) else { return Ok(Vec::new()) };
    Ok(servers.iter().filter_map(|(name, item)| {
        let (_, connection) = ours(place, item)?;
        let url = parse_address(&connection.address).ok()?.mcp_url;
        let named = |pointer: &str| item.pointer(pointer).and_then(Value::as_str).map(PathBuf::from);
        let renew = named("/args/0").is_none_or(|entry| !entry.is_file() || program.is_some_and(|p| p.entry != entry))
            || named("/command").is_none_or(|node| node.is_absolute() && !node.is_file());
        Some(ConnectorEntry { matches_selected: is_same_node(&url, node_url), name: name.clone(), url, renew })
    }).collect())
}

/// Writes the one entry. An entry of ours for the same address keeps its name and is written anew, and
/// the permission of the account it named before goes: one address has one account here.
pub(super) fn write_entry(place: &Place, address: &ConnectorAddress, name: &str, home: &Path, node: &Path, entry: &Path) -> Result<(), String> {
    let folder = place.root.join(slug(address).ok_or("ADDRESS_INVALID")?);
    fs::create_dir_all(&folder).map_err(|e| format!("CLAUDE_FILES: {e}"))?;
    let connection = Connection { address: address.base_url.clone() };
    fs::write(folder.join("connection.json"), serde_json::to_string_pretty(&connection).unwrap()).map_err(|e| format!("CLAUDE_FILES: {e}"))?;
    let _guard = CONFIG_WRITE.lock().map_err(|_| "CONFIG_WRITE".to_string())?;
    let (before, mut root) = read_settings(place)?;
    let servers = root.as_object_mut().unwrap().entry(KEY).or_insert_with(|| json!({})).as_object_mut().unwrap();
    let held = servers.iter().find(|(_, item)| ours(place, item).is_some_and(|(at, _)| at == folder)).map(|(name, _)| name.clone());
    let name = held.unwrap_or_else(|| {
        (1..).map(|n| if n == 1 { name.to_string() } else { format!("{name}-{n}") }).find(|n| !servers.contains_key(n)).unwrap()
    });
    servers.insert(name, entry_value(node, entry, home));
    let text = serde_json::to_string_pretty(&root).unwrap() + "\n";
    if before.as_deref() != Some(&text) { config::write(&place.settings, before.as_deref(), &text)?; }
    drop_homes(&folder, &[home.to_path_buf()]);
    Ok(())
}

/// Takes the entry out of Claude Desktop's settings, and the permission off this computer.
pub(super) fn remove_entry(place: &Place, name: &str, node_url: &str) -> Result<(), String> {
    let _guard = CONFIG_WRITE.lock().map_err(|_| "CONFIG_WRITE".to_string())?;
    let (before, mut root) = read_settings(place)?;
    let item = root.get(KEY).and_then(|s| s.get(name)).ok_or("CONNECTION_MISSING")?;
    let (folder, connection) = ours(place, item).ok_or("CONNECTION_CHANGED")?;
    if !is_same_node(&connection.address, node_url) { return Err("CONNECTION_CHANGED".into()); }
    // shift_remove keeps the order of the person's other entries.
    let servers = root[KEY].as_object_mut().unwrap();
    servers.shift_remove(name);
    if servers.is_empty() { root.as_object_mut().unwrap().shift_remove(KEY); }
    config::write(&place.settings, before.as_deref(), &(serde_json::to_string_pretty(&root).unwrap() + "\n"))?;
    fs::remove_dir_all(&folder).map_err(|e| format!("CLAUDE_FILES: {e}"))?;
    // A sign-in that runs now is about to need the copy.
    if homes_in_use(place, &root).is_empty() && !RUNNING.load(Ordering::SeqCst) { drop_node(place); }
    Ok(())
}

#[derive(Debug, PartialEq)]
enum Said { Ask(String), Done(String), Failed(String) }

fn said(line: &str) -> Option<Said> {
    let event: Value = serde_json::from_str(line.trim().strip_prefix(EVENT_LINE)?).ok()?;
    let text = |key: &str| event.get(key).and_then(Value::as_str).map(str::to_string);
    match event.get("event")?.as_str()? {
        "authorize" => Some(Said::Ask(text("url")?)),
        "connected" => Some(Said::Done(text("owner")?)),
        "failed" => Some(Said::Failed(match text("code").as_deref() {
            Some("DENIED") => "CLAUDE_DENIED".into(),
            Some("TIMEOUT") => "CLAUDE_TIMEOUT".into(),
            _ => format!("CLAUDE_REFUSED: {}", text("message").unwrap_or_default().chars().take(300).collect::<String>()),
        })),
        _ => None,
    }
}

/// The page to allow the connection on is this AIMEAT's own, on this computer, or it is not opened.
fn is_approval_page(url: &str, address: &ConnectorAddress) -> bool {
    let (Ok(url), Ok(base)) = (Url::parse(url), Url::parse(&address.base_url)) else { return false };
    let host = url.host_str().unwrap_or_default();
    (super::loopback(&url) || host.ends_with(".localhost")) && url.scheme() == base.scheme() && url.username().is_empty()
        && url.port_or_known_default() == base.port_or_known_default() && url.path() == "/v1/agents/verify"
}

/// A username or an email address. It becomes an argument, so nothing that reads as an option.
fn valid_owner(owner: &str) -> bool {
    !owner.is_empty() && owner.len() <= 254 && !owner.starts_with('-') && !owner.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Runs the connector's own sign-in and answers with the account's name. The connector keeps the key;
/// nothing secret passes through here.
fn sign_in(program: &Program, address: &ConnectorAddress, owner: &str, home: &Path, limit: Duration, open: impl Fn(&str) -> Result<(), String>) -> Result<String, String> {
    fs::create_dir_all(home).map_err(|e| format!("CLAUDE_FILES: {e}"))?;
    let mut command = Command::new(&program.node);
    // A setting of this app's own AIMEAT is no setting of the connector.
    for (key, _) in std::env::vars_os() { if key.to_string_lossy().starts_with("AIMEAT_") { command.env_remove(key); } }
    command.arg(&program.entry).args(["connect", "add", "--events", "json", "--url", &address.base_url, "--owner", owner, "--agent", AGENT])
        .env("AIMEAT_HOME", home).current_dir(home).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().map_err(|e| format!("CLAUDE_START: {e}"))?;
    let output = child.stdout.take().ok_or("CLAUDE_START: no output")?;
    let (send, lines) = mpsc::channel();
    std::thread::spawn(move || for line in BufReader::new(output).lines().map_while(Result::ok) { if send.send(line).is_err() { break; } });
    let started = Instant::now();
    let result = loop {
        if CANCEL.load(Ordering::SeqCst) { break Err("CANCELLED".to_string()); }
        if started.elapsed() > limit { break Err("CLAUDE_TIMEOUT".to_string()); }
        match lines.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => match said(&line) {
                Some(Said::Ask(url)) if is_approval_page(&url, address) => { if let Err(e) = open(&url) { break Err(e); } }
                Some(Said::Ask(_)) => break Err("CLAUDE_REFUSED: the approval page is at another address".to_string()),
                Some(Said::Done(owner)) => break Ok(owner),
                Some(Said::Failed(why)) => break Err(why),
                None => {}
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break Err("CLAUDE_START: the connector stopped".to_string()),
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    result
}

struct Busy(AppHandle);
impl Busy {
    fn begin(app: &AppHandle) -> Result<Self, String> {
        if RUNNING.swap(true, Ordering::SeqCst) { return Err("CLAUDE_BUSY".into()); }
        CANCEL.store(false, Ordering::SeqCst);
        Ok(Self(app.clone()))
    }
}
impl Drop for Busy {
    fn drop(&mut self) { RUNNING.store(false, Ordering::SeqCst); let _ = self.0.emit(EVENT, "ended"); }
}

/// Answers with the account's name, which the page keeps, so the next time needs the button only.
#[tauri::command]
pub async fn connect_claude_desktop(app: AppHandle, node_url: String, owner: String, name: Option<String>) -> Result<String, String> {
    let owner = owner.trim().to_string();
    if !valid_owner(&owner) { return Err("CLAUDE_OWNER".into()); }
    let _busy = Busy::begin(&app)?;
    let address = check_for_a_tool(&app, &node_url).await?;
    if !address_is_this_computer(&address) { return Err("TOOL_UNSUPPORTED".into()); }
    let (place, program) = (place().ok_or("CONFIG_READ")?, program(&app)?);
    let name = super::server_name(name);
    tauri::async_runtime::spawn_blocking(move || {
        // Settings that cannot be read stop this before the person is asked for anything.
        read_settings(&place)?;
        let node = keep_node(&place, &program.node)?;
        let home = account_home(&place.root.join(slug(&address).ok_or("ADDRESS_INVALID")?), &owner);
        let owner = sign_in(&program, &address, &owner, &home, APPROVAL_LIMIT, |url| {
            let _ = app.emit(EVENT, "allow");
            crate::opener::open_url(url)
        })?;
        write_entry(&place, &address, &name, &home, &node, &program.entry)?;
        Ok(owner)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cancel_claude_desktop() { CANCEL.store(true, Ordering::SeqCst); }

#[tauri::command]
pub fn claude_desktop_running() -> bool { RUNNING.load(Ordering::SeqCst) }

/// The username to offer, when this app's own AIMEAT is at the address and has one account.
#[tauri::command]
pub async fn claude_desktop_account(app: AppHandle, node_url: String) -> Result<Option<String>, String> {
    let address = parse_address(&node_url)?;
    let port = Url::parse(&address.base_url).ok().and_then(|u| u.port_or_known_default());
    let (true, Some(port)) = (address_is_this_computer(&address), port) else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || crate::node_manager::only_account(&app, port)).await.map_err(|e| e.to_string())
}

pub(super) fn own_program(app: &AppHandle) -> Option<Program> { program(app).ok() }

#[cfg(test)]
#[path = "claude_desktop_tests.rs"]
mod tests;
