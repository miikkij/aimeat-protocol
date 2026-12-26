// AIMEAT Desktop: HTTP to a program on this computer, and a bounded read of any answer.
//
// The AIMEAT this app started and the local AI programs answer on this computer's own addresses. A
// request to them never goes through the system's proxy: a company proxy cannot reach this computer,
// and it would see the sign-in token. A redirect is never followed, because it could name another
// machine. Requests to an address elsewhere keep the proxy and are built where they are made.
//
// 2026-12-26: initial (P83-01, P83-05, P83-08).

use reqwest::{Client, ClientBuilder, Response};
use std::time::Duration;

/// What this module gives every client for this computer. The caller adds its own time limits.
pub fn direct(builder: ClientBuilder) -> ClientBuilder {
    builder.no_proxy().redirect(reqwest::redirect::Policy::none())
}

/// A client for this computer that waits this long for a whole answer.
pub fn client(limit: Duration) -> Result<Client, String> {
    direct(Client::builder()).timeout(limit).build().map_err(|e| e.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unread { Broken, TooLarge }

/// The whole answer, or `TooLarge` as soon as it is longer than `limit` bytes.
pub async fn read_bounded(mut response: Response, limit: usize) -> Result<Vec<u8>, Unread> {
    if response.content_length().is_some_and(|size| size > limit as u64) { return Err(Unread::TooLarge); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Unread::Broken)? {
        if chunk.len() > limit - bytes.len() { return Err(Unread::TooLarge); }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
pub mod test_support {
    /// Run one test of this program again as its own process, with the system's proxy set to an
    /// address that answers nothing, and say whether it passed.
    pub fn passes_behind_a_proxy(test: &str) -> bool {
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let proxy = format!("http://{closed}");
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", test, "--nocapture"]).env_remove("REQUEST_METHOD").env("NO_PROXY", "").env("no_proxy", "");
        for name in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] { command.env(name, &proxy); }
        let output = command.output().unwrap();
        let text = String::from_utf8_lossy(&output.stdout).into_owned();
        assert!(text.contains("running 1 test"), "no test is named {test}: {text}");
        output.status.success()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn answering(body: Vec<u8>, with_length: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0; 4096]);
            let length = if with_length { format!("Content-Length: {}\r\n", body.len()) } else { String::new() };
            let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\n{length}Connection: close\r\n\r\n").as_bytes());
            let _ = stream.write_all(&body);
        });
        address
    }

    #[test]
    fn an_answer_is_read_up_to_its_limit_and_not_past_it() {
        for with_length in [true, false] {
            let read = |size: usize| tauri::async_runtime::block_on(async {
                let response = client(Duration::from_secs(5)).unwrap().get(answering(vec![b'x'; size], with_length)).send().await.unwrap();
                read_bounded(response, 1000).await
            });
            assert_eq!(read(1000).unwrap().len(), 1000);
            assert_eq!(read(1001).unwrap_err(), Unread::TooLarge);
            assert_eq!(read(0).unwrap(), Vec::<u8>::new());
        }
    }
}
