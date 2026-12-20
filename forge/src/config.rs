//! Configuration — the CDI container's outermost, user-customizable layer.
//!
//! Precedence: CLI flags > environment variables > `forge.config.json` > defaults.
//! The config file is plain JSON so any agent or human can customize the forge.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use bbtool::json::{self, Json};

#[derive(Clone, Debug)]
pub struct ShellCfg {
    pub enabled: bool,
    pub timeout_ms: u64,
    pub max_output_bytes: usize,
    pub deny: Vec<String>,
}

/// CAI-style dangerous-command guardrails shipped as defaults. Patterns are
/// matched as substrings against the full command; keep them precise so
/// legitimate workspace commands never trip them. Override via
/// `shell.deny` in `forge.config.json`.
pub const DEFAULT_SHELL_DENY: &[&str] = &[
    "mkfs",
    "/dev/sda",
    "/dev/nvme",
    "of=/dev/",
    "chmod -R 777 /",
    ":(){:|:&};:",
    "> /etc/passwd",
    "> /etc/shadow",
];

impl Default for ShellCfg {
    fn default() -> Self {
        Self {
            enabled: true,
            timeout_ms: 15_000,
            max_output_bytes: 65_536,
            deny: DEFAULT_SHELL_DENY.iter().map(|s| (*s).to_string()).collect(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct BridgeCfg {
    pub name: String,
    pub enabled: bool,
    pub command: Vec<String>,
    pub cwd: String,
    pub timeout_ms: u64,
}

/// Outbound web access for `web_fetch` (CLI-Anything-style app/site
/// connection). Disabled by default — fail closed, like `shell`.
#[derive(Clone, Debug)]
pub struct WebCfg {
    pub enabled: bool,
    pub timeout_ms: u64,
    pub max_bytes: usize,
    pub max_redirects: u32,
    /// Allow RFC1918/loopback targets (local apps). Link-local
    /// 169.254.0.0/16 (cloud metadata) is ALWAYS denied.
    pub allow_private: bool,
    /// Host allowlist: empty = any host; otherwise exact or
    /// leading-dot suffix match (".example.com").
    pub allow: Vec<String>,
    /// Host denylist (checked after allowlist).
    pub deny: Vec<String>,
}

impl Default for WebCfg {
    fn default() -> Self {
        Self {
            enabled: false,
            timeout_ms: 10_000,
            max_bytes: 1_048_576,
            max_redirects: 5,
            allow_private: true,
            allow: Vec::new(),
            deny: Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub allow_non_loopback: bool,
    pub auth_token: Option<String>,
    /// Concurrent TCP connections served before new ones get 503.
    pub max_connections: usize,
    /// Canonical absolute workspace root; every sandbox path resolves inside it.
    pub workspace_root: PathBuf,
    /// Canonical absolute roots that reads/writes may touch.
    pub allowed_roots: Vec<PathBuf>,
    /// Absolute path of the persisted session (.bbmodel).
    pub session_path: PathBuf,
    /// Absolute export directory (served under /files/).
    pub export_dir: PathBuf,
    /// Absolute agent-skills directory.
    pub skills_dir: PathBuf,
    pub shell: ShellCfg,
    pub web: WebCfg,
    pub disabled_tools: Vec<String>,
    pub bridges: Vec<BridgeCfg>,
    pub mcp_name: String,
    pub mcp_version: String,
}

impl Config {
    pub fn is_loopback_host(host: &str) -> bool {
        matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
    }

    /// Append-only audit ledger, sibling of the session file (CAI-style
    /// tool-call tracing; see `crate::audit`).
    pub fn audit_path(&self) -> std::path::PathBuf {
        crate::audit::path_next_to(&self.session_path)
    }

    pub fn loopback(&self) -> bool {
        Self::is_loopback_host(&self.host)
    }

    pub fn bridge(&self, name: &str) -> Option<&BridgeCfg> {
        self.bridges.iter().find(|b| b.name == name)
    }

    pub fn to_json(&self) -> Json {
        let mut o = Json::object();
        o.insert("host", Json::String(self.host.clone()));
        o.insert("port", Json::Number(f64::from(self.port)));
        o.insert("loopback", Json::Bool(self.loopback()));
        o.insert(
            "auth_token_required",
            Json::Bool(self.auth_token.is_some()),
        );
        o.insert("max_connections", Json::Number(self.max_connections as f64));
        o.insert(
            "workspace_root",
            Json::String(self.workspace_root.display().to_string()),
        );
        o.insert(
            "allowed_roots",
            Json::Array(
                self.allowed_roots
                    .iter()
                    .map(|p| Json::String(p.display().to_string()))
                    .collect(),
            ),
        );
        o.insert(
            "session_path",
            Json::String(self.session_path.display().to_string()),
        );
        o.insert(
            "export_dir",
            Json::String(self.export_dir.display().to_string()),
        );
        let mut shell = Json::object();
        shell.insert("enabled", Json::Bool(self.shell.enabled));
        shell.insert("timeout_ms", Json::Number(self.shell.timeout_ms as f64));
        shell.insert(
            "max_output_bytes",
            Json::Number(self.shell.max_output_bytes as f64),
        );
        shell.insert(
            "deny",
            Json::Array(self.shell.deny.iter().cloned().map(Json::String).collect()),
        );
        o.insert("shell", shell);
        let mut web = Json::object();
        web.insert("enabled", Json::Bool(self.web.enabled));
        web.insert("timeout_ms", Json::Number(self.web.timeout_ms as f64));
        web.insert("max_bytes", Json::Number(self.web.max_bytes as f64));
        web.insert("max_redirects", Json::Number(f64::from(self.web.max_redirects)));
        web.insert("allow_private", Json::Bool(self.web.allow_private));
        web.insert(
            "allow",
            Json::Array(self.web.allow.iter().cloned().map(Json::String).collect()),
        );
        web.insert(
            "deny",
            Json::Array(self.web.deny.iter().cloned().map(Json::String).collect()),
        );
        o.insert("web", web);
        o.insert(
            "disabled_tools",
            Json::Array(self.disabled_tools.iter().cloned().map(Json::String).collect()),
        );
        let bridges = self
            .bridges
            .iter()
            .map(|b| {
                let mut bj = Json::object();
                bj.insert("name", Json::String(b.name.clone()));
                bj.insert("enabled", Json::Bool(b.enabled));
                bj.insert(
                    "command",
                    Json::Array(b.command.iter().cloned().map(Json::String).collect()),
                );
                bj.insert("cwd", Json::String(b.cwd.clone()));
                bj.insert("timeout_ms", Json::Number(b.timeout_ms as f64));
                bj
            })
            .collect();
        o.insert("bridges", Json::Array(bridges));
        o.insert("mcp_name", Json::String(self.mcp_name.clone()));
        o.insert("mcp_version", Json::String(self.mcp_version.clone()));
        o
    }
}

fn default_bridges() -> Vec<BridgeCfg> {
    vec![
        BridgeCfg {
            name: "bb".into(),
            enabled: true,
            command: vec!["node".into(), "scripts/call-tool.mjs".into()],
            cwd: ".".into(),
            timeout_ms: 60_000,
        },
        BridgeCfg {
            name: "rea".into(),
            enabled: false,
            command: vec!["npx".into(), "rea-agents".into()],
            cwd: ".".into(),
            timeout_ms: 60_000,
        },
        BridgeCfg {
            name: "craft".into(),
            enabled: false,
            command: vec!["craft-anything".into()],
            cwd: ".".into(),
            timeout_ms: 60_000,
        },
        // CLI-Anything ecosystem (https://github.com/HKUDS/CLI-Anything):
        // `pip install cli-anything-hub` then enable this bridge to browse/
        // install/launch agent-native CLIs through bridge_call.
        BridgeCfg {
            name: "clihub".into(),
            enabled: false,
            command: vec!["cli-hub".into()],
            cwd: ".".into(),
            timeout_ms: 60_000,
        },
    ]
}

fn canonicalize_create_roots(p: &Path) -> Result<PathBuf, String> {
    // Canonicalize without requiring existence: resolve the deepest existing
    // ancestor, then append the remaining components (rejecting `..`).
    let mut existing = p.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match existing.canonicalize() {
            Ok(c) => {
                let mut out = c;
                for part in tail.iter().rev() {
                    out.push(part);
                }
                return Ok(out);
            }
            Err(_) => {
                let name = existing
                    .file_name()
                    .map(|s| s.to_os_string())
                    .ok_or_else(|| format!("cannot resolve path {}", p.display()))?;
                tail.push(name);
                if !existing.pop() {
                    return Err(format!("cannot resolve path {}", p.display()));
                }
            }
        }
    }
}

fn join_root(root: &Path, value: &str) -> PathBuf {
    let p = Path::new(value);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        root.join(p)
    }
}

fn num_field(doc: &Json, key: &str) -> Option<f64> {
    doc.get(key).and_then(Json::as_f64)
}

fn str_field(root: &Json, key: &str) -> Option<String> {
    root.get(key).and_then(Json::as_str).map(str::to_string)
}

fn bool_field(root: &Json, key: &str) -> Option<bool> {
    root.get(key).and_then(Json::as_bool)
}

fn u64_field(root: &Json, key: &str) -> Option<u64> {
    root.get(key).and_then(Json::as_f64).map(|v| v as u64)
}

fn str_vec_field(root: &Json, key: &str) -> Option<Vec<String>> {
    root.get(key).and_then(Json::as_array).map(|arr| {
        arr.iter()
            .filter_map(Json::as_str)
            .map(str::to_string)
            .collect()
    })
}

/// Load configuration: file (if any) → environment → CLI flags.
pub fn load(path: Option<&Path>) -> Result<Config, String> {
    load_inner(path, &[])
}

/// `forge serve` argument surface: `--config`, `--host`, `--port`.
pub fn load_from_args(args: &[String]) -> Result<Config, String> {
    let mut config_path: Option<PathBuf> = None;
    let mut host: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let value = args
            .get(i + 1)
            .ok_or_else(|| format!("{flag} requires a value"))?;
        match flag {
            "--config" | "-c" => config_path = Some(PathBuf::from(value)),
            "--host" => host = Some(value.clone()),
            "--port" => {
                port = Some(
                    value
                        .parse::<u16>()
                        .map_err(|_| format!("invalid port {value:?}"))?,
                )
            }
            other => return Err(format!("unknown serve flag {other:?}")),
        }
        i += 2;
    }
    let mut cfg = load_inner(config_path.as_deref(), &[])?;
    if let Some(h) = host {
        cfg.host = h;
    }
    if let Some(p) = port {
        cfg.port = p;
    }
    finalize(cfg)
}

fn load_inner(path: Option<&Path>, _flags: &[String]) -> Result<Config, String> {
    let cwd = env::current_dir().map_err(|e| format!("current_dir: {e}"))?;
    let workspace = cwd.canonicalize().unwrap_or(cwd);

    let config_file: Option<PathBuf> = if let Some(p) = path {
        Some(p.to_path_buf())
    } else if let Ok(p) = env::var("FORGE_CONFIG") {
        Some(PathBuf::from(p))
    } else {
        let candidate = workspace.join("forge.config.json");
        if candidate.exists() {
            Some(candidate)
        } else {
            None
        }
    };

    let mut cfg = Config {
        host: "127.0.0.1".to_string(),
        port: 8000,
        allow_non_loopback: false,
        auth_token: None,
        max_connections: 64,
        workspace_root: workspace.clone(),
        allowed_roots: vec![workspace.clone()],
        session_path: workspace.join("output").join(".forge-session.json"),
        export_dir: workspace.join("output").join("forge"),
        skills_dir: workspace.join("forge").join("skills"),
        shell: ShellCfg::default(),
        web: WebCfg::default(),
        disabled_tools: Vec::new(),
        bridges: default_bridges(),
        mcp_name: "bedrock-forge".into(),
        mcp_version: env!("CARGO_PKG_VERSION").into(),
    };

    if let Some(file) = config_file {
        let text = fs::read_to_string(&file)
            .map_err(|e| format!("read config {}: {e}", file.display()))?;
        let doc = json::parse(&text).map_err(|e| format!("parse config {}: {e}", file.display()))?;
        let obj = doc
            .as_object()
            .ok_or_else(|| format!("config {} must be a JSON object", file.display()))?;

        if let Some(v) = str_field(&doc, "host") {
            cfg.host = v;
        }
        if let Some(v) = u64_field(&doc, "port") {
            cfg.port = u16::try_from(v).map_err(|_| "config port out of range")?;
        }
        if let Some(v) = bool_field(&doc, "allow_non_loopback") {
            cfg.allow_non_loopback = v;
        }
        if let Some(v) = str_field(&doc, "auth_token") {
            cfg.auth_token = Some(v);
        }
        if let Some(v) = num_field(&doc, "max_connections") {
            cfg.max_connections = (v as usize).clamp(1, 4096);
        }
        if let Some(v) = str_field(&doc, "workspace_root") {
            cfg.workspace_root = canonicalize_create_roots(&join_root(&workspace, &v))?;
        }
        let root = cfg.workspace_root.clone();
        if let Some(arr) = str_vec_field(&doc, "allowed_roots") {
            let mut roots = Vec::new();
            for r in arr {
                roots.push(canonicalize_create_roots(&join_root(&root, &r))?);
            }
            cfg.allowed_roots = roots;
        }
        if let Some(v) = str_field(&doc, "session_path") {
            cfg.session_path = join_root(&root, &v);
        }
        if let Some(v) = str_field(&doc, "export_dir") {
            cfg.export_dir = join_root(&root, &v);
        }
        if let Some(v) = str_field(&doc, "skills_dir") {
            cfg.skills_dir = join_root(&root, &v);
        }
        if let Some(shell) = doc.get("shell") {
            if let Some(v) = bool_field(shell, "enabled") {
                cfg.shell.enabled = v;
            }
            if let Some(v) = u64_field(shell, "timeout_ms") {
                cfg.shell.timeout_ms = v.clamp(100, 600_000);
            }
            if let Some(v) = u64_field(shell, "max_output_bytes") {
                cfg.shell.max_output_bytes = (v as usize).clamp(1024, 4 * 1024 * 1024);
            }
            if let Some(v) = str_vec_field(shell, "deny") {
                cfg.shell.deny = v;
            }
        }
        if let Some(web) = doc.get("web") {
            if let Some(v) = bool_field(web, "enabled") {
                cfg.web.enabled = v;
            }
            if let Some(v) = u64_field(web, "timeout_ms") {
                cfg.web.timeout_ms = v.clamp(100, 60_000);
            }
            if let Some(v) = u64_field(web, "max_bytes") {
                cfg.web.max_bytes = (v as usize).clamp(1024, 16 * 1024 * 1024);
            }
            if let Some(v) = u64_field(web, "max_redirects") {
                cfg.web.max_redirects = (v as u32).clamp(0, 20);
            }
            if let Some(v) = bool_field(web, "allow_private") {
                cfg.web.allow_private = v;
            }
            if let Some(v) = str_vec_field(web, "allow") {
                cfg.web.allow = v;
            }
            if let Some(v) = str_vec_field(web, "deny") {
                cfg.web.deny = v;
            }
        }
        if let Some(v) = str_vec_field(&doc, "disabled_tools") {
            cfg.disabled_tools = v;
        }
        if let Some(arr) = doc.get("bridges").and_then(Json::as_array) {
            let mut bridges = Vec::new();
            for b in arr {
                let name = str_field(b, "name")
                    .ok_or_else(|| "bridge entry needs a `name`".to_string())?;
                let command = str_vec_field(b, "command")
                    .filter(|c| !c.is_empty())
                    .ok_or_else(|| format!("bridge {name} needs a non-empty `command`"))?;
                let enabled = bool_field(b, "enabled").unwrap_or(true);
                let cwd = str_field(b, "cwd").unwrap_or_else(|| ".".into());
                let timeout_ms = u64_field(b, "timeout_ms").unwrap_or(60_000);
                bridges.push(BridgeCfg {
                    name,
                    enabled,
                    command,
                    cwd,
                    timeout_ms,
                });
            }
            if !bridges.is_empty() {
                cfg.bridges = bridges;
            }
        }
        if let Some(v) = str_field(&doc, "mcp_name") {
            cfg.mcp_name = v;
        }
        if let Some(v) = str_field(&doc, "mcp_version") {
            cfg.mcp_version = v;
        }
        let _ = obj;
    }

    // Environment overrides.
    if let Ok(v) = env::var("FORGE_HOST") {
        cfg.host = v;
    }
    if let Ok(v) = env::var("FORGE_PORT") {
        cfg.port = v
            .parse::<u16>()
            .map_err(|_| format!("invalid FORGE_PORT {v:?}"))?;
    }
    if let Ok(v) = env::var("FORGE_AUTH_TOKEN") {
        if !v.is_empty() {
            cfg.auth_token = Some(v);
        }
    }
    if let Ok(v) = env::var("FORGE_ALLOW_NON_LOOPBACK") {
        cfg.allow_non_loopback = matches!(v.as_str(), "1" | "true" | "yes");
    }
    if let Ok(v) = env::var("FORGE_WEB") {
        cfg.web.enabled = matches!(v.as_str(), "1" | "true" | "yes");
    }
    if let Ok(v) = env::var("FORGE_DISABLED_TOOLS") {
        cfg.disabled_tools = v
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
    }

    finalize(cfg)
}

fn finalize(mut cfg: Config) -> Result<Config, String> {
    // Normalize the workspace root last (it may have come from config file).
    cfg.workspace_root = cfg
        .workspace_root
        .canonicalize()
        .map_err(|e| format!("workspace_root {}: {e}", cfg.workspace_root.display()))?;
    if cfg.allowed_roots.is_empty() {
        cfg.allowed_roots = vec![cfg.workspace_root.clone()];
    }

    let loopback = Config::is_loopback_host(&cfg.host);
    if !loopback {
        if !cfg.allow_non_loopback {
            return Err(format!(
                "refusing to bind non-loopback host {:?}: set allow_non_loopback (config) or FORGE_ALLOW_NON_LOOPBACK=1, and prefer also setting FORGE_AUTH_TOKEN",
                cfg.host
            ));
        }
        if cfg.auth_token.is_none() {
            // P0: a non-loopback bind without a token is refused outright —
            // disabling only shell_exec still leaves models/mutating routes
            // open to anyone who can reach the port.
            return Err(
                "refusing non-loopback bind without auth_token: set FORGE_AUTH_TOKEN (or auth_token in config); HTTP mutating routes must be authenticated".into(),
            );
        }
    }
    Ok(cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_detection() {
        assert!(Config::is_loopback_host("127.0.0.1"));
        assert!(Config::is_loopback_host("localhost"));
        assert!(!Config::is_loopback_host("0.0.0.0"));
        assert!(!Config::is_loopback_host("192.168.1.5"));
    }
}
