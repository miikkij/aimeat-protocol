// AIMEAT Desktop: what a restored backup does not bring to this computer.
//
// A backup carries the account: its data, keys, mail and sign-in settings. Its .env and its list of
// shared folders also hold what belongs to one computer: the port and the address the AIMEAT listens
// on, folders and programs by their path, a proxy, and options for Node. A backup from another
// computer, or one that somebody else made, must not start a program here or share a folder of this
// computer. So those stay as this computer's own .env has them, and the restore names what it left
// out. Nothing is filtered when the AIMEAT starts: what the person writes in their own .env counts.
//
// The server's own backup has the same list as MACHINE_RE in
// aimeat/src/services/node-backup/internal/settings.ts; a test here compares the two.
//
// 2026-12-26: whether the AIMEAT may start tool programs, and the proxy in front of it, stay as this
//   computer's own .env has them, as in the server's list.
// 2026-12-26: initial (P83-02, P83-03).

use crate::node_manager::{env_file, parse_env, CHOSEN_PORT_NOTE};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

const PREFIX: &str = "AIMEAT_";
/// Settings of one computer, without the prefix.
const MACHINE: [&str; 12] = [
    "PORT", "BIND_HOST", "NODE_PROCESSES", "HOME", "GOOSE_PATH_ROOT", "MCP_STDIO_ALLOWED_COMMANDS",
    "MCP_STDIO_ENABLED", "TRUST_PROXY",
    "DATABASE_URL", "DB", "DB_PATH", "DB_URL",
];
/// A name with one of these endings names a folder, a file or a program.
const MACHINE_ENDINGS: [&str; 5] = ["_DIR", "_PATH", "_BIN", "_FILE", "_CMD"];
/// Where the backup keeps its own database. The restore checks that it is inside the restored folder.
const DATABASE: [&str; 2] = ["STORAGE", "SQLITE_PATH"];
/// The person's choice of a local AI, which this app writes and reads itself (local_ai.rs).
const LOCAL_AI: [&str; 3] = ["DESKTOP_LOCAL_AI_URL", "DESKTOP_LOCAL_AI_MODEL", "DESKTOP_LOCAL_AI_EGRESS"];
const HEADER: &str = "# This computer's own settings, which a restored backup does not change.";
/// Enough to name, and few enough for the file that keeps the last report.
const MAX_NAMED: usize = 40;
const MAX_NAME: usize = 200;

/// What the backup had and this computer did not take, for the person to read.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct LeftOut {
    pub settings: Vec<String>,
    pub folders: Vec<String>,
}

/// Whether a setting belongs to the account, so that a backup brings it to any computer.
fn travels(name: &str) -> bool {
    if LOCAL_AI.contains(&name) { return true; }
    let Some(rest) = name.strip_prefix(PREFIX) else { return false };
    // Windows takes a name in any letter case, so another case would be the same setting.
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_') { return false; }
    DATABASE.contains(&rest) || !(MACHINE.contains(&rest) || MACHINE_ENDINGS.iter().any(|end| name.ends_with(end)))
}

/// The name and the value a line sets, as the app and the server read a line.
fn setting(line: &str) -> Option<(&str, &str)> {
    let line = line.trim();
    if line.starts_with('#') { return None; }
    let (name, value) = line.split_once('=')?;
    let name = name.trim();
    let name = name.strip_prefix("export").filter(|rest| rest.starts_with(char::is_whitespace)).unwrap_or(name);
    Some((name.trim(), value.trim()))
}

fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// The text in pieces: one line, or all the lines of a quoted value that goes over several.
fn pieces(mut text: &str) -> Vec<&str> {
    let mut list = Vec::new();
    while !text.is_empty() {
        let after_line = |from: usize| text[from..].find('\n').map_or(text.len(), |at| from + at + 1);
        let line = after_line(0);
        let mut end = line;
        if setting(&text[..line]).is_some() {
            let value = text[..line].find('=').map_or(line, |at| at + 1);
            let start = value + text[value..line].len() - text[value..line].trim_start().len();
            if let Some(quote) = text[start..].chars().next().filter(|c| "\"'`".contains(*c)) {
                if let Some(close) = text[start + 1..].find(quote) { end = after_line(start + 1 + close); }
            }
            // A quotation mark that was never closed must not take the settings after it along.
            if text[line..end].lines().filter_map(setting).any(|(name, _)| travels(name)) { end = line; }
        }
        list.push(&text[..end]);
        text = &text[end..];
    }
    list
}

/// The name under which a piece of the backup's settings stays out, or None when the account's.
fn left_out_name(piece: &str) -> Option<&str> {
    let mut lines = piece.lines();
    let (name, _) = setting(lines.next()?)?;
    if !travels(name) { return Some(name); }
    // The app reads a value of several lines line by line, so a line inside it can be a setting too.
    // The last line of a key in base64 only looks like one: nothing follows its "=".
    let hides = lines.filter_map(setting).any(|(inner, value)| {
        plain_name(inner) && !travels(inner) && !value.bytes().all(|b| b"=\"'`".contains(&b))
    });
    hides.then_some(name)
}

fn value<'a>(values: &'a HashMap<String, String>, name: &str) -> Option<&'a String> {
    values.get(name).or_else(|| values.get(&format!("export {name}")))
}

/// The backup's settings with this computer's own in the place of those of the other computer, and
/// the names that stayed out. A backup of this computer as it is now comes back byte for byte.
fn merged(own: &str, archived: &str) -> (String, Vec<String>) {
    let (own_values, archived_values) = (parse_env(own), parse_env(archived));
    let note = |piece: &&str| piece.trim() == CHOSEN_PORT_NOTE;
    // A computer without this line answers on every address. The backup of a closed one stays closed.
    let closed = |piece: &str| setting(piece).is_some_and(|(name, host)| name == "AIMEAT_BIND_HOST" && host.trim_matches(['"', '\'']) == "127.0.0.1");
    let own_open = value(&own_values, "AIMEAT_BIND_HOST").is_none();

    let own_pieces = pieces(own);
    let in_own = |piece: &str| own_pieces.iter().any(|p| p.trim() == piece.trim());
    let mine: Vec<&str> = own_pieces.iter().copied()
        .filter(|p| note(p) || setting(p.lines().next().unwrap_or("")).is_some_and(|(name, _)| !travels(name))).collect();
    let (mut kept, mut theirs, mut names) = (String::new(), Vec::new(), Vec::<String>::new());
    for piece in pieces(archived) {
        if piece.trim() == HEADER { continue; }
        if note(&piece) { theirs.push(piece); continue; }
        match left_out_name(piece) {
            Some(_) if own_open && closed(piece) => kept.push_str(piece),
            Some(name) if travels(name) && in_own(piece) => kept.push_str(piece),
            Some(name) => {
                theirs.push(piece);
                let hidden = travels(name);
                if plain_name(name) && (hidden || value(&own_values, name) != value(&archived_values, name)) && !names.iter().any(|n| n == name) {
                    names.push(name.to_string());
                }
            }
            None => kept.push_str(piece),
        }
    }
    if theirs.iter().map(|p| p.trim()).eq(mine.iter().map(|p| p.trim())) { return (archived.to_string(), Vec::new()); }
    let mut text = String::new();
    if !mine.is_empty() {
        text.push_str(&format!("{HEADER}\n"));
        for piece in mine { text.push_str(piece.trim_end()); text.push('\n'); }
        text.push('\n');
    }
    text.push_str(kept.trim_start_matches(['\r', '\n']));
    // The local AI provider in the settings follows the address the AIMEAT listens on.
    (crate::local_ai::sync_env(&text).unwrap_or(text), names)
}

fn to_show(mut names: Vec<String>) -> Vec<String> {
    names.truncate(MAX_NAMED);
    names.into_iter().map(|n| n.chars().filter(|c| !c.is_control()).take(MAX_NAME).collect()).collect()
}

/// Give the restored folder this computer's own settings and shared folders. The caller has checked
/// that both .env files are regular files of a normal size.
pub fn keep_this_computers_own(current: &Path, restored: &Path) -> Result<LeftOut, String> {
    let read = |folder: &Path| fs::read_to_string(folder.join(".env")).map_err(|e| format!("Cannot read Desktop settings: {e}"));
    let archived = read(restored)?;
    let (text, settings) = merged(&read(current)?, &archived);
    if text != archived { env_file::replace(&restored.join(".env"), &text)?; }
    let folders = crate::shared_folders::keep_own_notes(current, restored)?;
    Ok(LeftOut { settings: to_show(settings), folders: to_show(folders) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names and the endings in the server's own list, read from its source.
    fn servers_list() -> (Vec<String>, Vec<String>) {
        let source = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../aimeat/src/services/node-backup/internal/settings.ts")).unwrap();
        let line = source.lines().find(|l| l.starts_with("const MACHINE_RE = ")).expect("the server names its list MACHINE_RE").to_string();
        let group = |open: &str| -> Vec<String> {
            let from = line.find(open).unwrap_or_else(|| panic!("no {open} in {line}")) + open.len();
            line[from..from + line[from..].find(')').unwrap()].split('|').map(str::to_string).collect()
        };
        (group("|AIMEAT_("), group("*_("))
    }

    #[test]
    fn every_machine_setting_of_the_servers_backup_is_one_here() {
        let (names, endings) = servers_list();
        assert!(names.len() >= 11 && endings.len() >= 4, "{names:?} {endings:?}");
        for name in names { assert_eq!(travels(&format!("{PREFIX}{name}")), DATABASE.contains(&name.as_str()), "{name}"); }
        for ending in endings { assert!(!travels(&format!("{PREFIX}ANY_{ending}")), "{ending}"); }
        assert!(!travels("DATABASE_URL"));
    }

    #[test]
    fn the_accounts_own_settings_travel() {
        for name in ["AIMEAT_NODE_ID", "AIMEAT_ENCRYPTION_KEY", "AIMEAT_TOTP_ENCRYPTION_KEY", "AIMEAT_SMTP_HOST", "AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET",
            "AIMEAT_FILE_STORE", "AIMEAT_AI_PROVIDERS", "AIMEAT_STORAGE_QUOTA_MB", "DESKTOP_LOCAL_AI_URL"] { assert!(travels(name), "{name}"); }
        for name in ["NODE_OPTIONS", "node_options", "HTTPS_PROXY", "AIMEAT_goose_bin", "AIMEAT_", "PATH", "DESKTOP_OTHER", "AIMEAT_CLAUDE_CMD"] { assert!(!travels(name), "{name}"); }
    }
}
