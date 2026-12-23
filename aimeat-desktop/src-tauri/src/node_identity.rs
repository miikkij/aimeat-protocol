// The identifier of the person's own AIMEAT (AIMEAT_NODE_ID), and whether it can still change.
//
// Every account is named after it (alice@identifier), and a federation knows a node by it, so two
// installs must not share one and a used one must not change. Until 2026-12-23 every install got the
// same identifier. A new install now gets a random one, and the person can replace it until the
// first account exists. That is read from the stopped node's own database with the bundled Node:
// while the node runs, somebody could make the first account between the check and the save.

use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};

/// Whether the identifier can change now, as the settings page asks it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeIdState {
    /// No account yet, and the node is stopped.
    Free,
    /// The node runs; stopping it answers the question.
    Running,
    /// An account already carries it.
    Accounts,
    /// The database could not be read, so nothing is changed.
    Unknown,
}

/// A random identifier for a new install.
pub fn new_node_id() -> String {
    format!("aimeat-{}", &super::gen_hex_key()[..12])
}

/// An identifier the person may choose: what every part of a federation accepts as a node id.
/// server.js holds the same rule.
pub fn valid_node_id(id: &str) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    (3..=64).contains(&id.len()) && id.starts_with(plain) && id.ends_with(plain)
        && id.chars().all(|c| plain(c) || c == '-')
}

/// The same question the node asks at its first run (operatorAccountState): any account but the
/// `anonymous` one the node makes itself. A database without the table has never been started.
const ACCOUNTS_QUERY: &str = "const { DatabaseSync } = require('node:sqlite');\
const db = new DatabaseSync(process.argv[1], { readOnly: true });\
const table = db.prepare(\"SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'owners'\").get();\
const any = table && db.prepare(\"SELECT 1 AS x FROM owners WHERE name <> 'anonymous' LIMIT 1\").get();\
process.stdout.write(any ? 'accounts' : 'none');";

/// The name of the only account, or nothing when there are none or several.
const ONLY_ACCOUNT_QUERY: &str = "const { DatabaseSync } = require('node:sqlite');\
const db = new DatabaseSync(process.argv[1], { readOnly: true });\
const all = db.prepare(\"SELECT name FROM owners WHERE name <> 'anonymous' LIMIT 2\").all();\
process.stdout.write(all.length === 1 ? String(all[0].name) : '');";

/// The account's name, when this AIMEAT has exactly one. Read only, so the node may be running.
pub fn only_account(node_bin: &Path, database: &Path) -> Option<String> {
    if !database.exists() { return None; }
    let output = query(node_bin, ONLY_ACCOUNT_QUERY, database).output().ok()?;
    String::from_utf8(output.stdout).ok().filter(|name| output.status.success() && !name.is_empty())
}

fn query(node_bin: &Path, script: &str, database: &Path) -> Command {
    let mut command = Command::new(node_bin);
    command.arg("-e").arg(script).arg(database).env_remove("NODE_OPTIONS")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

/// Whether the database of a stopped node holds an account. An error is never read as "no".
pub fn accounts_exist(node_bin: &Path, database: &Path) -> Result<bool, String> {
    if !database.exists() { return Ok(false); }
    let output = query(node_bin, ACCOUNTS_QUERY, database).output().map_err(|e| format!("Could not check the accounts: {}", e))?;
    match (output.status.success(), output.stdout.as_slice()) {
        (true, b"none") => Ok(false),
        (true, b"accounts") => Ok(true),
        _ => Err("Could not check whether this AIMEAT has accounts.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chosen_identifier_is_one_every_node_accepts() {
        for id in ["abc", "alices-computer", "aimeat-0f3a", &"a".repeat(64), &new_node_id()] { assert!(valid_node_id(id), "{}", id); }
        for id in ["", "ab", "Alice", "-alice", "alice-", "a b c", "a_b_c", "alice.home", "ålice", "a\"b", "a\nb", &"a".repeat(65)] { assert!(!valid_node_id(id), "{}", id); }
    }

    #[test]
    fn accounts_are_read_from_the_database_and_an_unreadable_one_is_an_error() {
        let node = Path::new("node");
        let dir = std::env::temp_dir().join(format!("aimeat-identity-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let make = |name: &str, sql: &str| {
            let path = dir.join(name);
            let script = "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync(process.argv[1]).exec(process.argv[2]);";
            assert!(Command::new(node).args(["-e", script]).arg(&path).arg(sql).stderr(Stdio::null()).status().unwrap().success());
            path
        };
        assert_eq!(accounts_exist(node, &dir.join("missing.db")), Ok(false));
        assert_eq!(accounts_exist(node, &make("new.db", "CREATE TABLE other (x)")), Ok(false));
        let owners = "CREATE TABLE owners (name TEXT); INSERT INTO owners VALUES ('anonymous');";
        assert_eq!(accounts_exist(node, &make("anonymous.db", owners)), Ok(false));
        let alice = make("alice.db", &format!("{owners} INSERT INTO owners VALUES ('alice');"));
        assert_eq!(accounts_exist(node, &alice), Ok(true));
        // A username is offered only when there is no doubt whose it is.
        assert_eq!(only_account(node, &alice).as_deref(), Some("alice"));
        assert_eq!(only_account(node, &make("two.db", &format!("{owners} INSERT INTO owners VALUES ('alice'), ('bob');"))), None);
        for name in ["anonymous.db", "new.db", "missing.db"] { assert_eq!(only_account(node, &dir.join(name)), None, "{name}"); }
        let broken = dir.join("broken.db");
        std::fs::write(&broken, "not a database, but long enough to look like something was here").unwrap();
        assert!(accounts_exist(node, &broken).is_err());
        assert_eq!(only_account(node, &broken), None);
        assert!(accounts_exist(Path::new("no-such-node-binary"), &broken).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
