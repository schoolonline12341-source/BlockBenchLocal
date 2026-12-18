//! CDI — Container Dependency Injection.
//!
//! Every capability of the forge is a *service* registered into one container:
//! tool handlers receive the injected `Ctx` (config, session, clock) instead of
//! reaching for globals, and the same container feeds the HTTP API, the MCP
//! transports and the CLI identically. Enabling/disabling/replacing tools and
//! tuning services happens through `forge.config.json` — no code changes.

use std::collections::BTreeMap;
use std::sync::RwLock;
use std::time::Instant;

use bbtool::json::Json;

use crate::config::Config;
use crate::session::Session;

pub type Handler = fn(&Ctx, &Json) -> Result<Json, String>;

pub struct ToolDef {
    pub name: &'static str,
    pub description: &'static str,
    pub schema: Json,
    pub handler: Handler,
}

/// Injected service context handed to every tool handler.
pub struct Ctx {
    pub config: RwLock<Config>,
    pub session: RwLock<Session>,
    pub started: Instant,
}

impl Ctx {
    pub fn new(config: Config) -> Self {
        Self {
            config: RwLock::new(config),
            session: RwLock::new(Session::new()),
            started: Instant::now(),
        }
    }

    pub fn session_path(&self) -> std::path::PathBuf {
        self.config.read().unwrap().session_path.clone()
    }

    #[allow(dead_code)]
    pub fn export_dir(&self) -> std::path::PathBuf {
        self.config.read().unwrap().export_dir.clone()
    }

    pub fn uptime_secs(&self) -> u64 {
        self.started.elapsed().as_secs()
    }
}

pub struct Container {
    tools: BTreeMap<String, ToolDef>,
}

impl Container {
    pub fn new() -> Self {
        Self {
            tools: BTreeMap::new(),
        }
    }

    pub fn register(&mut self, tool: ToolDef) {
        self.tools.insert(tool.name.to_string(), tool);
    }

    pub fn get(&self, name: &str) -> Option<&ToolDef> {
        self.tools.get(name)
    }

    pub fn len(&self) -> usize {
        self.tools.len()
    }

    fn is_enabled(&self, ctx: &Ctx, name: &str) -> bool {
        !ctx
            .config
            .read()
            .unwrap()
            .disabled_tools
            .iter()
            .any(|d| d == name)
    }

    pub fn invoke(&self, ctx: &Ctx, name: &str, args: &Json) -> Result<Json, String> {
        let audit_path = ctx
            .config
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .audit_path();
        let tool = match self.tools.get(name) {
            Some(t) => t,
            None => {
                let msg = format!("unknown tool {name:?} (GET /api/tools for the catalog)");
                crate::audit::record(&audit_path, name, false, 0.0, Some(msg.as_str()));
                return Err(msg);
            }
        };
        if !self.is_enabled(ctx, name) {
            let msg = format!(
                "tool {name:?} is disabled by configuration (disabled_tools)"
            );
            crate::audit::record(&audit_path, name, false, 0.0, Some(msg.as_str()));
            return Err(msg);
        }
        // CAI-style tracing: one choke point, metadata only (never args).
        let started = Instant::now();
        let res = (tool.handler)(ctx, args);
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        crate::audit::record(
            &audit_path,
            name,
            res.is_ok(),
            ms,
            res.as_ref().err().map(|s| s.as_str()),
        );
        res
    }

    /// Catalog for humans (HTTP) and machines (MCP `tools/list`).
    pub fn to_tools_array(&self, ctx: &Ctx) -> Vec<Json> {
        self.tools
            .values()
            .filter(|t| self.is_enabled(ctx, t.name))
            .map(|t| {
                let mut o = Json::object();
                o.insert("name", Json::String(t.name.to_string()));
                o.insert("description", Json::String(t.description.to_string()));
                o.insert("inputSchema", t.schema.clone());
                o
            })
            .collect()
    }

    pub fn to_list_json(&self, ctx: &Ctx) -> Json {
        let tools = self.to_tools_array(ctx);
        let count = tools.len();
        let mut root = Json::object();
        root.insert("tools", Json::Array(tools));
        root.insert("count", Json::Number(count as f64));
        root
    }
}

impl Default for Container {
    fn default() -> Self {
        Self::new()
    }
}
