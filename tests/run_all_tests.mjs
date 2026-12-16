#!/usr/bin/env node
// Master automated test runner for BlockBenchLocal
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const suites = [
  ['Stdio MCP + Hub/Relay Smoke Test (75 tools)', process.execPath, ['scripts/smoke-test.mjs']],
  ['Desktop Bridge Origin Security Check', process.execPath, ['scripts/verify-bridge-origin.mjs']],
  ['Cross-Version API Compat Shim & Command Registry', process.execPath, ['tests/verify_compat_shim.mjs']],
  ['Frozen 5.2.2 Studio + Auth/Loopback Gates + Streamable HTTP MCP', process.execPath, ['tests/verify_studio_and_http.mjs']],
  ['Zero-GUI Headless AI CLI Workflow (call-tool.mjs -> PNG + Bedrock + .mcaddon)', process.execPath, ['tests/verify_headless_ai.mjs']],
  ['Repository Audit Guard (Links, Licenses, Lockfile Sizes, Strict TS, Shebangs)', process.execPath, ['tests/verify_repo_integrity.mjs']],
  ['Bedrock 1.12.0 Geometry & 1.8.0 Animation Validator', 'python3', [
    'mobkit/validate_bedrock.py',
    ...fs.readdirSync(path.join(root, 'output/mobs'))
      .filter((f) => f.endsWith('.geo.json') || f.endsWith('.animation.json'))
      .map((f) => path.join('output/mobs', f)),
  ]],
  ['Minecraft Bedrock .mcaddon Cross-Pack Integrity Check', 'python3', [
    'mobkit/check_addon.py',
    ...fs.readdirSync(path.join(root, 'output/addons'))
      .filter((f) => f.endsWith('.mcaddon'))
      .map((f) => path.join('output/addons', f)),
  ]],
];

let failed = 0;
for (const [title, cmd, args] of suites) {
  console.log(`\n══════════════════════════════════════════════════════════════`);
  console.log(`▶ ${title}`);
  console.log(`══════════════════════════════════════════════════════════════`);
  const res = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
  if (res.error || res.status !== 0) {
    failed++;
    const detail = res.error
      ? res.error.message
      : res.signal
        ? `terminated by signal ${res.signal}`
        : `exit code ${res.status}`;
    console.error(`✖ Suite failed: ${title} (${detail})`);
  }
}

console.log(`\n==============================================================`);
if (failed === 0) {
  console.log(`✅ ALL ${suites.length}/${suites.length} TEST SUITES PASSED!`);
} else {
  console.error(`❌ ${failed}/${suites.length} TEST SUITES FAILED`);
}
console.log(`==============================================================`);
process.exit(failed ? 1 : 0);
