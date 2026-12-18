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
  - hard timeout (config `shell.timeout_ms`, default 15s; the process is
    killed and the tool returns an error),
  - stdout/stderr capped (default 64 KB each, output keeps draining so the
    child can never wedge),
  - optional deny-substrings (`shell.deny` in config) checked before spawn.
- **Bind policy.** Default bind is `127.0.0.1:8000`. Non-loopback binds
  require `allow_non_loopback` (or `FORGE_ALLOW_NON_LOOPBACK=1`) and, without
  an auth token, `shell_exec` is force-disabled.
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
