// End-to-end verification of autonomous zero-GUI AI usage via `scripts/call-tool.mjs`
// and `server/src/headless-engine.ts`, followed by Bedrock schema & `.mcaddon` validation.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const callScript = path.join(root, 'scripts', 'call-tool.mjs');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-headless-ai-'));
const stateFile = path.join(tmpDir, 'session.json');

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${!ok && detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

function runCli(args) {
  const out = execFileSync(process.execPath, [callScript, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BB_BRIDGE_PORT: '19299', // Unused port so it exercises pure headless engine!
      BB_PURE_HEADLESS: '1',
      BB_HEADLESS_STATE_FILE: stateFile,
    },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

try {
  // 1. `--list` returns all 75 MCP tools
  const listRes = runCli(['--list']);
  check(`call-tool.mjs --list returns 75 tools (${listRes.count})`, listRes.count === 75);

  // 2. Step-by-step persistent CLI session across separate process invocations!
  const created = runCli(['create_project', JSON.stringify({
    name: 'ai_scarab',
    format: 'bedrock',
    model_identifier: 'geometry.ai_scarab',
    texture_width: 64,
    texture_height: 64,
  })]);
  check('Headless CLI create_project succeeds', created.created === true && created.name === 'ai_scarab');

  const groups = runCli(['add_groups', JSON.stringify({
    groups: [
      { name: 'root', origin: [0, 0, 0] },
      { name: 'body', parent: 'root', origin: [0, 3, 0] },
      { name: 'head', parent: 'body', origin: [0, 3, -4] },
    ],
  })]);
  check('Headless CLI add_groups persists bone tree', groups.added_groups === 3);

  const cubes = runCli(['add_cubes', JSON.stringify({
    cubes: [
      { name: 'carapace', parent: 'body', from: [-4, 0, -4], to: [4, 5, 5] },
      { name: 'head_shell', parent: 'head', from: [-2.5, 1, -7], to: [2.5, 4, -4] },
    ],
  })]);
  check('Headless CLI add_cubes adds geometry', cubes.added === 2);

  const packed = runCli(['generate_texture_template', JSON.stringify({ name: 'scarab_tex', apply: true })]);
  check('Headless CLI generate_texture_template packs non-overlapping box UVs', packed.generated === true && packed.packed_cubes === 2);

  const painted = runCli(['paint_faces', JSON.stringify({
    targets: [
      { element: 'carapace', faces: 'all', color: '#2b6cb0' },
      { element: 'head_shell', faces: 'all', color: '#4fd1c5' },
    ],
  })]);
  check('Headless CLI paint_faces paints all 12 cube faces', painted.painted_faces === 12);

  const imgDir = path.join(tmpDir, 'imgs');
  runCli(['get_texture', '{}', '--images', imgDir]);
  const extractedPng = path.join(imgDir, 'get_texture_0.png');
  check('Headless CLI --images extracts valid RGBA PNG file', fs.existsSync(extractedPng) && fs.statSync(extractedPng).size > 60);

  runCli(['create_animation', JSON.stringify({ name: 'animation.ai_scarab.idle', length: 1.5, loop: 'loop' })]);
  const kfs = runCli(['set_keyframes', JSON.stringify({
    animation: 'animation.ai_scarab.idle',
    bones: [
      {
        bone: 'head',
        channel: 'rotation',
        keyframes: [
          { time: 0.0, values: [0, -6, 0] },
          { time: 0.75, values: [0, 6, 0] },
          { time: 1.5, values: [0, -6, 0] },
        ],
      },
    ],
  })]);
  check('Headless CLI set_keyframes authors animation channel', kfs.total_keyframes === 3);

  const val = runCli(['validate_model', '{}']);
  check(
    'Headless CLI validate_model verifies Y=0 ground contact & zero OBB overlaps',
    val.valid === true && val.grounded_at_y0 === true && val.obb_intersections.length === 0,
    JSON.stringify(val),
  );

  // 3. Save .bbmodel + Export Bedrock .geo.json & .animation.json and run Python Bedrock + .mcaddon checks!
  const bbPath = path.join(tmpDir, 'ai_scarab.bbmodel');
  const geoPath = path.join(tmpDir, 'ai_scarab.geo.json');
  const animPath = path.join(tmpDir, 'ai_scarab.animation.json');
  const pngPath = path.join(tmpDir, 'ai_scarab.png');
  const addonPath = path.join(tmpDir, 'ai_scarab.mcaddon');

  runCli(['project_file', JSON.stringify({ action: 'save', path: bbPath })]);
  runCli(['project_file', JSON.stringify({ action: 'export', format: 'bedrock_geo', path: geoPath })]);
  runCli(['project_file', JSON.stringify({ action: 'export_animations', path: animPath })]);

  check('Headless CLI exported .bbmodel, .geo.json, .png, and .animation.json',
    fs.existsSync(bbPath) && fs.existsSync(geoPath) && fs.existsSync(pngPath) && fs.existsSync(animPath));

  execFileSync('python3', [path.join(root, 'mobkit', 'validate_bedrock.py'), geoPath, animPath], { stdio: 'pipe' });
  check('Headless CLI exported files pass mobkit/validate_bedrock.py', true);

  execFileSync('python3', [
    path.join(root, 'mobkit', 'make_addon.py'),
    '--id', 'ai_scarab',
    '--name', 'AI Scarab',
    '--geo', geoPath,
    '--texture', pngPath,
    '--animation', animPath,
    '--out', addonPath,
  ], { stdio: 'pipe' });
  execFileSync('python3', [path.join(root, 'mobkit', 'check_addon.py'), addonPath], { stdio: 'pipe' });
  check('Headless CLI model packages into valid .mcaddon passing check_addon.py', true);
} catch (err) {
  console.error('HEADLESS AI TEST ERROR:', err);
  failures++;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} headless AI check(s) FAILED` : '\nALL HEADLESS AI CLI CHECKS PASSED');
process.exit(failures ? 1 : 0);
