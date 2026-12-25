// AIMEAT Desktop — The local AI switch: start and stop the AI server on this computer
//
// A loaded model holds gigabytes of memory whether or not anything asks it, so one switch in the AI
// section turns the server on and off. Desktop starts it only on that press, never by itself.
//
// Ollama (port 11434) is started as its own command line starts it: the app, hidden. Off ends the app
// first, because the app starts the server again, and then the process that listens on 11434 with its
// children, which hold the model. Only a listener named ollama.exe is ended, so an Ollama that
// another program runs on a port of its own, and a container on 11434, are left alone. LM Studio
// (port 1234) has its own command-line tool, lms.
//
// Windows only for now: elsewhere `available` is false and the page shows no switch.
//
// 2026-12-25: initial.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const OLLAMA_PORT: u16 = 11434;
const LM_STUDIO_PORT: u16 = 1234;
/// How long a server may take to answer after a start, or to go away after a stop.
const SETTLE: Duration = Duration::from_secs(30);

#[derive(Serialize, Debug, PartialEq)]
pub struct LocalAiPower {
    /// Ollama or LM Studio is installed here, and Desktop can switch it.
    pub available: bool,
    pub on: bool,
}

/// The process ids that listen on this port, from `netstat -ano`. The state word is in the system's
/// language, so a listener is known by its empty far end.
fn listeners(netstat: &str, port: u16) -> Vec<u32> {
    let mut found = Vec::new();
    for line in netstat.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 5 || f[0] != "TCP" || !matches!(f[2], "0.0.0.0:0" | "[::]:0") { continue; }
        let same_port = f[1].rsplit_once(':').map(|(_, p)| p.parse() == Ok(port)).unwrap_or(false);
        if let (true, Ok(pid)) = (same_port, f[f.len() - 1].parse()) {
            if !found.contains(&pid) { found.push(pid); }
        }
    }
    found
}

/// The image name of this process id in `tasklist /FO CSV /NH` output.
fn image_name(csv: &str, pid: u32) -> Option<String> {
    csv.lines().find_map(|line| {
        let mut f = line.trim().trim_matches('"').split("\",\"");
        let (name, id) = (f.next()?, f.next()?);
        (id.parse() == Ok(pid)).then(|| name.to_string())
    })
}

fn quiet(program: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

fn read(program: &Path, args: &[&str]) -> Result<String, String> {
    let out = quiet(program, args).stdout(Stdio::piped()).output()
        .map_err(|e| format!("Could not run {}: {}", program.display(), e))?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn system32(program: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("System32").join(program)
}

fn installed(places: &[(&str, &str)]) -> Option<PathBuf> {
    if !cfg!(windows) { return None; }
    places.iter()
        .filter_map(|(variable, rest)| std::env::var_os(variable).map(|root| Path::new(&root).join(rest)))
        .find(|p| p.is_file())
}

fn ollama_app() -> Option<PathBuf> {
    installed(&[("LOCALAPPDATA", "Programs\\Ollama\\ollama app.exe"), ("ProgramFiles", "Ollama\\ollama app.exe")])
}

fn lms() -> Option<PathBuf> {
    installed(&[("USERPROFILE", ".lmstudio\\bin\\lms.exe"), ("USERPROFILE", ".cache\\lm-studio\\bin\\lms.exe")])
}

fn answers(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(500)).is_ok()
}

fn wait_until(port: u16, up: bool) -> bool {
    let end = Instant::now() + SETTLE;
    while Instant::now() < end {
        if answers(port) == up { return true; }
        std::thread::sleep(Duration::from_millis(300));
    }
    false
}

fn state() -> LocalAiPower {
    LocalAiPower {
        available: ollama_app().is_some() || lms().is_some(),
        on: answers(OLLAMA_PORT) || answers(LM_STUDIO_PORT),
    }
}

fn turn_on() -> Result<(), String> {
    let (program, args, port): (PathBuf, &[&str], u16) = match (ollama_app(), lms()) {
        (Some(app), _) => (app, &["--hide", "--fast-startup"], OLLAMA_PORT),
        (None, Some(lms)) => (lms, &["server", "start"], LM_STUDIO_PORT),
        _ => return Err("[LOCAL_AI_NOT_INSTALLED] Neither Ollama nor LM Studio is installed on this computer.".into()),
    };
    if answers(port) { return Ok(()); }
    quiet(&program, args).spawn().map_err(|e| format!("Could not run {}: {}", program.display(), e))?;
    if wait_until(port, true) { Ok(()) } else { Err("[LOCAL_AI_NOT_STARTED] The local AI did not start.".into()) }
}

fn turn_off() -> Result<(), String> {
    if answers(LM_STUDIO_PORT) {
        if let Some(lms) = lms() {
            read(&lms, &["unload", "--all"])?;
            read(&lms, &["server", "stop"])?;
        }
    }
    if answers(OLLAMA_PORT) {
        let taskkill = system32("taskkill.exe");
        // The app starts the server again when it ends, so the app goes first.
        read(&taskkill, &["/F", "/IM", "ollama app.exe"])?;
        for pid in listeners(&read(&system32("netstat.exe"), &["-ano"])?, OLLAMA_PORT) {
            let id = pid.to_string();
            let name = image_name(&read(&system32("tasklist.exe"), &["/FO", "CSV", "/NH", "/FI", &format!("PID eq {id}")])?, pid);
            if name.map(|n| n.eq_ignore_ascii_case("ollama.exe")).unwrap_or(false) {
                read(&taskkill, &["/F", "/T", "/PID", &id])?;
            }
        }
    }
    if wait_until(OLLAMA_PORT, false) && wait_until(LM_STUDIO_PORT, false) { Ok(()) }
    else { Err("[LOCAL_AI_NOT_STOPPED] The local AI is still running. Another program may have started it.".into()) }
}

#[tauri::command]
pub async fn local_ai_power() -> Result<LocalAiPower, String> {
    tauri::async_runtime::spawn_blocking(state).await.map_err(|e| e.to_string())
}

/// The switch. The answer is the state that was read after the change.
#[tauri::command]
pub async fn set_local_ai_power(on: bool) -> Result<LocalAiPower, String> {
    if !cfg!(windows) { return Err("[NOT_ON_THIS_SYSTEM] Desktop switches the local AI on Windows only.".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        if on { turn_on()? } else { turn_off()? }
        Ok(state())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_listener_on_the_exact_port_is_found_in_any_system_language() {
        let text = "\r\nAktiiviset yhteydet\r\n\r\n  \
            TCP    127.0.0.1:11434        0.0.0.0:0              KUUNTELU        4100\r\n  \
            TCP    [::]:11434             [::]:0                 KUUNTELU        4100\r\n  \
            TCP    127.0.0.1:11438        0.0.0.0:0              KUUNTELU        68292\r\n  \
            TCP    127.0.0.1:50111        127.0.0.1:11434        MUODOSTETTU     999\r\n  \
            TCP    127.0.0.1:11434        127.0.0.1:50111        MUODOSTETTU     4100\r\n  \
            UDP    0.0.0.0:11434          *:*                                    777\r\n";
        assert_eq!(listeners(text, 11434), [4100]);
        assert_eq!(listeners(text, 11438), [68292]);
        assert!(listeners(text, 1234).is_empty());
    }

    #[test]
    fn the_name_belongs_to_the_asked_process_only() {
        let csv = "\"ollama.exe\",\"4100\",\"Console\",\"1\",\"52 120 K\"\r\n";
        assert_eq!(image_name(csv, 4100).as_deref(), Some("ollama.exe"));
        assert_eq!(image_name(csv, 410), None);
        assert_eq!(image_name("INFO: No tasks are running.\r\n", 4100), None);
    }
}
