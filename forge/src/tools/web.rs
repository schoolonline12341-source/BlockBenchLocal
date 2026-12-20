//! `web_fetch` — connect the agent to apps and websites (CLI-Anything
//! philosophy: the CLI is the universal agent interface; here the forge gets
//! a narrow, gated HTTP client instead of a general shell).
//!
//! Design notes (honesty contract):
//! - **Gated fail-closed**: disabled unless `web.enabled` (config) or
//!   `FORGE_WEB=1` — same posture as `shell`.
//! - **Rust where it's fast**: URL policy, header sanitisation, response
//!   assembly and caps are pure Rust (unit-tested); system `curl` only does
//!   the socket/TLS work (it is faster and safer than a from-scratch TLS
//!   stack in a zero-dependency crate).
//! - **Documented gaps**: DNS-level SSRF (hostname resolving to a private
//!   address) is NOT checked — only literal IPs are; `not_checked` says so.

use std::io::Write;
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use bbtool::json::Json;

use crate::cdi::{Container, Ctx};
use crate::config::WebCfg;
use crate::tools::*;

fn headers_schema() -> Json {
    let mut additional = Json::object();
    additional.insert("type", Json::String("string".into()));
    let mut o = Json::object();
    o.insert("type", Json::String("object".into()));
    o.insert("additionalProperties", additional);
    o.insert(
        "description",
        Json::String("Extra request headers (name → value)".into()),
    );
    o
}

pub fn register(c: &mut Container) {
    c.register(tool(
        "web_fetch",
        "Fetch a URL over HTTP(S) with the gated web client (CLI-Anything-style app/site connection): status, headers, redirects and body as JSON. Requires web.enabled/FORGE_WEB=1; http/https only, link-local metadata always denied, size/time caps enforced.",
        schema(
            &[
                ("url", p_str("Absolute http:// or https:// URL to fetch")),
                (
                    "method",
                    p_enum(&["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"], "HTTP method (default GET)"),
                ),
                ("headers", headers_schema()),
                ("body", p_str("Raw request body for POST/PUT/PATCH (sent on stdin to curl)")),
                (
                    "extract",
                    p_enum(
                        &["raw", "text"],
                        "raw = body as-is (default); text = readable text extraction from HTML (scripts/styles/tags stripped, entities decoded)",
                    ),
                ),
                ("max_bytes", p_int("Cap on response body bytes (clamped to web.max_bytes)")),
                ("timeout_ms", p_int("Per-request timeout in ms (clamped to web.timeout_ms)")),
            ],
            &["url"],
        ),
        web_fetch,
    ));
}

// ---------------------------------------------------------------------------
// URL policy (pure, unit-tested)
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub struct CheckedUrl {
    pub scheme: String,
    pub host: String,
    pub port: Option<u16>,
    /// Path + query + fragment as given (always starts with "/" after normalize).
    pub path: String,
}

impl CheckedUrl {
    pub fn to_url(&self) -> String {
        let port = self.port.map(|p| format!(":{p}")).unwrap_or_default();
        format!("{}://{}{}{}", self.scheme, self.host, port, self.path)
    }
}

fn host_matches(pattern: &str, host: &str) -> bool {
    let p = pattern.trim().to_ascii_lowercase();
    let h = host.trim().to_ascii_lowercase();
    if p.is_empty() {
        return false;
    }
    if let Some(suffix) = p.strip_prefix('.') {
        h == suffix || h.ends_with(&p)
    } else {
        h == p
    }
}

fn parse_ipv4(host: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u8; 4];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || part.len() > 3 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        out[i] = part.parse::<u8>().ok()?;
    }
    Some(out)
}

fn is_blocked_metadata(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    // Cloud metadata + link-local: always denied, even with allow_private.
    if let Some(ip) = parse_ipv4(&h) {
        if ip[0] == 169 && ip[1] == 254 {
            return true;
        }
        return false;
    }
    let bare = h.trim_start_matches('[').trim_end_matches(']');
    bare.starts_with("fe80") || bare.starts_with("fe9") || bare.starts_with("fea") || bare.starts_with("feb")
}

fn is_private(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    if let Some(ip) = parse_ipv4(&h) {
        return match ip[0] {
            10 => true,
            127 => true,
            0 => true,
            172 => (16..=31).contains(&ip[1]),
            192 => ip[1] == 168,
            100 => (64..=127).contains(&ip[1]), // CGNAT 100.64/10
            _ => false,
        };
    }
    let bare = h.trim_start_matches('[').trim_end_matches(']');
    bare == "::1"
        || bare.starts_with("fc")
        || bare.starts_with("fd")
        || bare.starts_with("::ffff:127.")
        || bare.starts_with("::ffff:10.")
        || bare.starts_with("::ffff:192.168.")
}

/// Parse + policy-check a URL. Errors are stable, agent-actionable strings.
pub fn check_url(url: &str, web: &WebCfg) -> Result<CheckedUrl, String> {
    let url = url.trim();
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| "url must be absolute: scheme://host[:port][/path] (http or https)".to_string())?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(format!(
            "url scheme {scheme:?} refused — only http and https are fetchable"
        ));
    }
    let authority_end = rest
        .find(['/', '?', '#'])
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let path_raw = &rest[authority_end..];
    let path = if path_raw.is_empty() { "/".to_string() } else { path_raw.to_string() };

    if authority.is_empty() {
        return Err("url has no host".into());
    }
    if authority.contains('@') {
        return Err(
            "url userinfo (user:pass@host) refused — send credentials as explicit headers instead"
                .into(),
        );
    }

    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (h, tail) = v6
            .split_once(']')
            .ok_or_else(|| "url has an unclosed IPv6 literal".to_string())?;
        let port = match tail.strip_prefix(':') {
            Some(p) => Some(
                p.parse::<u16>()
                    .map_err(|_| format!("invalid port {p:?}"))?,
            ),
            None => None,
        };
        (h.to_string(), port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) => {
                let port = p
                    .parse::<u16>()
                    .map_err(|_| format!("invalid port {p:?}"))?;
                (h.to_string(), Some(port))
            }
            _ => (authority.to_string(), None),
        }
    };

    if host.is_empty() {
        return Err("url has an empty host".into());
    }

    let host_l = host.to_ascii_lowercase();
    if is_blocked_metadata(&host_l) {
        return Err(format!(
            "host {host:?} refused — link-local/metadata addresses (169.254.0.0/16, fe80::/10) are never fetchable"
        ));
    }
    if !web.allow.is_empty() && !web.allow.iter().any(|p| host_matches(p, &host_l)) {
        return Err(format!(
            "host {host:?} not in web.allow — allowlist currently [{}]",
            web.allow.join(", ")
        ));
    }
    if web.deny.iter().any(|p| host_matches(p, &host_l)) {
        return Err(format!("host {host:?} is on web.deny"));
    }
    if is_private(&host_l) && !web.allow_private {
        return Err(format!(
            "host {host:?} is a private/loopback address and web.allow_private=false"
        ));
    }

    Ok(CheckedUrl {
        scheme,
        host,
        port,
        path,
    })
}

// ---------------------------------------------------------------------------
// fetch via system curl (TLS/sockets only — policy stays in Rust)
// ---------------------------------------------------------------------------

fn tmp_name(tag: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("forge-web-{}-{tag}-{}", std::process::id(), nanos))
}

fn parse_headers_dump(raw: &str) -> (u16, Json) {
    // Redirects append blocks; the last HTTP block is the final response.
    let mut status = 0u16;
    let mut headers = Json::object();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with("HTTP/") {
            status = line
                .split_whitespace()
                .nth(1)
                .and_then(|c| c.parse::<u16>().ok())
                .unwrap_or(0);
            headers = Json::object(); // reset: new block
        } else if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key.is_empty() {
                continue;
            }
            match headers.get(&key) {
                Some(Json::String(prev)) => {
                    headers.insert(key, Json::String(format!("{prev}, {val}")));
                }
                _ => {
                    headers.insert(key, Json::String(val.to_string()));
                }
            }
        }
    }
    (status, headers)
}

pub fn web_fetch(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    // Clone the web policy once so no lock is held across the subprocess.
    let cfg = ctx.config.read().unwrap().web.clone();
    if !cfg.enabled {
        return Err(
            "web_fetch disabled: set web.enabled in forge.config.json or FORGE_WEB=1 \
             (fail-closed by default, like shell)"
                .into(),
        );
    }
    let url = req_str(args, "url")?;
    let checked = check_url(url, &cfg)?;
    let effective = checked.to_url();

    let method = opt_str(args, "method").unwrap_or_else(|| "GET".into());
    let method = method.to_ascii_uppercase();
    if !matches!(
        method.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    ) {
        return Err(format!("method {method:?} not allowed"));
    }

    let mut headers: Vec<(String, String)> = Vec::new();
    if let Some(h) = args.get("headers") {
        match h {
            Json::Object(map) => {
                if map.len() > 16 {
                    return Err("too many headers (max 16)".into());
                }
                for (k, v) in map {
                    let v = v
                        .as_str()
                        .ok_or_else(|| format!("header {k:?} must be a string"))?;
                    sanitize_header(k, v)?;
                    headers.push((k.clone(), v.to_string()));
                }
            }
            Json::String(s) => {
                let doc = bbtool::json::parse(s).map_err(|e| format!("headers JSON: {e}"))?;
                let mut m = std::collections::BTreeMap::new();
                m.insert("url".to_string(), Json::String(effective));
                m.insert("method".to_string(), Json::String(method));
                m.insert("headers".to_string(), doc);
                for key in ["body", "max_bytes", "timeout_ms"] {
                    if let Some(b) = args.get(key) {
                        m.insert(key.to_string(), b.clone());
                    }
                }
                return web_fetch(ctx, &Json::Object(m));
            }
            _ => return Err("headers must be an object of string values".into()),
        }
    }

    let body = opt_str(args, "body");
    let max_bytes = args
        .get("max_bytes")
        .and_then(Json::as_f64)
        .map(|v| v as usize)
        .unwrap_or(cfg.max_bytes)
        .clamp(1024, cfg.max_bytes);
    let timeout_ms = args
        .get("timeout_ms")
        .and_then(Json::as_f64)
        .map(|v| v as u64)
        .unwrap_or(cfg.timeout_ms)
        .clamp(100, cfg.timeout_ms);
    let secs = (timeout_ms.div_ceil(1000)).clamp(1, 60);

    let hdr_path = tmp_name("hdr");
    let body_path = tmp_name("body");
    let started = Instant::now();

    let mut cmd = Command::new("curl");
    cmd.arg("-sS")
        .arg("-L")
        .arg("--proto")
        .arg("=http,https")
        .arg("--proto-redir")
        .arg("=http,https")
        .arg("--max-time")
        .arg(secs.to_string())
        .arg("--connect-timeout")
        .arg(secs.min(10).to_string())
        .arg("--max-redirs")
        .arg(cfg.max_redirects.to_string())
        .arg("--max-filesize")
        .arg(max_bytes.to_string())
        .arg("-D")
        .arg(&hdr_path)
        .arg("-o")
        .arg(&body_path)
        .arg("-w")
        .arg("%{http_code}\t%{url_effective}\t%{num_redirects}\t%{content_type}\t%{size_download}\t%{time_total}")
        .arg("-X")
        .arg(&method);
    for (k, v) in &headers {
        cmd.arg("-H").arg(format!("{k}: {v}"));
    }
    if body.is_some() {
        cmd.arg("--data-binary").arg("@-");
    }
    // `--` so URLs starting with "-" can never be parsed as flags.
    cmd.arg("--").arg(&effective);
    let mut child = cmd
        .stdin(if body.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("spawn curl: {e} (is curl installed?)"))?;

    if let (Some(text), Some(stdin)) = (body.as_ref(), child.stdin.as_mut()) {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("write body: {e}"))?;
    }
    let res = child
        .wait_with_output()
        .map_err(|e| format!("wait curl: {e}"))?;
    let elapsed_ms = started.elapsed().as_millis() as u64;

    let stdout = String::from_utf8_lossy(&res.stdout);
    let stderr = String::from_utf8_lossy(&res.stderr);
    let cleanup = |a: &std::path::Path, b: &std::path::Path| {
        let _ = std::fs::remove_file(a);
        let _ = std::fs::remove_file(b);
    };

    if !res.status.success() {
        cleanup(&hdr_path, &body_path);
        let code = res.status.code().map(|c| c.to_string()).unwrap_or("?".into());
        let why = match code.as_str() {
            "28" => format!("timeout after {timeout_ms}ms"),
            "6" | "7" => "could not resolve/connect to host".into(),
            "63" => format!("response exceeds max_bytes ({max_bytes})"),
            "47" => format!("too many redirects (> {})", cfg.max_redirects),
            _ => format!("curl exit {code}: {}", stderr.trim().chars().take(300).collect::<String>()),
        };
        return Err(format!("web_fetch failed for {effective}: {why}"));
    }

    // Re-check the FINAL URL (redirect target) against the same policy.
    let fields: Vec<&str> = stdout.split('\t').collect();
    let http_code = fields.first().copied().unwrap_or("000").to_string();
    let final_url = fields.get(1).copied().unwrap_or(&effective).to_string();
    if final_url != effective {
        check_url(&final_url, &cfg)
            .map_err(|e| format!("redirect target refused: {e}"))?;
    }
    let redirects: u32 = fields
        .get(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let content_type = fields.get(3).copied().unwrap_or("").to_string();
    let size_download: u64 = fields
        .get(4)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    let hdr_raw = std::fs::read_to_string(&hdr_path).unwrap_or_default();
    let (status, headers_json) = parse_headers_dump(&hdr_raw);

    let raw_body = std::fs::read(&body_path).unwrap_or_default();
    cleanup(&hdr_path, &body_path);
    let truncated = raw_body.len() > max_bytes;
    let kept: Vec<u8> = raw_body.iter().copied().take(max_bytes).collect();
    let (mut body_text, utf8_lossy) = match std::str::from_utf8(&kept) {
        Ok(t) => (t.to_string(), false),
        Err(_) => (String::from_utf8_lossy(&kept).into_owned(), true),
    };
    let extract = opt_str(args, "extract").unwrap_or_else(|| "raw".into());
    let extract = match extract.as_str() {
        "raw" => "raw",
        "text" => "text",
        other => return Err(format!("extract {other:?} not allowed (raw|text)")),
    };
    if extract == "text" {
        body_text = html_to_text(&body_text);
    }

    let mut out = Json::object();
    out.insert("ok", Json::Bool(true));
    out.insert("url", Json::String(final_url));
    out.insert("status", Json::Number(f64::from(status)));
    out.insert("http_code", Json::String(http_code));
    out.insert("method", Json::String(method));
    out.insert("content_type", Json::String(content_type));
    out.insert("redirects", Json::Number(f64::from(redirects)));
    out.insert("bytes_sent", Json::Number(size_download as f64));
    out.insert("body_bytes_read", Json::Number(kept.len() as f64));
    out.insert("truncated", Json::Bool(truncated));
    out.insert("utf8_lossy", Json::Bool(utf8_lossy));
    out.insert("body", Json::String(body_text));
    out.insert("extract", Json::String(extract.to_string()));
    out.insert("headers", headers_json);
    out.insert("elapsed_ms", Json::Number(elapsed_ms as f64));
    out.insert(
        "limitations",
        Json::Array(vec![
            Json::String(
                "DNS-level SSRF not_checked: literal private/metadata IPs are policy-checked, \
                 but a hostname resolving to one is not — use web.allow to pin hosts"
                    .into(),
            ),
            Json::String(format!(
                "body capped at {max_bytes} bytes (truncated={truncated}); binary bodies are lossy-decoded — use curl externally for full binaries"
            )),
            Json::String(
                "extract=text is tag-stripping only: no JS execution, so SPA-rendered content is not_checked (browser-use territory)"
                    .into(),
            ),
        ]),
    );
    Ok(out)
}

/// Browser-use-inspired readable-content extraction: strip scripts/styles/
/// comments/tags, decode common entities, collapse whitespace. Pure Rust,
/// deterministic — no JS execution (honest: SPA-rendered content not_checked).
pub fn html_to_text(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let b = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut i = 0usize;
    let mut skip: Option<&str> = None; // inside <script>… / <style>…
    let mut last_space = true;

    let plausible = |t: &str| -> bool {
        let t = t.strip_prefix('/').unwrap_or(t);
        t.chars()
            .next()
            .map(|c| c.is_ascii_alphabetic() || c == '!')
            .unwrap_or(false)
    };
    let push = |c: char, out: &mut String, last: &mut bool| {
        if c.is_whitespace() {
            if !*last {
                out.push(' ');
                *last = true;
            }
        } else {
            out.push(c);
            *last = false;
        }
    };

    while i < b.len() {
        if b[i] == b'<' {
            let Some(close_rel) = lower[i..].find('>') else {
                // unclosed '<' at EOF: emit rest as text
                for c in html[i..].chars() {
                    push(c, &mut out, &mut last_space);
                }
                break;
            };
            let tag = &lower[i + 1..i + close_rel];
            if !plausible(tag) {
                // literal '<' in prose, not a tag
                push('<', &mut out, &mut last_space);
                i += 1;
                continue;
            }
            let name = tag.trim_start_matches('/').split([' ', '\t', '\n', '\r', '>']).next().unwrap_or("");
            if let Some(s) = skip {
                if tag.starts_with('/') && name == s {
                    skip = None;
                }
                i += close_rel + 1;
                continue;
            }
            if !tag.starts_with('/') && matches!(name, "script" | "style" | "noscript" | "template") {
                skip = Some(name);
                i += close_rel + 1;
                continue;
            }
            if matches!(
                name,
                "p" | "div" | "br" | "li" | "tr" | "ul" | "ol" | "section" | "article"
                    | "header" | "footer" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
                    | "pre" | "blockquote" | "table" | "thead" | "tbody" | "main" | "nav"
                    | "hr" | "figcaption"
            ) && !last_space
            {
                out.push('\n');
                last_space = true;
            }
            i += close_rel + 1;
            continue;
        }
        let end = lower[i..].find('<').map(|p| i + p).unwrap_or(b.len());
        if skip.is_none() {
            for c in html[i..end].chars() {
                push(c, &mut out, &mut last_space);
            }
        }
        i = end;
    }

    // Single-pass entity decode; &amp; LAST so `&amp;lt;` stays `&lt;`.
    for (from, to) in [
        ("&nbsp;", " "),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&apos;", "'"),
        ("&#x27;", "'"),
        ("&amp;", "&"),
    ] {
        if out.contains(from) {
            out = out.replace(from, to);
        }
    }
    out.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn sanitize_header(k: &str, v: &str) -> Result<(), String> {
    if k.is_empty() || k.len() > 128 {
        return Err("invalid header name".into());
    }
    if !k
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
    {
        return Err(format!("header name {k:?} has invalid characters"));
    }
    if v.len() > 2048 || v.contains('\r') || v.contains('\n') {
        return Err(format!("header {k:?} value has invalid characters or is too long"));
    }
    let kl = k.to_ascii_lowercase();
    if kl == "host" || kl == "content-length" || kl == "transfer-encoding" {
        return Err(format!("header {k:?} is managed by curl — set the URL instead"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_web() -> WebCfg {
        WebCfg {
            enabled: true,
            ..WebCfg::default()
        }
    }

    #[test]
    fn accepts_plain_https() {
        let c = check_url("https://example.com/a?b=1", &open_web()).unwrap();
        assert_eq!(c.scheme, "https");
        assert_eq!(c.host, "example.com");
        assert_eq!(c.path, "/a?b=1");
    }

    #[test]
    fn refuses_non_http_schemes() {
        assert!(check_url("file:///etc/passwd", &open_web()).is_err());
        assert!(check_url("ftp://x/", &open_web()).is_err());
        assert!(check_url("no-scheme", &open_web()).is_err());
    }

    #[test]
    fn refuses_userinfo_and_metadata() {
        assert!(check_url("http://user:pass@host/", &open_web()).is_err());
        let err = check_url("http://169.254.169.254/latest/meta-data", &open_web()).unwrap_err();
        assert!(err.contains("link-local"), "{err}");
        assert!(check_url("http://[fe80::1]/", &open_web()).is_err());
    }

    #[test]
    fn private_targets_respect_allow_private() {
        let mut web = open_web();
        assert!(check_url("http://127.0.0.1:8000/status", &web).is_ok());
        assert!(check_url("http://192.168.1.10/app", &web).is_ok());
        assert!(check_url("http://10.0.0.5/", &web).is_ok());
        web.allow_private = false;
        assert!(check_url("http://127.0.0.1:8000/status", &web).is_err());
        assert!(check_url("http://10.0.0.5/", &web).is_err());
        // public stays fine
        assert!(check_url("https://example.com/", &web).is_ok());
    }

    #[test]
    fn allow_and_deny_lists() {
        let mut web = open_web();
        web.allow = vec!["api.example.com".into(), ".corp.example".into()];
        assert!(check_url("https://api.example.com/x", &web).is_ok());
        assert!(check_url("https://sub.corp.example/x", &web).is_ok());
        assert!(check_url("https://evil.com/", &web).is_err());
        web.allow.clear();
        web.deny = vec!["internal.corp".into()];
        assert!(check_url("http://internal.corp/", &web).is_err());
        assert!(check_url("http://other.corp/", &web).is_ok());
    }

    #[test]
    fn html_extract_strips_noise_keeps_content() {
        let html = r#"<!doctype html><html><head><title>Bedrock docs</title>
            <style>body{color:red}</style>
            <script>alert("x")</script></head>
            <body><h1>Entity Format</h1><p>Cubes use <b>box UV</b>.</p>
            <p>Second &amp; last &lt;para&gt;</p>
            <ul><li>one</li><li>two</li></ul></body></html>"#;
        let text = html_to_text(html);
        assert!(text.contains("Bedrock docs"), "{text}");
        assert!(text.contains("Entity Format"), "{text}");
        assert!(text.contains("box UV"), "{text}");
        assert!(text.contains("Second & last <para>"), "entity decode: {text}");
        assert!(text.contains("one"), "{text}");
        assert!(!text.contains("alert"), "script must be stripped: {text}");
        assert!(!text.contains("color:red"), "style must be stripped: {text}");
        for tag in ["<body", "<h1", "<ul", "<li", "<b>", "</b>", "<!doctype"] {
            assert!(!text.contains(tag), "tag {tag:?} must be gone: {text}");
        }
    }

    #[test]
    fn html_extract_handles_angle_brackets_in_prose() {
        let text = html_to_text("<p>use x &lt; y and a &lt; b in code</p>");
        assert!(text.contains("x < y"), "{text}");
        assert!(text.contains("a < b"), "{text}");
    }

    #[test]
    fn header_names_are_sanitised() {
        assert!(sanitize_header("X-Api-Key", "abc123").is_ok());
        assert!(sanitize_header("Bad\nName", "v").is_err());
        assert!(sanitize_header("X", "a\r\nInjected: 1").is_err());
        assert!(sanitize_header("Host", "evil").is_err());
    }

    #[test]
    fn header_dump_takes_last_response_block() {
        let dump = "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 302 Found\r\nlocation: /next\r\n\r\nHTTP/1.1 200 OK\r\ncontent-type: text/html\r\nx-a: 1\r\n\r\n";
        let (status, headers) = parse_headers_dump(dump);
        assert_eq!(status, 200);
        assert_eq!(headers.get("content-type").and_then(Json::as_str), Some("text/html"));
        assert_eq!(headers.get("x-a").and_then(Json::as_str), Some("1"));
        assert!(headers.get("location").is_none(), "old block must be reset");
    }
}
