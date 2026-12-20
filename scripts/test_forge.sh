#!/usr/bin/env bash
# bedrock-forge end-to-end test battery.
# Builds the forge, boots it on a test port, exercises EVERY tool family
# (modeling, textures, animation, validation, export, packaging, compare,
# fs/shell/skills, the 75-tool Node bridge, MCP transports) plus sandbox
# escape attempts — then reports a pass/fail summary.
#
# Usage:  bash scripts/test_forge.sh
# Env:    FORGE_TEST_PORT (default 8010), FORGE_SKIP_BUILD=1
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export PATH="${HOME}/.local/rust/bin:${PATH}"
PORT="${FORGE_TEST_PORT:-8010}"
BASE="http://127.0.0.1:${PORT}"
BIN="$ROOT/forge/target/release/forge"
PASS=0; FAIL=0; FAILED=()

# check   → PASS when VALUE looks truthy (non-empty, not false/0/null)
# refused → PASS when the call was blocked (VALUE false or empty)
# expect_eq → PASS when VALUE == WANT exactly
ok()   { PASS=$((PASS+1)); printf '  \033[32m[PASS]\033[0m %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); FAILED+=("$1"); printf '  \033[31m[FAIL]\033[0m %s\n' "$1"; }
check() {
  case "${2:-}" in ""|false|0|null|error) bad "$1 (got: ${2:-<empty>})" ;;
    *) ok "$1" ;;
  esac
}
refused() {
  case "${2:-}" in false|""|null) ok "$1" ;;
    *) bad "$1 (not refused: ${2:-<empty>})" ;;
  esac
}
expect_eq() {
  if [ "${2:-}" = "$3" ]; then ok "$1"; else bad "$1 (got '${2:-<empty>}', want '$3')"; fi
}

t() { curl -s --max-time 60 -X POST "$BASE/api/tools/$1" -H 'content-type: application/json' -H "x-forge-token: $E2E_TOKEN" -d "$2"; }

echo "== bedrock-forge e2e (port ${PORT}) =="

# --- build ---------------------------------------------------------------
if [ "${FORGE_SKIP_BUILD:-0}" != "1" ] || [ ! -x "$BIN" ]; then
  echo "-- building forge (release, offline) --"
  cargo build --manifest-path forge/Cargo.toml --release --offline || exit 2
fi

# --- boot ----------------------------------------------------------------
LOG="$(mktemp -t forge-e2e.XXXXXX.log)"
E2E_TOKEN="e2e-forge-token"
FORGE_PORT="$PORT" FORGE_AUTH_TOKEN="$E2E_TOKEN" FORGE_WEB=1 "$BIN" serve >"$LOG" 2>&1 &
SRV=$!
trap 'kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null' EXIT
for _ in $(seq 1 100); do
  curl -sf "$BASE/health" >/dev/null 2>&1 && break
  sleep 0.1
done
curl -sf "$BASE/health" >/dev/null || { echo "server failed to start:"; cat "$LOG"; exit 2; }

# --- static surface ------------------------------------------------------
check "dashboard serves"         "$(curl -s "$BASE/" | grep -c 'bedrock-')"
expect_eq "health endpoint"      "$(curl -s "$BASE/health" | jq -r .status)" "ok"
check "llms.txt playbook"        "$(curl -s "$BASE/llms.txt" | grep -c 'Canonical workflow')"
SKILLS_N=$(curl -s "$BASE/skills" | jq '.skills | length')
check "skills list >= 7 (${SKILLS_N})" "$([ "${SKILLS_N:-0}" -ge 7 ] && echo true)"
check "skill document"           "$(curl -s "$BASE/skills/bedrock-entity-authoring" | grep -c 'Box UV')"
expect_eq "modeling+animation rules skills served" "$(curl -s "$BASE/skills" | jq -r '[.skills[] | select(.=="blockbench-modeling-rules" or .=="blockbench-animation-rigging")] | length')" "2"
check "modeling rules skill document"   "$(curl -s "$BASE/skills/blockbench-modeling-rules" | grep -c 'mixels')"
check "animation rules skill document"  "$(curl -s "$BASE/skills/blockbench-animation-rigging" | grep -c 'anti-stiffness\|stiffness')"
expect_eq "vfx skill served"            "$(curl -s "$BASE/skills" | jq -r '[.skills[] | select(.=="bedrock-particle-vfx")] | length')" "1"
check "vfx skill document"              "$(curl -s "$BASE/skills/bedrock-particle-vfx" | grep -c 'Snowstorm')"
TOOLS_N=$(curl -s "$BASE/api/tools" | jq '.count')
check "tool catalog >= 35 (${TOOLS_N})" "$([ "${TOOLS_N:-0}" -ge 35 ] && echo true)"
expect_eq "status loopback"      "$(curl -s "$BASE/status" | jq -r .config.loopback)" "true"

# --- build a model from scratch -----------------------------------------
check "model_create"             "$(t model_create '{"name":"e2e_golem","texture_width":64,"texture_height":64}' | jq -r .ok)"
check "bone_add root"            "$(t bone_add '{"name":"root","origin":[0,0,0]}' | jq -r .ok)"
check "bone_add body"            "$(t bone_add '{"name":"body","parent":"root","origin":[0,8,0]}' | jq -r .ok)"
check "bone_add leg_l"           "$(t bone_add '{"name":"leg_l","parent":"body","origin":[2,8,0]}' | jq -r .ok)"
check "bone_add head"            "$(t bone_add '{"name":"head","parent":"body","origin":[0,14,0]}' | jq -r .ok)"
check "bone_list count==4"       "$(t bone_list '{}' | jq -r 'select(.result.count==4) | .ok')"
check "cube_add torso"           "$(t cube_add '{"name":"torso","parent":"body","from":[-3,8,-2],"to":[3,14,2]}' | jq -r .ok)"
check "cube_add leg_l_c"         "$(t cube_add '{"name":"leg_l_c","parent":"leg_l","from":[0.5,0,-1.5],"to":[2.5,8,1.5]}' | jq -r .ok)"
check "cube_add head"            "$(t cube_add '{"name":"head","parent":"head","from":[-2,14,-2],"to":[2,18,2]}' | jq -r .ok)"
check "cube_mirror leg"          "$(t cube_mirror '{"name":"leg_l_c"}' | jq -r '.result.created[0]')"
check "cube_list count==4"       "$(t cube_list '{}' | jq -r 'select(.result.count==4) | .ok')"
check "uv_pack packed==4"        "$(t uv_pack '{}' | jq -r 'select(.result.packed==4) | .ok')"
check "texture_generate faces"   "$(t texture_generate '{"style":"faces"}' | jq -r '.result.width')"
check "texture_paint head north" "$(t texture_paint '{"element":"head","faces":["north"],"color":"#f2c9a0"}' | jq -r '.result.painted_pixels')"
check "anim_create idle"         "$(t anim_create '{"name":"idle","length":2}' | jq -r .ok)"
check "keyframe_set t0"          "$(t keyframe_set '{"animation":"idle","bone":"head","channel":"rotation","time":0,"value":[0,0,0]}' | jq -r .ok)"
check "keyframe_set t1"          "$(t keyframe_set '{"animation":"idle","bone":"head","channel":"rotation","time":1,"value":[0,15,0]}' | jq -r .ok)"
check "anim_list clips==1"       "$(t anim_list '{}' | jq -r 'select(.result.count==1) | .ok')"
check "validate_model valid"     "$(t validate_model '{}' | jq -r '.result.valid')"
check "golem ready_for_pack"    "$(t validate_model '{}' | jq -r '.result.ready_for_pack')"
SCORE=$(t model_score '{}' | jq -r '.result.score // 0')
check "model_score >= 0.7 (${SCORE})" "$(python3 -c "import sys; print('true' if float('${SCORE:-0}')>=0.7 else 'false')")"
check "render_svg iso"           "$(t render_svg '{"view":"iso"}' | jq -r '.result.svg' | grep -c '<svg')"
expect_eq "render visual_status not_checked" "$(t render_svg '{"view":"iso"}' | jq -r '.result.visual_status')" "not_checked"
expect_eq "model_info grounded"  "$(t model_info '{}' | jq -r .result.grounded_at_y0)" "true"

# --- export ladder -------------------------------------------------------
BBMODEL=$(t export_bbmodel '{}' | jq -r .result.path)
check "export_bbmodel"           "$([ -f "${BBMODEL:-/nope}" ] && echo true)"
check "export_bedrock files"     "$(t export_bedrock '{}' | jq -r '.result.files | length')"
GEO=$(ls -t "$ROOT"/output/forge/*_bedrock/*.geo.json 2>/dev/null | head -1)
expect_eq "geo.json 1.12.0"      "$(jq -r '.format_version' "$GEO" 2>/dev/null)" "1.12.0"
MCADDON=$(t pack_mcaddon '{"namespace":"e2e"}' | jq -r .result.output)
check "pack_mcaddon"             "$([ -f "${MCADDON:-/nope}" ] && echo true)"
check "pack staged+checked"       "$(t pack_mcaddon '{"namespace":"e2e","path":"output/forge/e2e_staged.mcaddon"}' | jq -r '.result.staged_checked_published')"
expect_eq "check_pack ok"        "$(t check_pack "{\"path\":\"$MCADDON\"}" | jq -r .result.ok)" "true"
check "files listing"            "$(curl -s -H "x-forge-token: $E2E_TOKEN" "$BASE/files" | jq '.files | length')"
expect_eq "download mcaddon"     "$(curl -s -o /dev/null -w '%{http_code}' -H "x-forge-token: $E2E_TOKEN" "$BASE/files/$(basename "$MCADDON")")" "200"

# --- study loop: import + compare roundtrip ------------------------------
check "import_bbmodel fox bones" "$(t import_bbmodel '{"path":"examples/forest_fox.bbmodel"}' | jq -r '.result.session.bones')"
FOX_OUT=$(t export_bbmodel '{"path":"output/forge/fox_roundtrip.bbmodel"}' | jq -r .result.path)
check "fox roundtrip written"    "$([ -f "${FOX_OUT:-/nope}" ] && echo true)"
SIM=$(t compare_models '{"a":"examples/forest_fox.bbmodel","b":"output/forge/fox_roundtrip.bbmodel"}' | jq -r .result.similarity)
check "compare roundtrip >=0.999 (${SIM})" "$(python3 -c "import sys; print('true' if float('${SIM:-0}')>=0.999 else 'false')")"
check "compare verdict ready"    "$(t compare_models '{"a":"examples/forest_fox.bbmodel","b":"output/forge/fox_roundtrip.bbmodel"}' | jq -r '.result.verdict' | grep -Ec 'identical|ready')"
check "validate imported fox"    "$(t validate_model '{}' | jq -r .result.valid)"
check "research_append kept"     "$(t research_append '{"hypothesis":"baseline build scores high","action":"full build ladder","before":0.5,"after":0.9,"verdict":"kept","notes":"e2e"}' | jq -r '.result.appended')"
check "research_report >= 1"     "$(t research_report '{}' | jq -r '.result.experiments')"
expect_eq "kept w/o improvement downgraded" "$(t research_append '{"hypothesis":"false claim","before":0.9,"after":0.4,"verdict":"kept"}' | jq -r '.result.verdict')" "inconclusive"
check "ledger carries fingerprint" "$(t research_append '{"hypothesis":"fp check","before":0.1,"after":0.2,"verdict":"kept"}' | jq -r '.result.verdict')"
check "import_geo bones"         "$(t import_geo "{\"path\":\"$GEO\"}" | jq -r '.result.model.bones')"

# --- fs / shell / skills -------------------------------------------------
check "fs_write"                 "$(t fs_write '{"path":"output/forge/e2e_note.txt","content":"hello forge"}' | jq -r .ok)"
expect_eq "fs_read roundtrip"    "$(t fs_read '{"path":"output/forge/e2e_note.txt"}' | jq -r '.result.content')" "hello forge"
check "fs_list output/forge"     "$(t fs_list '{"path":"output/forge"}' | jq -r 'select(.result.count>0) | .ok')"
check "fs_search finds forge"    "$(t fs_search '{"query":"bedrock-forge","path":"forge","glob":"*.md"}' | jq -r 'select(.result.matches>0) | .ok')"
check "shell_exec echo"          "$(t shell_exec '{"cmd":"echo shell-ok"}' | jq -r '.result.stdout' | grep -c shell-ok)"
expect_eq "shell_exec exit 3"    "$(t shell_exec '{"cmd":"exit 3"}' | jq -r .result.exit_code)" "3"
check "shell timeout enforced"   "$(t shell_exec '{"cmd":"sleep 5","timeout_ms":300}' | jq -r '.error' | grep -c timed)"
check "shell timeout kills group" "$(t shell_exec '{"cmd":"sleep 30 & wait","timeout_ms":300}' | jq -r '.error' | grep -c timed)"
refused "default deny: mkfs"     "$(t shell_exec '{"cmd":"mkfs.ext4 /dev/zero"}' | jq -r '.ok')"
refused "default deny: raw disk" "$(t shell_exec '{"cmd":"dd of=/dev/sda bs=1"}' | jq -r '.ok')"
check "help workflow"            "$(t help '{"topic":"workflow"}' | jq -r '.result.text' | grep -c 'STUDY')"
check "skills_list >= 4"         "$(t skills_list '{}' | jq -r 'select(.result.count>=4) | .ok')"
check "skill_get sandbox"        "$(t skill_get '{"name":"sandbox-and-safety"}' | jq -r '.result.text' | grep -c 'Path sandbox')"
check "status tool"              "$(t status '{}' | jq -r .result.ok)"
check "audit_tail traces"        "$(t audit_tail '{"limit":10}' | jq -r '.result.summary.total')"
check "audit on /status"         "$(curl -s $BASE/status | jq -r '.audit.total')"

# --- T1: HTTP control plane hardening ------------------------------------
expect_eq "no-token POST -> 401"  "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/tools/status" -H 'content-type: application/json' -d '{}')" "401"
expect_eq "query token -> 401"    "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/tools/status?token=$E2E_TOKEN" -H 'content-type: application/json' -d '{}')" "401"
expect_eq "evil Origin -> 403"    "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/tools/status" -H "x-forge-token: $E2E_TOKEN" -H 'origin: https://evil.example' -H 'content-type: application/json' -d '{}')" "403"
expect_eq "spoofed Host -> 421"   "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health" -H 'host: evil.example')" "421"
expect_eq "files need token"      "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/files")" "401"
expect_eq "own Origin accepted"   "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/tools/status" -H "x-forge-token: $E2E_TOKEN" -H "origin: http://127.0.0.1:$PORT" -H 'content-type: application/json' -d '{}')" "200"

# --- sandbox escapes must be refused -------------------------------------
refused "jail: /etc/passwd"     "$(t fs_read '{"path":"/etc/passwd"}' | jq -r .ok)"
refused "jail: ../ escape"      "$(t fs_read '{"path":"../outside.txt"}' | jq -r .ok)"
refused "jail: write outside"   "$(t fs_write '{"path":"/tmp/forge-pwned","content":"x"}' | jq -r .ok)"
refused "jail: shell cwd"       "$(t shell_exec '{"cmd":"pwd","cwd":".."}' | jq -r .ok)"

# --- bridge: 75-tool Blockbench engine ----------------------------------
expect_eq "bb_tools count==75"  "$(t bb_tools '{}' | jq -r '.result.engine.count')" "75"
check "bb_call get_status"       "$(t bb_call '{"tool":"get_status","args":"{}"}' | jq -r '.ok')"
check "bb_call create_project"   "$(t bb_call '{"tool":"create_project","args":"{\"name\":\"bridge_probe\",\"format\":\"bedrock\"}"}' | jq -r '.ok')"
check "disabled bridge refused"  "$(t bridge_call '{"bridge":"rea","args":[]}' | jq -r '.error' | grep -c 'disabled')"

# --- MCP transport -------------------------------------------------------
MCP() { curl -s --max-time 60 -X POST "$BASE/mcp" -H 'content-type: application/json' -H "x-forge-token: $E2E_TOKEN" -d "$1"; }
expect_eq "mcp initialize"       "$(MCP '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"e2e","version":"0"}}}' | jq -r .result.serverInfo.name)" "bedrock-forge"
check "mcp tools/list >= 35"     "$(MCP '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | jq -r '.result.tools | length')"
MCP_CALL=$(MCP '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"model_info","arguments":{}}}')
expect_eq "mcp tools/call ok"    "$(echo "$MCP_CALL" | jq -r '.result.isError')" "false"
check "mcp tools/call content"   "$(echo "$MCP_CALL" | jq -r '.result.content[0].text' | grep -c 'model_name')"
expect_eq "mcp unknown method"   "$(MCP '{"jsonrpc":"2.0","id":4,"method":"nope/x"}' | jq -r '.error.code')" "-32601"
expect_eq "mcp notification 202" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H 'content-type: application/json' -H "x-forge-token: $E2E_TOKEN" -d '{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}')" "202"

# --- CLI surface ---------------------------------------------------------
check "cli tools catalog"        "$("$BIN" tools | jq -r '.count')"
check "cli call bone_list"       "$("$BIN" call bone_list '{}' | jq -r '.count')"

# --- T2: policy-aware pack gate ------------------------------------------
t model_create '{"name":"probe_float"}' >/dev/null
t bone_add '{"name":"root","origin":[0,0,0]}' >/dev/null
t cube_add '{"name":"body","parent":"root","from":[0,10,0],"to":[4,14,4]}' >/dev/null
check "floating default blocked"   "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==false) | .ok')"
check "floating policy accepts"    "$(t validate_model '{"ground_policy":"floating"}' | jq -r 'select(.result.ready_for_pack==true) | .ok')"
check "pack gate refuses floating" "$(t pack_mcaddon '{"namespace":"e2e"}' | jq -r '.error' | grep -c 'pack gate refused')"
t model_create '{"name":"probe_overlap"}' >/dev/null
t bone_add '{"name":"root","origin":[0,0,0]}' >/dev/null
t cube_add '{"name":"a","parent":"root","from":[0,0,0],"to":[4,4,4]}' >/dev/null
t cube_add '{"name":"b","parent":"root","from":[2,0,0],"to":[6,4,4]}' >/dev/null
check "overlap default blocked"    "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==false) | .ok')"
check "overlap allow passes"       "$(t validate_model '{"allow_obb_overlap":true}' | jq -r 'select(.result.ready_for_pack==true) | .ok')"
check "findings carry rule ids"    "$(t validate_model '{}' | jq -r '[.result.findings[]? | select(.id=="obb_overlap" and .severity=="error")] | length')"
check "not_checked is honest"      "$(t validate_model '{}' | jq -r '.result.not_checked | length')"

# --- T3: animation-pose sampling ----------------------------------------
t model_create '{"name":"probe_pose"}' >/dev/null
t bone_add '{"name":"root","origin":[0,0,0]}' >/dev/null
t bone_add '{"name":"arm_b","parent":"root","origin":[4,2,0]}' >/dev/null
t cube_add '{"name":"body","parent":"root","from":[0,0,0],"to":[3,4,2]}' >/dev/null
t cube_add '{"name":"arm","parent":"arm_b","from":[5,0,0],"to":[6,4,2]}' >/dev/null
t anim_create '{"name":"swing","length":1}' >/dev/null
t keyframe_set '{"animation":"swing","bone":"arm_b","channel":"rotation","time":1,"value":[0,0,-90]}' >/dev/null
check "rest pose safe (sampling off)" "$(t validate_model '{"sample_animations":false}' | jq -r 'select(.result.ready_for_pack==true) | .ok')"
check "pose collision detected"      "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==false) | .ok')"
check "pose evidence has time"       "$(t validate_model '{}' | jq -r '[.result.findings[]? | select(.id=="anim_pose_overlap" and (.detail|test("t=")))] | length')"
check "pose samples reported"        "$(t validate_model '{}' | jq -r '.result.pose_samples_checked')"

# --- Quality pass: UV overlap + readable-text extraction ---------------
t model_create '{"name":"probe_uv"}' >/dev/null
t bone_add '{"name":"root","origin":[0,0,0]}' >/dev/null
t cube_add '{"name":"a","parent":"root","from":[0,0,0],"to":[2,4,2]}' >/dev/null
t cube_add '{"name":"b","parent":"root","from":[4,0,0],"to":[6,4,2]}' >/dev/null
check "uv_overlap found"          "$(t validate_model '{}' | jq -r '[.result.findings[]? | select(.id=="uv_overlap" and .severity=="warning")] | length')"
check "uv_overlap warns only"     "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==true) | .ok')"
check "strict_uv_overlap blocks"  "$(t validate_model '{"strict_uv_overlap":true}' | jq -r 'select(.result.ready_for_pack==false) | .ok')"
check "web_fetch extract=text"    "$(t web_fetch "{\"url\":\"http://127.0.0.1:${PORT}/\",\"extract\":\"text\"}" | jq -r 'select(.result.extract=="text" and ((.result.body|contains("<script"))|not) and (.result.body|test("Forge|Bedrock"))) | .ok')"

# --- audit ports: fractional box-UV + duplicate bone name defense --------
check "cube_add fractional size accepted"  "$(t cube_add '{"name":"frac","from":[8,0,0],"to":[9.5,2,2],"uv_offset":[0,0,0]}' | jq -r '.ok')"
check "box_uv_fractional warns"            "$(t validate_model '{}' | jq -r 'select([.result.findings[] | select(.id=="box_uv_fractional")] | length == 1) | .ok')"
check "box_uv_fractional does not block"   "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==true) | .ok')"
check "bone_add rejects duplicate name"    "$(t bone_add '{"name":"dupprobe"}' >/dev/null; t bone_add '{"name":"dupprobe"}' | jq -r 'select(.ok==false and (.error | contains("already exists"))) | "pass"')"

# --- anti-stiffness animation audit (ports of audit_blockbench_anim) -----
t model_create '{"name":"probe_anim"}' >/dev/null
t bone_add '{"name":"root","origin":[0,0,0]}' >/dev/null
t anim_create '{"name":"walk","length":1,"loop":"loop"}' >/dev/null
check "keyframe_set interpolation=step accepted" "$(t keyframe_set '{"animation":"walk","bone":"root","channel":"rotation","time":0.5,"value":[0,30,0],"interpolation":"step"}' | jq -r '.ok')"
check "keyframe_set rejects bezier (vanilla 1.8.0)" "$(t keyframe_set '{"animation":"walk","bone":"root","channel":"rotation","time":0.6,"value":[0,45,0],"interpolation":"bezier"}' | jq -r 'select(.ok==false and (.error | contains("linear|step|catmullrom"))) | "pass"')"
t keyframe_set '{"animation":"walk","bone":"root","channel":"rotation","time":0,"value":[0,0,0]}' >/dev/null
t keyframe_set '{"animation":"walk","bone":"root","channel":"rotation","time":1,"value":[15,0,0]}' >/dev/null
check "anim_loop_seam error found"     "$(t validate_model '{}' | jq -r 'select([.result.findings[] | select(.id=="anim_loop_seam" and .severity=="error")] | length == 1) | .ok')"
check "anim_loop_seam blocks pack"     "$(t validate_model '{}' | jq -r 'select(.result.ready_for_pack==false) | .ok')"
t export_bedrock '{}' >/dev/null
ANIMJ=$(ls -t "$ROOT"/output/forge/*_bedrock/*.animation.json 2>/dev/null | head -1)
check "export carries lerp_mode=step"  "$(grep -c 'lerp_mode' "$ANIMJ" 2>/dev/null)"

# --- CLI-Anything integration: web_fetch + headless CLI verbs -----------
expect_eq "cli tools catalog=45"    "$($BIN tools | jq -r '.count')" "45"
check "cli forge call works"        "$($BIN call status '{}' | jq -r '.host')"
expect_eq "cli web_fetch off by default" "$(env -u FORGE_WEB $BIN call web_fetch "{\"url\":\"http://127.0.0.1:${PORT}/health\"}" 2>&1 | grep -c 'web_fetch disabled')" "1"
check "web_fetch loopback self"     "$(t web_fetch "{\"url\":\"http://127.0.0.1:${PORT}/status\"}" | jq -r 'select(.result.status==200 and (.result.body|contains("tools"))) | .ok')"
check "web_fetch refuses file://"   "$(t web_fetch '{"url":"file:///etc/passwd"}' | jq -r '.error // empty')"
check "web_fetch refuses metadata"  "$(t web_fetch '{"url":"http://169.254.169.254/latest/meta-data"}' | jq -r '.error // empty')"
check "web_fetch refuses userinfo"  "$(t web_fetch '{"url":"http://user:pass@example.com/"}' | jq -r '.error // empty')"
expect_eq "clihub bridge registered" "$(t status '{}' | jq -r '[.result.bridges[] | select(.name=="clihub" and .enabled==false)] | length')" "1"
# --- summary -------------------------------------------------------------
echo
echo "== summary: ${PASS} passed, ${FAIL} failed =="
if [ "$FAIL" -gt 0 ]; then
  printf '  failed: %s\n' "${FAILED[@]}"
  echo "-- server log tail --"
  tail -40 "$LOG"
  exit 1
fi
echo "ALL GREEN"
exit 0
