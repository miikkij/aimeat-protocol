// The copy and the import against two real servers. Ignored in the ordinary run: it needs their
// addresses and credentials in the environment.
//   AIMEAT_LIVE_CONNECTION  the approved computer, as the app keeps it (JSON of Connection)
//   AIMEAT_LIVE_TARGET      the address of the AIMEAT that takes the copy
//   AIMEAT_LIVE_LOGIN       its account holder's sign-in: the JSON body of POST /v1/ghii/login
//   AIMEAT_LIVE_FOLDER      optional: the folder of a finished copy, which is then imported and kept
//   AIMEAT_LIVE_PASSWORD    optional: the copy is made with this password
// Run: cargo test live_copy -- --ignored --nocapture
use super::fetch::{make_copy, Progress, Work};
use super::import::{self, Import};
use super::*;
use crate::backup_archive::SecretString;
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use tauri::async_runtime::block_on;

fn env(name: &str) -> String { std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set")) }

#[test]
#[ignore = "needs two running servers"]
fn live_copy_and_import() {
    let connection: Connection = serde_json::from_str(&env("AIMEAT_LIVE_CONNECTION")).unwrap();
    let password = std::env::var("AIMEAT_LIVE_PASSWORD").ok().map(SecretString::from);
    let finished = std::env::var("AIMEAT_LIVE_FOLDER").ok().map(std::path::PathBuf::from);
    let folder = std::env::temp_dir().join(format!("aimeat-live-copy-{}", backup_archive::random_id().unwrap()));
    let cancel: &'static AtomicBool = Box::leak(Box::new(AtomicBool::new(false)));
    let quiet = |_: Progress| {};

    let (inside, record) = if let Some(inside) = finished {
        let record: CopyRecord = serde_json::from_slice(&fs::read(inside.join(COPY_FILE)).unwrap()).unwrap();
        (inside, record)
    } else {
        backup_archive::private_folder(&folder).unwrap();
        let started = Instant::now();
        let (record, warning) = block_on(make_copy(&Work {
            folder: &folder, connection: &connection, parts: None, password: password.clone(), cancel, progress: &quiet,
            pause: Duration::from_millis(500),
        })).unwrap();
        println!("copy: {} files, {} bytes, {:.1} s, warning {warning:?}", record.files.len(), record.bytes, started.elapsed().as_secs_f32());
        (folder.join(&record.id), record)
    };

    // A sign-in lasts a quarter of an hour and an import of a large account longer, so each one signs in.
    let target = env("AIMEAT_LIVE_TARGET");
    let login: Value = serde_json::from_str(&env("AIMEAT_LIVE_LOGIN")).unwrap();
    let import = || {
        let answer = block_on(api(&http_client().unwrap(), Method::POST, &format!("{target}/v1/ghii/login"), None, Some(&login))).unwrap();
        import::run(&Import {
            folder: &inside, record: &record, password: password.as_ref(), base_url: target.clone(),
            session: answer["data"]["token"].as_str().unwrap().to_string(), cancel, progress: &quiet, pause: Duration::from_secs(5),
        }).unwrap()
    };
    let started = Instant::now();
    let first = import();
    println!("import: {:.1} s {}", started.elapsed().as_secs_f32(), serde_json::to_string(&first).unwrap());
    let started = Instant::now();
    let again = import();
    println!("again: {:.1} s {}", started.elapsed().as_secs_f32(), serde_json::to_string(&again).unwrap());
    let _ = fs::remove_dir_all(&folder);

    assert_eq!((first.notes.failed, first.files.failed, first.apps.failed), (0, 0, 0), "{:?}", first.problems);
    assert_eq!((again.notes.added, again.files.added, again.apps.added), (0, 0, 0), "a second import adds nothing");
    assert_eq!(again.files.kept, first.files.added + first.files.kept);
}
