//! MCP (Model Context Protocol) server — JSON-RPC 2.0 over two transports:
//! newline-delimited stdio (`forge mcp`) and streamable HTTP (`POST /mcp`).

use std::io::{self, BufRead, Write};

use bbtool::json::{self, Json};

use crate::cdi::{Container, Ctx};

pub const PROTOCOL_VERSION: &str = "2025-03-26";

fn err_obj(code: i64, message: impl Into<String>) -> Json {
    let mut e = Json::object();
    e.insert("code", Json::Number(code as f64));
    e.insert("message", Json::String(message.into()));
    e
}

/// Handle one JSON-RPC message. Returns `None` for notifications (no reply).
pub fn handle(container: &Container, ctx: &Ctx, msg: &Json) -> Option<Json> {
    let id = msg.get("id").cloned();
    let method = msg
        .get("method")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string();

    if method.starts_with("notifications/") {
        return None;
    }

    let id = id.unwrap_or(Json::Null);
    let params = msg.get("params").cloned().unwrap_or_else(Json::object);

    let outcome: Result<Json, Json> = match method.as_str() {
        "initialize" => Ok(initialize_result(&params, ctx)),
        "ping" => Ok(Json::object()),
        "tools/list" => {
            let mut r = Json::object();
            r.insert("tools", Json::Array(container.to_tools_array(ctx)));
            Ok(r)
        }
        "tools/call" => Ok(tools_call(container, ctx, &params)),
        other => Err(err_obj(-32601, format!("method not found: {other}"))),
    };

    let mut resp = Json::object();
    resp.insert("jsonrpc", Json::String("2.0".into()));
    resp.insert("id", id);
    match outcome {
        Ok(result) => {
            resp.insert("result", result);
        }
        Err(err) => {
            resp.insert("error", err);
        }
    }
    Some(resp)
}

fn initialize_result(params: &Json, ctx: &Ctx) -> Json {
    let requested = params
        .get("protocolVersion")
        .and_then(Json::as_str)
        .unwrap_or(PROTOCOL_VERSION)
        .to_string();
    let cfg = ctx.config.read().unwrap();

    let mut caps = Json::object();
    let mut tools_cap = Json::object();
    tools_cap.insert("listChanged", Json::Bool(false));
    caps.insert("tools", tools_cap);

    let mut info = Json::object();
    info.insert("name", Json::String(cfg.mcp_name.clone()));
    info.insert("version", Json::String(cfg.mcp_version.clone()));

    let mut result = Json::object();
    result.insert("protocolVersion", Json::String(requested));
    result.insert("capabilities", caps);
    result.insert("serverInfo", info);
    result.insert(
        "instructions",
        Json::String(
            "Bedrock-forge: headless Blockbench-equivalent Bedrock entity modeling. \
             Start with model_create or import_bbmodel, then bone_add/cube_add, uv_pack, \
             texture_generate/texture_paint, anim_create/keyframe_set, validate_model, \
             export_bedrock, pack_mcaddon. GET /llms.txt for the full playbook; \
             GET /skills for agent skills. Every tool result may include `evidence` \
             and `limitations` keys — read them."
                .into(),
        ),
    );
    result
}

fn tools_call(container: &Container, ctx: &Ctx, params: &Json) -> Json {
    let name = params
        .get("name")
        .and_then(Json::as_str)
        .unwrap_or("");
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(Json::object);

    let (payload, is_error) = match container.invoke(ctx, name, &arguments) {
        Ok(v) => (v.stringify_pretty(), false),
        Err(e) => (Json::String(e).stringify(), true),
    };

    let mut content_item = Json::object();
    content_item.insert("type", Json::String("text".into()));
    content_item.insert("text", Json::String(payload));

    let mut result = Json::object();
    result.insert("content", Json::Array(vec![content_item]));
    result.insert("isError", Json::Bool(is_error));
    result
}

/// Serve MCP over stdio (newline-delimited JSON-RPC), for Claude Desktop,
/// Claude Code, Cursor, VS Code, or any script that speaks MCP.
pub fn run_stdio(container: &Container, ctx: &Ctx) -> Result<(), String> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let line = line.map_err(|e| format!("stdin: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = match json::parse(trimmed) {
            Ok(msg) => handle(container, ctx, &msg),
            Err(e) => {
                let mut resp = Json::object();
                resp.insert("jsonrpc", Json::String("2.0".into()));
                resp.insert("id", Json::Null);
                resp.insert("error", err_obj(-32700, format!("parse error: {e}")));
                Some(resp)
            }
        };
        if let Some(resp) = response {
            writeln!(stdout, "{}", resp.stringify())
                .map_err(|e| format!("stdout write: {e}"))?;
            stdout
                .flush()
                .map_err(|e| format!("stdout flush: {e}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::tools;

    fn fixture() -> (Container, Ctx) {
        let mut c = Container::new();
        tools::register_all(&mut c);
        let ctx = Ctx::new(crate::config::load(None).unwrap());
        (c, ctx)
    }

    #[test]
    fn initialize_and_list_and_call() {
        let (c, ctx) = fixture();

        let init = json::parse(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}"#,
        )
        .unwrap();
        let resp = handle(&c, &ctx, &init).unwrap();
        assert_eq!(
            resp.get("result")
                .and_then(|r| r.get("protocolVersion"))
                .and_then(Json::as_str),
            Some("2024-11-05")
        );

        let list = json::parse(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#).unwrap();
        let resp = handle(&c, &ctx, &list).unwrap();
        let tools_arr = resp
            .get("result")
            .and_then(|r| r.get("tools"))
            .and_then(Json::as_array)
            .unwrap();
        assert!(tools_arr.len() >= 30);
        assert!(tools_arr
            .iter()
            .any(|t| t.get("name").and_then(Json::as_str) == Some("model_create")));

        let call = json::parse(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"help","arguments":{}}}"#,
        )
        .unwrap();
        let resp = handle(&c, &ctx, &call).unwrap();
        let result = resp.get("result").unwrap();
        assert_eq!(result.get("isError").and_then(Json::as_bool), Some(false));

        let bad = json::parse(
            r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope","arguments":{}}}"#,
        )
        .unwrap();
        let resp = handle(&c, &ctx, &bad).unwrap();
        assert_eq!(
            resp.get("result").and_then(|r| r.get("isError")),
            Some(&Json::Bool(true))
        );
    }

    #[test]
    fn notifications_produce_no_reply() {
        let (c, ctx) = fixture();
        let note = json::parse(
            r#"{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}"#,
        )
        .unwrap();
        assert!(handle(&c, &ctx, &note).is_none());
    }

    #[test]
    fn unknown_method_is_protocol_error() {
        let (c, ctx) = fixture();
        let msg = json::parse(r#"{"jsonrpc":"2.0","id":9,"method":"bogus/x"}"#).unwrap();
        let resp = handle(&c, &ctx, &msg).unwrap();
        assert!(resp.get("error").is_some());
    }
}
