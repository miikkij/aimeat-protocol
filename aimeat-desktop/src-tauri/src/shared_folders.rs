// AIMEAT Desktop: the folders the person shares from this computer.
//
// A shared folder stays where it is on the disk. The person picks it in the system's own dialog, and
// this file writes one note per folder, `<data_dir>/shared-folders/<id>.json`, with the place and the
// time. The local server gets that directory in AIMEAT_SHARED_FOLDERS_DIR, reads the notes and
// watches the directory (aimeat/src/services/folder-share/internal/scan.ts). It decides whether a folder can be
// shared and says why not, and its page is where the person gives the licence and the audience, so
// picking a folder shares nothing.
//
// The page of this app never names a path: a command opens the dialog, and the answer is the id alone.

use crate::{backup_archive, node_manager};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// The variable that names the directory to the server.
pub const VARIABLE: &str = "AIMEAT_SHARED_FOLDERS_DIR";
const DIRECTORY: &str = "shared-folders";
const ID_LENGTH: usize = 12;
/// More than the longest path takes.
const MAX_NOTE: u64 = 256 * 1024;

// process-local: the app is one process (tauri-plugin-single-instance), and only it writes the notes.
static NOTES: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Note {
    id: String,
    path: String,
    chosen_at: String,
}

#[derive(Serialize)]
pub struct PickedFolder {
    pub id: String,
}

pub fn directory(data_dir: &Path) -> PathBuf {
    data_dir.join(DIRECTORY)
}

fn is_id(id: &str) -> bool {
    id.len() == ID_LENGTH && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// The same place on the disk, also when it is written in another way (letter case on Windows, a link).
fn same_place(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// The id of the note that already names this folder. A note that cannot be read is passed over: the
/// server passes it over too.
fn known(dir: &Path, folder: &Path) -> Result<Option<String>, String> {
    for entry in fs::read_dir(dir).map_err(|e| format!("The list of shared folders could not be read: {e}"))? {
        let file = entry.map_err(|e| format!("The list of shared folders could not be read: {e}"))?.path();
        let Some(id) = file.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".json")) else { continue };
        if !is_id(id) { continue; }
        let Some(note) = fs::read(&file).ok().and_then(|bytes| serde_json::from_slice::<Note>(&bytes).ok()) else { continue };
        if same_place(Path::new(&note.path), folder) { return Ok(Some(id.to_string())); }
    }
    Ok(None)
}

/// A restored backup brings its own notes. Keep only those this computer has too, with the same id and
/// the same place: a folder of this computer is shared only when the person picked it here. Returns the
/// places of the notes that were removed.
pub fn keep_own_notes(current: &Path, restored: &Path) -> Result<Vec<String>, String> {
    let read = |file: &Path| -> Option<Note> {
        if fs::metadata(file).ok()?.len() > MAX_NOTE { return None; }
        serde_json::from_slice(&fs::read(file).ok()?).ok()
    };
    let failed = |e: std::io::Error| format!("The list of shared folders in the backup could not be read: {e}");
    let dir = directory(restored);
    if !dir.is_dir() { return Ok(Vec::new()); }
    let mut left_out = Vec::new();
    for entry in fs::read_dir(&dir).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let file = entry.path();
        if entry.file_type().map_err(failed)?.is_dir() { continue; } // the server reads no folder in it
        let theirs = read(&file);
        let own = read(&directory(current).join(entry.file_name()));
        if matches!((&theirs, &own), (Some(a), Some(b)) if a.id == b.id && a.path == b.path) { continue; }
        fs::remove_file(&file).map_err(failed)?;
        if let Some(note) = theirs { left_out.push(note.path); }
    }
    left_out.sort();
    Ok(left_out)
}

/// Write the note of a picked folder and give its id. A folder that has a note keeps it.
fn remember(dir: &Path, folder: &Path, chosen_at: String) -> Result<String, String> {
    let _one = NOTES.lock().map_err(|e| e.to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("The list of shared folders could not be made: {e}"))?;
    node_manager::make_private(dir, 0o700)?;
    if let Some(id) = known(dir, folder)? { return Ok(id); }
    let path = folder.to_str().ok_or("The name of the folder has characters that cannot be saved.")?.to_string();
    let id = backup_archive::random_id()?[..ID_LENGTH].to_string();
    let bytes = serde_json::to_vec_pretty(&Note { id: id.clone(), path, chosen_at }).map_err(|e| e.to_string())?;
    // The server reads the directory at every change, so the note gets its name when it is whole.
    let part = dir.join(format!("{id}.part"));
    let written = (|| {
        let mut file = fs::File::create(&part)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&part, dir.join(format!("{id}.json")))
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&part);
        return Err(format!("The folder could not be saved: {e}"));
    }
    Ok(id)
}

/// Open the system's folder dialog and note the folder. None when the person cancelled.
#[tauri::command]
pub async fn pick_shared_folder(app: AppHandle, lang: Option<String>) -> Result<Option<PickedFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let title = match lang.as_deref() {
            Some("fi") => "Valitse jaettava kansio",
            Some("es") => "Elegir la carpeta que quieres compartir",
            _ => "Choose the folder to share",
        };
        let Some(selected) = app.dialog().file().set_title(title).blocking_pick_folder() else { return Ok(None); };
        let folder = selected.into_path().map_err(|e| format!("Choose a folder on this computer: {e}"))?;
        let id = remember(&directory(&node_manager::data_dir(&app)?), &folder, chrono::Utc::now().to_rfc3339())?;
        Ok(Some(PickedFolder { id }))
    }).await.map_err(|e| format!("The folder could not be chosen: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A directory of its own for one test, removed when the test ends.
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("aimeat-shared-folders-{}", backup_archive::random_id().unwrap()));
            fs::create_dir_all(root.join("Harbour pictures")).unwrap();
            fs::create_dir_all(root.join("Notes")).unwrap();
            Temp(root)
        }
        fn notes(&self) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(directory(&self.0)).unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }
    fn at() -> String { "2026-12-24T12:00:00+00:00".to_string() }

    #[test]
    fn a_picked_folder_is_one_whole_note_the_server_can_read() {
        let t = Temp::new();
        let folder = t.0.join("Harbour pictures");
        let id = remember(&directory(&t.0), &folder, at()).unwrap();
        assert!(is_id(&id), "{id}");
        // No half-written file stays beside it.
        assert_eq!(t.notes(), [format!("{id}.json")]);
        let note: serde_json::Value = serde_json::from_slice(&fs::read(directory(&t.0).join(format!("{id}.json"))).unwrap()).unwrap();
        assert_eq!(note, serde_json::json!({ "id": id, "path": folder.to_str().unwrap(), "chosen_at": at() }));
    }

    #[test]
    fn the_same_folder_again_keeps_its_note_and_another_gets_its_own() {
        let t = Temp::new();
        let dir = directory(&t.0);
        let first = remember(&dir, &t.0.join("Harbour pictures"), at()).unwrap();
        let again = remember(&dir, &t.0.join("Notes").join("..").join("Harbour pictures"), "later".into()).unwrap();
        assert_eq!(first, again);
        let other = remember(&dir, &t.0.join("Notes"), at()).unwrap();
        assert_ne!(first, other);
        assert_eq!(t.notes().len(), 2);
        assert!(fs::read_to_string(dir.join(format!("{first}.json"))).unwrap().contains(&at()));
    }

    #[test]
    fn a_folder_whose_share_ended_gets_a_new_note() {
        let t = Temp::new();
        let dir = directory(&t.0);
        let first = remember(&dir, &t.0.join("Notes"), at()).unwrap();
        // The server removes the note when the person ends the share.
        fs::remove_file(dir.join(format!("{first}.json"))).unwrap();
        assert_ne!(remember(&dir, &t.0.join("Notes"), at()).unwrap(), first);
    }

    #[test]
    fn a_note_that_cannot_be_read_and_a_strange_file_stop_nothing() {
        let t = Temp::new();
        let dir = directory(&t.0);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("abcdef123456.json"), "{ half").unwrap();
        fs::write(dir.join("README.json"), "{}").unwrap();
        let id = remember(&dir, &t.0.join("Notes"), at()).unwrap();
        assert!(is_id(&id) && id != "abcdef123456");
        assert_eq!(t.notes().len(), 3);
    }

    #[cfg(windows)]
    #[test]
    fn letter_case_makes_no_second_note_on_windows() {
        let t = Temp::new();
        let dir = directory(&t.0);
        let first = remember(&dir, &t.0.join("Notes"), at()).unwrap();
        assert_eq!(remember(&dir, &t.0.join("NOTES"), at()).unwrap(), first);
    }
}
