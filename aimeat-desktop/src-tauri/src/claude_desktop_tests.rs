// Every test writes under a temporary folder of its own, never to a person's Claude Desktop. The two
// live_ tests are the exception, and only when somebody runs them by name with AIMEAT_LIVE_FOLDER=REAL.
use super::*;
use std::sync::Mutex;

/// The sign-in tests share the one cancel flag of the app.
static SIGN_IN: Mutex<()> = Mutex::new(());

struct Temp(PathBuf);
impl Temp {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("aimeat-claude-{name}-{}-{}", std::process::id(), chrono::Utc::now().timestamp_nanos_opt().unwrap()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn file(&self, name: &str, text: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }
    fn place(&self) -> Place { Place { root: self.0.join("own"), settings: self.0.join("Claude").join("claude_desktop_config.json") } }
}
impl Drop for Temp { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

const HERE: &str = "http://localhost:41050";
fn here() -> ConnectorAddress { parse_address(HERE).unwrap() }
fn home_of(place: &Place, address: &ConnectorAddress, owner: &str) -> PathBuf { account_home(&place.root.join(slug(address).unwrap()), owner) }
/// A connection of alice's, as the button leaves it.
fn written(place: &Place, address: &ConnectorAddress, name: &str, node: &Path, entry: &Path) -> Result<(), String> {
    let home = home_of(place, address, "alice");
    fs::create_dir_all(home.join("keys")).unwrap();
    fs::write(home.join("keys").join("a"), "key").unwrap();
    write_entry(place, address, name, &home, node, entry)
}
fn settings(place: &Place) -> Value { serde_json::from_str(&fs::read_to_string(&place.settings).unwrap()).unwrap() }

#[test]
fn the_entry_names_a_program_and_leaves_everything_else_as_it_was() {
    let temp = Temp::new("entry");
    let place = temp.place();
    let (node, entry) = (temp.file("node.exe", "node"), temp.file("index.js", "js"));
    let before = r#"{"zeta":1,"mcpServers":{"files":{"command":"npx","args":["-y","x"]},"aimeat-local":{"command":"other"}},"preferences":{"a":true}}"#;
    temp.file("Claude/claude_desktop_config.json", before);
    written(&place, &here(), "aimeat-local", &node, &entry).unwrap();
    let after = settings(&place);
    // The name was somebody else's, so this one got the next.
    let item = &after["mcpServers"]["aimeat-local-2"];
    assert_eq!(item["command"], node.to_string_lossy().as_ref());
    assert_eq!(item["args"], json!([entry.to_string_lossy(), "connect", "serve"]));
    assert_eq!(item["env"]["AIMEAT_HOME"], place.root.join("localhost-41050").join("home-2bd806c97f0e00af").to_string_lossy().as_ref());
    // With a url in the file Claude Desktop drops every server in it.
    assert!(item.get("url").is_none());
    let mut rest = after.clone();
    rest["mcpServers"].as_object_mut().unwrap().shift_remove("aimeat-local-2");
    assert_eq!(rest.to_string(), before);
    assert_eq!(fs::read_to_string(place.settings.with_extension("json.aimeat-backup")).unwrap(), before);
}

#[test]
fn connecting_again_renews_the_same_entry_and_another_address_gets_its_own() {
    let temp = Temp::new("again");
    let place = temp.place();
    let (node, old, new) = (temp.file("node.exe", "node"), temp.0.join("gone.js"), temp.file("index.js", "js"));
    written(&place, &here(), "aimeat-local", &node, &old).unwrap();
    let program = Program { node: node.clone(), entry: new.clone() };
    assert!(entries(&place, HERE, Some(&program)).unwrap()[0].renew, "the file it starts is gone");
    written(&place, &here(), "another-name", &node, &new).unwrap();
    written(&place, &parse_address("http://localhost:42000").unwrap(), "aimeat-local", &node, &new).unwrap();
    let found = entries(&place, HERE, Some(&program)).unwrap();
    assert_eq!(found.iter().map(|e| (e.name.as_str(), e.url.as_str(), e.matches_selected, e.renew)).collect::<Vec<_>>(), [
        ("aimeat-local", "http://localhost:41050/v1/mcp", true, false), ("aimeat-local-2", "http://localhost:42000/v1/mcp", false, false)]);
}

#[test]
fn an_app_that_moved_asks_for_a_renewal() {
    let temp = Temp::new("moved");
    let place = temp.place();
    let (node, entry, elsewhere) = (temp.file("node.exe", "node"), temp.file("a/index.js", "js"), temp.file("b/index.js", "js"));
    written(&place, &here(), "aimeat", &node, &entry).unwrap();
    assert!(entries(&place, HERE, Some(&Program { node: node.clone(), entry: elsewhere })).unwrap()[0].renew);
    fs::remove_file(&node).unwrap();
    assert!(entries(&place, HERE, Some(&Program { node, entry })).unwrap()[0].renew, "its Node is gone");
}

#[test]
fn removing_takes_the_entry_and_the_permission_and_nothing_of_anybody_else() {
    let temp = Temp::new("remove");
    let place = temp.place();
    let (node, entry) = (temp.file("node.exe", "node"), temp.file("index.js", "js"));
    temp.file("Claude/claude_desktop_config.json", r#"{"mcpServers":{"files":{"command":"npx"}}}"#);
    written(&place, &here(), "aimeat", &node, &entry).unwrap();
    written(&place, &parse_address("http://localhost:42000").unwrap(), "aimeat", &node, &entry).unwrap();
    let token = temp.file("own/localhost-41050/home-1/tokens/claude-desktop@alice.token", "secret");
    assert_eq!(remove_entry(&place, "aimeat", "http://localhost:42000").unwrap_err(), "CONNECTION_CHANGED");
    assert_eq!(remove_entry(&place, "files", HERE).unwrap_err(), "CONNECTION_CHANGED");
    assert_eq!(remove_entry(&place, "missing", HERE).unwrap_err(), "CONNECTION_MISSING");
    assert!(token.exists());
    remove_entry(&place, "aimeat", HERE).unwrap();
    assert!(!place.root.join("localhost-41050").exists());
    assert!(place.root.join("localhost-42000").exists());
    assert_eq!(settings(&place)["mcpServers"].as_object().unwrap().keys().collect::<Vec<_>>(), ["files", "aimeat-2"]);
}

#[test]
fn removing_the_last_connection_leaves_nothing_behind() {
    let temp = Temp::new("last");
    let place = temp.place();
    let (node, entry) = (temp.file("node.exe", "node"), temp.file("index.js", "js"));
    temp.file("Claude/claude_desktop_config.json", r#"{"preferences":{"a":true}}"#);
    let other = parse_address("http://localhost:42000").unwrap();
    let copy = keep_node(&place, &node).unwrap();
    for address in [&here(), &other] { written(&place, address, "aimeat", &copy, &entry).unwrap(); }
    temp.file("own/old-node-1", "an older copy");
    remove_entry(&place, "aimeat", HERE).unwrap();
    assert!(copy.exists(), "the other connection still starts it");
    remove_entry(&place, "aimeat-2", &other.base_url).unwrap();
    assert!(!place.root.exists());
    assert_eq!(settings(&place), json!({ "preferences": { "a": true } }));
}

/// Seen with Claude Desktop on 2026-12-24: the connector it still ran made its folders again.
#[test]
fn folders_made_again_after_the_removal_go_at_the_next_start() {
    let temp = Temp::new("again");
    let place = temp.place();
    let (node, entry) = (temp.file("node.exe", "node"), temp.file("index.js", "js"));
    let other = parse_address("http://localhost:42000").unwrap();
    written(&place, &other, "aimeat", &node, &entry).unwrap();
    temp.file("own/localhost-41050/home-1/tokens/a", "token");
    let foreign = temp.file("own/notes/mine.txt", "not a connection");
    drop_unused(&place);
    assert!(!place.root.join("localhost-41050").exists());
    assert!(home_of(&place, &other, "alice").join("keys").join("a").exists() && foreign.exists());
}

/// The connector refuses to choose between two accounts in one folder, so a second one never joins.
#[test]
fn another_account_takes_the_place_of_the_first() {
    let temp = Temp::new("account");
    let place = temp.place();
    let (node, entry) = (temp.file("node.exe", "node"), temp.file("index.js", "js"));
    written(&place, &here(), "aimeat", &node, &entry).unwrap();
    let (alice, bob) = (home_of(&place, &here(), "alice"), home_of(&place, &here(), "Bob"));
    fs::create_dir_all(&bob).unwrap();
    assert!(alice.exists(), "a sign-in that has not ended takes nothing away");
    write_entry(&place, &here(), "aimeat", &bob, &node, &entry).unwrap();
    assert!(!alice.exists() && bob.exists());
    let servers = settings(&place)["mcpServers"].clone();
    assert_eq!(servers.as_object().unwrap().len(), 1);
    assert_eq!(servers["aimeat"]["env"]["AIMEAT_HOME"], bob.to_string_lossy().as_ref());
    // A name is typed by a person: capitals are the same account, and no name leads out of the folder.
    assert_eq!(bob, home_of(&place, &here(), "bob"));
    assert_eq!(home_of(&place, &here(), "../../x").parent(), bob.parent());
}

#[test]
fn a_permission_that_no_entry_names_goes_at_the_next_start() {
    for by_hand in [false, true] {
        let temp = Temp::new("unnamed");
        let place = temp.place();
        let node = keep_node(&place, &temp.file("node.exe", "node")).unwrap();
        let settings = temp.file("Claude/claude_desktop_config.json", if by_hand { "{}" } else { "{ not json" });
        assert_eq!(written(&place, &here(), "aimeat", &node, &temp.file("index.js", "js")).is_ok(), by_hand);
        let home = home_of(&place, &here(), "alice");
        fs::write(&settings, "{ not json").unwrap();
        drop_unused(&place);
        assert!(home.exists() && node.exists(), "settings that cannot be read take nothing away");
        fs::write(&settings, "{}").unwrap();
        drop_unused(&place);
        assert!(!home.exists() && !place.root.exists());
    }
}

#[test]
fn a_copy_of_node_that_a_crash_left_half_written_goes() {
    let temp = Temp::new("half");
    let place = temp.place();
    let node = temp.file("node.exe", "node");
    let half = temp.file("own/new-node-1", "no");
    keep_node(&place, &node).unwrap();
    assert!(!half.exists());
    temp.file("own/new-node-2", "no");
    drop_unused(&place);
    assert!(!place.root.exists());
}

/// Claude Desktop runs the copy until the person closes it, so it goes at a later start of this app.
#[cfg(windows)]
#[test]
fn a_copy_of_node_in_use_does_not_stop_the_removal() {
    let temp = Temp::new("in-use");
    let place = temp.place();
    let ping = PathBuf::from(std::env::var("SystemRoot").unwrap()).join("System32").join("ping.exe");
    let copy = keep_node(&place, &ping).unwrap();
    written(&place, &here(), "aimeat", &copy, &temp.file("index.js", "js")).unwrap();
    let mut running = Command::new(&copy).args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();
    let removed = remove_entry(&place, "aimeat", HERE);
    let kept = copy.exists();
    running.kill().unwrap();
    running.wait().unwrap();
    assert!(removed.is_ok() && kept, "{removed:?}");
    drop_unused(&place);
    assert!(!place.root.exists());
}

#[test]
fn an_entry_that_points_outside_our_folder_is_never_ours() {
    let temp = Temp::new("outside");
    let place = temp.place();
    let victim = temp.file("victim/connection.json", r#"{"address":"http://localhost:41050","owner":"alice"}"#);
    let home = victim.parent().unwrap().join("home-1");
    let up = place.root.join("..").join("victim").join("home-1");
    let above = place.root.join("..").join("home-1");
    temp.file("connection.json", r#"{"address":"http://localhost:41050","owner":"alice"}"#);
    fs::create_dir_all(&place.root).unwrap();
    for home in [home, up, above] {
        temp.file("Claude/claude_desktop_config.json", &json!({ "mcpServers": { "x": { "command": "node", "env": { "AIMEAT_HOME": home } } } }).to_string());
        assert!(entries(&place, HERE, None).unwrap().is_empty());
        assert_eq!(remove_entry(&place, "x", HERE).unwrap_err(), "CONNECTION_CHANGED");
    }
    assert!(victim.exists());
}

#[test]
fn settings_that_cannot_be_read_are_left_alone() {
    let temp = Temp::new("broken");
    let place = temp.place();
    let file = temp.file("Claude/claude_desktop_config.json", "{ not json");
    assert!(entries(&place, HERE, None).unwrap_err().starts_with("CONFIG_INVALID"));
    assert!(written(&place, &here(), "aimeat", Path::new("node"), Path::new("index.js")).unwrap_err().starts_with("CONFIG_INVALID"));
    assert_eq!(fs::read_to_string(file).unwrap(), "{ not json");
}

#[test]
fn a_packaged_claude_is_followed_to_its_own_folder_only_when_it_has_one() {
    let temp = Temp::new("package");
    let (roaming, local) = (temp.0.join("Roaming"), temp.0.join("Local"));
    let folder = || settings_folder(Some(roaming.clone()), Some(local.clone())).unwrap();
    assert_eq!(folder(), roaming.join("Claude"));
    assert!(packages(Some(local.clone())).is_empty());
    let package = local.join("Packages").join("Claude_abc123");
    fs::create_dir_all(&package).unwrap();
    assert_eq!(folder(), roaming.join("Claude"));
    assert_eq!(packages(Some(local.clone())).len(), 1);
    let own = package.join("LocalCache").join("Roaming").join("Claude");
    fs::create_dir_all(&own).unwrap();
    assert_eq!(folder(), own);
}

#[test]
fn the_copy_of_node_follows_an_update_and_an_old_one_goes_later() {
    let temp = Temp::new("node");
    let place = temp.place();
    let node = temp.file("app/node.exe", "version 1");
    let copy = keep_node(&place, &node).unwrap();
    assert_eq!((copy.clone(), fs::read_to_string(&copy).unwrap()), (node_copy(&place), "version 1".into()));
    fs::write(&node, "version 2").unwrap();
    assert_eq!(fs::read_to_string(keep_node(&place, &node).unwrap()).unwrap(), "version 2");
    keep_node(&place, &node).unwrap();
    assert_eq!(fs::read_dir(&place.root).unwrap().count(), 1, "only the current copy is left");
    // Development runs `node` from the PATH.
    assert_eq!(keep_node(&place, Path::new("node")).unwrap(), Path::new("node"));
}

/// Windows locks a program while it runs, and Claude Desktop keeps the connector running.
#[cfg(windows)]
#[test]
fn a_copy_of_node_in_use_is_replaced_without_stopping_it() {
    let temp = Temp::new("locked");
    let place = temp.place();
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
    let copy = keep_node(&place, &system.join("ping.exe")).unwrap();
    let mut running = Command::new(&copy).args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();
    assert!(fs::write(&copy, "x").is_err(), "the running program is locked");
    let replaced = keep_node(&place, &system.join("where.exe"));
    let alive = running.try_wait().unwrap().is_none();
    running.kill().unwrap();
    running.wait().unwrap();
    assert!(same_bytes(&replaced.unwrap(), &system.join("where.exe")).unwrap());
    assert!(alive);
}

#[test]
fn only_this_aimeats_own_approval_page_is_opened() {
    let address = here();
    for url in ["http://localhost:41050/v1/agents/verify?code=AB-12", "http://127.0.0.1:41050/v1/agents/verify?code=AB-12"] { assert!(is_approval_page(url, &address), "{url}"); }
    for url in ["https://evil.example/v1/agents/verify", "http://localhost:41051/v1/agents/verify", "http://localhost:41050/other", "https://localhost:41050/v1/agents/verify",
        "http://alice@localhost:41050/v1/agents/verify", "file:///v1/agents/verify", "http://localhost.evil.example:41050/v1/agents/verify"] { assert!(!is_approval_page(url, &address), "{url}"); }
}

#[test]
fn a_username_cannot_become_an_option() {
    for owner in ["alice", "alice@example.org", "a-b_c.d"] { assert!(valid_owner(owner), "{owner}"); }
    for owner in ["", "--url", "-x", "alice bob", "alice\n", "a\0"] { assert!(!valid_owner(owner), "{owner:?}"); }
}

#[test]
fn an_app_in_a_passing_folder_offers_no_connection() {
    assert!(passing_folder(Path::new("/private/var/folders/x/AppTranslocation/AB/d/AIMEAT.app/index.js")));
    assert!(passing_folder(Path::new("/tmp/.mount_AIMEATx1/usr/lib/index.js")));
    assert!(!passing_folder(Path::new("/Applications/AIMEAT Desktop.app/Contents/Resources/index.js")));
}

/// Runs the sign-in against a script in place of the connector, and answers with what it opened too.
fn signed(name: &str, script: &str, limit: Duration) -> (Result<String, String>, Vec<String>) {
    let temp = Temp::new(name);
    let entry = temp.file("index.js", script);
    let opened = Mutex::new(Vec::new());
    let result = sign_in(&Program { node: "node".into(), entry }, &here(), "alice", &temp.0.join("home"), limit, |url| { opened.lock().unwrap().push(url.into()); Ok(()) });
    (result, opened.into_inner().unwrap())
}
const SAY: &str = "const say = (e) => console.log('AIMEAT-EVENT ' + JSON.stringify(e)); const page = 'http://localhost:41050/v1/agents/verify?code=AB';\n";

#[test]
fn the_sign_in_opens_the_page_and_answers_with_the_account() {
    let _one = SIGN_IN.lock().unwrap_or_else(|e| e.into_inner());
    CANCEL.store(false, Ordering::SeqCst);
    let (result, opened) = signed("signed", &format!("{SAY}
        console.log('Verification code: AB'); say({{event:'authorize',url:page}});
        const a = process.argv.slice(2).join(' '), fresh = process.env.AIMEAT_HOME.endsWith('home');
        if (a !== 'connect add --events json --url http://localhost:41050 --owner alice --agent claude-desktop' || !fresh) say({{event:'failed',code:'FAILED',message:a}});
        else say({{event:'connected',owner:'alice',agent:'claude-desktop'}});"), Duration::from_secs(30));
    assert_eq!(result.unwrap(), "alice");
    assert_eq!(opened, ["http://localhost:41050/v1/agents/verify?code=AB"]);
}

#[test]
fn every_other_end_of_the_sign_in_has_its_own_answer() {
    let _one = SIGN_IN.lock().unwrap_or_else(|e| e.into_inner());
    CANCEL.store(false, Ordering::SeqCst);
    let long = Duration::from_secs(30);
    let ends = |name: &str, script: &str, limit| signed(name, &format!("{SAY}{script}"), limit).0.unwrap_err();
    assert_eq!(ends("denied", "say({event:'failed',code:'DENIED',message:'no'})", long), "CLAUDE_DENIED");
    assert_eq!(ends("late", "say({event:'failed',code:'TIMEOUT',message:'late'})", long), "CLAUDE_TIMEOUT");
    assert_eq!(ends("refused", "say({event:'failed',code:'FAILED',message:'No such account'})", long), "CLAUDE_REFUSED: No such account");
    assert!(ends("stops", "process.exit(3)", long).starts_with("CLAUDE_START"));
    assert_eq!(ends("silent", "setTimeout(() => {}, 60000)", Duration::from_millis(600)), "CLAUDE_TIMEOUT");
    let (elsewhere, opened) = signed("elsewhere", &format!("{SAY}say({{event:'authorize',url:'https://evil.example/v1/agents/verify'}}); setTimeout(() => {{}}, 60000)"), long);
    assert!(elsewhere.unwrap_err().starts_with("CLAUDE_REFUSED"));
    assert!(opened.is_empty());
}

#[test]
fn cancelling_ends_the_wait_and_the_connector() {
    let _one = SIGN_IN.lock().unwrap_or_else(|e| e.into_inner());
    CANCEL.store(false, Ordering::SeqCst);
    let stop = std::thread::spawn(|| { std::thread::sleep(Duration::from_millis(700)); CANCEL.store(true, Ordering::SeqCst); });
    let started = Instant::now();
    let (result, _) = signed("cancel", "setTimeout(() => {}, 60000)", Duration::from_secs(30));
    stop.join().unwrap();
    CANCEL.store(false, Ordering::SeqCst);
    assert_eq!(result.unwrap_err(), "CANCELLED");
    assert!(started.elapsed() < Duration::from_secs(15));
}

fn env(name: &str) -> String { std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set")) }

fn live_place() -> Place {
    let folder = env("AIMEAT_LIVE_FOLDER");
    if folder == "REAL" { return place().unwrap(); }
    let folder = PathBuf::from(folder);
    Place { root: folder.join("claude"), settings: folder.join("Claude").join("claude_desktop_config.json") }
}

/// The whole of it against a running AIMEAT, with the program a release ships. It leaves the settings
/// file and the permission in the folder, so that a caller can start the entry as Claude Desktop does.
//   AIMEAT_LIVE_NODE, AIMEAT_LIVE_ENTRY   the bundled Node and the server's dist/src/index.js
//   AIMEAT_LIVE_URL, AIMEAT_LIVE_OWNER    the running AIMEAT and an account in it
//   AIMEAT_LIVE_APPROVE                   a script that approves: node <script> <address of the page>
//   AIMEAT_LIVE_FOLDER                    an empty folder, or REAL: this person's own Claude Desktop
// Run: cargo test live_connect -- --ignored --nocapture
// After REAL: cargo test live_disconnect -- --ignored --nocapture
#[test]
#[ignore = "needs a running server"]
fn live_connect() {
    let _one = SIGN_IN.lock().unwrap_or_else(|e| e.into_inner());
    CANCEL.store(false, Ordering::SeqCst);
    let place = live_place();
    let program = Program { node: env("AIMEAT_LIVE_NODE").into(), entry: env("AIMEAT_LIVE_ENTRY").into() };
    let address = parse_address(&env("AIMEAT_LIVE_URL")).unwrap();
    let home = home_of(&place, &address, &env("AIMEAT_LIVE_OWNER"));
    let mut accounts = Vec::new();
    // The second time finds the permission it holds and opens no page.
    for pages in [1, 0] {
        let (started, opened) = (Instant::now(), std::cell::Cell::new(0));
        let node = keep_node(&place, &program.node).unwrap();
        accounts.push(sign_in(&program, &address, &env("AIMEAT_LIVE_OWNER"), &home, Duration::from_secs(60), |url| {
            opened.set(opened.get() + 1);
            assert!(Command::new("node").arg(env("AIMEAT_LIVE_APPROVE")).arg(url).status().unwrap().success());
            Ok(())
        }).unwrap());
        write_entry(&place, &address, "aimeat-local", &home, &node, &program.entry).unwrap();
        println!("signed in as {} in {:.1} s", accounts[0], started.elapsed().as_secs_f32());
        assert_eq!(opened.get(), pages);
    }
    let found = entries(&place, &address.base_url, Some(&program)).unwrap();
    assert!(found.len() == 1 && found[0].matches_selected && !found[0].renew, "{found:?}");
    println!("wrote {}", place.settings.display());
}

/// Removes what live_connect wrote, as the button does.
#[test]
#[ignore = "needs a connection that live_connect made"]
fn live_disconnect() {
    let place = live_place();
    let address = parse_address(&env("AIMEAT_LIVE_URL")).unwrap();
    let found = entries(&place, &address.base_url, None).unwrap();
    let entry = found.iter().find(|e| e.matches_selected).expect("no connection to this AIMEAT");
    remove_entry(&place, &entry.name, &address.base_url).unwrap();
    assert!(!place.root.join(slug(&address).unwrap()).exists());
    assert!(entries(&place, &address.base_url, None).unwrap().iter().all(|e| !e.matches_selected));
}
