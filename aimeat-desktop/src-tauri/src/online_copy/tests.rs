// The copy of an online account against a small HTTP server in this process: the permission, a
// download that breaks, a file that changed, and the import. The same against real servers is in
// live_tests.rs.
use super::commands::{due, server_address};
use super::fetch::{make_copy, Progress, Work};
use super::import::{self, Import};
use super::*;
use crate::backup_archive::SecretString;
use serde_json::json;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::async_runtime::block_on;

// ── The server ──────────────────────────────────────────────────────

#[derive(Clone, Debug)]
struct Asked { method: String, path: String, headers: Vec<(String, String)>, body: Vec<u8> }

impl Asked {
    fn header(&self, name: &str) -> Option<&str> { self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str()) }
    fn json(&self) -> Value { serde_json::from_slice(&self.body).unwrap() }
    fn is(&self, method: &str, path: &str) -> bool { self.method == method && self.path == path }
}

struct Answer { status: u16, headers: Vec<(String, String)>, body: Vec<u8>, /** Close after this many bytes of the body. */ cut: Option<usize> }

fn ok(data: Value) -> Answer { answer(200, json!({ "ok": true, "data": data })) }
fn refused(status: u16, code: &str) -> Answer { answer(status, json!({ "ok": false, "error": { "code": code, "message": "no" } })) }
fn answer(status: u16, body: Value) -> Answer { Answer { status, headers: vec![], body: body.to_string().into_bytes(), cut: None } }

struct Server { base: String, asked: Arc<Mutex<Vec<Asked>>> }

impl Server {
    fn start(handler: impl Fn(&Asked) -> Answer + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let asked: Arc<Mutex<Vec<Asked>>> = Arc::default();
        let (log, handler) = (asked.clone(), Arc::new(handler));
        std::thread::spawn(move || for stream in listener.incoming().flatten() {
            let (log, handler) = (log.clone(), handler.clone());
            std::thread::spawn(move || { let _ = serve(stream, &log, handler.as_ref()); });
        });
        Self { base, asked }
    }
    fn count(&self, method: &str, path: &str) -> usize { self.asked.lock().unwrap().iter().filter(|a| a.is(method, path)).count() }
}

fn serve(mut stream: TcpStream, log: &Mutex<Vec<Asked>>, handler: &(impl Fn(&Asked) -> Answer + ?Sized)) -> std::io::Result<()> {
    let mut bytes = Vec::new();
    let mut part = [0u8; 8192];
    let head = loop {
        let n = stream.read(&mut part)?;
        if n == 0 { return Ok(()); }
        bytes.extend_from_slice(&part[..n]);
        if let Some(at) = bytes.windows(4).position(|w| w == b"\r\n\r\n") { break at; }
    };
    let text = String::from_utf8_lossy(&bytes[..head]).into_owned();
    let mut lines = text.lines();
    let mut first = lines.next().unwrap().split(' ');
    let (method, path) = (first.next().unwrap().to_string(), first.next().unwrap().to_string());
    let headers: Vec<_> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.to_lowercase(), v.trim().to_string())).collect();
    let length = headers.iter().find(|(k, _)| k == "content-length").and_then(|(_, v)| v.parse().ok()).unwrap_or(0usize);
    let mut body = bytes[head + 4..].to_vec();
    while body.len() < length { let n = stream.read(&mut part)?; if n == 0 { break; } body.extend_from_slice(&part[..n]); }
    let asked = Asked { method, path, headers, body };
    log.lock().unwrap().push(asked.clone());
    let a = handler(&asked);
    let mut out = format!("HTTP/1.1 {} X\r\nContent-Length: {}\r\nConnection: close\r\n", a.status, a.body.len());
    for (k, v) in &a.headers { out.push_str(&format!("{k}: {v}\r\n")); }
    stream.write_all(format!("{out}\r\n").as_bytes())?;
    stream.write_all(&a.body[..a.cut.unwrap_or(a.body.len()).min(a.body.len())])?;
    stream.flush()
}

fn flag() -> &'static AtomicBool { Box::leak(Box::new(AtomicBool::new(false))) }
fn quiet(_: Progress) {}

/// A folder for one test, removed when the test ends.
struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("aimeat-online-copy-{name}-{}", backup_archive::random_id().unwrap()));
        backup_archive::private_folder(&path).unwrap();
        Self(path)
    }
}
impl Drop for Folder { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

// ── Small parts ─────────────────────────────────────────────────────

#[test]
fn the_challenge_is_the_one_of_rfc_7636() {
    assert_eq!(sha256_base64url(b"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    assert_eq!((base64url(b""), base64url(b"f"), base64url(b"fo"), base64url(b"foo")), ("".into(), "Zg".into(), "Zm8".into(), "Zm9v".into()));
}

#[test]
fn the_key_goes_only_over_https_or_to_this_computer() {
    assert_eq!(server_address("aimeat.io").unwrap(), "https://aimeat.io");
    assert_eq!(server_address("https://aimeat.io/v1/mcp").unwrap(), "https://aimeat.io");
    for own in ["http://localhost:41050", "http://aimeat.localhost:40602", "http://127.0.0.1:1234"] { assert!(server_address(own).is_ok(), "{own}"); }
    for open in ["http://aimeat.io", "http://192.168.1.20", "http://desktop.local", "ftp://aimeat.io"] { assert!(server_address(open).is_err(), "{open}"); }
}

#[test]
fn a_scheduled_copy_is_due_by_the_newest_copy_and_waits_after_an_attempt() {
    let now = chrono::DateTime::parse_from_rfc3339("2026-12-23T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
    let mut s = Schedule { enabled: true, days: 7, ..Default::default() };
    assert!(!Schedule::default().enabled, "off until the person turns it on");
    assert!(!due(now, &Schedule::default(), None));
    assert!(due(now, &s, None));
    assert!(!due(now, &s, Some("2026-12-17T12:00:00Z")));
    assert!(due(now, &s, Some("2026-12-16T12:00:00Z")));
    s.last_attempt = Some("2026-12-23T09:00:00Z".into());
    assert!(!due(now, &s, None), "a failed attempt is not repeated at once");
    s.last_attempt = Some("2026-12-23T05:00:00Z".into());
    assert!(due(now, &s, None));
    s.last_attempt = Some("2027-12-23T05:00:00Z".into());
    assert!(due(now, &s, None), "a clock that was set back does not stop the copies for a year");
}

#[test]
fn the_copies_are_beside_the_data_folder_and_not_in_it() {
    let data = std::env::temp_dir().join("com.example.app");
    let beside = folder_beside(&data).unwrap();
    assert_eq!(beside.parent(), data.parent());
    assert!(!beside.starts_with(&data));
}

#[test]
fn the_state_is_kept_whole_and_an_unreadable_one_is_an_error() {
    let f = Folder::new("state");
    assert!(load(&f.0).unwrap().connection.is_none());
    let stored = Stored { connection: Some(connection("http://127.0.0.1:1")), parts: Some(vec!["memories".into()]), schedule: Schedule::default() };
    save(&f.0, &stored).unwrap();
    save(&f.0, &stored).unwrap();
    assert_eq!(load(&f.0).unwrap().connection.unwrap().key, "aimeat_bkp_secret");
    fs::write(f.0.join(STATE_FILE), "{").unwrap();
    assert_eq!(load(&f.0).err().unwrap(), "STATE_UNREADABLE");
}

// ── The permission ──────────────────────────────────────────────────

#[test]
fn only_the_page_s_own_answer_to_this_request_is_taken() {
    use approve::{answer_of, Answer::*};
    let request = |target: &str, host: &str| format!("GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n");
    let good = "/?code=abc-_1&owner=alice&id=bc_0123456789abcdef&state=S";
    assert_eq!(answer_of(&request(good, "127.0.0.1:5000"), 5000, "S"), Some(Code { code: "abc-_1".into(), owner: "alice".into(), id: "bc_0123456789abcdef".into() }));
    assert_eq!(answer_of(&request("/?error=denied&state=S", "127.0.0.1:5000"), 5000, "S"), Some(Denied));
    for (target, host, state) in [
        (good, "127.0.0.1:5000", "other"), (good, "evil.example:5000", "S"), (good, "127.0.0.1:5001", "S"),
        ("/favicon.ico", "127.0.0.1:5000", "S"), ("/?state=S", "127.0.0.1:5000", "S"),
        ("/?code=a&owner=..%2Fbob&id=bc_1&state=S", "127.0.0.1:5000", "S"),
    ] { assert_eq!(answer_of(&request(target, host), 5000, state), None, "{target} {host}"); }
    assert_eq!(answer_of(&format!("POST {good} HTTP/1.1\r\nHost: 127.0.0.1:5000\r\n\r\n"), 5000, "S"), None);
}

/// Open the approval address as a browser would, press `press`, and return where the browser ends.
fn browser(url: &str, press: &'static str, ended: Arc<Mutex<String>>) -> Result<(), String> {
    let url = Url::parse(url).unwrap();
    let of = |name: &str| url.query_pairs().find(|(k, _)| k == name).unwrap().1.into_owned();
    let (port, state, lang) = (of("port"), of("state"), of("lang"));
    assert_eq!(lang, "fi");
    std::thread::spawn(move || {
        let ask = |target: &str| {
            let mut s = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
            s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).unwrap();
            let mut text = String::new();
            let _ = s.read_to_string(&mut text);
            text
        };
        assert!(ask("/?code=guess&owner=alice&id=bc_1&state=wrong").starts_with("HTTP/1.1 404"));
        let text = ask(&format!("/?{press}&state={state}"));
        *ended.lock().unwrap() = text.lines().find_map(|l| l.strip_prefix("Location: ")).unwrap_or("").to_string();
    });
    Ok(())
}
use reqwest::Url;

#[test]
fn a_permission_is_exchanged_for_a_key_with_the_verifier_of_its_own_challenge() {
    let challenge: Arc<Mutex<String>> = Arc::default();
    let seen = challenge.clone();
    let server = Server::start(move |a| match (a.method.as_str(), a.path.as_str()) {
        ("GET", "/v1/backup-computers/approve") => ok(json!({})),
        ("POST", "/v1/backup-computers/alice/bc_0123456789abcdef/key") => {
            let body = a.json();
            let fits = sha256_base64url(body["code_verifier"].as_str().unwrap().as_bytes()) == *seen.lock().unwrap();
            if fits && body["code"] == "one-time" { ok(json!({ "key": "aimeat_bkp_new" })) } else { refused(401, "CODE_INVALID") }
        }
        _ => refused(404, "NOT_FOUND"),
    });
    let ended: Arc<Mutex<String>> = Arc::default();
    let made = block_on(approve::ask(&server.base, "fi", flag(), Duration::from_secs(20), |url| {
        *challenge.lock().unwrap() = Url::parse(url).unwrap().query_pairs().find(|(k, _)| k == "challenge").unwrap().1.into_owned();
        browser(url, "code=one-time&owner=alice&id=bc_0123456789abcdef", ended.clone())
    })).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!((made.key.as_str(), made.owner.as_str(), made.base_url.as_str()), ("aimeat_bkp_new", "alice", server.base.as_str()));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(*ended.lock().unwrap(), format!("{}/v1/backup-computers/approve?done=yes", server.base));
}

#[test]
fn a_no_a_cancel_a_silence_and_an_old_server_each_say_so() {
    let server = Server::start(|a| if a.path == "/v1/backup-computers/approve" { ok(json!({})) } else { refused(404, "NOT_FOUND") });
    let ended: Arc<Mutex<String>> = Arc::default();
    let why = |r: Result<Connection, String>| r.err().unwrap();
    assert_eq!(why(block_on(approve::ask(&server.base, "fi", flag(), Duration::from_secs(20), |u| browser(u, "error=denied", ended.clone())))), "DENIED");
    let cancelled = flag();
    assert_eq!(why(block_on(approve::ask(&server.base, "fi", cancelled, Duration::from_secs(20), |_| { cancelled.store(true, Ordering::SeqCst); Ok(()) }))), "CANCELLED");
    assert_eq!(why(block_on(approve::ask(&server.base, "fi", flag(), Duration::from_millis(300), |_| Ok(())))), "APPROVAL_TIMEOUT");
    let old = Server::start(|_| refused(404, "NOT_FOUND"));
    assert_eq!(why(block_on(approve::ask(&old.base, "fi", flag(), Duration::from_secs(5), |_| panic!("no page is opened")))), "SERVER_TOO_OLD");
    assert_eq!(why(block_on(approve::ask("http://127.0.0.1:1", "fi", flag(), Duration::from_secs(5), |_| Ok(())))), "SERVER_UNREACHABLE");
}

/// A connection that sends one byte of a request at a time until the other end closes it.
fn slow_visitor(port: u16) {
    std::thread::spawn(move || {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        for _ in 0..150 {
            if s.write_all(b"x").is_err() { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}

#[test]
fn a_slow_connection_does_not_hold_the_approval() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    slow_visitor(port);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(format!("GET /?code=one-time&owner=alice&id=bc_1&state=S HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).unwrap();
        let _ = s.read(&mut [0; 100]);
    });
    let started = std::time::Instant::now();
    let answer = approve::wait_for_answer(&listener, "S", flag(), Duration::from_secs(20)).unwrap().1;
    assert_eq!(answer, approve::Answer::Code { code: "one-time".into(), owner: "alice".into(), id: "bc_1".into() });
    assert!(started.elapsed() < Duration::from_secs(9), "the person's own answer waited {:?}", started.elapsed());
}

#[test]
fn a_cancel_ends_the_wait_while_a_slow_connection_is_open() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    slow_visitor(listener.local_addr().unwrap().port());
    let cancel = flag();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(500)); cancel.store(true, Ordering::SeqCst); });
    let started = std::time::Instant::now();
    assert_eq!(approve::wait_for_answer(&listener, "S", cancel, Duration::from_secs(20)).err().unwrap(), "CANCELLED");
    assert!(started.elapsed() < Duration::from_secs(3), "the cancel waited {:?}", started.elapsed());
}

// ── The copy ────────────────────────────────────────────────────────

#[test]
fn a_size_from_the_server_cannot_wrap_round_the_disk_check() {
    let f = Folder::new("room");
    super::fetch::room_for(&f.0, 0).unwrap();
    for need in [u64::MAX, u64::MAX - 1024] {
        assert!(super::fetch::room_for(&f.0, need).unwrap_err().starts_with("DISK_FULL: "), "{need}");
    }
    // Two sizes that add up to less than one of them.
    let server = Server::start(|a| if a.path.ends_with("/plan") {
        ok(json!({ "parts": [{ "id": "memories", "bytes": u64::MAX }, { "id": "memories", "bytes": 10 }] }))
    } else if a.path == EXPORT && a.method == "GET" { refused(404, "NO_EXPORT") } else { panic!("nothing else is asked: {}", a.path) });
    assert!(copy(&f.0, &server, None, flag()).unwrap_err().starts_with("DISK_FULL: "));
    let server = Server::start(|a| {
        let file = |n: u64, bytes: u64| json!({ "file": format!("aimeat-export-0{n}.zip"), "bytes": bytes, "sha256": "0".repeat(64), "url": "https://x/v1/exports/download/t" });
        if a.path == EXPORT && a.method == "GET" { ok(json!({ "export": { "id": "exp-9", "state": "ready", "mine": true, "files": [file(1, u64::MAX), file(2, 10)] } })) }
        else { panic!("nothing is downloaded: {}", a.path) }
    });
    for password in [None, Some("a long enough one")] {
        assert!(copy(&f.0, &server, password, flag()).unwrap_err().starts_with("DISK_FULL: "));
    }
}

const EXPORT: &str = "/v1/backup-computers/alice/bc_0123456789abcdef/export";

fn connection(base: &str) -> Connection {
    Connection { base_url: base.into(), owner: "alice".into(), id: "bc_0123456789abcdef".into(), name: "PC".into(), key: "aimeat_bkp_secret".into(), connected_at: String::new() }
}

fn pattern(n: usize) -> Vec<u8> { (0..n).map(|i| (i * 31 % 251) as u8).collect() }

/// A server that writes one export of two files and gives them through `download`.
fn exporting(download: impl Fn(&Asked, usize) -> Answer + Send + Sync + 'static) -> Server {
    let (state, downloads) = (AtomicUsize::new(0), AtomicUsize::new(0));
    Server::start(move |a| {
        if a.path.starts_with("/v1/exports/download/") {
            assert!(a.header("authorization").is_none(), "a download link needs no key, so it gets none");
            return download(a, downloads.fetch_add(1, Ordering::SeqCst));
        }
        if a.header("authorization") != Some("Bearer aimeat_bkp_secret") { return refused(401, "UNAUTHORIZED"); }
        let export = |s: &str| json!({ "export": { "id": "exp-1", "state": s, "mine": true, "parts": ["memories"], "estimate_bytes": 300_000,
            "files": if s == "ready" { json!([
                { "n": 1, "file": "aimeat-export-01.zip", "bytes": 200_000, "sha256": hex(&Sha256::digest(pattern(200_000))), "url": format!("https://elsewhere.example/v1/exports/download/one-{}", state.load(Ordering::SeqCst)) },
                { "n": 2, "file": "aimeat-export-02.zip", "bytes": 1000, "sha256": hex(&Sha256::digest(pattern(1000))), "url": "https://elsewhere.example/v1/exports/download/two" },
            ]) } else { Value::Null } } });
        match (a.method.as_str(), a.path.as_str()) {
            ("GET", p) if p.ends_with("/plan") => ok(json!({ "parts": [{ "id": "memories", "bytes": 300_000, "default": true }] })),
            ("GET", EXPORT) => match state.load(Ordering::SeqCst) {
                0 => refused(404, "NO_EXPORT"),
                n => { state.fetch_add(1, Ordering::SeqCst); ok(export(if n < 3 { "running" } else { "ready" })) }
            },
            ("POST", EXPORT) => { state.store(1, Ordering::SeqCst); ok(export("queued")) }
            ("DELETE", EXPORT) => { state.store(0, Ordering::SeqCst); ok(json!({})) }
            _ => refused(404, "NOT_FOUND"),
        }
    })
}

/// The bytes a Range request asks for.
fn part_of(a: &Asked, whole: &[u8]) -> Answer {
    match a.header("range").and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.strip_suffix('-')).and_then(|r| r.parse::<usize>().ok()) {
        Some(from) => Answer { status: 206, headers: vec![], body: whole[from..].to_vec(), cut: None },
        None => Answer { status: 200, headers: vec![], body: whole.to_vec(), cut: None },
    }
}
fn whole_of(a: &Asked) -> Vec<u8> { if a.path.ends_with("/two") { pattern(1000) } else { pattern(200_000) } }

fn copy(folder: &Path, server: &Server, password: Option<&str>, cancel: &AtomicBool) -> Result<(CopyRecord, Option<String>), String> {
    let connection = connection(&server.base);
    block_on(make_copy(&Work { folder, connection: &connection, parts: Some(vec!["memories".into()]), password: password.map(|p| SecretString::from(p.to_string())),
        cancel, progress: &quiet, pause: Duration::from_millis(5) }))
}

fn names(folder: &Path) -> Vec<String> {
    let mut n: Vec<_> = fs::read_dir(folder).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    n.sort();
    n
}

#[test]
fn a_download_that_breaks_goes_on_from_where_it_broke() {
    let ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
    let seen = ranges.clone();
    let server = exporting(move |a, n| {
        seen.lock().unwrap().push(a.header("range").map(str::to_string));
        let mut answer = part_of(a, &whole_of(a));
        // The first connection breaks in the middle, the second gives an expired link.
        if n == 0 { answer.cut = Some(150_000); }
        if n == 1 { return refused(410, "TOKEN_EXPIRED"); }
        answer
    });
    let f = Folder::new("breaks");
    let (record, warning) = copy(&f.0, &server, None, flag()).unwrap();
    assert_eq!((record.bytes, record.files.len(), record.encrypted, warning), (201_000, 2, false, None));
    assert_eq!(fs::read(f.0.join("exp-1").join("aimeat-export-01.zip")).unwrap(), pattern(200_000));
    assert_eq!(names(&f.0), ["exp-1"]);
    assert_eq!(copies(&f.0).len(), 1);
    let ranges = ranges.lock().unwrap().clone();
    assert_eq!(ranges[0], None);
    assert!(ranges[2].as_deref().is_some_and(|r| r != "bytes=0-"), "the third request asks for the rest: {ranges:?}");
    let links: Vec<_> = server.asked.lock().unwrap().iter().filter(|a| a.path.contains("/one-")).map(|a| a.path.clone()).collect();
    assert_ne!(links[1], links[2], "an expired link is replaced by a new one");
    assert_eq!((server.count("POST", EXPORT), server.count("DELETE", EXPORT)), (1, 1), "the server's files are removed after the copy");
}

#[test]
fn a_file_that_is_not_what_the_server_said_is_never_a_copy() {
    let server = exporting(|a, _| { let mut whole = whole_of(a); whole[7] ^= 1; part_of(a, &whole) });
    let f = Folder::new("changed");
    assert_eq!(copy(&f.0, &server, None, flag()).unwrap_err(), "CHECK_FAILED");
    assert!(copies(&f.0).is_empty());
    assert_eq!(server.count("DELETE", EXPORT), 0, "the export stays for another attempt");
    // The next attempt takes the export that is ready, and starts no other.
    assert!(copy(&f.0, &server, None, flag()).is_err());
    assert_eq!(server.count("POST", EXPORT), 1);
}

#[test]
fn a_cancelled_copy_removes_its_export_and_another_one_is_left_alone() {
    let server = exporting(|_, _| panic!("nothing is downloaded"));
    let (f, cancel) = (Folder::new("cancel"), flag());
    let connection = connection(&server.base);
    let stop = |p: Progress| if p.step == "server" { cancel.store(true, Ordering::SeqCst) };
    let work = Work { folder: &f.0, connection: &connection, parts: None, password: None, cancel, progress: &stop, pause: Duration::from_millis(5) };
    assert_eq!(block_on(make_copy(&work)).unwrap_err(), "CANCELLED");
    assert_eq!(server.count("DELETE", EXPORT), 1);

    let theirs = Server::start(|a| if a.path.ends_with("/plan") { ok(json!({ "parts": [] })) } else { ok(json!({ "export": { "id": "exp-2", "state": "ready", "mine": false } })) });
    assert_eq!(copy(&f.0, &theirs, None, flag()).unwrap_err(), "OTHER_EXPORT");
    assert_eq!((theirs.count("DELETE", EXPORT), theirs.count("POST", EXPORT)), (0, 0));
    let removed = Server::start(|_| refused(401, "UNAUTHORIZED"));
    assert_eq!(copy(&f.0, &removed, None, flag()).unwrap_err(), "SIGNED_OUT");
}

#[test]
fn a_copy_with_a_password_keeps_no_open_file() {
    let server = exporting(|a, _| part_of(a, &whole_of(a)));
    let f = Folder::new("password");
    assert_eq!(copy(&f.0, &server, Some("short"), flag()).unwrap_err(), "BACKUP_PASSWORD_LENGTH");
    assert_eq!(server.asked.lock().unwrap().len(), 0, "a password that is too short is refused before anything starts");
    let (record, _) = copy(&f.0, &server, Some("a long enough one"), flag()).unwrap();
    assert!(record.encrypted && record.files.iter().all(|x| x.encrypted));
    let folder = f.0.join("exp-1");
    assert_eq!(names(&folder), ["aimeat-export-01.zip.age", "aimeat-export-02.zip.age", "copy.json"]);
    assert!(!fs::read(folder.join("aimeat-export-02.zip.age")).unwrap().windows(50).any(|w| w == &pattern(1000)[..50]));
}

/// A server with one place for an export, as the real one has: a start replaces a ready one and is
/// refused while one is being written. `first` is the state and the parts of the export that is there
/// already. Only the first removal fails, when `removal_fails`.
fn with_one_place(first: Option<(&'static str, &'static [&'static str])>, removal_fails: bool) -> Server {
    let place: Mutex<(u32, Option<(String, Vec<String>)>)> = Mutex::new((1, first.map(|(s, p)| (s.to_string(), p.iter().map(|x| x.to_string()).collect()))));
    let removals = AtomicUsize::new(0);
    Server::start(move |a| {
        if a.path.starts_with("/v1/exports/download/") { return part_of(a, &pattern(1000)); }
        let mut place = place.lock().unwrap();
        let view = |n: u32, state: &str, parts: &[String]| json!({ "export": { "id": format!("exp-{n}"), "state": state, "mine": true, "parts": parts,
            "files": [{ "n": 1, "file": "aimeat-export-01.zip", "bytes": 1000, "sha256": hex(&Sha256::digest(pattern(1000))), "url": "https://x/v1/exports/download/t" }] } });
        match (a.method.as_str(), a.path.as_str()) {
            ("GET", p) if p.ends_with("/plan") => ok(json!({ "parts": [{ "id": "memories", "bytes": 1000, "default": true }, { "id": "files", "bytes": 1000 }] })),
            ("GET", EXPORT) => match &place.1 { Some((state, parts)) => ok(view(place.0, state, parts)), None => refused(404, "NO_EXPORT") },
            ("POST", EXPORT) => {
                if place.1.as_ref().is_some_and(|(state, _)| state != "ready") { return refused(409, "EXPORT_RUNNING"); }
                let parts: Vec<String> = a.json()["parts"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
                *place = (place.0 + 1, Some(("ready".into(), parts.clone())));
                ok(view(place.0, "ready", &parts))
            }
            ("DELETE", EXPORT) => {
                if removal_fails && removals.fetch_add(1, Ordering::SeqCst) == 0 { return refused(503, "BUSY"); }
                if place.1.take().is_some() { ok(json!({})) } else { refused(404, "NO_EXPORT") }
            }
            _ => refused(404, "NOT_FOUND"),
        }
    })
}

#[test]
fn a_copy_whose_files_stayed_on_the_server_does_not_stop_the_next_one() {
    let server = with_one_place(None, true);
    let f = Folder::new("stayed");
    let (first, warning) = copy(&f.0, &server, None, flag()).unwrap();
    assert_eq!(warning.as_deref(), Some("SERVER_FILES_REMAIN"));
    // The next copy is a new export of the account, and both copies are kept.
    let (second, warning) = copy(&f.0, &server, None, flag()).unwrap();
    assert_eq!(warning, None);
    assert_ne!(first.id, second.id);
    assert_eq!((copies(&f.0).len(), server.count("POST", EXPORT)), (2, 2));
}

#[test]
fn an_export_with_other_parts_is_not_taken_for_the_one_asked() {
    for state in ["ready", "running", "queued"] {
        let server = with_one_place(Some((state, &["files"])), false);
        let f = Folder::new("parts");
        // What a cancelled download of the other parts left here.
        fs::create_dir(f.0.join("exp-1.partial")).unwrap();
        fs::write(f.0.join("exp-1.partial").join("aimeat-export-01.zip"), &pattern(1000)[..400]).unwrap();
        let (record, _) = copy(&f.0, &server, None, flag()).unwrap_or_else(|e| panic!("{state}: {e}"));
        assert_eq!((record.parts, names(&f.0)), (vec!["memories".to_string()], vec!["exp-2".to_string()]), "{state}");
        assert_eq!(server.count("POST", EXPORT), 1, "{state}");
    }
}

#[test]
fn a_cancelled_download_with_the_same_parts_goes_on() {
    let server = with_one_place(Some(("ready", &["memories"])), false);
    let f = Folder::new("goes-on");
    fs::create_dir(f.0.join("exp-1.partial")).unwrap();
    fs::write(f.0.join("exp-1.partial").join("aimeat-export-01.zip"), &pattern(1000)[..400]).unwrap();
    let (record, _) = copy(&f.0, &server, None, flag()).unwrap();
    assert_eq!((record.id.as_str(), server.count("POST", EXPORT)), ("exp-1", 0));
    let asked = server.asked.lock().unwrap();
    let download = asked.iter().find(|a| a.path.starts_with("/v1/exports/download/")).unwrap();
    assert_eq!(download.header("range"), Some("bytes=400-"));
}

#[test]
fn names_from_the_server_cannot_leave_the_folder() {
    for bad in ["../evil.zip", "C:evil.zip", "a/b.zip", ".hidden.zip", "evil.exe"] {
        let file = bad.to_string();
        let server = Server::start(move |a| if a.path.ends_with("/plan") { ok(json!({ "parts": [] })) } else {
            ok(json!({ "export": { "id": "exp-3", "state": "ready", "mine": true, "files": [{ "file": file, "bytes": 3, "sha256": "0".repeat(64), "url": "https://x/v1/exports/download/t" }] } })) });
        let f = Folder::new("names");
        assert_eq!(copy(&f.0, &server, None, flag()).unwrap_err(), "SERVER_ANSWER", "{bad}");
    }
}

// ── The import ──────────────────────────────────────────────────────

fn zip_with(path: &Path, entries: &[(&str, String)]) {
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, text) in entries {
        zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

#[test]
fn an_import_adds_what_is_missing_and_says_what_it_left() {
    let f = Folder::new("import");
    let account = json!({
        "ghii": { "ghii": "alice@far" }, "messages": ["not read"],
        "storage_files": [{ "key": "pics/a:b.png", "mime_type": "image/png", "visibility": "workspace" }, { "key": "here.txt", "mime_type": "text/plain", "visibility": "public" },
            { "key": "same:name", "visibility": "public" }, { "key": "same?name", "visibility": "public" }],
        "agents": [{ "gaii": "helper#alice@far", "storage_files": [{ "key": "log.txt", "mime_type": "text/plain" }] }, { "gaii": "local#alice@far", "storage_files": [] }],
        "published_apps": [{ "owner_gaii": "alice@far", "filename": "notes.html", "name": "Notes", "latest_version": 3, "mime_type": "text/html", "protected_by_access_code": true }],
    });
    let line = |k: &str, v: &str| json!({ "key": k, "value": "x", "visibility": v, "tags": ["t"], "version": 4 }).to_string() + "\n";
    zip_with(&f.0.join("one.zip"), &[
        ("README.txt", "hello".into()), ("account.json", account.to_string()),
        ("memories/you-0001.ndjson", (0..450).map(|i| line(&format!("note.{i}"), "owner")).collect::<String>() + &line("organism.o1.w.x", "members")),
        ("memories/agents/helper-0001.ndjson", line("plan", "group")), ("memories/agents/local-0001.ndjson", line("plan", "private")),
    ]);
    zip_with(&f.0.join("two.zip"), &[
        ("files/you/pics/a_b.png", "PNG".into()), ("files/you/here.txt", "new text".into()), ("files/you/same_name", "?".into()),
        ("files/agents/helper/log.txt", "log".into()), ("apps/you/notes.html/v3/notes.html", "<html>".into()), ("app-spaces/x/keys-0001.ndjson", line("k", "owner")),
        ("manifest.json", "{}".into()),
    ]);
    let file = |n: &str| CopyFile { file: n.into(), bytes: 0, sha256: String::new(), encrypted: false };
    let record = CopyRecord { id: "exp-1".into(), created_at: "2026-12-23T00:00:00Z".into(), base_url: "https://far.example".into(), owner: "alice".into(),
        parts: vec!["app_code".into()], bytes: 0, encrypted: false, files: vec![file("one.zip"), file("two.zip")], imported_at: None };

    let busy = AtomicUsize::new(0);
    let server = Server::start(move |a| {
        if a.is("POST", "/v1/access/tokens") {
            assert_eq!((a.header("authorization"), &a.json()["grant_owner"]), (Some("Bearer page"), &json!(true)));
            return ok(json!({ "id": "t1", "token": "aimeat_pat_1" }));
        }
        assert_eq!(a.header("authorization"), Some("Bearer aimeat_pat_1"), "{}", a.path);
        match (a.method.as_str(), a.path.as_str()) {
            ("GET", "/v1/agents") => ok(json!({ "agents": [{ "gaii": "local#alice@here" }] })),
            ("GET", "/v1/storage") => ok(json!({ "files": [{ "key": "here.txt" }] })),
            ("POST", "/v1/storage") => ok(json!({ "upload_url": format!("http://localhost:9/v1/upload/{}", a.json()["key"].as_str().unwrap().len()) })),
            ("PUT", _) => ok(json!({})),
            ("POST", "/v1/apps/backup/inspect") => ok(json!({ "backup_token": "b1" })),
            ("POST", "/v1/apps/backup/restore") => ok(json!({ "apps_created": ["notes.html"], "access_codes": [{ "filename": "notes.html", "access_code": "1" }] })),
            ("POST", "/v1/memory/import") => {
                if busy.fetch_add(1, Ordering::SeqCst) == 1 { return refused(429, "RATE_LIMITED"); }
                let n = a.json()["entries"].as_array().unwrap().len();
                assert_eq!(a.json()["content_only"], true, "old jobs and settings of the online server stay in the copy");
                ok(json!({ "created": n - 1, "updated": 0, "skipped": 0, "left_out": 1, "failed": [{ "key": "k", "reason": "why" }] }))
            }
            ("DELETE", "/v1/access/tokens/t1") => ok(json!({})),
            other => panic!("{other:?}"),
        }
    });
    let report = import::run(&Import { folder: &f.0, record: &record, password: None, base_url: server.base.clone(), session: "page".into(),
        cancel: flag(), progress: &quiet, pause: Duration::from_millis(5) }).unwrap();

    assert_eq!((report.files.added, report.files.kept, report.files.failed), (2, 1, 1), "{:?}", report.problems);
    assert_eq!((report.apps.added, report.apps_with_new_code.clone()), (1, vec!["notes.html".to_string()]));
    assert_eq!((report.notes.added, report.notes.failed, report.shared_notes_left, report.server_records_left), (452 - 5, 5, 1, 5));
    assert_eq!((report.agents_not_here.clone(), report.app_spaces_left), (vec!["helper".to_string()], true));
    assert!(report.problems.iter().any(|p| p.name == "files/you/same_name" && p.reason == "NAME_NOT_CERTAIN"));

    let asked = server.asked.lock().unwrap().clone();
    let uploads: Vec<Value> = asked.iter().filter(|a| a.is("POST", "/v1/storage")).map(|a| a.json()).collect();
    assert_eq!((&uploads[0]["key"], &uploads[0]["visibility"]), (&json!("pics/a:b.png"), &json!("private")), "a level that means nothing here is private");
    assert_eq!(uploads[1]["key"], "imported/helper/log.txt");
    let notes: Vec<Value> = asked.iter().filter(|a| a.is("POST", "/v1/memory/import")).map(|a| a.json()).collect();
    assert!(notes.iter().all(|n| n["mode"] == "skip" && n["entries"].as_array().unwrap().len() <= 200));
    assert!(notes.iter().any(|n| n["agent"].is_null() && n["entries"][0]["key"] == "imported.helper.plan" && n["entries"][0]["visibility"] == "private"));
    assert!(notes.iter().any(|n| n["agent"] == "local#alice@here" && n["entries"][0]["key"] == "plan"));
    assert!(asked.last().unwrap().is("DELETE", "/v1/access/tokens/t1"), "the import's own token is revoked last");
}

/// Make a ZIP file say that an entry unpacks to `size` bytes, in both places that say it.
fn claim_size(path: &Path, entry: &str, size: u32) {
    let mut bytes = fs::read(path).unwrap();
    let mut changed = 0;
    // The size and the name are at these places in a local header and in the central directory.
    for (mark, size_at, name_at) in [(b"PK\x03\x04", 22, 30), (b"PK\x01\x02", 24, 46)] {
        let found: Vec<usize> = bytes.windows(4).enumerate().filter(|(_, w)| w == mark).map(|(at, _)| at).collect();
        for at in found {
            if bytes[at + name_at..].starts_with(entry.as_bytes()) {
                bytes[at + size_at..at + size_at + 4].copy_from_slice(&size.to_le_bytes());
                changed += 1;
            }
        }
    }
    assert_eq!(changed, 2, "{entry}");
    fs::write(path, bytes).unwrap();
}

struct Imported { report: Result<import::ImportReport, String>, asked: Vec<Asked> }

/// Import one ZIP file into a server that takes files of at most `max_file` bytes.
fn import_one(name: &str, entries: &[(&str, String)], lie: Option<(&str, u32)>, max_file: Option<u64>) -> Imported {
    let f = Folder::new(name);
    zip_with(&f.0.join("one.zip"), entries);
    if let Some((entry, size)) = lie { claim_size(&f.0.join("one.zip"), entry, size); }
    let record = CopyRecord { id: "exp-1".into(), created_at: String::new(), base_url: String::new(), owner: "alice".into(), parts: vec!["app_code".into()], bytes: 0, encrypted: false,
        files: vec![CopyFile { file: "one.zip".into(), bytes: 0, sha256: String::new(), encrypted: false }], imported_at: None };
    let server = Server::start(move |a| match (a.method.as_str(), a.path.as_str()) {
        ("POST", "/v1/access/tokens") => ok(json!({ "id": "t1", "token": "p" })),
        ("POST", "/v1/storage") => ok(json!({ "upload_url": "http://localhost:9/v1/upload/u", "max_size_bytes": max_file })),
        ("POST", "/v1/memory/import") => ok(json!({ "created": a.json()["entries"].as_array().unwrap().len(), "skipped": 0, "left_out": 0, "failed": [] })),
        _ => ok(json!({})),
    });
    let report = import::run(&Import { folder: &f.0, record: &record, password: None, base_url: server.base.clone(), session: "page".into(), cancel: flag(), progress: &quiet, pause: Duration::from_millis(5) });
    let asked = server.asked.lock().unwrap().clone();
    Imported { report, asked }
}

fn account_with_files(keys: &[&str]) -> String {
    json!({ "storage_files": keys.iter().map(|k| json!({ "key": k, "mime_type": "text/plain" })).collect::<Vec<_>>(),
        "published_apps": [{ "filename": "notes.html", "name": "Notes", "latest_version": 1 }] }).to_string()
}

#[test]
fn an_entry_that_unpacks_past_the_size_it_says_is_not_imported() {
    let whole = "x".repeat(300_000);
    for (entry, what) in [("files/you/a.txt", "PUT"), ("apps/you/notes.html/v1/notes.html", "POST")] {
        let entries = [("account.json", account_with_files(&["a.txt"])), (entry, whole.clone())];
        let done = import_one("lies", &entries, Some((entry, 1000)), None);
        assert_eq!(done.report.unwrap_err(), "COPY_UNREADABLE", "{entry}");
        let sent = done.asked.iter().filter(|a| a.method == what && (a.path.starts_with("/v1/upload/") || a.path.starts_with("/v1/apps/"))).count();
        assert_eq!(sent, 0, "{entry}");
        assert!(done.asked.last().unwrap().is("DELETE", "/v1/access/tokens/t1"));
        // The same entry with its true size is imported.
        let done = import_one("true", &entries, None, None);
        assert!(done.asked.iter().any(|a| a.method == what && (a.path.starts_with("/v1/upload/") || a.path.starts_with("/v1/apps/"))), "{entry}");
        assert_eq!(done.report.unwrap().files.added, u64::from(what == "PUT"));
    }
    let long = format!("{{\"messages\":[\"{whole}\"]}}");
    let done = import_one("account", &[("account.json", long)], Some(("account.json", 1000)), None);
    assert_eq!(done.report.unwrap_err(), "COPY_UNREADABLE");
}

#[test]
fn a_file_larger_than_this_aimeat_takes_is_named_and_the_rest_is_imported() {
    let entries = [("account.json", account_with_files(&["big.txt", "small.txt"])), ("files/you/big.txt", "b".repeat(5001)), ("files/you/small.txt", "s".repeat(5000))];
    let done = import_one("large", &entries, None, Some(5000));
    let report = done.report.unwrap();
    assert_eq!((report.files.added, report.files.failed), (1, 1));
    assert!(report.problems.iter().any(|p| p.name == "big.txt" && p.reason == "TOO_LARGE"), "{:?}", report.problems);
    let sent: Vec<usize> = done.asked.iter().filter(|a| a.method == "PUT").map(|a| a.body.len()).collect();
    assert_eq!(sent, [5000]);
}

#[test]
fn a_note_without_end_is_passed_over_and_the_others_are_imported() {
    let line = |k: &str, v: &str| json!({ "key": k, "value": v }).to_string() + "\n";
    let notes = line("first", "a") + &line("endless", &"x".repeat(import::MAX_NOTE_LINE)) + &line("last", "ä".repeat(100_000).as_str());
    let done = import_one("notes", &[("account.json", "{}".into()), ("memories/you-0001.ndjson", notes)], None, None);
    let report = done.report.unwrap();
    assert_eq!((report.notes.added, report.notes.failed), (2, 1));
    assert!(report.problems.iter().any(|p| p.what == "note" && p.reason == "TOO_LARGE"), "{:?}", report.problems);
    let keys: Vec<Value> = done.asked.iter().filter(|a| a.is("POST", "/v1/memory/import")).flat_map(|a| a.json()["entries"].as_array().unwrap().clone()).map(|e| e["key"].clone()).collect();
    assert_eq!(keys, [json!("first"), json!("last")]);
}

/// Import one ZIP file into a server that takes every app and does not know the organism `org-1`.
/// Gives the report, the app.json of each app that was sent, and the notes that were sent.
fn import_apps_and_notes(name: &str, entries: &[(&str, String)]) -> (import::ImportReport, Vec<Value>, Vec<Value>) {
    let f = Folder::new(name);
    zip_with(&f.0.join("one.zip"), entries);
    let record = CopyRecord { id: "exp-1".into(), created_at: String::new(), base_url: String::new(), owner: "alice".into(), parts: vec!["app_code".into()], bytes: 0, encrypted: false,
        files: vec![CopyFile { file: "one.zip".into(), bytes: 0, sha256: String::new(), encrypted: false }], imported_at: None };
    let sent: Arc<Mutex<Vec<Value>>> = Arc::default();
    let apps = sent.clone();
    let server = Server::start(move |a| match (a.method.as_str(), a.path.as_str()) {
        ("POST", "/v1/access/tokens") => ok(json!({ "id": "t1", "token": "p" })),
        ("POST", "/v1/storage") => panic!("no file of an outside app is sent: {}", a.json()),
        ("POST", "/v1/apps/backup/inspect") => {
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(a.body.clone())).unwrap();
            let at = zip.file_names().flatten().find(|n| n.ends_with("/app.json")).unwrap().to_string();
            apps.lock().unwrap().push(serde_json::from_reader(zip.by_name(&at).unwrap()).unwrap());
            ok(json!({ "backup_token": "b" }))
        }
        ("POST", "/v1/apps/backup/restore") => {
            let app = apps.lock().unwrap().last().unwrap().clone();
            // As the server answers: a limit to an organism it does not know is not kept.
            let lost = app["access"].as_str().filter(|x| x.starts_with("organism:"));
            ok(json!({ "apps_created": [app["filename"]], "access_not_kept": lost.map(|x| json!({ "filename": app["filename"], "access": x, "reason": "no" })).into_iter().collect::<Vec<_>>() }))
        }
        ("POST", "/v1/memory/import") => ok(json!({ "created": a.json()["entries"].as_array().unwrap().len(), "skipped": 0, "left_out": 0, "failed": [] })),
        _ => ok(json!({})),
    });
    let report = import::run(&Import { folder: &f.0, record: &record, password: None, base_url: server.base.clone(), session: "page".into(), cancel: flag(), progress: &quiet, pause: Duration::from_millis(5) }).unwrap();
    let notes = server.asked.lock().unwrap().iter().filter(|a| a.is("POST", "/v1/memory/import")).flat_map(|a| a.json()["entries"].as_array().unwrap().clone()).collect();
    let apps = sent.lock().unwrap().clone();
    (report, apps, notes)
}

#[test]
fn an_app_comes_home_with_the_limit_it_had_on_who_may_open_it() {
    let app = |name: &str, access: Option<&str>| {
        let mut app = json!({ "owner_gaii": "alice@far", "filename": name, "name": name, "latest_version": 1 });
        if let Some(access) = access { app["access"] = access.into(); }
        app
    };
    let account = json!({ "ghii": { "ghii": "alice@far" }, "published_apps": [
        app("mine.html", Some("owner")), app("members.html", Some("signed-in")), app("team.html", Some("organism:org-1")), app("open.html", Some("anyone")), app("before.html", None)] });
    let names = ["mine.html", "members.html", "team.html", "open.html", "before.html"];
    let paths: Vec<String> = names.iter().map(|n| format!("apps/you/{n}/v1/{n}")).collect();
    let mut entries = vec![("account.json", account.to_string())];
    entries.extend(paths.iter().map(|p| (p.as_str(), "<html>".to_string())));
    let (report, apps, _) = import_apps_and_notes("access", &entries);
    assert_eq!(report.apps.added, 5);
    let sent: Vec<&Value> = apps.iter().map(|a| &a["access"]).collect();
    // The server takes `anyone` and a missing value as an app without a limit, as before.
    assert_eq!(sent, [&json!("owner"), &json!("signed-in"), &json!("organism:org-1"), &json!("anyone"), &Value::Null]);
    assert_eq!(report.apps_access_not_kept, ["team.html"]);
    assert_eq!(report.apps_access_unknown, ["before.html"], "a copy made before the server named the limit says so");
}

#[test]
fn a_note_keeps_the_end_it_had_online() {
    let hours_ago = |h: i64| (chrono::Utc::now() - chrono::Duration::hours(h)).to_rfc3339();
    let line = |key: &str, ttl: Value, age: i64| json!({ "key": key, "value": 1, "ttl_hours": ttl, "created_at": hours_ago(age) }).to_string() + "\n";
    let notes = line("no-end", Value::Null, 100) + &line("zero", json!(0), 100) + &line("two-days", json!(48), 12) + &line("ended", json!(48), 49);
    let (report, _, sent) = import_apps_and_notes("ends", &[("account.json", "{}".into()), ("memories/you-0001.ndjson", notes)]);
    let left = |key: &str| sent.iter().find(|n| n["key"] == key).map(|n| n["ttl_hours"].clone());
    assert_eq!((left("no-end"), left("zero")), (Some(Value::Null), Some(Value::Null)));
    // It ends here when it would have ended online: 36 hours from now, not 48.
    let hours = left("two-days").unwrap().as_f64().expect("the note has an end");
    assert!((35.9..=36.0).contains(&hours), "{hours}");
    assert_eq!((left("ended"), report.notes_ended, report.notes.added), (None, 1, 3), "a note whose end has passed stays in the copy");
    assert!(!report.note_ends_unknown);

    // A copy made before the server named the end of a note is imported as before, and the report says so.
    let old = json!({ "key": "old", "value": 1, "created_at": hours_ago(1) }).to_string() + "\n";
    let (report, _, sent) = import_apps_and_notes("ends-before", &[("account.json", "{}".into()), ("memories/you-0001.ndjson", old)]);
    assert_eq!((report.notes.added, report.note_ends_unknown, &sent[0]["ttl_hours"]), (1, true, &Value::Null));
}

#[test]
fn what_an_outside_app_stored_stays_in_the_copy_and_the_report_names_the_app() {
    let note = json!({ "key": "crm.customers", "value": 1, "ttl_hours": null }).to_string() + "\n";
    let (report, _, sent) = import_apps_and_notes("outside", &[
        ("account.json", "{}".into()), ("memories/you-0001.ndjson", note.clone()),
        ("memories/outside-apps/drum-news-0001.ndjson", note.clone()), ("memories/outside-apps/drum-news-0002.ndjson", note),
        ("files/outside-apps/drum-news/reports/one.txt", "one".into()), ("files/outside-apps/old-desk/two.txt", "two".into()),
    ]);
    assert_eq!(report.outside_apps_left, ["drum-news", "old-desk"]);
    assert_eq!((sent.len(), report.files.failed, report.problems.len()), (1, 0, 0), "{:?}", report.problems);
}

#[test]
fn an_import_reaches_this_computer_when_the_system_uses_a_proxy() {
    assert!(crate::local_http::test_support::passes_behind_a_proxy("online_copy::tests::an_import_that_stops_still_revokes_its_token"));
}

#[test]
fn an_import_that_stops_still_revokes_its_token() {
    let f = Folder::new("stops");
    zip_with(&f.0.join("one.zip"), &[("account.json", "{}".into()), ("memories/you-0001.ndjson", "{\"key\":\"a\",\"value\":1}\n".into())]);
    let record = CopyRecord { id: "exp-1".into(), created_at: String::new(), base_url: String::new(), owner: "alice".into(), parts: vec![], bytes: 0, encrypted: false,
        files: vec![CopyFile { file: "one.zip".into(), bytes: 0, sha256: String::new(), encrypted: false }], imported_at: None };
    let server = Server::start(|a| match (a.method.as_str(), a.path.as_str()) {
        ("POST", "/v1/access/tokens") => ok(json!({ "id": "t1", "token": "p" })),
        ("GET", _) => refused(401, "UNAUTHORIZED"),
        _ => ok(json!({})),
    });
    let work = |base: &str| import::run(&Import { folder: &f.0, record: &record, password: None, base_url: base.into(), session: "page".into(), cancel: flag(), progress: &quiet, pause: Duration::from_millis(5) });
    assert_eq!(work(&server.base).unwrap_err(), "SIGNED_OUT");
    assert_eq!(server.count("DELETE", "/v1/access/tokens/t1"), 1);
}
