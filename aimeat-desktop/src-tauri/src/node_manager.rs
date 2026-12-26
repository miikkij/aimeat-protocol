// AIMEAT Desktop — Node Process Manager
// Starts, stops, and monitors the bundled AIMEAT Node.js server as a child process.
//
// Runtime layout differs between a packaged install and `tauri dev`:
//   * Packaged: the server lives in the app's resource dir ("resources/server/dist"),
//     Node ships as a sidecar binary next to the app executable, and all writable
//     state (.env, SQLite DB, logs) lives in the OS app-data dir.
//   * Dev: the server is the sibling `../aimeat/dist` tree and Node comes from PATH.
// Storage is always persistent SQLite (AIMEAT_STORAGE=sqlite).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[path = "node_process.rs"]
mod process;
pub use process::{port_is_free, NodeStatus, Phase};
#[path = "env_file.rs"]
pub(crate) mod env_file;
#[path = "node_identity.rs"]
mod identity;
pub use identity::NodeIdState;

/// What the owner sees when a sign-in or an AI setting would reach a port where this app's node is
/// not running: whatever answers there is not their node.
const NODE_NOT_RUNNING: &str =
    "The AIMEAT node on this computer is not running. Start it, then try again.";

/// Ok when the node this app started is running and listens on `port`; a plain refusal otherwise,
/// before any connection is opened. Another account on the same computer can listen on the port
/// while this node is stopped or failed to start, so the port alone does not say whose node it is.
pub fn ensure_own_node(port: u16) -> Result<(), String> {
    if stands_in_for_own_node(port) {
        return Ok(());
    }
    process::ensure_owned(port)
}

/// In a normal build, nothing stands in for the node this app started.
#[cfg(not(test))]
fn stands_in_for_own_node(_port: u16) -> bool {
    false
}

#[cfg(test)]
fn stands_in_for_own_node(port: u16) -> bool {
    test_support::is_stand_in(port)
}

/// Tests run a stub node on a port of their own; registering that port makes the stub stand in for
/// the node this app started, for that port only. Every other port still meets the real check.
#[cfg(test)]
pub mod test_support {
    use std::sync::Mutex;

    static STAND_INS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

    pub fn stand_in_for_own_node(port: u16) {
        if let Ok(mut ports) = STAND_INS.lock() {
            ports.push(port);
        }
    }

    pub(super) fn is_stand_in(port: u16) -> bool {
        STAND_INS.lock().map(|ports| ports.contains(&port)).unwrap_or(false)
    }
}

/// On macOS and Linux, give a file or folder this mode, so only the person's own account can read
/// it (0600 for a file, 0700 for a folder). Windows keeps the per-user profile's access list.
#[cfg(unix)]
pub(crate) fn make_private(path: &Path, mode: u32) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .map_err(|e| format!("Failed to restrict {}: {}", path.display(), e))
}

#[cfg(not(unix))]
pub(crate) fn make_private(_path: &Path, _mode: u32) -> Result<(), String> {
    Ok(())
}

/// Default port the AIMEAT server listens on. Deliberately NOT 40050 — that is the dev
/// server's default, and a desktop node sharing it collides with anyone running `pnpm dev`
/// (port-bind failure, then the agent talks to the wrong node and its token is rejected).
/// The desktop personal node uses its own dedicated port.
const DEFAULT_PORT: u16 = 41050;
/// Legacy desktop port (== the dev-server default). Existing installs still pinned to this
/// value are migrated to DEFAULT_PORT on startup so the desktop stops colliding with dev.
const LEGACY_PORT: u16 = 40050;
/// Written beside the port when the person picks LEGACY_PORT in the settings, so the migration
/// knows it is theirs and leaves it.
pub(crate) const CHOSEN_PORT_NOTE: &str = "# Port 40050 was chosen in the app's settings, so the app keeps it.";
/// The node id every install had until 2026-12-23, and the server's own default: what an install
/// without the line answers with. A new install gets one of its own (node_identity.rs).
const DEFAULT_NODE_ID: &str = "aimeat-local-001-dev";

#[derive(Serialize, Deserialize)]
pub struct NodeConfig {
    pub node_id: String,
    pub port: u16,
    pub ai_endpoint: Option<String>,
    /// Storage backend — always "sqlite" for the desktop personal node.
    /// Output-only: populated by read_config, ignored (and optional) on write_config.
    #[serde(default)]
    pub storage: String,
    /// Absolute path to the writable data directory (for display in the UI).
    /// Output-only: populated by read_config, ignored (and optional) on write_config.
    #[serde(default)]
    pub data_dir: String,
    /// Whether an encryption key is configured (enables OpenRouter / TOTP secret storage).
    /// Output-only: populated by read_config, ignored (and optional) on write_config.
    #[serde(default)]
    pub encryption_configured: bool,
    /// Where the node answers (AIMEAT_BIND_HOST): "127.0.0.1" for this computer only, "0.0.0.0" for
    /// the local network too. None when the .env has no such line (an install from before this
    /// setting, which answers on every address); on write, None or "" leaves the line as it is.
    #[serde(default)]
    pub bind_host: Option<String>,
}

/// The two listen addresses the settings offer.
const BIND_HOSTS: [&str; 2] = ["127.0.0.1", "0.0.0.0"];

/// Resolved runtime paths, differing between a bundled install and `tauri dev`.
struct Runtime {
    /// Node.js executable (bundled sidecar when packaged, PATH `node` in dev).
    node_bin: PathBuf,
    /// Path to the server entry point (`dist/src/index.js`).
    server_entry: PathBuf,
    /// Writable data directory (holds `.env`, `data/aimeat.db`, log file).
    data_dir: PathBuf,
    /// Path to the managed `.env` file.
    env_file: PathBuf,
    /// Path to the node log file.
    log_file: PathBuf,
}

/// Platform-specific name of the bundled Node sidecar binary.
fn node_exe_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// Strip the Windows extended-length / verbatim prefix (`\\?\`) from a path.
/// Tauri's resource resolver (and current_exe / app_data_dir) can return verbatim
/// paths, and Node's CJS main-module resolver chokes on them — `realpathSync`
/// fails with `EISDIR: illegal operation on a directory, lstat 'C:'`, so the node
/// crashes before loading a single module. UNC verbatim (`\\?\UNC\srv\share`)
/// maps back to `\\srv\share`. No-op on non-verbatim paths and on non-Windows.
pub fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

/// Resolve runtime paths, preferring the bundled server resource and falling back
/// to the sibling repo tree when running under `tauri dev`.
fn resolve_runtime(app: &AppHandle) -> Result<Runtime, String> {
    // Writable runtime state always lives in the OS app-data dir.
    // strip_verbatim: paths passed to / used by Node must not carry the `\\?\` prefix.
    let data_dir = data_dir(app)?;
    let env_file = data_dir.join(".env");
    let log_file = data_dir.join("aimeat-node.log");

    // Prefer the bundled server resource (packaged install / local release build).
    let bundled_entry = app
        .path()
        .resolve(
            "resources/server/dist/src/index.js",
            tauri::path::BaseDirectory::Resource,
        )
        .ok()
        .map(strip_verbatim)
        .filter(|p| p.exists());

    if let Some(server_entry) = bundled_entry {
        let exe_dir = strip_verbatim(
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .ok_or_else(|| "Failed to resolve executable directory".to_string())?,
        );
        return Ok(Runtime {
            node_bin: exe_dir.join(node_exe_name()),
            server_entry,
            data_dir,
            env_file,
            log_file,
        });
    }

    // Dev fallback: server in the sibling repo, Node from PATH.
    // CARGO_MANIFEST_DIR is <repo>/aimeat-desktop/src-tauri at build time.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let server_entry = manifest
        .join("..")
        .join("..")
        .join("aimeat")
        .join("dist")
        .join("src")
        .join("index.js");

    Ok(Runtime {
        node_bin: PathBuf::from("node"),
        server_entry,
        data_dir,
        env_file,
        log_file,
    })
}

/// A separate Desktop data root lets installed-build smoke tests use throwaway state. It never
/// changes a node's global environment and must be an absolute path explicitly set by its parent.
pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(value) = std::env::var_os("AIMEAT_DESKTOP_DATA_DIR") {
        let path = PathBuf::from(value);
        if !path.is_absolute() { return Err("AIMEAT_DESKTOP_DATA_DIR must be an absolute path.".into()); }
        return Ok(strip_verbatim(path));
    }
    app.path().app_data_dir().map(strip_verbatim)
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))
}

/// Desktop-only preferences share the data lease without creating or migrating the node .env.
pub(crate) fn with_desktop_data<T>(app: &AppHandle, operation: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let _guard = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    let root = data_dir(app)?;
    let _data_lock = process::config_lock(&root)?;
    operation(&root)
}

/// Diagnostics inspects these paths without initializing configuration or starting the node.
pub(crate) fn diagnostic_runtime(app: &AppHandle) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let runtime = resolve_runtime(app)?;
    Ok((runtime.node_bin, runtime.server_entry, runtime.env_file))
}

/// The name of the only account in this app's own AIMEAT, when it is the one running at `port`.
pub(crate) fn only_account(app: &AppHandle, port: u16) -> Option<String> {
    let status = get_node_status(app.clone()).ok()?;
    if !status.running || status.port != port { return None; }
    let rt = resolve_runtime(app).ok()?;
    identity::only_account(&rt.node_bin, &database_file(&rt.data_dir))
}

/// Hold the same lock as start/stop throughout an offline backup or restore.
pub fn with_stopped_node<T>(app: &AppHandle, operation: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let _guard = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    process::ensure_stopped()?;
    let root = data_dir(app)?;
    let _data_lock = process::lock_data(&root)?;
    operation(&root)
}

/// Local AI and configuration writes share this lock with offline backups.
pub fn with_config_file<T>(app: &AppHandle, operation: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let _guard = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    let _data_lock = process::config_lock(&data_dir(app)?)?;
    operation(&resolve_env_file(app)?)
}

/// Generate a 256-bit secret as a 64-char lowercase hex string, from the OS CSPRNG.
/// The server requires encryption keys to be exactly 32 bytes hex (see
/// aimeat/src/services/encryption.ts). Used for AIMEAT_ENCRYPTION_KEY / TOTP key.
fn gen_hex_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("OS random number generator unavailable");
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// The room one person has on their own computer. The server's own defaults (10 MB of notes, 1,000
/// notes, 100 MB of files, 50 apps) share a public server between many people, and a copy of an
/// online account does not fit in them. The disk is the person's own, so these are only a ceiling.
const OWN_COMPUTER_LIMITS: [(&str, &str); 5] = [
    ("AIMEAT_MEMORY_QUOTA_MB", "10240"),
    ("AIMEAT_MEMORY_MAX_KEYS", "1000000"),
    ("AIMEAT_STORAGE_QUOTA_MB", "102400"),
    ("AIMEAT_STORAGE_MAX_FILE_SIZE_MB", "512"),
    ("AIMEAT_MAX_APPS_PER_AGENT", "2000"),
];

/// The limits the `.env` does not name yet, as lines to add. A value the person set stays.
fn missing_limits(vars: &HashMap<String, String>) -> String {
    let lines: String = OWN_COMPUTER_LIMITS.iter().filter(|(name, _)| !vars.contains_key(*name))
        .map(|(name, value)| format!("{name}={value}\n")).collect();
    if lines.is_empty() { return lines; }
    format!("\n# How much one account may keep on this computer. Change them as you like.\n{lines}")
}

/// Default `.env` contents for a fresh personal node (persistent SQLite).
/// The SQLite path is relative to the working dir (the data dir) so the DB file
/// lands in `<data_dir>/data/aimeat.db` with no platform-specific path escaping.
/// Encryption keys are generated once here so OpenRouter (and TOTP) work out of the box.
fn default_env(node_id: &str) -> String {
    format!(
        "AIMEAT_STORAGE=\"sqlite\"\n\
         AIMEAT_SQLITE_PATH=\"./data/aimeat.db\"\n\
         AIMEAT_PORT={port}\n\
         AIMEAT_NODE_ID=\"{node_id}\"\n\
         AIMEAT_FEDERATION_ROLE=\"standalone\"\n\
         \n\
         # The node answers on this computer only. To reach it from other devices on your local\n\
         # network, choose that in the app's settings (it writes 0.0.0.0 here).\n\
         AIMEAT_BIND_HOST=\"127.0.0.1\"\n\
         \n\
         # App origin isolation (security finding H-2): user-published apps run on a\n\
         # SEPARATE origin from the authenticated UI so they can never reach your session.\n\
         # `*.localhost` resolves to loopback in the WebView automatically, so this needs\n\
         # NO DNS and NO TLS on the desktop — it just works. (Hosted nodes on a real domain\n\
         # use apps.<domain> + a wildcard cert instead — see docs/internal/app-origin-deployment.md.)\n\
         AIMEAT_APP_HOST=\"apps.localhost\"\n\
         AIMEAT_APP_ORIGIN_ENABLED=true\n\
         \n\
         # Security keys — auto-generated once. Keep secret; do not share or regenerate.\n\
         # Enables encrypted storage of your OpenRouter API key and TOTP secrets.\n\
         AIMEAT_ENCRYPTION_KEY=\"{enc}\"\n\
         AIMEAT_TOTP_ENCRYPTION_KEY=\"{totp}\"\n\
         {limits}",
        port = DEFAULT_PORT,
        node_id = node_id,
        enc = gen_hex_key(),
        totp = gen_hex_key(),
        limits = missing_limits(&HashMap::new()),
    )
}

/// Append a dated, human-readable marker line to the node log file. Bookends each
/// session so the log carries date/time context even across crashes (node's own
/// crash stack traces are otherwise untimestamped).
fn log_marker(log_file: &Path, message: &str) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_file) {
        let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let _ = writeln!(f, "\n========== {ts} — {message} ==========");
    }
}

/// Rewrite `AIMEAT_PORT=40050` (the legacy desktop default, shared with the dev server) to the
/// current DEFAULT_PORT. Only an exact match of the old default is changed, and not when the person
/// picked that port in the settings (CHOSEN_PORT_NOTE).
fn migrate_legacy_port(env_file: &Path) -> Result<(), String> {
    let content = read_env(env_file)?;
    let from = format!("AIMEAT_PORT={}", LEGACY_PORT);
    let to = format!("AIMEAT_PORT={}", DEFAULT_PORT);
    if !content.lines().any(|l| l.trim() == from.as_str()) || content.lines().any(|l| l.trim() == CHOSEN_PORT_NOTE) {
        return Ok(());
    }
    let body = content
        .lines()
        .map(|l| if l.trim() == from.as_str() { to.as_str() } else { l })
        .collect::<Vec<_>>()
        .join("\n");
    let migrated = if content.ends_with('\n') { format!("{}\n", body) } else { body };
    env_file::replace(env_file, &migrated)
}

/// The .env as it is. A file that cannot be read is an error: taken as empty, the next write would
/// put new encryption keys in the place of the person's own.
fn read_env(env_file: &Path) -> Result<String, String> {
    std::fs::read_to_string(env_file).map_err(|e| format!("Failed to read config: {}", e))
}

/// Where the node keeps its SQLite database, as default_env and compose_env name it.
fn database_file(data_dir: &Path) -> PathBuf {
    data_dir.join("data").join("aimeat.db")
}

/// Ensure the data dir exists, a default SQLite `.env` is present, and the security
/// keys are set. Keys are generated ONCE: a fresh `.env` includes them; an existing
/// `.env` missing them is backfilled without touching any value already set.
fn ensure_env_file(rt: &Runtime) -> Result<(), String> {
    std::fs::create_dir_all(&rt.data_dir)
        .map_err(|e| format!("Failed to create data dir: {}", e))?;
    // The folder holds the .env keys, the database and the log: this account only.
    make_private(&rt.data_dir, 0o700)?;

    if !rt.env_file.exists() {
        // Data without its .env is from an install that had one, so its accounts keep their names.
        let node_id = if database_file(&rt.data_dir).exists() { DEFAULT_NODE_ID.to_string() } else { identity::new_node_id() };
        return env_file::replace(&rt.env_file, &default_env(&node_id));
    }
    // An existing install keeps its file and its keys; only who may read it changes.
    make_private(&rt.env_file, 0o600)?;

    // Migrate the legacy desktop port (40050 — the dev-server default) to the dedicated desktop
    // port so a running `pnpm dev` no longer collides. Only the old default is touched; a custom
    // port the user chose is left alone. Done before backfill so later reads see the new value.
    migrate_legacy_port(&rt.env_file)?;

    // Backfill missing security keys into an existing .env (idempotent).
    let content = read_env(&rt.env_file)?;
    let vars = parse_env(&content);
    let mut additions = String::new();
    if !vars.contains_key("AIMEAT_ENCRYPTION_KEY") {
        additions.push_str(&format!("AIMEAT_ENCRYPTION_KEY=\"{}\"\n", gen_hex_key()));
    }
    if !vars.contains_key("AIMEAT_TOTP_ENCRYPTION_KEY") {
        additions.push_str(&format!("AIMEAT_TOTP_ENCRYPTION_KEY=\"{}\"\n", gen_hex_key()));
    }
    if !additions.is_empty() {
        let mut updated = content;
        if !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(
            "\n# Security keys — auto-generated once. Keep secret; do not share or regenerate.\n",
        );
        updated.push_str(&additions);
        env_file::replace(&rt.env_file, &updated)?;
    }

    // Backfill app-origin isolation (H-2) into older installs whose `.env` predates it, so they
    // get the same out-of-the-box isolation as fresh installs. Only added when ABSENT — a value
    // the user set themselves is left untouched. `apps.localhost` needs no DNS/TLS in the WebView.
    let content = read_env(&rt.env_file)?;
    let vars = parse_env(&content);
    if !vars.contains_key("AIMEAT_APP_ORIGIN_ENABLED") && !vars.contains_key("AIMEAT_APP_HOST") {
        let mut updated = content;
        if !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(
            "\n# App origin isolation (H-2): apps run on a separate origin so they can't reach\n\
             # your session. `*.localhost` resolves to loopback in the WebView — no DNS/TLS needed.\n\
             AIMEAT_APP_HOST=\"apps.localhost\"\n\
             AIMEAT_APP_ORIGIN_ENABLED=true\n",
        );
        env_file::replace(&rt.env_file, &updated)?;
    }

    // Older installs have the limits of a shared server: give them this computer's, where absent.
    let mut content = read_env(&rt.env_file)?;
    let limits = missing_limits(&parse_env(&content));
    if !limits.is_empty() {
        if !content.ends_with('\n') { content.push('\n'); }
        content.push_str(&limits);
        env_file::replace(&rt.env_file, &content)?;
    }
    Ok(())
}

/// True if a valid (64-char hex) encryption key is configured under either env var.
fn encryption_configured(vars: &HashMap<String, String>) -> bool {
    let valid = |k: &str| {
        vars.get(k)
            .map(|v| v.len() == 64 && v.chars().all(|c| c.is_ascii_hexdigit()))
            .unwrap_or(false)
    };
    valid("AIMEAT_ENCRYPTION_KEY") || valid("AIMEAT_TOTP_ENCRYPTION_KEY")
}

#[tauri::command]
pub fn start_node(app: AppHandle) -> Result<u32, String> {
    let _operation = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    let result = (|| {
    if process::running() { return Err("The node is already running.".into()); }
    let rt = resolve_runtime(&app)?;
    let data_lock = process::lock_data(&rt.data_dir)?;
    ensure_env_file(&rt)?;
    std::fs::create_dir_all(rt.data_dir.join("data"))
        .map_err(|e| format!("Failed to create data subdir: {}", e))?;
    make_private(&rt.data_dir.join("data"), 0o700)?;

    if !rt.server_entry.exists() {
        return Err(format!(
            "Server entry not found at {}. In dev, run `pnpm stage` first; in a packaged app, reinstall.",
            rt.server_entry.display()
        ));
    }

    process::start(&app, &rt, data_lock)
    })();
    if let Err(message) = &result { process::record_failure(&app, message); }
    result
}

/// Used by Quit and the updater: drain the server before its binaries or data are touched.
pub fn shutdown_node(app: &AppHandle) -> Result<(), String> {
    process::stop(app, None)
}

#[tauri::command]
pub async fn stop_node(app: AppHandle, pid: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || process::stop(&app, Some(pid)))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_node_status(app: AppHandle) -> Result<NodeStatus, String> {
    process::status(&app)
}

#[tauri::command]
pub fn write_config(app: AppHandle, config: NodeConfig) -> Result<(), String> {
    let _operation = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    let rt = resolve_runtime(&app)?;
    let _data_lock = process::config_lock(&rt.data_dir)?;
    ensure_env_file(&rt)?;

    let existing = read_env(&rt.env_file)?;
    // The page offers this only when it is possible; the answer is asked again here, under the lock
    // that keeps the node stopped until the new identifier is saved.
    if config.node_id != node_id_of(&parse_env(&existing)) {
        match current_id_state(&rt) {
            NodeIdState::Free => {}
            NodeIdState::Running => return Err("Stop your AIMEAT before changing its identifier.".into()),
            NodeIdState::Accounts => return Err("The identifier cannot change, because an account already uses it.".into()),
            NodeIdState::Unknown => return Err("The identifier was not changed: Desktop could not check whether there are accounts.".into()),
        }
    }
    // The node-level entries for the AI server on this computer follow the listen address
    // (local_ai.rs): written in local-network mode, removed otherwise.
    let env_content = crate::local_ai::sync_env(&compose_env(&existing, &config)?)?;
    env_file::replace(&rt.env_file, &env_content)?;
    process::publish(&app);
    Ok(())
}

/// The identifier this install answers with.
fn node_id_of(vars: &HashMap<String, String>) -> String {
    vars.get("AIMEAT_NODE_ID").cloned().unwrap_or_else(|| DEFAULT_NODE_ID.to_string())
}

/// The caller holds LIFECYCLE, so the node does not start between this answer and what it is for.
fn current_id_state(rt: &Runtime) -> NodeIdState {
    if process::running() { return NodeIdState::Running; }
    // A database somebody pointed elsewhere by hand is not the one this reads.
    let Ok(vars) = read_env(&rt.env_file).map(|text| parse_env(&text)) else { return NodeIdState::Unknown };
    let set = |key: &str, ours: &str| vars.get(key).is_none_or(|v| v == ours);
    if !set("AIMEAT_STORAGE", "sqlite") || !set("AIMEAT_SQLITE_PATH", "./data/aimeat.db") { return NodeIdState::Unknown; }
    match identity::accounts_exist(&rt.node_bin, &database_file(&rt.data_dir)) {
        Ok(false) => NodeIdState::Free,
        Ok(true) => NodeIdState::Accounts,
        Err(_) => NodeIdState::Unknown,
    }
}

/// Whether the settings may offer a change of the identifier.
#[tauri::command]
pub async fn node_id_state(app: AppHandle) -> Result<NodeIdState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
        let rt = resolve_runtime(&app)?;
        let _data_lock = process::config_lock(&rt.data_dir)?;
        Ok(current_id_state(&rt))
    }).await.map_err(|e| e.to_string())?
}

/// The .env `write_config` writes: the keys this app manages from `config`, then every other line of
/// `existing` as it was.
fn compose_env(existing: &str, config: &NodeConfig) -> Result<String, String> {
    if config.port < 1024 {
        return Err("Choose a port from 1024 to 65535.".into());
    }
    for value in [Some(config.node_id.as_str()), config.ai_endpoint.as_deref()].into_iter().flatten() {
        if value.chars().any(|c| matches!(c, '\n' | '\r' | '"' | '\0')) {
            return Err("A setting contains an invalid line break or quote.".into());
        }
    }
    // An identifier from before this rule stays; only a new one has to follow it.
    if config.node_id != node_id_of(&parse_env(existing)) && !identity::valid_node_id(&config.node_id) {
        return Err("The identifier needs 3 to 64 lowercase letters, digits or hyphens, with a letter or a digit first and last.".into());
    }
    // The listen address is written only when the person chose one; otherwise the line (or its
    // absence, on an install from before this setting) stays as it is.
    let bind_host = config.bind_host.as_deref().map(str::trim).filter(|h| !h.is_empty());
    if let Some(h) = bind_host {
        if !BIND_HOSTS.contains(&h) {
            return Err(format!("\"{}\" is not a listen address this app offers.", h));
        }
    }

    // Keys this app manages. Everything else in the file is preserved as-is, also a federation role
    // or a genesis address an earlier version wrote: the settings no longer offer them.
    let managed_keys = [
        "AIMEAT_STORAGE",
        "AIMEAT_SQLITE_PATH",
        "AIMEAT_NODE_ID",
        "AIMEAT_PORT",
        "AIMEAT_AI_ENDPOINT",
    ];
    let preserved: Vec<&str> = existing
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            if trimmed == CHOSEN_PORT_NOTE {
                return false; // written again below when the port is still that one
            }
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return true; // keep comments and blanks
            }
            if bind_host.is_some() && trimmed.starts_with("AIMEAT_BIND_HOST=") {
                return false; // replaced below with the address the person chose
            }
            !managed_keys
                .iter()
                .any(|k| trimmed.starts_with(&format!("{}=", k)))
        })
        .collect();

    let mut env_content = String::new();

    // Storage is fixed to persistent SQLite for the desktop personal node.
    env_content.push_str("AIMEAT_STORAGE=\"sqlite\"\n");
    env_content.push_str("AIMEAT_SQLITE_PATH=\"./data/aimeat.db\"\n");
    env_content.push_str(&format!("AIMEAT_NODE_ID=\"{}\"\n", config.node_id));
    if config.port == LEGACY_PORT {
        env_content.push_str(&format!("{}\n", CHOSEN_PORT_NOTE));
    }
    env_content.push_str(&format!("AIMEAT_PORT={}\n", config.port));
    if let Some(ref ep) = config.ai_endpoint {
        if !ep.is_empty() {
            env_content.push_str(&format!("AIMEAT_AI_ENDPOINT=\"{}\"\n", ep));
        }
    }
    if let Some(h) = bind_host {
        env_content.push_str(&format!("AIMEAT_BIND_HOST=\"{}\"\n", h));
    }

    if !preserved.is_empty() {
        env_content.push('\n');
        for line in preserved {
            env_content.push_str(line);
            env_content.push('\n');
        }
    }
    Ok(env_content)
}

/// The managed `.env`, made ready the way every settings write makes it (local_ai.rs writes it too).
pub(crate) fn resolve_env_file(app: &AppHandle) -> Result<PathBuf, String> {
    let rt = resolve_runtime(app)?;
    ensure_env_file(&rt)?;
    Ok(rt.env_file)
}

/// Read the AIMEAT `.env` configuration and return parsed values.
#[tauri::command]
pub fn read_config(app: AppHandle) -> Result<NodeConfig, String> {
    let _operation = process::LIFECYCLE.lock().map_err(|e| e.to_string())?;
    let rt = resolve_runtime(&app)?;
    let _data_lock = process::config_lock(&rt.data_dir)?;
    ensure_env_file(&rt)?;

    let content = std::fs::read_to_string(&rt.env_file)
        .map_err(|e| format!("Failed to read config: {}", e))?;
    let vars = parse_env(&content);

    Ok(NodeConfig {
        node_id: node_id_of(&vars),
        port: vars
            .get("AIMEAT_PORT")
            .and_then(|v| v.parse().ok())
            .unwrap_or(DEFAULT_PORT),
        ai_endpoint: vars.get("AIMEAT_AI_ENDPOINT").cloned(),
        storage: vars
            .get("AIMEAT_STORAGE")
            .cloned()
            .unwrap_or_else(|| "sqlite".to_string()),
        data_dir: rt.data_dir.to_string_lossy().to_string(),
        encryption_configured: encryption_configured(&vars),
        bind_host: vars.get("AIMEAT_BIND_HOST").cloned(),
    })
}

/// Read the last N lines from the node log file.
#[tauri::command]
pub fn read_node_logs(app: AppHandle, lines: Option<usize>) -> Result<Vec<String>, String> {
    let rt = resolve_runtime(&app)?;
    process::tail(&rt.log_file, lines.unwrap_or(200))
}

/// Clear the node log file.
#[tauri::command]
pub fn clear_node_logs(app: AppHandle) -> Result<(), String> {
    let rt = resolve_runtime(&app)?;
    process::clear_log(&rt.log_file)
}

/// Open the node's web portal in the user's default browser (uses the configured port).
#[tauri::command]
pub fn open_portal(app: AppHandle) -> Result<(), String> {
    open_own_page(&app, "/v1/portal")
}

/// Open the node's search for data and content others offer. The search itself is the node's page: it
/// asks this node, the person's other AIMEATs and the open data catalogues. With `query`, it searches
/// those words at once.
#[tauri::command]
pub fn open_material(app: AppHandle, query: Option<String>) -> Result<(), String> {
    open_own_page(&app, &material_page(query.as_deref().unwrap_or("")))
}

/// The address of the search, with the person's words in it. A line break or another control character
/// that came with a pasted text is a space: the opener refuses an address that holds one.
fn material_page(query: &str) -> String {
    let words: String = query.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let words: String = words.trim().chars().take(MAX_QUERY).collect();
    if words.is_empty() { return MATERIAL_PAGE.to_string(); }
    let mut url = reqwest::Url::parse("http://localhost").expect("a fixed address");
    url.query_pairs_mut().append_pair("q", &words);
    format!("{}&{}", MATERIAL_PAGE, url.query().unwrap_or_default())
}

const MATERIAL_PAGE: &str = "/v1/profile?tab=discover&reuse=find";
/// The most characters the server's search takes.
const MAX_QUERY: usize = 500;

/// Open the node's page of the folders shared from this computer: what each holds, its licence and who
/// finds it. The person shares the folder there; picking it (shared_folders.rs) shares nothing.
#[tauri::command]
pub fn open_shared_folders(app: AppHandle) -> Result<(), String> {
    open_own_page(&app, "/v1/profile?tab=discover&reuse=folders")
}

/// Open the Federation page of the node's admin pages. With `join`, the page opens the form that joins
/// an AIMEAT on the internet as this person's home computer; the join and its state are on that page.
#[tauri::command]
pub fn open_federation(app: AppHandle, join: Option<bool>) -> Result<(), String> {
    open_own_page(&app, if join == Some(true) { "/v1/admin?tab=federation&join=home" } else { "/v1/admin?tab=federation" })
}

fn open_own_page(app: &AppHandle, page: &str) -> Result<(), String> {
    let port = process::status(app)?.port;
    ensure_own_node(port)?;
    crate::opener::open_url(&format!("http://localhost:{}{}", port, page))
}

/// Open an external http(s) URL in the user's default browser (help links, and links in a chat
/// answer). The opener decides what may be opened; see opener.rs.
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    crate::opener::open_url(&url)
}

/// Parse a `.env` file content into a key-value map. Strips surrounding quotes.
pub(crate) fn parse_env(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = trimmed.split_once('=') {
            let key = key.trim().to_string();
            let mut val = value.trim().to_string();
            // One quotation mark alone is a value, not an empty value in quotation marks.
            if val.len() >= 2 && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
            {
                val = val[1..val.len() - 1].to_string();
            }
            map.insert(key, val);
        }
    }
    map
}

/// Check whether the node process is currently running.
/// Used by the tray module to determine menu state and tooltip text.
pub fn is_node_running() -> bool {
    process::running()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_search_page_opens_with_the_words_as_one_value() {
        let page = |words: &str| material_page(words);
        assert_eq!(page("  "), MATERIAL_PAGE);
        assert_eq!(page("kaupunkien hintataso"), format!("{MATERIAL_PAGE}&q=kaupunkien+hintataso"));
        // Nothing in the words ends the value or names another part of the address.
        for words in ["a&reuse=folders#x", "50 % \"hinnat\" 'Åbo' + ñ", "first\nsecond\tthird"] {
            let url = reqwest::Url::parse(&format!("http://localhost:41050{}", page(words))).unwrap();
            let q: Vec<_> = url.query_pairs().filter(|(name, _)| name == "q").map(|(_, value)| value.into_owned()).collect();
            assert_eq!(q, [words.replace(['\n', '\t'], " ")]);
            assert_eq!(url.query_pairs().filter(|(name, _)| name == "reuse").count(), 1);
            assert!(crate::opener::may_open(url.as_str()), "{url}");
        }
        assert_eq!(page(&"ä".repeat(900)), page(&"ä".repeat(MAX_QUERY)));
    }

    #[test]
    fn a_value_of_one_quotation_mark_is_read_as_it_is() {
        for quote in ["\"", "'"] {
            let vars = parse_env(&format!("A={quote}\nB={quote}{quote}\nC={quote}c{quote}\n"));
            assert_eq!((vars["A"].as_str(), vars["B"].as_str(), vars["C"].as_str()), (quote, "", "c"));
        }
    }

    /// A Runtime whose writable folder is a fresh temp folder of its own.
    fn temp_runtime(name: &str) -> Runtime {
        let data_dir = std::env::temp_dir().join(format!("aimeat-desktop-test-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_dir_all(&data_dir);
        Runtime {
            node_bin: PathBuf::from("node"),
            server_entry: PathBuf::from("index.js"),
            env_file: data_dir.join(".env"),
            log_file: data_dir.join("aimeat-node.log"),
            data_dir,
        }
    }

    fn config(bind_host: Option<&str>) -> NodeConfig {
        NodeConfig {
            node_id: DEFAULT_NODE_ID.into(),
            port: DEFAULT_PORT,
            ai_endpoint: None,
            storage: String::new(),
            data_dir: String::new(),
            encryption_configured: false,
            bind_host: bind_host.map(String::from),
        }
    }

    // secaudit2026oct26, local-profile-from-default-baseurl-on-network-reachable-listener.

    #[test]
    fn a_new_install_answers_on_this_computer_only() {
        let vars = parse_env(&default_env(DEFAULT_NODE_ID));
        assert_eq!(vars.get("AIMEAT_BIND_HOST").map(String::as_str), Some("127.0.0.1"));
    }

    #[test]
    fn saving_the_settings_without_a_choice_keeps_an_existing_install_as_it_is() {
        let before = "AIMEAT_PORT=41050\nAIMEAT_ENCRYPTION_KEY=\"k\"\n";
        let after = compose_env(before, &config(None)).unwrap();
        assert!(!after.contains("AIMEAT_BIND_HOST"), "{}", after);
        let after = compose_env(before, &config(Some(""))).unwrap();
        assert!(!after.contains("AIMEAT_BIND_HOST"), "{}", after);
        let with_line = "AIMEAT_BIND_HOST=\"127.0.0.1\"\nAIMEAT_ENCRYPTION_KEY=\"k\"\n";
        let after = compose_env(with_line, &config(None)).unwrap();
        assert_eq!(parse_env(&after).get("AIMEAT_BIND_HOST").map(String::as_str), Some("127.0.0.1"));
        assert_eq!(parse_env(&after).get("AIMEAT_ENCRYPTION_KEY").map(String::as_str), Some("k"));
    }

    #[test]
    fn the_person_can_open_it_to_the_local_network_and_close_it_again() {
        let new_install = default_env(DEFAULT_NODE_ID);
        let open = compose_env(&new_install, &config(Some("0.0.0.0"))).unwrap();
        assert_eq!(open.matches("AIMEAT_BIND_HOST=").count(), 1, "{}", open);
        assert_eq!(parse_env(&open).get("AIMEAT_BIND_HOST").map(String::as_str), Some("0.0.0.0"));
        let closed = compose_env(&open, &config(Some("127.0.0.1"))).unwrap();
        assert_eq!(closed.matches("AIMEAT_BIND_HOST=").count(), 1, "{}", closed);
        assert_eq!(parse_env(&closed).get("AIMEAT_BIND_HOST").map(String::as_str), Some("127.0.0.1"));
        // The keys made at install are still there.
        assert_eq!(
            parse_env(&closed).get("AIMEAT_ENCRYPTION_KEY"),
            parse_env(&new_install).get("AIMEAT_ENCRYPTION_KEY")
        );
    }

    #[test]
    fn a_listen_address_the_settings_do_not_offer_is_refused() {
        assert!(compose_env("", &config(Some("10.0.0.5"))).is_err());
        assert!(compose_env("", &config(Some("0.0.0.0\"\nAIMEAT_SECURITY_PROFILE=\"local"))).is_err());
    }

    // secaudit2026oct26, data-dir-default-file-mode.

    #[test]
    fn an_existing_install_starts_with_the_same_keys_and_values() {
        let rt = temp_runtime("existing");
        std::fs::create_dir_all(&rt.data_dir).unwrap();
        let before = "AIMEAT_PORT=41050\nAIMEAT_ENCRYPTION_KEY=\"aaaa\"\nAIMEAT_TOTP_ENCRYPTION_KEY=\"bbbb\"\nAIMEAT_APP_HOST=\"apps.localhost\"\n";
        std::fs::write(&rt.env_file, before).unwrap();
        ensure_env_file(&rt).unwrap();
        // Every line stays as it was. The limits it did not name come after them.
        let after = std::fs::read_to_string(&rt.env_file).unwrap();
        assert!(after.starts_with(before), "{}", after);
        assert_eq!(parse_env(&after).len(), 4 + OWN_COMPUTER_LIMITS.len(), "{}", after);
        ensure_env_file(&rt).unwrap();
        assert_eq!(std::fs::read_to_string(&rt.env_file).unwrap(), after, "a second start adds nothing");
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }

    #[test]
    fn an_account_gets_the_room_of_its_own_computer_and_a_limit_the_person_set_stays() {
        let new_install = parse_env(&default_env(DEFAULT_NODE_ID));
        for (name, value) in OWN_COMPUTER_LIMITS { assert_eq!(new_install.get(name).map(String::as_str), Some(value), "{}", name); }

        let rt = temp_runtime("limits");
        std::fs::create_dir_all(&rt.data_dir).unwrap();
        std::fs::write(&rt.env_file, "AIMEAT_APP_HOST=\"apps.localhost\"\nAIMEAT_MEMORY_QUOTA_MB=5").unwrap();
        ensure_env_file(&rt).unwrap();
        assert_eq!(env_value(&rt, "AIMEAT_MEMORY_QUOTA_MB").as_deref(), Some("5"));
        assert_eq!(env_value(&rt, "AIMEAT_STORAGE_QUOTA_MB").as_deref(), Some("102400"));
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }

    /// The value of one key in a runtime's .env.
    fn env_value(rt: &Runtime, key: &str) -> Option<String> {
        parse_env(&std::fs::read_to_string(&rt.env_file).unwrap()).get(key).cloned()
    }

    #[test]
    fn every_new_install_gets_an_identifier_of_its_own_and_keeps_it() {
        let (a, b) = (temp_runtime("id-a"), temp_runtime("id-b"));
        ensure_env_file(&a).unwrap();
        ensure_env_file(&b).unwrap();
        let (first, second) = (env_value(&a, "AIMEAT_NODE_ID").unwrap(), env_value(&b, "AIMEAT_NODE_ID").unwrap());
        assert_ne!(first, second);
        for id in [&first, &second] {
            assert!(id.starts_with("aimeat-") && id != DEFAULT_NODE_ID, "{}", id);
            assert!(id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'), "{}", id);
        }
        ensure_env_file(&a).unwrap();
        assert_eq!(env_value(&a, "AIMEAT_NODE_ID").unwrap(), first);
        for rt in [a, b] { let _ = std::fs::remove_dir_all(&rt.data_dir); }
    }

    #[test]
    fn a_new_identifier_follows_the_rule_and_an_old_one_is_left_alone() {
        let old = "AIMEAT_NODE_ID=\"My_Old.Id\"\nAIMEAT_FEDERATION_ROLE=\"contributor\"\nAIMEAT_GENESIS_URL=\"https://hub.example\"\n";
        let named = |id: &str| NodeConfig { node_id: id.into(), ..config(None) };
        let after = compose_env(old, &named("My_Old.Id")).unwrap();
        // What an earlier version wrote about a federation stays in the file.
        let vars = parse_env(&after);
        assert_eq!(vars.get("AIMEAT_FEDERATION_ROLE").map(String::as_str), Some("contributor"));
        assert_eq!(vars.get("AIMEAT_GENESIS_URL").map(String::as_str), Some("https://hub.example"));
        assert_eq!(parse_env(&compose_env(old, &named("alices-computer")).unwrap()).get("AIMEAT_NODE_ID").map(String::as_str), Some("alices-computer"));
        for bad in ["", "Other_Id", "a\"\nAIMEAT_X=\"1"] { assert!(compose_env(old, &named(bad)).is_err(), "{}", bad); }
    }

    /// Accounts are named after the identifier. When only the .env is lost, a fresh random one would
    /// leave every account in the kept database under another name.
    #[test]
    fn a_lost_settings_file_beside_existing_data_does_not_get_a_random_identifier() {
        let rt = temp_runtime("lost-env");
        std::fs::create_dir_all(rt.data_dir.join("data")).unwrap();
        std::fs::write(rt.data_dir.join("data").join("aimeat.db"), b"kept").unwrap();
        ensure_env_file(&rt).unwrap();
        assert_eq!(env_value(&rt, "AIMEAT_NODE_ID").as_deref(), Some(DEFAULT_NODE_ID));
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }

    #[test]
    fn a_port_the_person_chose_stays_even_when_it_is_the_old_default() {
        let rt = temp_runtime("port");
        std::fs::create_dir_all(&rt.data_dir).unwrap();
        // An install from before 41050 is moved off the port `pnpm dev` uses.
        std::fs::write(&rt.env_file, "AIMEAT_PORT=40050\nAIMEAT_APP_HOST=\"apps.localhost\"\n").unwrap();
        ensure_env_file(&rt).unwrap();
        assert_eq!(env_value(&rt, "AIMEAT_PORT").as_deref(), Some("41050"));

        // The person then picks 40050 in the settings: it stays through later starts and saves.
        for _ in 0..2 {
            let chosen = NodeConfig { port: LEGACY_PORT, ..config(None) };
            let text = compose_env(&std::fs::read_to_string(&rt.env_file).unwrap(), &chosen).unwrap();
            std::fs::write(&rt.env_file, text).unwrap();
            ensure_env_file(&rt).unwrap();
            assert_eq!(env_value(&rt, "AIMEAT_PORT").as_deref(), Some("40050"));
        }
        let text = std::fs::read_to_string(&rt.env_file).unwrap();
        assert_eq!(text.matches("40050 was chosen").count(), 1, "{}", text);

        // Choosing another port takes the note away with it.
        let text = compose_env(&text, &NodeConfig { port: 42000, ..config(None) }).unwrap();
        assert!(!text.contains("40050"), "{}", text);
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }

    /// A write in place empties the file first, so a stop in the middle loses the encryption keys. A
    /// whole new file that takes the old one's place leaves an open reader on the complete old one.
    #[test]
    fn the_settings_file_is_replaced_whole_and_never_emptied_in_place() {
        use std::io::Read;
        let rt = temp_runtime("whole");
        std::fs::create_dir_all(&rt.data_dir).unwrap();
        let before = "AIMEAT_PORT=40050\nAIMEAT_NODE_ID=\"kept\"\n";
        std::fs::write(&rt.env_file, before).unwrap();
        let mut reader = std::fs::File::open(&rt.env_file).unwrap();
        ensure_env_file(&rt).unwrap();
        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert_eq!(seen, before);
        assert!(env_value(&rt, "AIMEAT_ENCRYPTION_KEY").is_some());
        let left: Vec<_> = std::fs::read_dir(&rt.data_dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, [".env"], "no temporary file stays behind");
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }

    #[cfg(unix)]
    #[test]
    fn only_this_account_can_read_the_keys_and_the_data() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;

        let rt = temp_runtime("fresh");
        ensure_env_file(&rt).unwrap();
        assert_eq!(mode(&rt.data_dir), 0o700);
        assert_eq!(mode(&rt.env_file), 0o600);

        // An install from before: a world-readable .env is tightened, its content unchanged.
        let rt = temp_runtime("upgraded");
        std::fs::create_dir_all(&rt.data_dir).unwrap();
        std::fs::set_permissions(&rt.data_dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let before = "AIMEAT_ENCRYPTION_KEY=\"aaaa\"\nAIMEAT_TOTP_ENCRYPTION_KEY=\"bbbb\"\nAIMEAT_APP_HOST=\"apps.localhost\"\n";
        std::fs::write(&rt.env_file, before).unwrap();
        std::fs::set_permissions(&rt.env_file, std::fs::Permissions::from_mode(0o644)).unwrap();
        ensure_env_file(&rt).unwrap();
        assert_eq!(mode(&rt.data_dir), 0o700);
        assert_eq!(mode(&rt.env_file), 0o600);
        assert!(std::fs::read_to_string(&rt.env_file).unwrap().starts_with(before));
        let _ = std::fs::remove_dir_all(&rt.data_dir);
    }
}
