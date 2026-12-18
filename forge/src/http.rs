//! Minimal, dependency-free HTTP/1.1 server (thread-per-connection) exposing
//! the dashboard, JSON API, MCP streamable-HTTP endpoint, skills and files.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use bbtool::json::{self, Json};

use crate::cdi::{Container, Ctx};
use crate::{mcp, sandbox};

const MAX_BODY: usize = 64 * 1024 * 1024;
const DASHBOARD_HTML: &str = include_str!("dashboard.html");

struct Request {
    method: String,
    path: String,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

fn read_request(stream: &mut TcpStream) -> Result<Request, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(30)))
        .map_err(|e| e.to_string())?;

    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let header_end = loop {
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            break pos;
        }
        if buf.len() > 64 * 1024 {
            return Err("headers too large".into());
        }
        let n = stream.read(&mut chunk).map_err(|e| format!("read: {e}"))?;
        if n == 0 {
            return Err("connection closed before headers".into());
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let head = std::str::from_utf8(&buf[..header_end]).map_err(|_| "invalid header encoding")?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or("empty request")?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or("bad request line")?.to_string();
    let target = parts.next().ok_or("bad request line")?.to_string();

    let (raw_path, raw_query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q.to_string())),
        None => (target, None),
    };

    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    if headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false)
    {
        return Err("chunked transfer encoding is not supported".into());
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY {
        return Err(format!("body too large ({content_length} > {MAX_BODY})"));
    }

    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut chunk).map_err(|e| format!("read body: {e}"))?;
        if n == 0 {
            return Err("connection closed mid-body".into());
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_length);

    let _ = raw_query; // query strings are not trusted input (no query tokens)
    Ok(Request {
        method,
        path: raw_path,
        headers,
        body,
    })
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|w| w == needle)
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        421 => "Misdirected Request",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Status",
    }
}

fn write_response(
    stream: &mut TcpStream,
    code: u16,
    content_type: &str,
    body: &[u8],
    cors: Option<&str>,
    extra: &[(&str, &str)],
) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nX-Forge-Version: {}\r\n",
        code,
        status_text(code),
        content_type,
        body.len(),
        env!("CARGO_PKG_VERSION"),
    );
    if let Some(origin) = cors {
        // Same-origin only: never `*`. Native clients (no Origin header)
        // get no CORS headers at all — they don't need them.
        head.push_str(&format!("Access-Control-Allow-Origin: {origin}\r\n"));
        head.push_str("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        head.push_str("Access-Control-Allow-Headers: content-type, x-forge-token, authorization, mcp-protocol-version\r\n");
        head.push_str("Vary: Origin\r\n");
    }
    for (k, v) in extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn json_response(stream: &mut TcpStream, code: u16, value: &Json, cors: Option<&str>) {
    write_response(
        stream,
        code,
        "application/json; charset=utf-8",
        value.stringify().as_bytes(),
        cors,
        &[],
    );
}

fn err_json(msg: impl Into<String>) -> Json {
    let mut o = Json::object();
    o.insert("ok", Json::Bool(false));
    o.insert("error", Json::String(msg.into()));
    o
}

pub fn serve(ctx: Arc<Ctx>, container: Arc<Container>) -> Result<(), String> {
    // P0: HTTP is always authenticated. If no token was configured, generate
    // one at boot and print it once so the operator/dashboard can use it.
    let (host, port, generated_token, max_conn) = {
        let mut cfg = ctx.config.write().unwrap_or_else(|p| p.into_inner());
        let generated = if cfg.auth_token.is_none() {
            let t = generate_token();
            cfg.auth_token = Some(t.clone());
            Some(t)
        } else {
            None
        };
        (cfg.host.clone(), cfg.port, generated, cfg.max_connections)
    };
    let listener = TcpListener::bind((host.as_str(), port))
        .map_err(|e| format!("bind {host}:{port}: {e}"))?;
    let local = listener
        .local_addr()
        .map_err(|e| format!("local_addr: {e}"))?;
    eprintln!(
        "[forge] bedrock-forge {} listening on http://{local}/ (loopback={}, tools={}, auth=token{})",
        env!("CARGO_PKG_VERSION"),
        crate::config::Config::is_loopback_host(&host),
        container.len(),
        match &generated_token {
            Some(t) => format!(", generated: {t}"),
            None => " (FORGE_AUTH_TOKEN/config)".to_string(),
        },
    );

    use std::sync::atomic::{AtomicUsize, Ordering};
    let active = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let prev = active.fetch_add(1, Ordering::Relaxed);
                if prev >= max_conn {
                    active.fetch_sub(1, Ordering::Relaxed);
                    // Connection/thread cap: shed load instead of spawning.
                    std::thread::spawn(move || {
                        let mut stream = stream;
                        write_response(
                            &mut stream,
                            503,
                            "application/json; charset=utf-8",
                            err_json("too many connections").stringify().as_bytes(),
                            None,
                            &[],
                        );
                    });
                    continue;
                }
                let ctx = Arc::clone(&ctx);
                let container = Arc::clone(&container);
                let active = Arc::clone(&active);
                std::thread::spawn(move || {
                    struct ConnGuard(Arc<AtomicUsize>);
                    impl Drop for ConnGuard {
                        fn drop(&mut self) {
                            self.0.fetch_sub(1, Ordering::Relaxed);
                        }
                    }
                    let _guard = ConnGuard(active);
                    let _ = handle_connection(stream, &ctx, &container);
                });
            }
            Err(e) => eprintln!("[forge] accept error: {e}"),
        }
    }
    Ok(())
}

/// Boot-time token for operators who didn't set one: sha256(nanos:pid:addr).
fn generate_token() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut seed = format!("{nanos}:{}", std::process::id());
    seed.push_str(&format!("{:p}", &seed));
    let hex = crate::sha256::sha256_hex(seed.as_bytes());
    hex[..32].to_string()
}

fn authorized(ctx: &Ctx, req: &Request) -> bool {
    let cfg = ctx.config.read().unwrap();
    match &cfg.auth_token {
        // Fail closed: HTTP without a configured token authorizes nothing.
        // (`serve` guarantees a token exists — generated if not supplied.)
        None => false,
        Some(token) => {
            if req.headers.get("x-forge-token").map(String::as_str) == Some(token.as_str()) {
                return true;
            }
            // Standard Authorization header: "Bearer <token>"
            if let Some(auth) = req.headers.get("authorization") {
                if let Some(t) = auth.strip_prefix("Bearer ") {
                    return t == token;
                }
            }
            // Query-string tokens are deliberately NOT accepted: URLs leak
            // through history, logs and referrers (review P0).
            false
        }
    }
}

/// Host allowlist: loopback binds only answer for loopback Host headers;
/// a non-loopback bind is an explicit, token-gated opt-in (any Host).
fn host_allowed(cfg: &crate::config::Config, req: &Request) -> bool {
    if cfg.loopback() {
        let host = req
            .headers
            .get("host")
            .map(|h| h.split(':').next().unwrap_or("").to_ascii_lowercase());
        matches!(host.as_deref(), Some("127.0.0.1") | Some("localhost") | Some("::1"))
    } else {
        true
    }
}

/// Same-origin policy: no Origin header (curl, stdio MCP relays, native
/// clients) is fine; a present Origin must equal http(s)://<Host>.
fn origin_allowed(req: &Request) -> bool {
    let Some(origin) = req.headers.get("origin") else {
        return true;
    };
    let Some(host) = req.headers.get("host") else {
        return false;
    };
    origin == &format!("http://{host}") || origin == &format!("https://{host}")
}

/// The Origin value to echo back, when CORS headers should be emitted.
fn cors_echo(req: &Request) -> Option<String> {
    let origin = req.headers.get("origin")?;
    if origin_allowed(req) {
        Some(origin.clone())
    } else {
        None
    }
}

fn handle_connection(
    mut stream: TcpStream,
    ctx: &Ctx,
    container: &Container,
) -> Result<(), String> {
    let req = match read_request(&mut stream) {
        Ok(r) => r,
        Err(e) => {
            // Best effort: nothing sane to send if headers never arrived.
            if !e.contains("closed before headers") {
                write_response(&mut stream, 400, "text/plain", e.as_bytes(), None, &[]);
            }
            return Ok(());
        }
    };

    let cfg_snapshot = ctx.config.read().unwrap().clone();

    // P0 host gate: a loopback bind only answers loopback Host headers.
    if !host_allowed(&cfg_snapshot, &req) {
        write_response(
            &mut stream,
            421,
            "application/json; charset=utf-8",
            err_json("misdirected: Host header not allowed for this bind").stringify().as_bytes(),
            None,
            &[],
        );
        return Ok(());
    }

    // P0 origin gate: a present Origin must be same-origin, else 403.
    let cors_origin = cors_echo(&req);
    if req.headers.contains_key("origin") && !origin_allowed(&req) {
        json_response(
            &mut stream,
            403,
            &err_json("cross-origin requests are not allowed"),
            None,
        );
        return Ok(());
    }

    if req.method == "OPTIONS" {
        write_response(&mut stream, 204, "text/plain", b"", cors_origin.as_deref(), &[]);
        return Ok(());
    }

    // --- MCP transport -------------------------------------------------
    if req.path == "/mcp" {
        match req.method.as_str() {
            "GET" => {
                let mut info = Json::object();
                info.insert("transport", Json::String("streamable-http".into()));
                info.insert("endpoint", Json::String("POST /mcp".into()));
                info.insert(
                    "protocolVersion",
                    Json::String(mcp::PROTOCOL_VERSION.into()),
                );
                json_response(&mut stream, 200, &info, cors_origin.as_deref());
            }
            "POST" => {
                if !authorized(ctx, &req) {
                    json_response(&mut stream, 401, &err_json("invalid or missing x-forge-token"), cors_origin.as_deref());
                    return Ok(());
                }
                let msg = match json::parse(&String::from_utf8_lossy(&req.body)) {
                    Ok(m) => m,
                    Err(e) => {
                        let mut resp = Json::object();
                        resp.insert("jsonrpc", Json::String("2.0".into()));
                        resp.insert("id", Json::Null);
                        let mut err = Json::object();
                        err.insert("code", Json::Number(-32700.0));
                        err.insert("message", Json::String(format!("parse error: {e}")));
                        resp.insert("error", err);
                        json_response(&mut stream, 400, &resp, cors_origin.as_deref());
                        return Ok(());
                    }
                };
                match mcp::handle(container, ctx, &msg) {
                    Some(resp) => json_response(&mut stream, 200, &resp, cors_origin.as_deref()),
                    None => write_response(&mut stream, 202, "text/plain", b"", cors_origin.as_deref(), &[]),
                }
            }
            _ => write_response(&mut stream, 405, "text/plain", b"method not allowed", cors_origin.as_deref(), &[]),
        }
        return Ok(());
    }

    if req.method == "GET" {
        match req.path.as_str() {
            "/" => {
                write_response(&mut stream, 200, "text/html; charset=utf-8", DASHBOARD_HTML.as_bytes(), cors_origin.as_deref(), &[]);
            }
            "/health" => {
                let mut o = Json::object();
                o.insert("status", Json::String("ok".into()));
                o.insert(
                    "version",
                    Json::String(env!("CARGO_PKG_VERSION").into()),
                );
                o.insert("uptime_secs", Json::Number(ctx.uptime_secs() as f64));
                json_response(&mut stream, 200, &o, cors_origin.as_deref());
            }
            "/status" => {
                let mut o = Json::object();
                o.insert("ok", Json::Bool(true));
                o.insert(
                    "version",
                    Json::String(env!("CARGO_PKG_VERSION").into()),
                );
                o.insert("uptime_secs", Json::Number(ctx.uptime_secs() as f64));
                o.insert("config", cfg_snapshot.to_json());
                o.insert(
                    "session",
                    ctx.session
                        .read()
                        .unwrap()
                        .summary_json(&cfg_snapshot.session_path),
                );
                o.insert(
                    "tools",
                    container.to_list_json(ctx).get("count").cloned().unwrap_or(Json::Number(0.0)),
                );
                o.insert("audit", crate::audit::summary(&cfg_snapshot.audit_path()));
                o.insert(
                    "disabled_tools",
                    Json::Array(
                        cfg_snapshot
                            .disabled_tools
                            .iter()
                            .cloned()
                            .map(Json::String)
                            .collect(),
                    ),
                );
                json_response(&mut stream, 200, &o, cors_origin.as_deref());
            }
            "/llms.txt" => {
                let doc = build_llms(ctx, container);
                write_response(&mut stream, 200, "text/plain; charset=utf-8", doc.as_bytes(), cors_origin.as_deref(), &[]);
            }
            "/api/tools" => {
                json_response(&mut stream, 200, &container.to_list_json(ctx), cors_origin.as_deref());
            }
            "/skills" => {
                json_response(&mut stream, 200, &list_skills(&cfg_snapshot), cors_origin.as_deref());
            }
            p if p.starts_with("/skills/") => {
                let name = &p["/skills/".len()..];
                match read_skill(&cfg_snapshot, name) {
                    Ok(text) => write_response(
                        &mut stream,
                        200,
                        "text/plain; charset=utf-8",
                        text.as_bytes(),
                        cors_origin.as_deref(),
                        &[],
                    ),
                    Err(e) => json_response(&mut stream, 404, &err_json(e), cors_origin.as_deref()),
                }
            }
            "/files" => {
                if !authorized(ctx, &req) {
                    json_response(&mut stream, 401, &err_json("invalid or missing x-forge-token"), cors_origin.as_deref());
                    return Ok(());
                }
                json_response(&mut stream, 200, &list_export_files(&cfg_snapshot), cors_origin.as_deref());
            }
            p if p.starts_with("/files/") => {
                if !authorized(ctx, &req) {
                    json_response(&mut stream, 401, &err_json("invalid or missing x-forge-token"), cors_origin.as_deref());
                    return Ok(());
                }
                let rel = &p["/files/".len()..];
                match read_export_file(&cfg_snapshot, rel) {
                    Ok((bytes, ctype)) => {
                        let name = rel.rsplit('/').next().unwrap_or(rel);
                        let disposition = format!("attachment; filename=\"{name}\"");
                        write_response(
                            &mut stream,
                            200,
                            ctype,
                            &bytes,
                            cors_origin.as_deref(),
                            &[("Content-Disposition", &disposition)],
                        );
                    }
                    Err(e) => json_response(&mut stream, 404, &err_json(e), cors_origin.as_deref()),
                }
            }
            _ => json_response(&mut stream, 404, &err_json(format!("not found: {}", req.path)), cors_origin.as_deref()),
        }
        return Ok(());
    }

    if req.method == "POST" {
        if !authorized(ctx, &req) {
            json_response(&mut stream, 401, &err_json("invalid or missing x-forge-token"), cors_origin.as_deref());
            return Ok(());
        }
        if let Some(name) = req.path.strip_prefix("/api/tools/") {
            let args = if req.body.is_empty() {
                Json::object()
            } else {
                match json::parse(&String::from_utf8_lossy(&req.body)) {
                    Ok(j) => j,
                    Err(e) => {
                        json_response(&mut stream, 400, &err_json(format!("invalid JSON body: {e}")), cors_origin.as_deref());
                        return Ok(());
                    }
                }
            };
            let known = container.get(name).is_some();
            return match container.invoke(ctx, name, &args) {
                Ok(result) => {
                    let mut o = Json::object();
                    o.insert("ok", Json::Bool(true));
                    o.insert("tool", Json::String(name.to_string()));
                    o.insert("result", result);
                    json_response(&mut stream, 200, &o, cors_origin.as_deref());
                    Ok(())
                }
                Err(e) => {
                    let code = if known { 400 } else { 404 };
                    json_response(&mut stream, code, &err_json(e), cors_origin.as_deref());
                    Ok(())
                }
            };
        }
        json_response(&mut stream, 404, &err_json(format!("not found: {}", req.path)), cors_origin.as_deref());
        return Ok(());
    }

    write_response(&mut stream, 405, "text/plain", b"method not allowed", cors_origin.as_deref(), &[]);
    Ok(())
}

fn list_skills(cfg: &crate::config::Config) -> Json {
    let mut names = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&cfg.skills_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if fname.ends_with(".md") {
                names.push(fname.trim_end_matches(".md").to_string());
            }
        }
    }
    names.sort();
    let mut o = Json::object();
    o.insert(
        "skills",
        Json::Array(names.into_iter().map(Json::String).collect()),
    );
    o.insert(
        "directory",
        Json::String(cfg.skills_dir.display().to_string()),
    );
    o
}

fn read_skill(cfg: &crate::config::Config, name: &str) -> Result<String, String> {
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("invalid skill name".into());
    }
    let file = if name.ends_with(".md") {
        name.to_string()
    } else {
        format!("{name}.md")
    };
    sandbox::read_text(cfg, &cfg.skills_dir.join(&file).display().to_string())
}

fn list_export_files(cfg: &crate::config::Config) -> Json {
    let mut files = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&cfg.export_dir) {
        for entry in entries.flatten() {
            let meta = entry.metadata().ok();
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
            let mut f = Json::object();
            f.insert(
                "name",
                Json::String(entry.file_name().to_string_lossy().to_string()),
            );
            f.insert("dir", Json::Bool(is_dir));
            f.insert("size", Json::Number(size as f64));
            if !is_dir {
                f.insert(
                    "url",
                    Json::String(format!(
                        "/files/{}",
                        entry.file_name().to_string_lossy()
                    )),
                );
            }
            files.push(f);
        }
    }
    let mut o = Json::object();
    o.insert("directory", Json::String(cfg.export_dir.display().to_string()));
    o.insert("files", Json::Array(files));
    o
}

fn read_export_file(
    cfg: &crate::config::Config,
    rel: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    let joined = cfg.export_dir.join(rel);
    let bytes = sandbox::read_file(cfg, &joined.display().to_string())?;
    let ctype = match rel.rsplit('.').next().unwrap_or("") {
        "json" | "bbmodel" => "application/json; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "mcaddon" | "zip" => "application/zip",
        "txt" | "md" => "text/plain; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    };
    Ok((bytes, ctype))
}

/// Machine-readable instructions served at `/llms.txt`.
fn build_llms(ctx: &Ctx, container: &Container) -> String {
    let (host, port) = {
        let cfg = ctx.config.read().unwrap();
        (cfg.host.clone(), cfg.port)
    };
    let mut doc = String::new();
    doc.push_str(
        "# bedrock-forge — headless Blockbench Bedrock entity sandbox for AI agents\n\n",
    );
    doc.push_str(&format!(
        "Version: {} · Loopback UI: http://{}:{}/ · MCP: POST /mcp (also `forge mcp` stdio)\n\n",
        env!("CARGO_PKG_VERSION"),
        host,
        port
    ));
    doc.push_str(
        "You are connected to a sandboxed, pure-Rust forge that reproduces Blockbench's\n\
         Bedrock-entity pipeline headlessly: bones, cubes, box-UV packing, textures,\n\
         animations, validation, .bbmodel/.geo.json/.mcaddon export.\n\n\
         ## Canonical workflow (study → build → check → ready)\n\
         1. STUDY  — `import_bbmodel {\"path\":\"examples/forest_fox.bbmodel\"}` to load an existing model, or `model_create` to start fresh.\n\
         2. BUILD  — `bone_add`, `cube_add`, `cube_update`, `cube_mirror`, then `uv_pack`, `texture_generate`, `texture_paint`, `anim_create`, `keyframe_set`.\n\
         3. CHECK  — `validate_model` (OBB overlaps, ground contact, z-fighting, bone sanity) and `compare_models` against the original (similarity %).\n\
         4. READY  — `export_bbmodel`, `export_bedrock` (geo+animation+png), `pack_mcaddon`, `check_pack`. Download results at /files/.\n\n\
         ## Conventions (Minecraft / Bedrock)\n\
         - 1 unit = 1/16 block; ground plane Y=0; +Y up; models face NORTH (-Z).\n\
         - Groups ARE bones (cubes cannot be keyframed); give joints accurate `origin` pivots.\n\
         - Rotations are degrees, ZYX intrinsic; keyframe rotations are deltas.\n\
         - Box UV footprint of a cube (w,h,d) is 2*(w+d) x (d+h),1px gutters.\n\n\
         ## Sandbox rules\n\
         - All paths resolve inside the workspace root; `..` and outside-absolute paths are refused.\n\
         - `shell_exec` runs /bin/sh with a scrubbed env, jailed cwd, timeout and capped output.\n\
         - Results include `evidence` / `limitations` where honesty matters — read them.\n\n\
         ## Tool catalog\n\n",
    );
    for t in container.to_tools_array(ctx) {
        let name = t.get("name").and_then(Json::as_str).unwrap_or("");
        let desc = t.get("description").and_then(Json::as_str).unwrap_or("");
        doc.push_str(&format!("- `{name}` — {desc}\n"));
    }
    doc.push_str(
        "\n## MCP clients\n\
         - HTTP: {\"mcpServers\":{\"forge\":{\"url\":\"http://127.0.0.1:8000/mcp\"}}}\n\
         - Stdio: command `forge`, subcommand `mcp` (or `forge call <tool> '<json>'` for plain scripts)\n\
         - REST: GET /api/tools · POST /api/tools/<name> with a JSON body\n\n\
         ## Skills\n\
         GET /skills for the list; GET /skills/<name> for the full document.\n",
    );
    doc
}
