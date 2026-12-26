use super::*;
use std::fs;
use std::io::{Read, Write};
use zip::write::SimpleFileOptions;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let mut id = [0_u8; 12];
        getrandom::getrandom(&mut id).unwrap();
        let id: String = id.iter().map(|b| format!("{b:02x}")).collect();
        let root = std::env::temp_dir().join(format!("aimeat-backup-test-{id}"));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn node(&self) -> PathBuf {
        let root = self.0.join("node");
        fs::create_dir_all(root.join("data/storage/empty")).unwrap();
        fs::write(root.join(".env"), b"AIMEAT_STORAGE=sqlite\nAIMEAT_SQLITE_PATH=./data/aimeat.db\nAIMEAT_ENCRYPTION_KEY=keep-this-key\n").unwrap();
        fs::write(root.join("data/aimeat.db"), b"SQLite format 3\0original database bytes").unwrap();
        fs::write(root.join("data/aimeat.db-wal"), b"write ahead log").unwrap();
        fs::write(root.join("data/storage/tiedot.txt"), "Tallennettu tieto: ääkköset").unwrap();
        root
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // The fixture creates this one random folder and never links anything outside it.
        if self.0.parent() == Some(std::env::temp_dir().as_path())
            && self.0.file_name().unwrap().to_string_lossy().starts_with("aimeat-backup-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[test]
fn restoring_a_backup_keeps_keys_database_files_and_empty_folders_together() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    let manifest = create(&root, &archive, "0.8.0").unwrap();
    assert_eq!(manifest.files.len(), 4);
    assert_eq!(inspect(&archive).unwrap().total_bytes, manifest.total_bytes);
    fs::write(root.join("data/aimeat.db"), b"SQLite format 3\0newer data").unwrap();
    fs::write(root.join("newer-only.txt"), b"preserve in recovery").unwrap();
    fs::write(root.join(".env"), b"AIMEAT_STORAGE=sqlite\nAIMEAT_ENCRYPTION_KEY=newer-key\n").unwrap();
    let (_, recovery) = restore(&root, &archive).unwrap();
    assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    assert!(fs::read_to_string(root.join(".env")).unwrap().contains("keep-this-key"));
    assert_eq!(fs::read(root.join("data/aimeat.db-wal")).unwrap(), b"write ahead log");
    assert_eq!(fs::read_to_string(root.join("data/storage/tiedot.txt")).unwrap(), "Tallennettu tieto: ääkköset");
    assert!(root.join("data/storage/empty").is_dir());
    assert!(!root.join("newer-only.txt").exists());
    assert_eq!(fs::read(recovery.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0newer data");
    assert_eq!(fs::read(recovery.join("newer-only.txt")).unwrap(), b"preserve in recovery");
    assert!(fs::read_to_string(recovery.join(".env")).unwrap().contains("newer-key"));
}

#[test]
fn encrypted_backup_hides_names_and_keys_and_restores_with_recovery() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip.age");
    let password = SecretString::from("fixture backup password with spaces".to_owned());
    let mut large = vec![0; 256 * 1024];
    getrandom::getrandom(&mut large).unwrap();
    fs::write(root.join("data/storage/multiple-blocks.bin"), &large).unwrap();
    create_encrypted(&root, &archive, "0.8.0", &password).unwrap();
    let bytes = fs::read(&archive).unwrap();
    assert!(bytes.starts_with(b"age-encryption.org/v1\n"));
    for secret in [b"keep-this-key".as_slice(), b"data/aimeat.db", b"aimeat-backup.json"] {
        assert!(!bytes.windows(secret.len()).any(|window| window == secret));
    }
    assert!(inspect_with_password(&archive, None).is_err());
    assert_eq!(inspect_with_password(&archive, Some(&password)).unwrap().files.len(), 5);
    // An unmodified age reader can open our output; encryption is an interoperable envelope.
    let decryptor = age::Decryptor::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut identity = age::scrypt::Identity::new(password.clone());
    identity.set_max_work_factor(18);
    let reader = decryptor.decrypt(std::iter::once(&identity as &dyn age::Identity)).unwrap();
    assert_eq!(zip::ZipArchive::new(reader).unwrap().len(), 9);
    fs::write(root.join("newer-only.txt"), b"retained in recovery").unwrap();
    let (_, recovery) = restore_encrypted(&root, &archive, &archive_digest(&archive).unwrap(), Some(&password)).unwrap();
    assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    assert_eq!(fs::read(root.join("data/storage/multiple-blocks.bin")).unwrap(), large);
    assert_eq!(fs::read(recovery.join("newer-only.txt")).unwrap(), b"retained in recovery");
    assert!(!root.join("newer-only.txt").exists());
    assert!(!fs::read_dir(&fixture.0).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().starts_with(".aimeat-restore-")));
}

#[test]
fn encrypted_restore_refuses_wrong_password_tampering_and_truncation_before_writes() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip.age");
    let password = SecretString::from("fixture backup password with spaces".to_owned());
    let mut large = vec![0; 256 * 1024];
    getrandom::getrandom(&mut large).unwrap();
    fs::write(root.join("data/storage/multiple-blocks.bin"), large).unwrap();
    create_encrypted(&root, &archive, "0.8.0", &password).unwrap();
    let wrong = SecretString::from("a completely different passphrase".to_owned());
    let original = fs::read(&archive).unwrap();
    assert_eq!(restore_encrypted(&root, &archive, &archive_digest(&archive).unwrap(), Some(&wrong)).unwrap_err(), "BACKUP_PASSWORD_INVALID");
    assert_current_untouched(&root);
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
    let mut changed = original.clone();
    let last = changed.len() - 1;
    changed[last] ^= 0x80;
    let mut middle = original.clone();
    middle[128 * 1024] ^= 0x40;
    for damaged in [changed, middle, original[..original.len() - 9].to_vec()] {
        fs::write(&archive, damaged).unwrap();
        assert_eq!(restore_encrypted(&root, &archive, &archive_digest(&archive).unwrap(), Some(&password)).unwrap_err(), "BACKUP_PASSWORD_INVALID");
        assert_current_untouched(&root);
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
    }
}

#[test]
fn encrypted_backup_refuses_short_or_unbounded_password_without_creating_file() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip.age");
    for value in ["short".to_owned(), " ".repeat(12), "a".repeat(1025)] {
        assert!(create_encrypted(&root, &archive, "0.8.0", &SecretString::from(value)).is_err());
        assert!(!archive.exists());
    }
}

#[test]
fn missing_filesystem_acls_allow_only_ciphertext_backup_destinations() {
    let fixture = Fixture::new();
    let encrypted = fixture.0.join("portable.zip.age");
    let plaintext = fixture.0.join("unsafe.zip");
    let no_acl = |_: &Path| Err("This filesystem does not support private ACLs.".to_owned());
    let file = backup_destination(&encrypted, true, no_acl).unwrap();
    assert_eq!(file.metadata().unwrap().len(), 0);
    drop(file);
    assert!(encrypted.exists());
    assert!(backup_destination(&plaintext, false, no_acl).is_err());
    assert!(!plaintext.exists());
    // Privacy fallback does not weaken create-new: an existing file is never overwritten.
    fs::write(&encrypted, b"existing ciphertext").unwrap();
    assert!(backup_destination(&encrypted, true, no_acl).is_err());
    assert_eq!(fs::read(&encrypted).unwrap(), b"existing ciphertext");
}

#[test]
fn encrypted_headers_cannot_request_unbounded_key_derivation_or_allocation() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("hostile.age");
    let password = SecretString::from("fixture backup password with spaces".to_owned());
    // Valid age syntax with a deliberately excessive work factor. No expensive KDF is needed.
    let costly = b"age-encryption.org/v1\n-> scrypt AAAAAAAAAAAAAAAAAAAAAA 63\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n--- AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n00000000000000000000000000000000";
    fs::write(&archive, costly).unwrap();
    assert_eq!(restore_encrypted(&root, &archive, &archive_digest(&archive).unwrap(), Some(&password)).unwrap_err(), "BACKUP_TOO_LARGE");
    assert_current_untouched(&root);
    let mut oversized = b"age-encryption.org/v1\n".to_vec();
    oversized.extend(vec![b'A'; 4096]);
    fs::write(&archive, oversized).unwrap();
    assert_eq!(inspect_with_password(&archive, Some(&password)).unwrap_err(), "BACKUP_TOO_LARGE");
    assert_current_untouched(&root);
}

#[test]
fn portable_restore_preserves_this_computers_preferences() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("legacy.zip");
    fs::write(root.join(MACHINE_PREFERENCES), br#"{"start_at_login":true}"#).unwrap();
    let manifest = create(&root, &archive, "0.8.0").unwrap();
    assert!(!manifest.files.iter().any(|file| file.path == MACHINE_PREFERENCES));
    let current = br#"{"start_at_login":false,"language":"fi"}"#;
    fs::write(root.join(MACHINE_PREFERENCES), current).unwrap();
    restore(&root, &archive).unwrap();
    assert_eq!(fs::read(root.join(MACHINE_PREFERENCES)).unwrap(), current);

    // An older or externally produced archive may include this machine-local filename.
    let mut entries = archive_entries(&archive);
    let preference_bytes = br#"{"start_at_login":true,"start_local_node":true}"#.to_vec();
    let (_, bytes) = entries.iter_mut().find(|(name, _)| name == MANIFEST).unwrap();
    let mut manifest: BackupManifest = serde_json::from_slice(bytes).unwrap();
    manifest.files.push(BackupFile { path: MACHINE_PREFERENCES.into(), bytes: preference_bytes.len() as u64, sha256: format!("{:x}", Sha256::digest(&preference_bytes)) });
    manifest.total_bytes += preference_bytes.len() as u64;
    *bytes = serde_json::to_vec(&manifest).unwrap();
    entries.push((format!("data/{MACHINE_PREFERENCES}"), preference_bytes));
    write_entries(&archive, entries, None);
    fs::remove_file(root.join(MACHINE_PREFERENCES)).unwrap();
    restore(&root, &archive).unwrap();
    assert!(!root.join(MACHINE_PREFERENCES).exists());
}

fn restore_and_report(root: &Path, archive: &Path) -> LeftOut {
    restore_reported(root, archive, &archive_digest(archive).unwrap(), None).unwrap().2
}

fn settings_of(root: &Path) -> HashMap<String, String> {
    crate::node_manager::parse_env(&fs::read_to_string(root.join(".env")).unwrap())
}

const DATABASE_LINES: &str = "AIMEAT_STORAGE=sqlite\nAIMEAT_SQLITE_PATH=./data/aimeat.db\n";

#[test]
fn a_backup_from_another_computer_brings_its_account_and_no_program_proxy_or_port() {
    let fixture = Fixture::new();
    let root = fixture.node();
    fs::write(root.join(".env"), format!("{DATABASE_LINES}# Mail\nAIMEAT_SMTP_HOST=mail.example\nAIMEAT_ENCRYPTION_KEY=keep-this-key\n\
        AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET=\"sign-in\"\nexport AIMEAT_NODE_ID=alices-node\nDESKTOP_LOCAL_AI_URL=\"http://127.0.0.1:1234/v1\"\n\
        AIMEAT_PORT=42000\nAIMEAT_BIND_HOST=\"0.0.0.0\"\nAIMEAT_GOOSE_BIN=C:/other/goose.exe\nAIMEAT_MCP_STDIO_ALLOWED_COMMANDS=other\n\
        NODE_OPTIONS=--import=./other.mjs\nexport HTTPS_PROXY=http://proxy.example\naimeat_ffmpeg_path=other\n")).unwrap();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();

    // The computer that restores it: its own port, its own program and its own option for Node.
    fs::write(root.join(".env"), format!("{DATABASE_LINES}AIMEAT_ENCRYPTION_KEY=newer-key\nAIMEAT_PORT=41050\nAIMEAT_BIND_HOST=\"127.0.0.1\"\n\
        AIMEAT_FFMPEG_PATH=C:/mine/ffmpeg.exe\nNODE_OPTIONS=--max-old-space-size=4096\n")).unwrap();
    let left_out = restore_and_report(&root, &archive);
    let now = settings_of(&root);
    let is = |name: &str| now.get(name).map(String::as_str);
    for (name, value) in [("AIMEAT_SMTP_HOST", "mail.example"), ("AIMEAT_ENCRYPTION_KEY", "keep-this-key"), ("AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET", "sign-in"),
        ("export AIMEAT_NODE_ID", "alices-node"), ("DESKTOP_LOCAL_AI_URL", "http://127.0.0.1:1234/v1"), ("AIMEAT_SQLITE_PATH", "./data/aimeat.db"),
        ("AIMEAT_PORT", "41050"), ("AIMEAT_BIND_HOST", "127.0.0.1"), ("AIMEAT_FFMPEG_PATH", "C:/mine/ffmpeg.exe"), ("NODE_OPTIONS", "--max-old-space-size=4096")] {
        assert_eq!(is(name), Some(value), "{name}");
    }
    for name in ["AIMEAT_GOOSE_BIN", "AIMEAT_MCP_STDIO_ALLOWED_COMMANDS", "HTTPS_PROXY", "export HTTPS_PROXY", "aimeat_ffmpeg_path"] { assert_eq!(is(name), None, "{name}"); }
    let text = fs::read_to_string(root.join(".env")).unwrap();
    assert!(text.contains("# Mail\n") && !text.contains("other") && !text.contains("proxy.example"), "{text}");
    assert_eq!(left_out.settings, ["AIMEAT_PORT", "AIMEAT_BIND_HOST", "AIMEAT_GOOSE_BIN", "AIMEAT_MCP_STDIO_ALLOWED_COMMANDS", "NODE_OPTIONS", "HTTPS_PROXY", "aimeat_ffmpeg_path"]);

    // Restored once more, the same account has the same settings, and no line is there twice.
    restore_and_report(&root, &archive);
    assert_eq!(fs::read_to_string(root.join(".env")).unwrap(), text);
}

#[test]
fn a_backup_of_this_computer_comes_back_as_it_was() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let own = format!("{DATABASE_LINES}AIMEAT_PORT=40050\r\nAIMEAT_BIND_HOST=\"0.0.0.0\"\nNODE_OPTIONS=--max-old-space-size=4096\nHTTPS_PROXY=http://proxy.example\nAIMEAT_GOOSE_BIN=goose");
    fs::write(root.join(".env"), &own).unwrap();
    let notes = root.join("shared-folders");
    fs::create_dir(&notes).unwrap();
    let note = br#"{"id":"abc123def456","path":"C:/alice/pictures","chosen_at":"2026-12-24T12:00:00Z"}"#;
    fs::write(notes.join("abc123def456.json"), note).unwrap();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    assert_eq!(restore_and_report(&root, &archive), LeftOut::default());
    assert_eq!(fs::read_to_string(root.join(".env")).unwrap(), own);
    assert_eq!(fs::read(notes.join("abc123def456.json")).unwrap(), note);
}

#[test]
fn a_value_of_several_lines_comes_back_whole_and_hides_no_setting() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let key = "AIMEAT_APNS_KEY=\"-----BEGIN PRIVATE KEY-----\nMIIEvQ+/a\nabcd==\n-----END PRIVATE KEY-----\"\n";
    fs::write(root.join(".env"), format!("{DATABASE_LINES}{key}AIMEAT_NOTE=\"\nNODE_OPTIONS=--import=./other.mjs\n\"\n\
        PATH='never closed\nAIMEAT_ENCRYPTION_KEY='keep-this-key'\n")).unwrap();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    fs::write(root.join(".env"), DATABASE_LINES).unwrap();
    let left_out = restore_and_report(&root, &archive);
    let text = fs::read_to_string(root.join(".env")).unwrap();
    assert!(text.contains(key), "{text}");
    assert_eq!(settings_of(&root)["AIMEAT_ENCRYPTION_KEY"], "keep-this-key");
    assert!(!text.contains("NODE_OPTIONS") && !text.contains("PATH='"), "{text}");
    assert_eq!(left_out.settings, ["AIMEAT_NOTE", "PATH"]);
}

#[test]
fn a_backup_keeps_an_aimeat_closed_on_a_computer_whose_settings_name_no_address() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    fs::write(root.join(".env"), format!("{DATABASE_LINES}AIMEAT_BIND_HOST=\"127.0.0.1\"\n")).unwrap();
    create(&root, &archive, "0.8.0").unwrap();
    fs::write(root.join(".env"), DATABASE_LINES).unwrap();
    assert_eq!(restore_and_report(&root, &archive), LeftOut::default());
    assert_eq!(settings_of(&root)["AIMEAT_BIND_HOST"], "127.0.0.1");
}

#[test]
fn a_backup_shares_only_the_folders_that_this_computer_shares_already() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let notes = root.join("shared-folders");
    let note = |id: &str, path: &str| fs::write(notes.join(format!("{id}.json")), format!(r#"{{"id":"{id}","path":"{path}","chosen_at":"2026-12-24T12:00:00Z"}}"#)).unwrap();
    fs::create_dir(&notes).unwrap();
    for (id, path) in [("aaaaaaaaaaaa", "C:/bob/letters"), ("bbbbbbbbbbbb", "C:/alice/pictures"), ("cccccccccccc", "C:/alice/taxes")] { note(id, path); }
    fs::write(notes.join("dddddddddddd.json"), "not a note").unwrap();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    fs::remove_dir_all(&notes).unwrap();
    fs::create_dir(&notes).unwrap();
    note("bbbbbbbbbbbb", "C:/alice/pictures");
    note("cccccccccccc", "C:/alice/recipes");
    let left_out = restore_and_report(&root, &archive);
    let mut names: Vec<_> = fs::read_dir(&notes).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    assert_eq!(names, ["bbbbbbbbbbbb.json"]);
    assert_eq!(left_out, LeftOut { settings: vec![], folders: vec!["C:/alice/taxes".into(), "C:/bob/letters".into()] });
}

#[test]
fn a_backup_cannot_be_written_inside_the_data_it_copies_or_over_an_existing_file() {
    let fixture = Fixture::new();
    let root = fixture.node();
    assert!(create(&root, &root.join("backup.zip"), "0.8.0").is_err());
    assert!(!root.join("backup.zip").exists());
    let archive = fixture.0.join("backup.zip");
    fs::write(&archive, b"older backup").unwrap();
    assert!(create(&root, &archive, "0.8.0").is_err());
    assert_eq!(fs::read(&archive).unwrap(), b"older backup");
}

#[test]
fn corrupt_archives_leave_the_current_data_unchanged() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("broken.zip");
    fs::write(&archive, b"not a zip").unwrap();
    assert!(restore(&root, &archive).is_err());
    assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[test]
fn paths_that_escape_or_alias_other_files_are_refused_before_restore() {
    let fixture = Fixture::new();
    let root = fixture.node();
    for (i, path) in ["../outside", "data/../../outside", "/absolute", "data/C:/outside", "data/a/../b", "data/file:stream", "data/NUL", "data/trailing."].iter().enumerate() {
        let archive = fixture.0.join(format!("bad-{i}.zip"));
        let file = fs::File::create(&archive).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.start_file(*path, SimpleFileOptions::default()).unwrap();
        zip.write_all(b"bad").unwrap();
        zip.finish().unwrap();
        assert!(restore(&root, &archive).is_err(), "accepted {path}");
        assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    }
    assert!(!fixture.0.join("outside").exists());
}

#[test]
fn an_external_database_path_cannot_be_called_a_complete_backup() {
    let fixture = Fixture::new();
    let root = fixture.node();
    fs::write(root.join(".env"), b"AIMEAT_STORAGE=sqlite\nAIMEAT_SQLITE_PATH=../other.db\n").unwrap();
    assert!(create(&root, &fixture.0.join("backup.zip"), "0.8.0").is_err());
}

fn archive_entries(path: &Path) -> Vec<(String, Vec<u8>)> {
    let mut archive = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    (0..archive.len()).map(|index| {
        let mut entry = archive.by_index(index).unwrap();
        let name = entry.name().unwrap().into_owned();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        (name, bytes)
    }).collect()
}

fn write_entries(path: &Path, entries: Vec<(String, Vec<u8>)>, symlink: Option<&str>) {
    let mut archive = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, bytes) in entries {
        if name.ends_with('/') {
            archive.add_directory(name, SimpleFileOptions::default()).unwrap();
        } else if symlink == Some(name.as_str()) {
            archive.add_symlink(name, "../../outside", SimpleFileOptions::default()).unwrap();
        } else {
            archive.start_file(name, SimpleFileOptions::default()).unwrap();
            archive.write_all(&bytes).unwrap();
        }
    }
    archive.finish().unwrap();
}

fn assert_current_untouched(root: &Path) {
    assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    assert!(fs::read_to_string(root.join(".env")).unwrap().contains("keep-this-key"));
    assert!(fs::read_dir(root.parent().unwrap()).unwrap().all(|entry| {
        let name = entry.unwrap().file_name().to_string_lossy().into_owned();
        !name.starts_with(".aimeat-restore-") && !name.contains("-recovery-")
    }));
}

#[test]
fn valid_manifest_cannot_hide_tampered_or_missing_files_or_symlinks() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let clean = fixture.0.join("clean.zip");
    create(&root, &clean, "0.8.0").unwrap();
    let target = "data/data/storage/tiedot.txt";
    for scenario in ["changed", "missing", "unexpected", "symlink"] {
        let archive = fixture.0.join(format!("{scenario}.zip"));
        let mut entries = archive_entries(&clean);
        match scenario {
            "changed" => entries.iter_mut().find(|(name, _)| name == target).unwrap().1[0] ^= 1,
            "missing" => entries.retain(|(name, _)| name != target),
            "unexpected" => entries.push(("data/unlisted.txt".into(), b"unexpected".to_vec())),
            _ => (),
        }
        write_entries(&archive, entries, (scenario == "symlink").then_some(target));
        let error = restore(&root, &archive).unwrap_err();
        if scenario == "changed" { assert!(error.contains("checksum")); }
        assert_current_untouched(&root);
    }
}

#[test]
fn unsafe_manifest_paths_and_case_aliases_cannot_replace_data() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let clean = fixture.0.join("clean.zip");
    create(&root, &clean, "0.8.0").unwrap();
    for (i, path) in ["../outside", "/absolute", "C:/drive", "file:stream", "NUL.txt", "trailing.", "data\\escape", ".ENV"].iter().enumerate() {
        let archive = fixture.0.join(format!("unsafe-{i}.zip"));
        let mut entries = archive_entries(&clean);
        let (_, bytes) = entries.iter_mut().find(|(name, _)| name == MANIFEST).unwrap();
        let mut manifest: BackupManifest = serde_json::from_slice(bytes).unwrap();
        let file = manifest.files.iter_mut().find(|file| file.path == "data/storage/tiedot.txt").unwrap();
        file.path = path.to_string();
        *bytes = serde_json::to_vec(&manifest).unwrap();
        let (name, _) = entries.iter_mut().find(|(name, _)| name == "data/data/storage/tiedot.txt").unwrap();
        *name = format!("data/{path}");
        write_entries(&archive, entries, None);
        assert!(restore(&root, &archive).is_err(), "accepted unsafe path {path}");
        assert_current_untouched(&root);
    }
    assert!(!fixture.0.join("outside").exists());
}

#[test]
fn oversized_manifest_is_rejected_and_confirmation_identifies_exact_archive() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    let confirmed_digest = archive_digest(&archive).unwrap();
    assert!(restore_verified(&root, &archive, &"0".repeat(64)).unwrap_err().contains("changed"));
    assert_current_untouched(&root);
    let mut entries = archive_entries(&archive);
    let (_, bytes) = entries.iter_mut().find(|(name, _)| name == MANIFEST).unwrap();
    let mut manifest: BackupManifest = serde_json::from_slice(bytes).unwrap();
    manifest.files[0].bytes = MAX_FILE + 1;
    manifest.total_bytes = MAX_FILE + 1;
    *bytes = serde_json::to_vec(&manifest).unwrap();
    write_entries(&archive, entries, None);
    assert_ne!(archive_digest(&archive).unwrap(), confirmed_digest);
    assert!(restore(&root, &archive).is_err());
    assert_current_untouched(&root);
}

#[test]
fn uninitialized_or_non_sqlite_folder_cannot_be_switched() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    let unrelated = fixture.0.join("unrelated");
    fs::create_dir(&unrelated).unwrap();
    fs::write(unrelated.join("personal.txt"), b"keep").unwrap();
    assert!(restore(&unrelated, &archive).is_err());
    assert_eq!(fs::read(unrelated.join("personal.txt")).unwrap(), b"keep");
}

#[test]
fn oversized_zip_directory_is_refused_before_allocating_its_index() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    let mut bytes = fs::read(&archive).unwrap();
    let end = bytes.windows(4).rposition(|window| window == b"PK\x05\x06").unwrap();
    bytes[end + 12..end + 16].copy_from_slice(&((MAX_CENTRAL_DIRECTORY + 1) as u32).to_le_bytes());
    fs::write(&archive, bytes).unwrap();
    let error = restore(&root, &archive).unwrap_err();
    assert!(error.contains("safe backup limits"));
    assert_current_untouched(&root);
}

#[test]
fn a_damaged_current_database_can_be_recovered_without_discarding_it() {
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    fs::write(root.join("data/aimeat.db"), b"damaged database").unwrap();
    assert!(create(&root, &fixture.0.join("damaged.zip"), "0.8.0").is_err());
    let (_, recovery) = restore(&root, &archive).unwrap();
    assert_eq!(fs::read(root.join("data/aimeat.db")).unwrap(), b"SQLite format 3\0original database bytes");
    assert_eq!(fs::read(recovery.join("data/aimeat.db")).unwrap(), b"damaged database");
}

#[cfg(unix)]
#[test]
fn backups_and_restored_files_have_owner_only_permissions() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let fixture = Fixture::new();
    let root = fixture.node();
    let archive = fixture.0.join("backup.zip");
    create(&root, &archive, "0.8.0").unwrap();
    assert_eq!(fs::metadata(&archive).unwrap().permissions().mode() & 0o777, 0o600);
    restore(&root, &archive).unwrap();
    assert_eq!(fs::metadata(&root).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(root.join(".env")).unwrap().permissions().mode() & 0o777, 0o600);
    symlink(&archive, root.join("linked-backup")).unwrap();
    assert!(create(&root, &fixture.0.join("linked.zip"), "0.8.0").is_err());
}
