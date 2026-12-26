// AIMEAT Desktop — AI Service Auto-Detection
// Scans local ports for LM Studio, Ollama, and OpenAI-compatible endpoints, and reads and saves
// the owner's AI connection on the node through the provider routes (/v1/ai/providers).
// 2026-10-27: the owner's password and token go only to the node this app started, while it runs
// (node_manager::ensure_own_node; secaudit2026oct26, loopback-credentials-to-unverified-listener).

// 2026-12-25: a provider with every capability off is not shown as the connection, and the settings
// say whether an AI on this computer is in use (ai_connector_off.rs).
// 2026-12-26: a local AI program is looked for at 127.0.0.1 and ::1, without the system's proxy, and
// shown with the address that answered; its model list is read up to a limit (P83-05, P83-06).

use serde::{Deserialize, Serialize};

/// "No AI on this computer": the owner's local providers switched off.
#[path = "ai_connector_off.rs"]
pub mod off;

#[derive(Serialize, Deserialize, Clone)]
pub struct AIService {
    pub service_type: String,  // "lm-studio" | "ollama" | "openai-compatible" | "unknown"
    pub url: String,
    pub port: u16,
    pub status: String,        // "available" | "unavailable"
    pub models: Vec<String>,
}

#[tauri::command]
pub async fn detect_ai_services() -> Result<Vec<AIService>, String> {
    Ok(vec![local_service("lm-studio", 1234).await, local_service("ollama", 11434).await])
}

/// The longest model list that is read: some thousands of models with their details.
const MAX_MODEL_LIST: usize = 1024 * 1024;

/// The most models that are shown for one program.
const MAX_MODELS: usize = 10_000;

/// The addresses of this computer where a local AI program can listen, in the order they are tried.
/// They are numbers, not the name "localhost": the name can be either address, and then the page
/// could not say which program answered.
const LOCAL_HOSTS: [&str; 2] = ["127.0.0.1", "[::1]"];

/// The AI program on this port, under the address where it answered.
async fn local_service(service_type: &str, port: u16) -> AIService {
    let at = |host: &str| format!("http://{host}:{port}");
    let mut service = AIService { service_type: service_type.into(), url: at(LOCAL_HOSTS[0]), port, status: "unavailable".into(), models: vec![] };
    for host in LOCAL_HOSTS {
        if let Ok(models) = model_names(&at(host), service_type).await {
            service.url = at(host);
            service.status = "available".into();
            service.models = models;
            break;
        }
    }
    service
}

/// Whether two addresses name the same AI program. "localhost" is either address of this computer;
/// 127.0.0.1 and ::1 are two addresses, where two programs can listen.
fn same_address(a: &str, b: &str) -> bool {
    if trimmed_url(a) == trimmed_url(b) { return true; }
    let (Ok(a), Ok(b)) = (reqwest::Url::parse(&trimmed_url(a)), reqwest::Url::parse(&trimmed_url(b))) else { return false };
    let name = |url: &reqwest::Url| url.host_str() == Some("localhost");
    let number = |url: &reqwest::Url| url.host_str()
        .and_then(|host| host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().ok()).is_some_and(|ip| ip.is_loopback());
    (a.scheme(), a.port_or_known_default(), a.path()) == (b.scheme(), b.port_or_known_default(), b.path())
        && ((name(&a) && number(&b)) || (number(&a) && name(&b)))
}

/// Log in to a node (by base URL) as an owner and return the owner JWT.
/// POST {base}/v1/ghii/login { username, password } -> { data: { token } }.
#[cfg(test)]
pub async fn login_at(base_url: &str, username: &str, password: &str) -> Result<String, String> {
    login_with_code_at(base_url, username, password, None, None).await
}

async fn login_with_code_at(base_url: &str, username: &str, password: &str, totp_code: Option<&str>, backup_code: Option<&str>) -> Result<String, String> {
    let url = format!("{}/v1/ghii/login", base_url.trim_end_matches('/'));
    let client = crate::local_http::client(std::time::Duration::from_secs(20))?;

    let mut credentials = serde_json::json!({ "username": username, "password": password });
    if let Some(code) = totp_code.filter(|c| !c.trim().is_empty()) { credentials["totp_code"] = code.trim().into(); }
    if let Some(code) = backup_code.filter(|c| !c.trim().is_empty()) { credentials["backup_code"] = code.trim().into(); }
    let resp = client
        .post(&url)
        .json(&credentials)
        .send()
        .await
        .map_err(|e| format!("Cannot reach {}: {}", base_url, e))?;

    let status = resp.status();
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Unexpected response from node: {}", e))?;

    if !status.is_success() {
        return Err(node_message(&body, "Login failed"));
    }

    body.pointer("/data/token")
        .and_then(|t| t.as_str())
        .filter(|t| !t.trim().is_empty())
        .map(|t| t.to_string())
        .ok_or_else(|| {
            "[SIGN_IN_SETUP_REQUIRED] Finish setting up two-step sign-in in your AIMEAT browser window, then sign in here.".to_string()
        })
}

/// Owner login against the AIMEAT on this machine, by port (the machine room's AI section).
#[cfg(test)]
pub async fn node_login(port: u16, username: String, password: String) -> Result<String, String> {
    // The password goes only to the node this app started, while it runs (node_manager.rs).
    crate::node_manager::ensure_own_node(port)?;
    login_at(&format!("http://127.0.0.1:{}", port), &username, &password).await
}

#[tauri::command]
pub async fn node_login_with_code(port: u16, username: String, password: String, totp_code: Option<String>, backup_code: Option<String>) -> Result<String, String> {
    crate::node_manager::ensure_own_node(port)?;
    login_with_code_at(&format!("http://127.0.0.1:{}", port), &username, &password, totp_code.as_deref(), backup_code.as_deref()).await
}

/// The AI settings currently stored for the signed-in owner (for display).
#[derive(Serialize)]
pub struct AiSettings {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
    pub health: String,
    pub text_default: bool,
    /// A provider of the owner's on this computer is in use (ai_connector_off.rs).
    pub local_ai: bool,
    /// The running node carries the desktop's own provider for the AI on this computer (local_ai.rs).
    pub local_ai_node: bool,
    /// The operator's own settings name an AI on this computer.
    pub local_ai_operator: bool,
}

// ── The owner's AI connection, through the provider routes ──────────────────────────────────
//
// The connection is one of the owner's AI providers (GET /v1/ai/providers): the id `openrouter`,
// `lmstudio` or `custom`, as the node migrates the setting from before providers into one. The
// OpenRouter settings route this app read and wrote until 2026-10-13 answers 410 GONE from node
// 4.0.0 (AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN in aimeat/src/config-ai-models.ts). The
// provider routes exist on every node this app bundles (since 2026-09-28), so it uses them on 3.x
// and on 4.0.0 alike. The web screens do the same through aimeat/public/js/services/ai-connection.js.

/// The provider ids the setting from before providers becomes on the node.
/// The provider this app writes: an address on this computer the person chose.
const DESKTOP_PROVIDER: &str = "custom";

/// The capability fields a provider view adds and a PUT does not take back.
const VIEW_ONLY_FIELDS: [&str; 2] = ["model_status", "model_retires_at"];

fn node_client() -> Result<reqwest::Client, String> {
    crate::local_http::client(std::time::Duration::from_secs(15))
}

/// The node's own message from a refusal, or `fallback`.
fn node_message(body: &serde_json::Value, fallback: &str) -> String {
    let message = body.pointer("/error/message")
        .and_then(|m| m.as_str())
        .unwrap_or(fallback)
        .to_string();
    match body.pointer("/error/code").and_then(|v| v.as_str()) {
        Some(code) => format!("[{}] {}", code, message),
        None => message,
    }
}

fn str_at<'a>(v: &'a serde_json::Value, pointer: &str) -> &'a str {
    v.pointer(pointer).and_then(|s| s.as_str()).unwrap_or("")
}

fn trimmed_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

/// Whether the node routes calls to this provider: migrated from the old setting, or with a
/// capability in the owner's pool.
fn in_use(p: &serde_json::Value) -> bool {
    p.get("migrated_from").is_some()
        || p.get("capabilities")
            .and_then(|c| c.as_object())
            .map(|caps| caps.values().any(|c| c.get("pool").and_then(|b| b.as_bool()) == Some(true)))
            .unwrap_or(false)
}

/// Prefer the owner's first text routing default, whether it selects an owner or node provider.
/// Without that default, keep the legacy owner selection, then the local provider Desktop carries
/// into the node. Unrelated node providers are not shown as the owner's saved connection.
fn connection_of(view: &serde_json::Value) -> Option<&serde_json::Value> {
    let providers = view.pointer("/data/providers").and_then(|v| v.as_array());
    let default = view.pointer("/data/routing/defaults/text/0").and_then(|v| v.as_str());
    // A provider with everything switched off answers nothing, so it is not the connection.
    if let Some(selected) = providers.and_then(|list| list.iter().find(|p| Some(str_at(p, "/id")) == default && !off::switched_off(p))) {
        return Some(selected);
    }
    let own: Vec<&serde_json::Value> = view
        .pointer("/data/providers")
        .and_then(|p| p.as_array())
        .map(|list| {
            list.iter()
                .filter(|p| str_at(p, "/source") == "owner" && !off::switched_off(p))
                .collect()
        })
        .unwrap_or_default();
    let has_key = |p: &serde_json::Value| p.pointer("/auth/has_key").and_then(|b| b.as_bool()) == Some(true);
    own.iter().find(|p| Some(str_at(p, "/id")) == default)
        .or_else(|| own.iter().find(|p| str_at(p, "/id") == DESKTOP_PROVIDER && in_use(p)))
        .or_else(|| own.iter().find(|p| p.get("migrated_from").is_some()))
        .or_else(|| own.iter().find(|p| in_use(p) || has_key(p)))
        .or_else(|| own.iter().find(|p| str_at(p, "/auth/type") == "none"))
        .or_else(|| own.first())
        .copied()
        .or_else(|| providers.and_then(|list| list.iter().find(|p| str_at(p, "/id") == crate::local_ai::PROVIDER_ID && str_at(p, "/source") == "node")))
}

/// The connection in the fields the machine room shows. No connection reads as empty: the node's
/// own default answers.
fn settings_of(p: Option<&serde_json::Value>) -> AiSettings {
    let Some(p) = p else {
        return AiSettings { provider: String::new(), base_url: String::new(), model: String::new(), has_api_key: false, health: "untested".into(), text_default: false, local_ai: false, local_ai_node: false, local_ai_operator: false };
    };
    AiSettings {
        provider: str_at(p, "/id").to_string(),
        base_url: if str_at(p, "/type") == "openrouter" { String::new() } else { str_at(p, "/base_url").to_string() },
        model: str_at(p, "/capabilities/text/model").to_string(),
        has_api_key: p.pointer("/auth/has_key").and_then(|b| b.as_bool()) == Some(true),
        health: p.pointer("/health/text/status").and_then(|s| s.as_str()).unwrap_or("untested").to_string(),
        text_default: false,
        local_ai: false,
        local_ai_node: false,
        local_ai_operator: false,
    }
}

/// The PUT /v1/ai/providers/custom body for an address and a text model. `existing` is the owner's
/// `custom` provider as GET /v1/ai/providers shows it. At the same address its other capabilities
/// and its key setting stay; at a new address they go, because they belonged to another server.
/// Text is on and, with a model, in the owner's pool: the node routes a call to an owner's provider
/// only for a capability in the pool with a model (aimeat/src/services/ai/internal/route-plan.ts inPool).
fn provider_body(existing: Option<&serde_json::Value>, base_url: &str, model: &str) -> serde_json::Value {
    let base = trimmed_url(base_url);
    let same = existing.filter(|p| {
        str_at(p, "/type") == "openai-compatible" && same_address(str_at(p, "/base_url"), &base)
    });
    let mut capabilities = serde_json::Map::new();
    if let Some(caps) = same.and_then(|p| p.get("capabilities")).and_then(|c| c.as_object()) {
        for (name, cfg) in caps {
            let mut cfg = cfg.clone();
            if let Some(obj) = cfg.as_object_mut() {
                for field in VIEW_ONLY_FIELDS {
                    obj.remove(field);
                }
            }
            capabilities.insert(name.clone(), cfg);
        }
    }
    let mut text = capabilities
        .remove("text")
        .and_then(|t| t.as_object().cloned())
        .unwrap_or_default();
    let model = model.trim();
    text.insert("enabled".into(), serde_json::Value::Bool(true));
    text.insert("pool".into(), serde_json::Value::Bool(!model.is_empty()));
    if model.is_empty() {
        text.remove("model");
    } else {
        text.insert("model".into(), serde_json::Value::String(model.to_string()));
    }
    capabilities.insert("text".into(), serde_json::Value::Object(text));
    let keyed = same.map(|p| str_at(p, "/auth/type") == "key").unwrap_or(false);
    let title = existing.map(|p| str_at(p, "/title")).filter(|t| !t.is_empty()).unwrap_or("Custom provider");
    serde_json::json!({
        "title": title,
        "type": "openai-compatible",
        "baseUrl": base,
        "auth": { "type": if keyed { "key" } else { "none" } },
        "capabilities": capabilities,
    })
}

/// GET /v1/ai/providers as the signed-in owner.
async fn providers_view(client: &reqwest::Client, base: &str, token: &str) -> Result<serde_json::Value, String> {
    let resp = client
        .get(format!("{}/v1/ai/providers", base))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Cannot reach node at {}: {}", base, e))?;
    let status = resp.status();
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(node_message(&body, "Failed to read AI settings"));
    }
    // An unknown view is not an empty account: saving from it would lose the existing custom
    // provider's key setting and other capabilities. Refuse before any write or model test.
    if body.pointer("/data/providers").and_then(|v| v.as_array()).is_none() {
        return Err("[AI_SETTINGS_UNREADABLE] The node did not return its AI provider list. No settings were changed.".into());
    }
    Ok(body)
}

/// Read the owner's current AI connection. GET /v1/ai/providers (Bearer token).
#[tauri::command]
pub async fn get_ai_settings(port: u16, token: String) -> Result<AiSettings, String> {
    crate::node_manager::ensure_own_node(port)?;
    let base = format!("http://127.0.0.1:{}", port);
    let view = providers_view(&node_client()?, &base, &token).await?;
    let mut settings = settings_of(connection_of(&view));
    off::describe(&view, &mut settings);
    settings.text_default = view.pointer("/data/routing/defaults/text/0").and_then(|v| v.as_str()) == Some(settings.provider.as_str());
    Ok(settings)
}

/// Save the chosen AI endpoint as the owner's `custom` provider, in use for text:
/// PUT /v1/ai/providers/custom { type: "openai-compatible", baseUrl, auth, capabilities }, then,
/// POST /v1/ai/providers/custom/test once. A saved provider is not proof that its model works.
/// A remote provider can charge for the text test. The UI explains this before the save action.
#[tauri::command]
pub async fn save_ai_endpoint(
    port: u16,
    token: String,
    base_url: String,
    model: String,
) -> Result<(), String> {
    crate::node_manager::ensure_own_node(port)?;
    let endpoint = reqwest::Url::parse(&base_url).map_err(|_| "[INVALID_ADDRESS] Enter a full http or https address.".to_string())?;
    if !matches!(endpoint.scheme(), "http" | "https") || endpoint.host_str().is_none()
        || !endpoint.username().is_empty() || endpoint.password().is_some() || endpoint.query().is_some() || endpoint.fragment().is_some() {
        return Err("[INVALID_ADDRESS] Use an http or https address without credentials, a query or a fragment.".into());
    }
    if model.trim().is_empty() { return Err("[MODEL_REQUIRED] Choose a model before testing this connection.".into()); }
    let base = format!("http://127.0.0.1:{}", port);
    let client = node_client()?;
    let view = providers_view(&client, &base, &token).await?;
    let carried = view.pointer("/data/providers").and_then(|v| v.as_array()).and_then(|list| list.iter().find(|p| {
        str_at(p, "/id") == crate::local_ai::PROVIDER_ID && str_at(p, "/source") == "node"
            && same_address(str_at(p, "/base_url"), &base_url)
            && str_at(p, "/capabilities/text/model") == model.trim()
    }));
    if carried.is_some() {
        return test_provider(&client, &base, &token, crate::local_ai::PROVIDER_ID).await;
    }
    let existing = view
        .pointer("/data/providers")
        .and_then(|p| p.as_array())
        .and_then(|list| {
            list.iter()
                .find(|p| str_at(p, "/source") == "owner" && str_at(p, "/id") == DESKTOP_PROVIDER)
        });

    let resp = client
        .put(format!("{}/v1/ai/providers/{}", base, DESKTOP_PROVIDER))
        .bearer_auth(&token)
        .json(&provider_body(existing, &base_url, &model))
        .send()
        .await
        .map_err(|e| format!("Cannot reach node on port {}: {}", port, e))?;
    let status = resp.status();
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    if !status.is_success() {
        let local_policy_problem = "baseUrl: on this public node an owner's provider cannot be on the node's own machine. Your own computer connects through the desktop app, not by address.";
        if str_at(&body, "/error/code") == "INVALID_PROVIDER"
            && str_at(&body, "/error/message") == local_policy_problem
            && crate::local_ai::local_ai_of(&base_url, &model).is_some() {
            return Err("[LOCAL_AI_RESTART_REQUIRED] This local model needs a node provider. Save it for this computer, restart the node, then test it.".into());
        }
        return Err(node_message(&body, "Failed to save AI settings"));
    }
    test_provider(&client, &base, &token, DESKTOP_PROVIDER).await
}

async fn test_provider(client: &reqwest::Client, base: &str, token: &str, id: &str) -> Result<(), String> {
    let tested = client
            .post(format!("{}/v1/ai/providers/{}/test", base, id))
            .bearer_auth(token)
            .json(&serde_json::json!({ "capability": "text", "accept_cost": false }))
            .send()
            .await.map_err(|e| format!("[AI_TEST_FAILED] The provider was saved, but its model test could not finish: {}", e))?;
    let status = tested.status();
    let result: serde_json::Value = tested.json().await.unwrap_or_default();
    if !status.is_success() || result.pointer("/data/ok").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("[AI_TEST_FAILED] The provider was saved, but its model test failed. {}", node_message(&result, "No successful model response was returned.")));
    }
    Ok(())
}

/// The names of the models a local AI program lists. Ollama has its own list; LM Studio answers the
/// OpenAI-compatible one.
async fn model_names(base_url: &str, service_type: &str) -> Result<Vec<String>, String> {
    let (path, list, name) = if service_type == "ollama" { ("/api/tags", "models", "name") } else { ("/v1/models", "data", "id") };
    let client = crate::local_http::direct(reqwest::Client::builder())
        .connect_timeout(std::time::Duration::from_secs(1))
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(format!("{base_url}{path}")).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err("Not available".to_string());
    }
    let body = crate::local_http::read_bounded(resp, MAX_MODEL_LIST).await.map_err(|_| "Not available".to_string())?;
    let body: serde_json::Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    Ok(body[list].as_array().into_iter().flatten().filter_map(|m| m[name].as_str().map(String::from)).take(MAX_MODELS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// One request the stub node received: method, path and body.
    #[derive(Clone, Debug)]
    pub(super) struct Seen {
        pub(super) method: String,
        pub(super) path: String,
        pub(super) body: serde_json::Value,
    }

    /// A node on a free local port that answers each request with `answer(method, path)` and
    /// records what it received. Every response closes its connection, so a request is one connection.
    pub(super) fn stub_node(
        answer: impl Fn(&str, &str) -> (u16, serde_json::Value) + Send + 'static,
    ) -> (u16, Arc<Mutex<Vec<Seen>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // The stub stands in for the node this app started, on this port only.
        crate::node_manager::test_support::stand_in_for_own_node(port);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let mut parts = line.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();
                let mut length = 0usize;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() || header == "\r\n" || header.is_empty() {
                        break;
                    }
                    let lower = header.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("content-length:") {
                        length = v.trim().parse().unwrap_or(0);
                    }
                }
                let mut raw = vec![0u8; length];
                if length > 0 && reader.read_exact(&mut raw).is_err() {
                    continue;
                }
                let body = serde_json::from_slice(&raw).unwrap_or(serde_json::Value::Null);
                log.lock().unwrap().push(Seen { method: method.clone(), path: path.clone(), body });
                let (status, reply) = answer(&method, &path);
                let text = reply.to_string();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    status,
                    text.len(),
                    text
                );
                let _ = stream.flush();
            }
        });
        (port, seen)
    }

    pub(super) fn not_found() -> (u16, serde_json::Value) {
        (404, serde_json::json!({ "error": { "code": "NOT_FOUND", "message": "No such route on the stub node." } }))
    }

    /// GET /v1/ai/providers as a 3.x or 4.0.0 node answers it: the node's own OpenRouter key, the
    /// owner's migrated OpenRouter connection with a key, and the owner's custom provider in use.
    fn providers_view() -> serde_json::Value {
        serde_json::json!({ "data": { "providers": [
            { "id": "openrouter", "title": "OpenRouter", "type": "openrouter", "source": "owner",
              "base_url": "https://openrouter.ai/api/v1", "auth": { "type": "key", "has_key": true },
              "capabilities": { "text": { "enabled": true, "pool": false, "model": "openai/gpt-5" } },
              "health": {}, "migrated_from": "openrouter.settings" },
            { "id": "custom", "title": "Custom provider", "type": "openai-compatible", "source": "owner",
              "base_url": "http://localhost:1234/v1", "auth": { "type": "none" },
              "capabilities": { "text": { "enabled": true, "pool": true, "model": "qwen3-8b" } },
              "health": { "text": { "status": "ok" } } },
            { "id": "node-openrouter", "title": "This node's OpenRouter key", "type": "openrouter",
              "source": "node", "base_url": "https://openrouter.ai/api/v1", "auth": { "type": "env" },
              "capabilities": { "text": { "enabled": true, "pool": true, "model": "x" } }, "health": {} }
        ] } })
    }

    #[test]
    fn the_current_ai_is_read_from_the_provider_routes() {
        let (port, seen) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, providers_view()),
            _ => not_found(),
        });
        let got = tauri::async_runtime::block_on(get_ai_settings(port, "jwt".into())).expect("read");
        assert_eq!(got.provider, "custom");
        assert_eq!(got.base_url, "http://localhost:1234/v1");
        assert_eq!(got.model, "qwen3-8b");
        assert!(!got.has_api_key);
        let seen = seen.lock().unwrap();
        assert!(seen.iter().all(|s| !s.path.starts_with("/v1/openrouter")), "{:?}", *seen);
    }

    #[test]
    fn the_chosen_ai_is_saved_as_the_custom_provider_in_the_pool_and_tested() {
        let (port, seen) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, serde_json::json!({ "data": { "providers": [] } })),
            ("PUT", "/v1/ai/providers/custom") => (200, serde_json::json!({ "data": { "provider": {
                "id": "custom", "type": "openai-compatible", "source": "owner", "health": {} } } })),
            ("POST", "/v1/ai/providers/custom/test") => (200, serde_json::json!({ "data": { "ok": true } })),
            _ => not_found(),
        });
        tauri::async_runtime::block_on(save_ai_endpoint(
            port,
            "jwt".into(),
            "http://localhost:11434/v1/".into(),
            "llama3.2".into(),
        ))
        .expect("save");
        let seen = seen.lock().unwrap().clone();
        let put = seen
            .iter()
            .find(|s| s.method == "PUT")
            .unwrap_or_else(|| panic!("no PUT: {:?}", seen));
        assert_eq!(put.path, "/v1/ai/providers/custom");
        assert_eq!(put.body["type"], "openai-compatible");
        assert_eq!(put.body["baseUrl"], "http://localhost:11434/v1");
        assert_eq!(put.body["auth"]["type"], "none");
        assert_eq!(put.body["capabilities"]["text"]["enabled"], true);
        assert_eq!(put.body["capabilities"]["text"]["pool"], true);
        assert_eq!(put.body["capabilities"]["text"]["model"], "llama3.2");
        let test = seen.iter().find(|s| s.method == "POST").expect("the text capability is tested once");
        assert_eq!(test.path, "/v1/ai/providers/custom/test");
        assert_eq!(test.body["capability"], "text");
        assert_eq!(test.body["accept_cost"], false);
        assert!(seen.iter().all(|s| !s.path.starts_with("/v1/openrouter")), "{:?}", seen);
    }

    #[test]
    fn a_failed_ai_test_never_reports_successful_setup() {
        for status in [200, 503] {
            let (port, _) = stub_node(move |method, path| match (method, path) {
                ("GET", "/v1/ai/providers") => (200, serde_json::json!({ "data": { "providers": [] } })),
                ("PUT", "/v1/ai/providers/custom") => (200, serde_json::json!({ "data": { "provider": {
                    "id": "custom", "source": "owner", "health": {} } } })),
                ("POST", "/v1/ai/providers/custom/test") => (status, serde_json::json!({
                    "data": { "ok": false }, "error": { "message": "The model did not answer." } })),
                _ => not_found(),
            });
            let result = tauri::async_runtime::block_on(save_ai_endpoint(
                port, "jwt".into(), "http://localhost:11434/v1".into(), "missing".into(),
            ));
            assert!(result.is_err(), "A failed model test must not report success ({status})");
        }
    }

    #[test]
    fn the_configured_text_default_is_displayed_under_its_own_name() {
        let view = serde_json::json!({ "data": {
            "routing": { "defaults": { "text": ["my-local"] } },
            "providers": [
                { "id": "custom", "source": "owner", "capabilities": { "text": { "pool": true } } },
                { "id": "my-local", "source": "owner", "type": "openai-compatible",
                  "base_url": "http://localhost:1234/v1", "capabilities": { "text": { "model": "local-model" } } }
            ]
        } });
        let selected = settings_of(connection_of(&view));
        assert_eq!(selected.provider, "my-local");
    }

    #[test]
    fn the_same_address_keeps_its_other_capabilities_and_a_new_one_drops_them() {
        let existing = serde_json::json!({
            "id": "custom", "title": "My box", "type": "openai-compatible", "source": "owner",
            "base_url": "http://localhost:1234/v1", "auth": { "type": "key", "has_key": true },
            "capabilities": {
                "text": { "enabled": true, "pool": false, "model": "old", "params": { "temperature": 0.2 } },
                "vision": { "enabled": true, "pool": true, "model": "llava", "model_status": "active" }
            }
        });
        let same = provider_body(Some(&existing), "http://localhost:1234/v1/", "new");
        assert_eq!(same["title"], "My box");
        assert_eq!(same["auth"]["type"], "key");
        assert_eq!(same["capabilities"]["text"]["model"], "new");
        assert_eq!(same["capabilities"]["text"]["pool"], true);
        assert_eq!(same["capabilities"]["text"]["params"]["temperature"], 0.2);
        assert_eq!(same["capabilities"]["vision"]["model"], "llava");
        assert!(same["capabilities"]["vision"].get("model_status").is_none());

        let moved = provider_body(Some(&existing), "http://localhost:11434/v1", "llama3.2");
        assert_eq!(moved["auth"]["type"], "none");
        assert!(moved["capabilities"].get("vision").is_none());
        assert_eq!(moved["capabilities"]["text"], serde_json::json!({ "enabled": true, "pool": true, "model": "llama3.2" }));

        // The node refuses a pool entry with no model, so a text capability without one stays out.
        let bare = provider_body(None, "http://localhost:1234/v1", " ");
        assert_eq!(bare["capabilities"]["text"], serde_json::json!({ "enabled": true, "pool": false }));
        assert_eq!(bare["title"], "Custom provider");
    }

    #[test]
    fn no_connection_of_the_owners_reads_as_the_node_default() {
        let only_node = serde_json::json!({ "data": { "providers": [
            { "id": "node-openrouter", "type": "openrouter", "source": "node", "auth": { "type": "env" } }
        ] } });
        let s = settings_of(connection_of(&only_node));
        assert_eq!((s.provider.as_str(), s.base_url.as_str(), s.model.as_str(), s.has_api_key), ("", "", "", false));
        // A migrated OpenRouter connection shows no address: OpenRouter's is fixed.
        let migrated = serde_json::json!({ "data": { "providers": [
            { "id": "openrouter", "type": "openrouter", "source": "owner", "base_url": "https://openrouter.ai/api/v1",
              "auth": { "type": "key", "has_key": true }, "migrated_from": "openrouter.settings",
              "capabilities": { "text": { "enabled": true, "pool": false, "model": "openai/gpt-5" } } }
        ] } });
        let s = settings_of(connection_of(&migrated));
        assert_eq!((s.provider.as_str(), s.base_url.as_str(), s.model.as_str(), s.has_api_key), ("openrouter", "", "openai/gpt-5", true));
    }

    #[test]
    fn a_refused_save_returns_the_nodes_own_words() {
        let (port, _seen) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, serde_json::json!({ "data": { "providers": [] } })),
            ("PUT", "/v1/ai/providers/custom") => (403, serde_json::json!({ "error": {
                "code": "PROVIDER_NOT_ALLOWED", "message": "AI provider host \"example.org\" is not in this node's allowlist." } })),
            _ => not_found(),
        });
        let err = tauri::async_runtime::block_on(save_ai_endpoint(
            port,
            "jwt".into(),
            "https://example.org/v1".into(),
            "m".into(),
        ))
        .expect_err("refused");
        assert!(err.contains("allowlist"), "{}", err);
    }

    // secaudit2026oct26, loopback-credentials-to-unverified-listener: the password and the owner's
    // token go only to the node this app started, while it runs. In these tests no node was
    // started, and a listener that is not a stub standing in for it plays another account's
    // program on the same port.

    /// A listener that is not this app's node. Non-blocking, so a test can ask whether anything
    /// connected to it without waiting.
    fn foreign_listener() -> (u16, TcpListener) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        (port, listener)
    }

    fn nothing_connected(listener: &TcpListener) -> bool {
        matches!(listener.accept(), Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock)
    }

    #[test]
    fn sign_in_sends_nothing_when_this_apps_node_is_not_running() {
        let (port, listener) = foreign_listener();
        let err = tauri::async_runtime::block_on(node_login(port, "owner".into(), "secret".into()))
            .expect_err("refused");
        assert!(err.contains("not running"), "{}", err);
        assert!(nothing_connected(&listener), "the password went to a listener that is not this app's node");
    }

    #[test]
    fn reading_and_saving_the_ai_send_no_token_when_this_apps_node_is_not_running() {
        let (port, listener) = foreign_listener();
        let err = match tauri::async_runtime::block_on(get_ai_settings(port, "jwt".into())) {
            Ok(_) => panic!("read the AI settings from a listener that is not this app's node"),
            Err(e) => e,
        };
        assert!(err.contains("not running"), "{}", err);
        let err = tauri::async_runtime::block_on(save_ai_endpoint(
            port,
            "jwt".into(),
            "http://localhost:1234/v1".into(),
            "m".into(),
        ))
        .expect_err("refused");
        assert!(err.contains("not running"), "{}", err);
        assert!(nothing_connected(&listener), "the token went to a listener that is not this app's node");
    }

    #[test]
    fn sign_in_reaches_the_node_this_app_started_and_returns_its_token() {
        let (port, seen) = stub_node(|method, path| match (method, path) {
            ("POST", "/v1/ghii/login") => (200, serde_json::json!({ "data": { "token": "jwt-from-the-node" } })),
            _ => not_found(),
        });
        let token = tauri::async_runtime::block_on(node_login(port, "owner".into(), "secret".into()))
            .expect("signed in");
        assert_eq!(token, "jwt-from-the-node");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].body["username"], "owner");
    }
}

#[cfg(test)]
#[path = "ai_connector_regressions.rs"]
mod regressions;
