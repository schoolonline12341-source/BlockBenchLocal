//! Sandbox — path jail + guarded process execution.
//!
//! Every filesystem tool resolves paths through `resolve()` which canonicalizes
//! and then requires the result to live under one of the configured
//! `allowed_roots`. Shell execution runs with a scrubbed environment, a jailed
//! working directory, hard timeouts and capped output.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::config::{Config, ShellCfg};

/// Reject obviously hostile spellings before touching the filesystem.
fn reject_traversal(raw: &str) -> Result<(), String> {
    if raw.contains('\0') {
        return Err("path contains NUL".into());
    }
    for comp in Path::new(raw).components() {
        if matches!(comp, Component::ParentDir) {
            return Err(format!(
                "path {raw:?} contains `..` — use paths relative to the workspace root"
            ));
        }
    }
    Ok(())
}

fn deepest_existing(path: &Path) -> (PathBuf, Vec<std::ffi::OsString>) {
    let mut existing = path.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if existing.exists() {
            return (existing, tail);
        }
        match existing.file_name() {
            Some(name) => {
                tail.push(name.to_os_string());
                if !existing.pop() {
                    return (path.to_path_buf(), Vec::new());
                }
            }
            None => return (path.to_path_buf(), Vec::new()),
        }
    }
}

/// Resolve `raw` (relative to the workspace root, or absolute) to a canonical
/// path that is guaranteed to sit inside an allowed root.
pub fn resolve(cfg: &Config, raw: &str) -> Result<PathBuf, String> {
    reject_traversal(raw)?;
    let joined = {
        let p = Path::new(raw);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            cfg.workspace_root.join(p)
        }
    };
    let (existing, tail) = deepest_existing(&joined);
    let mut canon = existing
        .canonicalize()
        .map_err(|e| format!("resolve {}: {e}", joined.display()))?;
    for part in tail.iter().rev() {
        canon.push(part);
    }
    let ok = cfg
        .allowed_roots
        .iter()
        .any(|root| canon.starts_with(root));
    if !ok {
        return Err(format!(
            "path {} escapes the sandbox (allowed roots: {})",
            canon.display(),
            cfg.allowed_roots
                .iter()
                .map(|r| r.display().to_string())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Ok(canon)
}

pub fn read_file(cfg: &Config, raw: &str) -> Result<Vec<u8>, String> {
    let path = resolve(cfg, raw)?;
    fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))
}

pub fn read_text(cfg: &Config, raw: &str) -> Result<String, String> {
    let path = resolve(cfg, raw)?;
    fs::read_to_string(&path).map_err(|e| format!("read {}: {e}", path.display()))
}

pub fn write_file(cfg: &Config, raw: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let path = resolve(cfg, raw)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    fs::write(&path, bytes).map_err(|e| format!("write {}: {e}", path.display()))?;
    Ok(path)
}

#[derive(Debug)]
pub struct ExecResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub duration_ms: u64,
    pub cwd: String,
}

fn scrubbed_env(cmd: &mut Command, cwd: &Path) {
    cmd.env_clear();
    cmd.env(
        "PATH",
        "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    );
    cmd.env("HOME", cwd);
    cmd.env("LANG", "C.UTF-8");
    cmd.env("TERM", "dumb");
}

/// Run `shell_cmd` through `/bin/sh -c` inside the jail.
/// Kill the child and its whole process group (best effort), then reap it.
fn kill_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pid = child.id();
        let _ = std::process::Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn exec(
    cfg: &Config,
    shell: &ShellCfg,
    shell_cmd: &str,
    cwd_raw: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<ExecResult, String> {
    if !shell.enabled {
        return Err(
            "shell_exec is disabled (shell.enabled=false, or auto-disabled for non-loopback binds without auth token)"
                .into(),
        );
    }
    for pattern in &shell.deny {
        if shell_cmd.contains(pattern.as_str()) {
            return Err(format!(
                "command refused: matches deny pattern {pattern:?} (shell.deny)"
            ));
        }
    }
    let cwd = match cwd_raw {
        Some(c) => resolve(cfg, c)?,
        None => cfg.workspace_root.clone(),
    };
    if !cwd.is_dir() {
        return Err(format!("cwd {} is not a directory", cwd.display()));
    }

    let timeout = timeout_ms
        .unwrap_or(shell.timeout_ms)
        .clamp(100, 600_000);
    let started = Instant::now();

    let mut cmd = Command::new("/bin/sh");
    cmd.arg("-c")
        .arg(shell_cmd)
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Own process group: on timeout we can kill the WHOLE tree. Without this,
    // a shell that forks (e.g. `sleep 60 & wait`) leaves an orphan holding
    // the output pipes and the drain threads join() forever — the server
    // would never answer. Regression: exec_timeout_kills_process_group.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    scrubbed_env(&mut cmd, &cwd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn /bin/sh: {e}"))?;

    let mut stdout_pipe = child.stdout.take().ok_or("no stdout pipe")?;
    let mut stderr_pipe = child.stderr.take().ok_or("no stderr pipe")?;
    let cap = shell.max_output_bytes;

    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        loop {
            match stdout_pipe.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if !truncated {
                        if buf.len() + n <= cap {
                            buf.extend_from_slice(&chunk[..n]);
                        } else {
                            let remain = cap.saturating_sub(buf.len());
                            buf.extend_from_slice(&chunk[..remain]);
                            truncated = true;
                            // Keep draining so the child never blocks on a full pipe.
                        }
                    }
                }
                Err(_) => break,
            }
        }
        (buf, truncated)
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        loop {
            match stderr_pipe.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if !truncated {
                        if buf.len() + n <= cap {
                            buf.extend_from_slice(&chunk[..n]);
                        } else {
                            let remain = cap.saturating_sub(buf.len());
                            buf.extend_from_slice(&chunk[..remain]);
                            truncated = true;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        (buf, truncated)
    });

    // Poll for completion with a hard deadline.
    let deadline = started + Duration::from_millis(timeout);
    let mut killed = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    killed = true;
                    kill_tree(&mut child);
                    break None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => return Err(format!("wait: {e}")),
        }
    };

    let (out_buf, out_trunc) = out_handle.join().unwrap_or_default();
    let (err_buf, err_trunc) = err_handle.join().unwrap_or_default();

    if killed {
        return Err(format!(
            "command timed out after {timeout}ms and was killed: {shell_cmd:?}"
        ));
    }
    let status = status.ok_or("command did not produce a status")?;

    Ok(ExecResult {
        exit_code: status.code(),
        stdout: String::from_utf8_lossy(&out_buf).into_owned(),
        stderr: String::from_utf8_lossy(&err_buf).into_owned(),
        truncated: out_trunc || err_trunc,
        duration_ms: started.elapsed().as_millis() as u64,
        cwd: cwd.display().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use std::env;

    fn test_config() -> Config {
        let mut cfg = crate::config::load(None).unwrap();
        // Keep tests inside the repo workspace.
        cfg.workspace_root = env::current_dir().unwrap().canonicalize().unwrap();
        cfg.allowed_roots = vec![cfg.workspace_root.clone()];
        cfg
    }

    #[test]
    fn jail_rejects_parent_traversal() {
        let cfg = test_config();
        assert!(resolve(&cfg, "../etc/passwd").is_err());
        assert!(resolve(&cfg, "a/../../b").is_err());
    }

    #[test]
    fn jail_rejects_absolute_outside_roots() {
        let cfg = test_config();
        assert!(resolve(&cfg, "/etc/passwd").is_err());
    }

    #[test]
    fn jail_allows_inside_paths() {
        let cfg = test_config();
        let p = resolve(&cfg, "README.md").unwrap();
        assert!(p.starts_with(&cfg.workspace_root));
    }

    #[test]
    fn exec_runs_and_captures() {
        let cfg = test_config();
        let shell = ShellCfg::default();
        let r = exec(&cfg, &shell, "echo hello-forge", None, Some(5_000)).unwrap();
        assert_eq!(r.exit_code, Some(0));
        assert!(r.stdout.contains("hello-forge"));
    }

    #[test]
    fn exec_enforces_timeout() {
        let cfg = test_config();
        let shell = ShellCfg::default();
        let err = exec(&cfg, &shell, "sleep 3", None, Some(300)).unwrap_err();
        assert!(err.contains("timed out"));
    }

    #[test]
    fn exec_honours_deny_patterns() {
        let cfg = test_config();
        let mut shell = ShellCfg::default();
        shell.deny = vec!["danger".into()];
        let err = exec(&cfg, &shell, "echo danger", None, None).unwrap_err();
        assert!(err.contains("deny pattern"));
    }

    #[test]
    fn exec_timeout_kills_process_group() {
        // A shell that forks a background grandchild must still be killable
        // at the deadline: the whole group dies, the drains see EOF, and the
        // call returns "timed out" instead of hanging the server.
        let cfg = test_config();
        let shell = ShellCfg {
            timeout_ms: 300,
            ..ShellCfg::default()
        };
        let t0 = std::time::Instant::now();
        let err = exec(&cfg, &shell, "sleep 30 & wait", None, None).unwrap_err();
        assert!(err.contains("timed out"), "got: {err}");
        assert!(
            t0.elapsed().as_secs() < 10,
            "must not hang on orphaned grandchildren (took {:?})",
            t0.elapsed()
        );
    }
}
