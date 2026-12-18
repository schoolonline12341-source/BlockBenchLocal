# Skill: sandbox rules, safety and honest limitations

## What the jail guarantees
- **Path sandbox.** Every `fs_*`, import/export, `/files/` and skill read
  resolves through one canonicalizer: `..` components are refused outright,
  and the canonical result must sit under one of `allowed_roots`
  (default: the workspace root). Absolute paths are allowed only inside roots.
- **Shell sandbox.** `shell_exec` runs `/bin/sh -c` with:
  - working directory forced inside the jail (`cwd` argument is resolved
    through the same path checker),
  - environment scrubbed to `PATH`, `HOME` (= jailed cwd), `LANG`, `TERM`,
  - no stdin,
  - hard timeout (config `shell.timeout_ms`, default 15s; the entire
    process group is SIGKILLed — backgrounded grandchildren can't keep the
    call alive — and the tool returns a `timed out` error),
  - stdout/stderr capped (default 64 KB each, output keeps draining so the
    child can never wedge),
  - deny-substrings checked before spawn — a conservative default set ships
    (`mkfs`, raw-disk targets, fork bomb, `chmod -R 777 /`, passwd/shadow
    redirections; see `DEFAULT_SHELL_DENY`) and is overridable via
    `shell.deny` in `forge.config.json`.
- **Audit trail (CAI-style tracing).** Every tool invocation — including
  refusals and disabled-tool attempts — is recorded at the single CDI choke
  point: append-only `output/.forge-audit.jsonl` plus an in-memory ring.
  Read it with `audit_tail` or the `audit` block of `status` / `GET /status`.
  Tool *arguments* are never logged (they may contain tokens or file
  content) — metadata only: timestamp, tool, ok/err, duration, error text.
- **Bind & HTTP control plane.** Default bind is `127.0.0.1:8000`.
  Non-loopback binds require `allow_non_loopback` **and** an auth token
  (startup refuses otherwise). HTTP is always authenticated: token via
  `x-forge-token` or `Authorization: Bearer` — **query-string tokens are
  rejected**. Same-origin `Origin` policy (no wildcard CORS), loopback binds
  answer only loopback `Host` headers (421 otherwise), and `max_connections`
  (default 64) sheds excess with 503. `serve` generates a boot token if none
  is configured (printed once in the banner).
- **Bridge policy.** External bridges (`bb`, `rea`, `craft`) are opt-in via
  config, run as your local user, and are quoted before hitting the shell.

## Honest limitations (read this twice)
- The jail is a **workspace discipline**, not an OS container: a shell
  command can still reference absolute system paths (`/usr/bin/...`) because
  it runs as your user. Do not expose the server unauthenticated to networks
  you do not control. There is no seccomp/namespace isolation.
- `fs_search` skips `.git`, `node_modules`, `target`, `.cache`,
  `__pycache__`, `.forge` for speed — it is a helper, not an index.
- PNG decode supports 8-bit non-interlaced images (gray/RGB/palette/RGBA);
  exotic PNGs will return a clear error instead of corrupting the texture.
- `cube_mirror` uses the YZ-plane Euler convention `[rx,-ry,-rz]`; verify
  exotic rest rotations with `render_svg`.
- `compare_models` is structural (names, bounds, clip names) — pair it with
  `validate_model` and `render_svg` for visual truth.

## Reporting style
Follow the rea convention: when a result could be wrong or incomplete, put
the reason in `limitations`, and the proof in `evidence` (hashes, counts,
command output). Never present an unchecked export as "done".
