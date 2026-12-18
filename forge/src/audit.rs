//! CAI-style tracing: every tool invocation is recorded at the single CDI
//! choke point — an append-only JSONL ledger on disk plus an in-memory ring
//! for `audit_tail` / `status`.
//!
//! Guardrail: tool *arguments* are intentionally never logged (they may carry
//! tokens, file contents or long payloads). Only metadata is recorded:
//! timestamp, tool name, ok/err, duration, and a truncated error string.

use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use bbtool::json::{self, Json};

/// Entries kept in memory for `audit_tail` (the file keeps everything).
const RING: usize = 256;

struct State {
    total: u64,
    errors: u64,
    recent: VecDeque<String>,
}

fn state() -> &'static Mutex<State> {
    static STATE: Mutex<State> = Mutex::new(State {
        total: 0,
        errors: 0,
        recent: VecDeque::new(),
    });
    &STATE
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Record one invocation. Best-effort on disk (audit must never break a tool),
/// always in memory.
pub fn record(audit_path: &Path, tool: &str, ok: bool, ms: f64, err: Option<&str>) {
    let mut entry = Json::object();
    entry.insert("ts", Json::Number(now_secs() as f64));
    entry.insert("tool", Json::String(tool.to_string()));
    entry.insert("ok", Json::Bool(ok));
    entry.insert("ms", Json::Number((ms * 100.0).round() / 100.0));
    if let Some(e) = err {
        let short: String = e.chars().take(240).collect();
        entry.insert("error", Json::String(short));
    }
    let line = entry.stringify();

    {
        let mut st = state().lock().unwrap_or_else(|p| p.into_inner());
        st.total += 1;
        if !ok {
            st.errors += 1;
        }
        if st.recent.len() >= RING {
            st.recent.pop_front();
        }
        st.recent.push_back(line.clone());
    }

    if let Some(parent) = audit_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(audit_path) {
        let _ = writeln!(f, "{line}");
    }
}

/// Totals + log location for `status` / `GET /status`.
pub fn summary(audit_path: &Path) -> Json {
    let st = state().lock().unwrap_or_else(|p| p.into_inner());
    let mut o = Json::object();
    o.insert("total", Json::Number(st.total as f64));
    o.insert("errors", Json::Number(st.errors as f64));
    o.insert("log", Json::String(audit_path.display().to_string()));
    o
}

/// Newest-last ring slice, parsed back to JSON. `limit` is clamped to the ring.
pub fn tail(limit: usize) -> Vec<Json> {
    let st = state().lock().unwrap_or_else(|p| p.into_inner());
    let take = limit.min(RING);
    let start = st.recent.len().saturating_sub(take);
    st.recent
        .iter()
        .skip(start)
        .filter_map(|line| json::parse(line).ok())
        .collect()
}

/// Absolute audit path helper (mirrors `Config::audit_path`).
pub fn path_next_to(session_path: &Path) -> PathBuf {
    session_path.with_file_name(".forge-audit.jsonl")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("forge-audit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn record_appends_jsonl_and_updates_counters() {
        let p = tmp("a.jsonl");
        let _ = std::fs::remove_file(&p);
        record(&p, "model_create", true, 1.5, None);
        record(&p, "shell_exec", false, 2.0, Some("deny pattern \"mkfs\""));
        let text = std::fs::read_to_string(&p).unwrap();
        assert_eq!(text.lines().count(), 2);
        let first = json::parse(text.lines().next().unwrap()).unwrap();
        assert_eq!(first.get("tool").and_then(Json::as_str), Some("model_create"));
        let st = state().lock().unwrap();
        assert!(st.total >= 2);
        assert!(st.errors >= 1);
        drop(st);
        let entries = tail(10);
        assert!(entries.len() >= 2);
        assert!(entries.iter().any(|e| e.get("ok").and_then(Json::as_bool) == Some(false)));
    }

    #[test]
    fn args_are_never_in_the_entry() {
        let p = tmp("b.jsonl");
        let _ = std::fs::remove_file(&p);
        record(&p, "fs_read", true, 0.1, None);
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(!text.contains("args"));
        assert!(text.contains("\"tool\""));
    }

    #[test]
    fn path_next_to_session() {
        let p = path_next_to(Path::new("/w/output/.forge-session.json"));
        assert!(p.ends_with(".forge-audit.jsonl"));
    }
}
