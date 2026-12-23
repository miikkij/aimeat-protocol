// Edits to another program's settings are conditional, recoverable and limited to one entry.
use jsonc_parser::cst::{CstInputValue, CstObject, CstRootNode};
use jsonc_parser::ParseOptions;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use toml_edit::{DocumentMut, Item, Table};

pub enum Config {
    Json(Value),
    /// JSON with comments and trailing commas (VS Code's mcp.json), edited in the text itself: every
    /// comment and line outside the one entry stays as the person wrote it.
    Jsonc(CstRootNode),
    Toml(DocumentMut),
}

/// The settings key only VS Code uses. The other clients' files are plain JSON, and a comment there
/// is refused as before, because the client itself may not read a file that has one.
const JSONC_KEY: &str = "servers";

/// Comments and trailing commas, which VS Code accepts, and nothing else beyond JSON.
const JSONC: ParseOptions = ParseOptions {
    allow_comments: true,
    allow_trailing_commas: true,
    allow_loose_object_property_names: false,
    allow_missing_commas: false,
    allow_single_quoted_strings: false,
    allow_hexadecimal_numbers: false,
    allow_unary_plus_numbers: false,
    allow_bare_decimal_point_numbers: false,
    allow_non_finite_numbers: false,
    allow_extended_string_escapes: false,
};

fn parse_jsonc(text: &str, key: &str) -> Result<CstRootNode, String> {
    let root = CstRootNode::parse(text, &JSONC).map_err(|_| "CONFIG_INVALID: expected JSON".to_string())?;
    // An empty file, or one with comments only, is a settings file with nothing in it yet.
    let Some(value) = root.value() else { return Ok(root) };
    let object = value.as_object().ok_or("CONFIG_INVALID: expected a settings object")?;
    // With a name given twice it is not certain which one the client uses, so nothing is edited.
    no_repeated_names(&object)?;
    if let Some(servers) = object.get(key) {
        no_repeated_names(&servers.object_value().ok_or("CONFIG_INVALID: expected a settings object")?)?;
    }
    Ok(root)
}

fn no_repeated_names(object: &CstObject) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    if object.properties().iter().filter_map(|p| p.decoded_name()).all(|name| seen.insert(name)) { Ok(()) }
    else { Err("CONFIG_INVALID: a name is given twice".into()) }
}

/// The servers object of a parsed file, when it has one.
fn jsonc_servers(root: &CstRootNode, key: &str) -> Option<CstObject> {
    root.object_value()?.object_value(key)
}

impl Config {
    pub fn parse(text: &str, key: &str) -> Result<Self, String> {
        if key == "mcp_servers" {
            let doc = text.parse::<DocumentMut>().map_err(|_| "CONFIG_INVALID: expected TOML".to_string())?;
            if doc.get(key).is_some_and(|v| v.as_table_like().is_none()) {
                return Err("CONFIG_INVALID: mcp_servers must be a table".into());
            }
            Ok(Self::Toml(doc))
        } else if key == JSONC_KEY {
            parse_jsonc(text, key).map(Self::Jsonc)
        } else {
            let value = if text.trim().is_empty() { json!({}) } else {
                serde_json::from_str(text).map_err(|_| "CONFIG_INVALID: expected JSON".to_string())?
            };
            if !value.is_object() || value.get(key).is_some_and(|v| !v.is_object()) {
                return Err("CONFIG_INVALID: expected a settings object".into());
            }
            Ok(Self::Json(value))
        }
    }

    pub fn entries(&self, key: &str) -> Vec<(String, String)> {
        match self {
            Self::Json(root) => root.get(key).and_then(Value::as_object).map(|m| m.iter()
                .filter_map(|(name, item)| item.get("url").and_then(Value::as_str).map(|url| (name.clone(), url.into())))
                .collect()).unwrap_or_default(),
            Self::Jsonc(root) => jsonc_servers(root, key).map(|servers| servers.properties().iter()
                .filter_map(|p| {
                    let url = p.object_value()?.get("url")?.value()?.as_string_lit()?.decoded_value().ok()?;
                    Some((p.decoded_name()?, url))
                })
                .collect()).unwrap_or_default(),
            Self::Toml(doc) => doc.get(key).and_then(Item::as_table_like).map(|m| m.iter()
                .filter_map(|(name, item)| item.get("url").and_then(Item::as_str).map(|url| (name.into(), url.into())))
                .collect()).unwrap_or_default(),
        }
    }

    pub fn contains(&self, key: &str, name: &str) -> bool {
        match self {
            Self::Json(root) => root.get(key).and_then(|v| v.get(name)).is_some(),
            Self::Jsonc(root) => jsonc_servers(root, key).is_some_and(|servers| servers.get(name).is_some()),
            Self::Toml(doc) => doc.get(key).and_then(|v| v.get(name)).is_some(),
        }
    }

    pub fn unique_name(&self, key: &str, desired: &str) -> String {
        if !self.contains(key, desired) { return desired.into(); }
        let mut suffix = 2;
        loop {
            let candidate = format!("{}-{}", desired, suffix);
            if !self.contains(key, &candidate) { return candidate; }
            suffix += 1;
        }
    }

    pub fn put(&mut self, key: &str, name: &str, url: &str, with_type: bool) {
        match self {
            Self::Json(root) => {
                let servers = root.as_object_mut().unwrap().entry(key).or_insert_with(|| json!({}));
                let entry = if with_type { json!({"type":"http", "url":url}) } else { json!({"url":url}) };
                servers.as_object_mut().unwrap().insert(name.into(), entry);
            }
            Self::Jsonc(root) => {
                let mut fields = vec![("url".to_string(), CstInputValue::String(url.into()))];
                if with_type { fields.insert(0, ("type".into(), CstInputValue::String("http".into()))); }
                let entry = CstInputValue::Object(fields);
                // parse_jsonc refused a root or a servers value of another kind, so nothing is replaced.
                let servers = root.object_value_or_set().object_value_or_set(key);
                match servers.get(name) {
                    Some(existing) => existing.set_value(entry),
                    None => { servers.append(name, entry); }
                }
            }
            Self::Toml(doc) => {
                if !doc.contains_key(key) {
                    let mut table = Table::new(); table.set_implicit(true); doc.insert(key, Item::Table(table));
                }
                let mut entry = Table::new(); entry["url"] = toml_edit::value(url);
                doc.get_mut(key).unwrap().as_table_like_mut().unwrap().insert(name, Item::Table(entry));
            }
        }
    }

    pub fn remove_exact(&mut self, key: &str, name: &str, expected_url: &str) -> Result<(), String> {
        let entries = self.entries(key);
        let current = entries.iter().find(|(entry_name, _)| entry_name == name)
            .ok_or_else(|| "CONNECTION_MISSING".to_string())?;
        if !super::is_same_node(&current.1, expected_url) { return Err("CONNECTION_CHANGED".into()); }
        match self {
            Self::Json(root) => { root[key].as_object_mut().unwrap().remove(name); }
            Self::Jsonc(root) => { if let Some(entry) = jsonc_servers(root, key).and_then(|servers| servers.get(name)) { entry.remove(); } }
            Self::Toml(doc) => { doc.get_mut(key).unwrap().as_table_like_mut().unwrap().remove(name); }
        }
        Ok(())
    }

    pub fn text(&self) -> String {
        match self {
            Self::Json(root) => serde_json::to_string_pretty(root).unwrap() + "\n",
            Self::Jsonc(root) => {
                let text = root.to_string();
                if text.ends_with('\n') { text } else { text + "\n" }
            }
            Self::Toml(doc) => doc.to_string(),
        }
    }
}

/// None means absent. Permission, encoding and read errors never mean an empty file.
pub fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("CONFIG_READ: {} ({})", path.display(), e)),
    }
}

fn private_file(path: &Path, content: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(content.as_bytes())?;
    file.sync_all()
}

/// Serialize writes inside Desktop; reject a changed snapshot before replacement. The initial
/// backup is never overwritten by a later edit. A new private temp file has no shared fixed name.
pub fn write(path: &Path, before: Option<&str>, content: &str) -> Result<(), String> {
    // Dotfile managers commonly link settings files. Replace the target, keeping the link.
    let resolved = if fs::symlink_metadata(path).is_ok() { fs::canonicalize(path).map_err(|e| format!("CONFIG_WRITE: {}", e))? } else { path.to_path_buf() };
    let path = resolved.as_path();
    if read(path)?.as_deref() != before { return Err("CONFIG_CHANGED".into()); }
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| format!("CONFIG_WRITE: {}", e))?; }
    let suffix = format!("aimeat-tmp-{}-{}", std::process::id(), chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0));
    let temp = path.with_extension(suffix);
    private_file(&temp, content).map_err(|e| format!("CONFIG_WRITE: {}", e))?;
    let result = (|| {
        #[cfg(unix)]
        if path.exists() { fs::set_permissions(&temp, fs::metadata(path)?.permissions())?; }
        if let Some(original) = before {
            let extension = path.extension().and_then(|v| v.to_str()).unwrap_or("bak");
            let backup = path.with_extension(format!("{}.aimeat-backup", extension));
            match private_file(&backup, original) {
                Ok(()) => {},
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {},
                Err(e) => return Err(e),
            }
        }
        Ok::<(), std::io::Error>(())
    })();
    if let Err(e) = result { let _ = fs::remove_file(&temp); return Err(format!("CONFIG_WRITE: {}", e)); }
    match read(path) {
        Ok(current) if current.as_deref() == before => {},
        Ok(_) => { let _ = fs::remove_file(&temp); return Err("CONFIG_CHANGED".into()); },
        Err(e) => { let _ = fs::remove_file(&temp); return Err(e); },
    }
    fs::rename(&temp, path).map_err(|e| { let _ = fs::remove_file(&temp); format!("CONFIG_WRITE: {}", e) })?;
    if read(path)?.as_deref() != Some(content) { return Err("CONFIG_CHANGED".into()); }
    Ok(())
}
