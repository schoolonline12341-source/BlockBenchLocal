//! Bridge tools — reach other tool ecosystems configured in forge.config.json:
//!   * `bb`   → the repo's 75-tool Blockbench MCP engine (scripts/call-tool.mjs)
//!   * `rea`  → github.com/morluto/rea (reverse-engineering agent skills/MCP)
//!   * `craft`→ github.com/storytold/craft-anything (study→build→check engine)
//! Enable/disable and re-point them freely — that's the CDI layer at work.

use bbtool::json::{self, Json};

use crate::cdi::{Container, Ctx};
use crate::config::BridgeCfg;
use crate::sandbox;
use crate::tools::*;

pub fn register(c: &mut Container) {
    c.register(tool(
        "bb_tools",
        "List the tools of the bridged 75-tool Blockbench MCP engine (pure-headless Node). Fails with guidance if the bridge is disabled or Node is missing.",
        schema(&[], &[]),
        bb_tools,
    ));
    c.register(tool(
        "bb_call",
        "Call one of the 75 Blockbench MCP engine tools (create_project, add_loft, paint_faces, capture_screenshot, ...) through the Node bridge.",
        schema(
            &[
                ("tool", p_str("Tool name, e.g. create_project")),
                ("args", p_str("JSON arguments object as a string or object (default {})")),
            ],
            &["tool"],
        ),
        bb_call,
    ));
    c.register(tool(
        "bridge_call",
        "Invoke any configured external bridge (rea, craft, custom) as a command with arguments, jailed to the workspace. For MCP-native bridges use their own transports.",
        schema(
            &[
                ("bridge", p_str("Bridge name from forge.config.json (bb|rea|craft|custom)")),
                ("args", p_arr(p_str("argument"), "Extra CLI arguments appended to the bridge command")),
            ],
            &["bridge"],
        ),
        bridge_call,
    ));
}

fn bridge_cfg(ctx: &Ctx, name: &str) -> Result<BridgeCfg, String> {
    let cfg = ctx.config.read().unwrap();
    let b = cfg
        .bridge(name)
        .cloned()
        .ok_or_else(|| format!("bridge {name:?} not configured in forge.config.json"))?;
    if !b.enabled {
        return Err(format!(
            "bridge {name:?} is disabled — set bridges[{name}].enabled=true in forge.config.json"
        ));
    }
    Ok(b)
}

fn run_bridge(
    ctx: &Ctx,
    b: &BridgeCfg,
    extra: &[String],
) -> Result<sandbox::ExecResult, String> {
    let cfg = ctx.config.read().unwrap().clone();
    if b.command.is_empty() {
        return Err(format!("bridge {:?} has an empty command", b.name));
    }
    let mut parts: Vec<String> = b.command.clone();
    parts.extend_from_slice(extra);
    // Join with safe quoting: arguments are passed through /bin/sh -c, so
    // shell-escape every token.
    let quoted: Vec<String> = parts.iter().map(|p| shell_quote(p)).collect();
    let cmd = quoted.join(" ");
    sandbox::exec(
        &cfg,
        &cfg.shell,
        &cmd,
        Some(&b.cwd),
        Some(b.timeout_ms),
    )
}

fn shell_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-./:+".contains(c))
    {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn bb_tools(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    let b = bridge_cfg(ctx, "bb")?;
    let res = run_bridge(ctx, &b, &["--list".to_string()])?;
    if res.exit_code != Some(0) {
        return Err(format!(
            "bb bridge failed (exit {:?}): {}",
            res.exit_code,
            res.stderr.trim()
        ));
    }
    let doc = json::parse(&res.stdout).map_err(|e| {
        format!(
            "bb bridge returned non-JSON ({}…): {e}",
            res.stdout.chars().take(200).collect::<String>()
        )
    })?;
    let mut out = Json::object();
    out.insert("bridge", Json::String("bb".into()));
    out.insert("source", Json::String("scripts/call-tool.mjs (75-tool Blockbench MCP engine)".into()));
    out.insert("engine", doc);
    out.insert(
        "hint",
        Json::String("use bb_call {\"tool\":\"...\",\"args\":{...}} to invoke any of them".into()),
    );
    Ok(out)
}

fn bb_call(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let tool_name = req_str(args, "tool")?.to_string();
    let raw_args = match args.get("args") {
        None | Some(Json::Null) => "{}".to_string(),
        Some(Json::String(s)) => s.clone(),
        Some(other) => other.stringify(),
    };
    // Validate JSON before shelling out (nicer errors).
    json::parse(&raw_args).map_err(|e| format!("args must be valid JSON: {e}"))?;

    let b = bridge_cfg(ctx, "bb")?;
    let res = run_bridge(ctx, &b, &[tool_name.clone(), raw_args])?;

    let parsed = json::parse(&res.stdout);
    let mut out = Json::object();
    out.insert("bridge", Json::String("bb".into()));
    out.insert("tool", Json::String(tool_name.clone()));
    out.insert(
        "exit_code",
        res.exit_code
            .map(|c| Json::Number(f64::from(c)))
            .unwrap_or(Json::Null),
    );
    out.insert("duration_ms", Json::Number(res.duration_ms as f64));
    match parsed {
        Ok(doc) => {
            out.insert("result", doc);
        }
        Err(_) => {
            out.insert("stdout", Json::String(res.stdout));
        }
    }
    if !res.stderr.trim().is_empty() {
        out.insert("stderr", Json::String(res.stderr));
    }
    if res.exit_code != Some(0) {
        return Err(format!(
            "bb tool {:?} exited {:?}: {}",
            tool_name,
            res.exit_code,
            out.get("stdout")
                .and_then(Json::as_str)
                .unwrap_or("")
                .chars()
                .take(400)
                .collect::<String>()
        ));
    }
    Ok(out)
}

fn bridge_call(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "bridge")?.to_string();
    let extra = opt_str_list(args, "args").unwrap_or_default();
    let b = bridge_cfg(ctx, &name)?;
    let res = run_bridge(ctx, &b, &extra)?;

    let mut out = Json::object();
    out.insert("bridge", Json::String(name));
    out.insert(
        "command",
        Json::Array(b.command.iter().cloned().map(Json::String).collect()),
    );
    out.insert(
        "exit_code",
        res.exit_code
            .map(|c| Json::Number(f64::from(c)))
            .unwrap_or(Json::Null),
    );
    out.insert("cwd", Json::String(res.cwd));
    out.insert("stdout", Json::String(res.stdout));
    out.insert("stderr", Json::String(res.stderr));
    out.insert("truncated", Json::Bool(res.truncated));
    out.insert("duration_ms", Json::Number(res.duration_ms as f64));
    out.insert(
        "limitations",
        Json::Array(vec![Json::String(
            "external bridges run as your local user inside the workspace jail; enable only what you trust".into(),
        )]),
    );
    Ok(out)
}
