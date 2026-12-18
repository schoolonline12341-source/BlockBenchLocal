//! Meta tools — status, help, sandboxed filesystem, shell, skills.

use std::fs;

use bbtool::json::Json;

use crate::cdi::{Container, Ctx};
use crate::sandbox;
use crate::tools::*;

pub fn register(c: &mut Container) {
    c.register(tool(
        "status",
        "Runtime status: version, uptime, host/port, enabled/disabled tools, session summary, bridges, sandbox roots.",
        schema(&[], &[]),
        status,
    ));
    c.register(tool(
        "audit_tail",
        "Trace of recent tool invocations (CAI-style audit): totals plus the last N entries (tool, ok, duration_ms, error). Arguments are never logged — metadata only.",
        schema(&[("limit", p_int("Entries to return (default 20, max 256)"))], &[]),
        audit_tail,
    ));
    c.register(tool(
        "help",
        "Guided help: workflow playbook, MCP/REST usage, conventions and safety rules. topic: workflow|tools|mcp|sandbox|conventions (default workflow).",
        schema(&[("topic", p_enum(&["workflow", "tools", "mcp", "sandbox", "conventions"], "Help topic"))], &[]),
        help,
    ));
    c.register(tool(
        "fs_read",
        "Read a text file inside the sandbox (UTF-8 lossy) with byte offset and size cap.",
        schema(
            &[
                ("path", p_str("File path relative to workspace root (or absolute inside roots)")),
                ("offset", p_int("Byte offset to start at (default 0)")),
                ("max_bytes", p_int("Max bytes to return (default 65536)")),
            ],
            &["path"],
        ),
        fs_read,
    ));
    c.register(tool(
        "fs_write",
        "Write (or append) a text file inside the sandbox; creates parent directories.",
        schema(
            &[
                ("path", p_str("File path relative to workspace root")),
                ("content", p_str("Text content to write")),
                ("append", p_bool("Append instead of overwrite (default false)")),
            ],
            &["path", "content"],
        ),
        fs_write,
    ));
    c.register(tool(
        "fs_list",
        "List a directory inside the sandbox: name, kind, size.",
        schema(&[("path", p_str("Directory path (default \".\" = workspace root))"))], &[]),
        fs_list,
    ));
    c.register(tool(
        "fs_search",
        "Search text files under a directory for a substring (case-insensitive), skipping heavy dirs (.git, node_modules, target).",
        schema(
            &[
                ("query", p_str("Substring to find")),
                ("path", p_str("Root directory (default \".\")")),
                ("glob", p_str("Filename filter with * wildcards (default *)")),
                ("max_results", p_int("Cap on returned matches (default 200)")),
                ("max_file_bytes", p_int("Skip files larger than this (default 1048576)")),
            ],
            &["query"],
        ),
        fs_search,
    ));
    c.register(tool(
        "shell_exec",
        "Run a shell command inside the sandboxed workspace: scrubbed environment, jailed cwd, hard timeout, capped output. Returns exit code, stdout, stderr.",
        schema(
            &[
                ("cmd", p_str("Command line for /bin/sh -c")),
                ("cwd", p_str("Working directory inside the sandbox (default workspace root)")),
                ("timeout_ms", p_int("Timeout 100..600000 ms (default from config)")),
            ],
            &["cmd"],
        ),
        shell_exec,
    ));
    c.register(tool(
        "skills_list",
        "List available agent skills (markdown playbooks shipped with the forge).",
        schema(&[], &[]),
        skills_list,
    ));
    c.register(tool(
        "skill_get",
        "Fetch one agent skill document by name.",
        schema(&[("name", p_str("Skill name (without .md)"))], &["name"]),
        skill_get,
    ));
}

fn status(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    let container_note = {
        // Build a mini-summary without needing the container reference here.
        Json::String("see GET /api/tools for the full catalog".into())
    };
    let cfg = ctx.config.read().unwrap().clone();
    let session = ctx
        .session
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .summary_json(&cfg.session_path);

    let mut bridges = Vec::new();
    for b in &cfg.bridges {
        let mut o = Json::object();
        o.insert("name", Json::String(b.name.clone()));
        o.insert("enabled", Json::Bool(b.enabled));
        o.insert(
            "command",
            Json::Array(b.command.iter().cloned().map(Json::String).collect()),
        );
        let available = which_in_path(&b.command[0]);
        o.insert("runner_on_path", Json::Bool(available));
        bridges.push(o);
    }

    let mut out = Json::object();
    out.insert("ok", Json::Bool(true));
    out.insert(
        "version",
        Json::String(env!("CARGO_PKG_VERSION").into()),
    );
    out.insert("uptime_secs", Json::Number(ctx.uptime_secs() as f64));
    out.insert("host", Json::String(cfg.host.clone()));
    out.insert("port", Json::Number(f64::from(cfg.port)));
    out.insert("loopback", Json::Bool(cfg.loopback()));
    out.insert("config", cfg.to_json());
    out.insert("session", session);
    out.insert("bridges", Json::Array(bridges));
    out.insert("audit", crate::audit::summary(&cfg.audit_path()));
    out.insert("catalog", container_note);
    Ok(out)
}

fn audit_tail(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let limit = opt_f64(args, "limit").unwrap_or(20.0).clamp(1.0, 256.0) as usize;
    let cfg = ctx.config.read().unwrap_or_else(|p| p.into_inner());
    let mut out = Json::object();
    out.insert("ok", Json::Bool(true));
    out.insert("summary", crate::audit::summary(&cfg.audit_path()));
    out.insert("entries", Json::Array(crate::audit::tail(limit)));
    Ok(out)
}

fn which_in_path(bin: &str) -> bool {
    if bin.contains('/') {
        return std::path::Path::new(bin).exists();
    }
    let Ok(path) = std::env::var("PATH") else {
        return false;
    };
    path.split(':').any(|dir| std::path::Path::new(dir).join(bin).exists())
}

fn help(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let topic = opt_str(args, "topic").unwrap_or_else(|| "workflow".into());
    let text = match topic.as_str() {
        "workflow" => WORKFLOW_HELP,
        "tools" => return help_tools(ctx),
        "mcp" => MCP_HELP,
        "sandbox" => SANDBOX_HELP,
        "conventions" => CONVENTIONS_HELP,
        other => return Err(format!("unknown topic {other:?}")),
    };
    let mut out = Json::object();
    out.insert("topic", Json::String(topic));
    out.insert("text", Json::String(text.to_string()));
    Ok(out)
}

fn help_tools(ctx: &Ctx) -> Result<Json, String> {
    let container = crate::tools::help_container();
    let list = container.to_list_json(ctx);
    let mut out = Json::object();
    out.insert("topic", Json::String("tools".into()));
    out.insert("tools", list);
    Ok(out)
}

const WORKFLOW_HELP: &str = "\
# Bedrock entity workflow (study → build → check → ready)\n\
\n\
1. STUDY   import_bbmodel {\"path\":\"examples/forest_fox.bbmodel\"}   # or import_geo for .geo.json\n\
2. BUILD   bone_add → cube_add → cube_mirror → uv_pack → texture_generate → texture_paint\n\
           anim_create → keyframe_set (repeat for walk/idle)\n\
3. CHECK   validate_model   # OBB overlaps, ground contact, z-fighting, bone sanity\n\
           compare_models {\"a\":\"examples/forest_fox.bbmodel\",\"b\":\"output/forge/forest_fox.bbmodel\"}\n\
           render_svg {\"view\":\"iso\"}  # eyeball it, zero GPU\n\
4. READY   export_bbmodel → export_bedrock → pack_mcaddon → check_pack\n\
           Download artifacts at GET /files/\n\
\n\
Tips:\n\
- Every tool result may carry `evidence` and `limitations` — read them (rea-style honesty).\n\
- Re-running export_bedrock overwrites by default; pass no_clobber=true to protect files.\n\
- The Node bridge (bb_tools / bb_call) exposes the full 75-tool Blockbench MCP engine too.";

const MCP_HELP: &str = "\
# Connecting an AI client\n\
\n\
Streamable HTTP (Cursor, Claude, custom agents):\n\
  {\"mcpServers\":{\"forge\":{\"url\":\"http://127.0.0.1:8000/mcp\"}}}\n\
\n\
Stdio:\n\
  {\"mcpServers\":{\"forge\":{\"command\":\"forge\",\"args\":[\"mcp\"]}}}\n\
  (or: /ABSOLUTE/PATH/to/forge/target/release/forge mcp)\n\
\n\
Plain REST (no MCP):\n\
  GET  http://127.0.0.1:8000/api/tools\n\
  POST http://127.0.0.1:8000/api/tools/model_create   body: {\"name\":\"wolf\"}\n\
\n\
CLI one-shot (great for scripts):\n\
  forge call validate_model '{}'\n\
\n\
If the server runs non-loopback with an auth token, send header x-forge-token: <token>.";

const SANDBOX_HELP: &str = "\
# Sandbox rules\n\
\n\
- Paths resolve against the workspace root; `..` components and absolute paths\n\
  outside `allowed_roots` are refused by every fs_* tool.\n\
- shell_exec: /bin/sh -c with cwd jailed to the workspace, env scrubbed to\n\
  PATH/HOME/LANG/TERM, hard timeout (default 15s), stdout/stderr capped\n\
  (default 64KB), optional `deny` substring patterns from forge.config.json.\n\
- Non-loopback binds without FORGE_AUTH_TOKEN automatically disable shell_exec.\n\
- Exports are served read-only under GET /files/<path> inside export_dir.";

const CONVENTIONS_HELP: &str = "\
# Minecraft / Bedrock conventions\n\
\n\
- Units: 1 = 1/16 block. Ground plane Y=0, +Y up. Models face NORTH (-Z).\n\
- +X east (model's left), -X west, +Z south (back).\n\
- Groups ARE bones: cubes cannot be keyframed; parent cubes under bones with\n\
  accurate joint pivots (e.g. shoulder [5,22,0], hip [1.9,12,0]).\n\
- Rotations: degrees, ZYX intrinsic. Keyframe rotations are deltas from rest pose.\n\
- Box UV footprint for a cube (w,h,d): 2*(w+d) wide x (d+h) tall, 1px gutters.\n\
- Bedrock export: geometry format_version 1.12.0, animations 1.8.0.";

fn fs_read(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let offset = opt_u64(args, "offset").unwrap_or(0) as usize;
    let max_bytes = opt_u64(args, "max_bytes").unwrap_or(65_536).clamp(1, 4 * 1024 * 1024) as usize;
    let cfg = ctx.config.read().unwrap().clone();

    let bytes = sandbox::read_file(&cfg, &path)?;
    let size = bytes.len();
    let slice = if offset >= size {
        &[][..]
    } else {
        let end = (offset + max_bytes).min(size);
        &bytes[offset..end]
    };
    let truncated = offset + slice.len() < size;

    let mut out = Json::object();
    out.insert("path", Json::String(path));
    out.insert("size", Json::Number(size as f64));
    out.insert("offset", Json::Number(offset as f64));
    out.insert("truncated", Json::Bool(truncated));
    out.insert("content", Json::String(String::from_utf8_lossy(slice).into_owned()));
    Ok(out)
}

fn fs_write(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let content = args
        .get("content")
        .and_then(Json::as_str)
        .ok_or("missing required string field \"content\"")?
        .to_string();
    let append = opt_bool(args, "append").unwrap_or(false);
    let cfg = ctx.config.read().unwrap().clone();

    let resolved = sandbox::resolve(&cfg, &path)?;
    if append && resolved.exists() {
        use std::io::Write;
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&resolved)
            .map_err(|e| format!("open {}: {e}", resolved.display()))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("append {}: {e}", resolved.display()))?;
    } else {
        sandbox::write_file(&cfg, &path, content.as_bytes())?;
    }

    let mut out = Json::object();
    out.insert("path", Json::String(resolved.display().to_string()));
    out.insert("bytes", Json::Number(content.len() as f64));
    out.insert("mode", Json::String(if append { "append" } else { "write" }.into()));
    Ok(out)
}

fn fs_list(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = opt_str(args, "path").unwrap_or_else(|| ".".into());
    let cfg = ctx.config.read().unwrap().clone();
    let resolved = sandbox::resolve(&cfg, &path)?;

    let mut entries = Vec::new();
    let rd = fs::read_dir(&resolved).map_err(|e| format!("list {}: {e}", resolved.display()))?;
    for entry in rd.flatten() {
        let meta = entry.metadata().ok();
        let mut o = Json::object();
        o.insert(
            "name",
            Json::String(entry.file_name().to_string_lossy().to_string()),
        );
        o.insert(
            "kind",
            Json::String(
                match meta.as_ref() {
                    Some(m) if m.is_dir() => "dir",
                    Some(m) if m.is_file() => "file",
                    _ => "other",
                }
                .into(),
            ),
        );
        o.insert(
            "size",
            Json::Number(meta.as_ref().map(|m| m.len()).unwrap_or(0) as f64),
        );
        entries.push(o);
    }
    entries.sort_by(|a, b| {
        let ka = a.get("kind").and_then(Json::as_str).unwrap_or("");
        let kb = b.get("kind").and_then(Json::as_str).unwrap_or("");
        ka.cmp(kb).then_with(|| {
            let na = a.get("name").and_then(Json::as_str).unwrap_or("");
            let nb = b.get("name").and_then(Json::as_str).unwrap_or("");
            na.cmp(nb)
        })
    });

    let mut out = Json::object();
    out.insert("path", Json::String(resolved.display().to_string()));
    out.insert("count", Json::Number(entries.len() as f64));
    out.insert("entries", Json::Array(entries));
    Ok(out)
}

const SKIP_DIRS: [&str; 6] = [".git", "node_modules", "target", ".forge", "__pycache__", ".cache"];

fn glob_match(pattern: &str, name: &str) -> bool {
    if pattern == "*" {
        return true;
    }
    // Simple '*' wildcard matcher (no '?' or character classes).
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return name == pattern;
    }
    let mut pos = 0usize;
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if i == 0 {
            if !name.starts_with(part) {
                return false;
            }
            pos = part.len();
        } else if i == parts.len() - 1 {
            if !name[pos..].ends_with(part) {
                return false;
            }
        } else {
            match name[pos..].find(part) {
                Some(idx) => pos += idx + part.len(),
                None => return false,
            }
        }
    }
    true
}

fn fs_search(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let query = req_str(args, "query")?.to_ascii_lowercase();
    let root = opt_str(args, "path").unwrap_or_else(|| ".".into());
    let glob = opt_str(args, "glob").unwrap_or_else(|| "*".into());
    let max_results = opt_u64(args, "max_results").unwrap_or(200).clamp(1, 5000) as usize;
    let max_file_bytes = opt_u64(args, "max_file_bytes").unwrap_or(1_048_576).clamp(1024, 16 * 1024 * 1024) as u64;

    let cfg = ctx.config.read().unwrap().clone();
    let start = sandbox::resolve(&cfg, &root)?;

    let mut results = Vec::new();
    let mut scanned = 0usize;
    let mut skipped = 0usize;
    walk(&start, &glob, max_file_bytes, &mut |file: &std::path::Path| {
        if results.len() >= max_results {
            return;
        }
        let Ok(bytes) = fs::read(file) else { return };
        if bytes.contains(&0) {
            skipped += 1; // binary
            return;
        }
        scanned += 1;
        let text = String::from_utf8_lossy(&bytes);
        for (line_no, line) in text.lines().enumerate() {
            if line.to_ascii_lowercase().contains(&query) {
                results.push(Json::Object(
                    [
                        (
                            "path",
                            Json::String(file.display().to_string()),
                        ),
                        ("line", Json::Number((line_no + 1) as f64)),
                        (
                            "text",
                            Json::String(line.trim().chars().take(300).collect()),
                        ),
                    ]
                    .into_iter()
                    .map(|(k, v)| (k.to_string(), v))
                    .collect(),
                ));
                if results.len() >= max_results {
                    break;
                }
            }
        }
    });

    let mut out = Json::object();
    out.insert("query", Json::String(query));
    out.insert("root", Json::String(start.display().to_string()));
    out.insert("matches", Json::Number(results.len() as f64));
    out.insert("files_scanned", Json::Number(scanned as f64));
    out.insert("binaries_skipped", Json::Number(skipped as f64));
    out.insert(
        "truncated",
        Json::Bool(results.len() >= max_results),
    );
    out.insert("results", Json::Array(results));
    Ok(out)
}

fn walk(
    dir: &std::path::Path,
    glob: &str,
    max_file_bytes: u64,
    cb: &mut dyn FnMut(&std::path::Path),
) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk(&path, glob, max_file_bytes, cb);
        } else if meta.is_file() && meta.len() <= max_file_bytes && glob_match(glob, &name) {
            cb(&path);
        }
    }
}

fn shell_exec(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let cmd = req_str(args, "cmd")?.to_string();
    let cwd = opt_str(args, "cwd");
    let timeout = opt_u64(args, "timeout_ms");
    let cfg = ctx.config.read().unwrap().clone();

    let result = sandbox::exec(&cfg, &cfg.shell, &cmd, cwd.as_deref(), timeout)?;
    let mut out = Json::object();
    out.insert("cmd", Json::String(cmd));
    out.insert("cwd", Json::String(result.cwd));
    out.insert(
        "exit_code",
        result
            .exit_code
            .map(|c| Json::Number(f64::from(c)))
            .unwrap_or(Json::Null),
    );
    out.insert("stdout", Json::String(result.stdout.clone()));
    out.insert("stderr", Json::String(result.stderr.clone()));
    out.insert("truncated", Json::Bool(result.truncated));
    out.insert("duration_ms", Json::Number(result.duration_ms as f64));
    out.insert(
        "evidence",
        Json::Array(vec![Json::String(format!(
            "exit={:?} duration={}ms output_bytes={}",
            result.exit_code,
            result.duration_ms,
            result.stdout.len() + result.stderr.len()
        ))]),
    );
    Ok(out)
}

fn skills_list(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    let cfg = ctx.config.read().unwrap().clone();
    let mut names = Vec::new();
    if let Ok(rd) = fs::read_dir(&cfg.skills_dir) {
        for entry in rd.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if let Some(stem) = fname.strip_suffix(".md") {
                names.push(stem.to_string());
            }
        }
    }
    names.sort();
    let mut out = Json::object();
    out.insert("count", Json::Number(names.len() as f64));
    out.insert(
        "skills",
        Json::Array(names.into_iter().map(Json::String).collect()),
    );
    out.insert(
        "hint",
        Json::String("use skill_get {\"name\":\"...\"} or GET /skills/<name>".into()),
    );
    Ok(out)
}

fn skill_get(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("invalid skill name".into());
    }
    let cfg = ctx.config.read().unwrap().clone();
    let file = format!("{name}.md");
    let full = cfg.skills_dir.join(&file);
    let text = sandbox::read_text(&cfg, &full.display().to_string())?;
    let mut out = Json::object();
    out.insert("name", Json::String(name));
    out.insert("text", Json::String(text));
    Ok(out)
}
