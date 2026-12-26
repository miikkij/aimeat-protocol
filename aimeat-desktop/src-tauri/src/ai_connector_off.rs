// AIMEAT Desktop — "No AI on this computer": AIMEAT stops using the AI servers on this computer
//
// stop_local_ai switches every capability off on the signed-in owner's providers whose address is on
// this computer, and keeps the provider, its address and its models, so choosing it again is one
// press. The node passes over a capability that is off before every other rule
// (aimeat/src/services/ai/internal/route-plan.ts), so another provider the owner saved goes on answering, and
// a call that names only the local one is refused with the reason. A provider elsewhere is not
// touched. The node's own copy of the choice (local_ai.rs) is in the .env; the page clears it with
// remember_local_ai and an empty address. A local provider the operator wrote into the .env stays,
// and the answer says that there is one.
//
// 2026-12-25: initial.

use super::{node_client, node_message, providers_view, str_at, AiSettings, VIEW_ONLY_FIELDS};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

/// Whether the provider's address is on this computer.
fn on_this_computer(p: &Value) -> bool {
    crate::local_ai::local_ai_of(str_at(p, "/base_url"), "any").is_some()
}

/// A capability with no `enabled` field is on, as the node reads it.
fn is_on(capability: &Value) -> bool {
    capability.get("enabled").and_then(Value::as_bool) != Some(false)
}

fn serves_something(p: &Value) -> bool {
    p.get("capabilities").and_then(Value::as_object).map(|c| c.values().any(is_on)).unwrap_or(false)
}

/// Every capability of the provider is switched off, so the node never calls it.
pub(super) fn switched_off(p: &Value) -> bool {
    p.get("capabilities").and_then(Value::as_object).map(|c| !c.is_empty() && !c.values().any(is_on)).unwrap_or(false)
}

fn is_owners(p: &Value) -> bool { str_at(p, "/source") == "owner" }
fn is_desktops(p: &Value) -> bool { !is_owners(p) && str_at(p, "/id") == crate::local_ai::PROVIDER_ID }

fn local_in_use(view: &Value) -> Vec<&Value> {
    view.pointer("/data/providers").and_then(Value::as_array)
        .map(|list| list.iter().filter(|p| on_this_computer(p) && serves_something(p)).collect())
        .unwrap_or_default()
}

/// Who, if anybody, makes this AIMEAT use an AI on this computer.
pub(super) fn describe(view: &Value, settings: &mut AiSettings) {
    let local = local_in_use(view);
    settings.local_ai = local.iter().any(|p| is_owners(p));
    settings.local_ai_node = local.iter().any(|p| is_desktops(p));
    settings.local_ai_operator = local.iter().any(|p| !is_owners(p) && !is_desktops(p));
}

/// The provider as it is, with every capability off and out of the pool.
fn off_body(p: &Value) -> Value {
    let mut capabilities = p.get("capabilities").and_then(Value::as_object).cloned().unwrap_or_default();
    for capability in capabilities.values_mut().filter_map(Value::as_object_mut) {
        for field in VIEW_ONLY_FIELDS {
            capability.remove(field);
        }
        capability.insert("enabled".into(), Value::Bool(false));
        capability.insert("pool".into(), Value::Bool(false));
    }
    json!({
        "title": str_at(p, "/title"),
        "type": str_at(p, "/type"),
        "baseUrl": str_at(p, "/base_url"),
        "auth": { "type": str_at(p, "/auth/type") },
        "capabilities": capabilities,
    })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct StoppedLocalAi {
    /// How many of the owner's providers were switched off.
    pub stopped: usize,
    /// The running node still carries the desktop's own provider, until it starts again.
    pub restart: bool,
}

/// Switch the owner's local providers off: PUT /v1/ai/providers/:id for each. Pressing it again after
/// a failure goes on with the ones that are left.
#[tauri::command]
pub async fn stop_local_ai(port: u16, token: String) -> Result<StoppedLocalAi, String> {
    crate::node_manager::ensure_own_node(port)?;
    let base = format!("http://127.0.0.1:{}", port);
    let client = node_client()?;
    let view = providers_view(&client, &base, &token).await?;
    let local = local_in_use(&view);
    let mut stopped = 0;
    for p in local.iter().filter(|p| is_owners(p)) {
        let resp = client
            .put(format!("{}/v1/ai/providers/{}", base, str_at(p, "/id")))
            .bearer_auth(&token)
            .json(&off_body(p))
            .send()
            .await
            .map_err(|e| format!("Cannot reach node on port {}: {}", port, e))?;
        if !resp.status().is_success() {
            let body: Value = resp.json().await.unwrap_or_default();
            return Err(node_message(&body, "Failed to save AI settings"));
        }
        stopped += 1;
    }
    Ok(StoppedLocalAi { stopped, restart: local.iter().any(|p| is_desktops(p)) })
}

/// Whether the node gets the AI on this computer as its own provider the next time it starts.
#[tauri::command]
pub fn local_ai_carried(app: AppHandle) -> Result<bool, String> {
    crate::local_ai::carried(&app)
}

#[cfg(test)]
mod tests {
    use super::super::get_ai_settings;
    use super::super::tests::{not_found, stub_node};
    use super::*;
    use tauri::async_runtime::block_on;

    fn provider(id: &str, source: &str, kind: &str, url: &str, on: bool) -> Value {
        json!({ "id": id, "title": format!("The {id}"), "type": kind, "source": source, "base_url": url,
            "auth": { "type": "none" }, "health": {},
            "capabilities": {
                "text": { "enabled": on, "pool": on, "model": "m1", "model_status": "active" },
                "vision": { "enabled": on, "pool": false, "model": "m2" } } })
    }

    fn view(providers: Vec<Value>) -> Value {
        json!({ "data": { "providers": providers, "routing": { "defaults": { "text": ["custom"] } } } })
    }

    #[test]
    fn only_the_owners_providers_on_this_computer_are_switched_off_and_their_settings_stay() {
        let (port, seen) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, view(vec![
                provider("custom", "owner", "openai-compatible", "http://localhost:11434/v1", true),
                provider("pictures", "owner", "local", "http://127.0.0.1:8188/v1", true),
                provider("asleep", "owner", "local", "http://[::1]:9000/v1", false),
                provider("remote", "owner", "openai-compatible", "https://ai.example.org/v1", true),
                provider("home-server", "owner", "openai-compatible", "https://192.168.1.8/v1", true),
                provider("operators", "node", "local", "http://localhost:7000/v1", true),
            ])),
            ("PUT", "/v1/ai/providers/custom") | ("PUT", "/v1/ai/providers/pictures") => (200, json!({ "data": {} })),
            _ => not_found(),
        });
        let done = block_on(stop_local_ai(port, "jwt".into())).expect("switched off");
        assert_eq!(done, StoppedLocalAi { stopped: 2, restart: false });
        let puts: Vec<_> = seen.lock().unwrap().iter().filter(|s| s.method == "PUT").cloned().collect();
        assert_eq!(puts.iter().map(|s| s.path.as_str()).collect::<Vec<_>>(), ["/v1/ai/providers/custom", "/v1/ai/providers/pictures"]);
        assert_eq!(puts[0].body, json!({
            "title": "The custom", "type": "openai-compatible", "baseUrl": "http://localhost:11434/v1",
            "auth": { "type": "none" },
            "capabilities": {
                "text": { "enabled": false, "pool": false, "model": "m1" },
                "vision": { "enabled": false, "pool": false, "model": "m2" } } }));
    }

    #[test]
    fn a_refused_save_is_reported_and_an_unreadable_list_writes_nothing() {
        let (port, _) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, view(vec![provider("custom", "owner", "local", "http://localhost:1234/v1", true)])),
            ("PUT", _) => (403, json!({ "error": { "code": "FORBIDDEN", "message": "Not this session." } })),
            _ => not_found(),
        });
        assert_eq!(block_on(stop_local_ai(port, "jwt".into())).unwrap_err(), "[FORBIDDEN] Not this session.");
        let (port, seen) = stub_node(|_, _| (200, json!({ "data": {} })));
        assert!(block_on(stop_local_ai(port, "jwt".into())).unwrap_err().starts_with("[AI_SETTINGS_UNREADABLE]"));
        assert!(seen.lock().unwrap().iter().all(|s| s.method == "GET"));
    }

    #[test]
    fn the_desktops_own_node_provider_goes_at_the_next_start() {
        let (port, seen) = stub_node(|method, path| match (method, path) {
            ("GET", "/v1/ai/providers") => (200, view(vec![
                provider(crate::local_ai::PROVIDER_ID, "node", "local", "http://localhost:1234/v1", true)])),
            _ => not_found(),
        });
        assert_eq!(block_on(stop_local_ai(port, "jwt".into())).unwrap(), StoppedLocalAi { stopped: 0, restart: true });
        assert!(seen.lock().unwrap().iter().all(|s| s.method == "GET"));
    }

    #[test]
    fn the_settings_say_whose_local_ai_is_in_use_and_never_show_one_that_is_off() {
        let read = |providers: Vec<Value>| {
            let (port, _) = stub_node(move |method, path| match (method, path) {
                ("GET", "/v1/ai/providers") => (200, view(providers.clone())),
                _ => not_found(),
            });
            block_on(get_ai_settings(port, "jwt".into())).expect("read")
        };
        let on = read(vec![provider("custom", "owner", "local", "http://localhost:1234/v1", true)]);
        assert_eq!((on.provider.as_str(), on.local_ai, on.local_ai_node, on.local_ai_operator), ("custom", true, false, false));
        let off = read(vec![
            provider("custom", "owner", "local", "http://localhost:1234/v1", false),
            provider("remote", "owner", "openai-compatible", "https://ai.example.org/v1", true),
        ]);
        assert_eq!((off.provider.as_str(), off.local_ai, off.text_default), ("remote", false, false));
        let none = read(vec![provider("custom", "owner", "local", "http://localhost:1234/v1", false)]);
        assert_eq!((none.provider.as_str(), none.local_ai), ("", false));
        let node = read(vec![
            provider(crate::local_ai::PROVIDER_ID, "node", "local", "http://localhost:1234/v1", true),
            provider("operators", "node", "local", "http://localhost:7000/v1", true),
        ]);
        assert_eq!((node.local_ai, node.local_ai_node, node.local_ai_operator), (false, true, true));
    }
}
