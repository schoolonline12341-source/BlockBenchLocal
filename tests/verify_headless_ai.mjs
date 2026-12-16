// End-to-end verification of autonomous zero-GUI AI usage via `scripts/call-tool.mjs`
// and `server/src/headless-engine.ts`, followed by Bedrock schema & `.mcaddon` validation.
// Specifically exercises DEFAULT / BARE identifiers (`name: "idle"`, omitted `model_identifier`,
// and Blockbench 5.x `.bbmodel` files with bare `model_identifier` & bare animation names).

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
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
  // 1. `--list` returns all 75 MCP tools & `--schema` shows additionalProperties:false across ALL 75 tools (Usecheck F1)
  const listRes = runCli(['--list']);
  check(`call-tool.mjs --list returns 75 tools (${listRes.count})`, listRes.count === 75);

  const createProjSchema = runCli(['--schema', 'create_project']);
  check(
    'call-tool.mjs --schema create_project advertises additionalProperties:false (Usecheck F1)',
    createProjSchema.inputSchema?.additionalProperties === false,
    JSON.stringify(createProjSchema.inputSchema),
  );

  // 1b. Exact Usecheck F1 reproduction: misspelled `nmae` + `format_version` on `create_project`
  // MUST fail BEFORE handler execution with ZERO project created!
  const typoRun = spawnSync(
    process.execPath,
    [callScript, 'create_project', JSON.stringify({ name: 'typo_test', nmae: 'oops', format_version: '1.21.0' })],
    {
      cwd: root,
      env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
      encoding: 'utf8',
    },
  );
  const typoOut = `${typoRun.stdout || ''}\n${typoRun.stderr || ''}`;
  const statusAfterTypo = runCli(['get_status', '{}']);
  check(
    'create_project with misspelled "nmae" & "format_version" fails with unrecognized_keys (Usecheck F1)',
    typoRun.status !== 0 && typoOut.includes('nmae') && typoOut.includes('format_version'),
    typoOut,
  );
  check(
    'Rejected create_project applied ZERO side effects — project_open remains false (Usecheck F1)',
    statusAfterTypo.project_open === false,
    JSON.stringify(statusAfterTypo),
  );

  // Also verify strict rejection on 0-arg tools, registerGroup tools, and unknown CLI flags
  const zeroArgTypo = spawnSync(
    process.execPath,
    [callScript, 'list_formats', JSON.stringify({ bogus_param: true })],
    {
      cwd: root,
      env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
      encoding: 'utf8',
    },
  );
  check(
    'Zero-arg tool (list_formats) rejects unknown parameter "bogus_param" (Usecheck F1)',
    zeroArgTypo.status !== 0 && `${zeroArgTypo.stdout}\n${zeroArgTypo.stderr}`.includes('bogus_param'),
  );

  const groupTypo = spawnSync(
    process.execPath,
    [callScript, 'project_file', JSON.stringify({ action: 'save', path: '/tmp/nope.bbmodel', nmae: 'oops' })],
    {
      cwd: root,
      env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
      encoding: 'utf8',
    },
  );
  check(
    'Action-dispatcher tool (project_file) rejects unknown parameter "nmae" (Usecheck F1)',
    groupTypo.status !== 0 && `${groupTypo.stdout}\n${groupTypo.stderr}`.includes('nmae'),
  );

  const cliFlagTypo = spawnSync(process.execPath, [callScript, '--bogus-flag'], { cwd: root, encoding: 'utf8' });
  check('call-tool.mjs rejects unknown CLI flag with exit code 2', cliFlagTypo.status === 2);

  // 2. Step-by-step persistent CLI session using BARE/DEFAULT identifiers (Recheck #1 & #2)
  const created = runCli(['create_project', JSON.stringify({
    name: 'ai_scarab',
    format: 'bedrock',
    model_identifier: 'ai_scarab', // Bare identifier without 'geometry.' prefix!
    texture_width: 64,
    texture_height: 64,
  })]);
  check('Headless CLI create_project normalizes bare model_identifier', created.created === true && created.name === 'ai_scarab');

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

  const packed = runCli(['generate_texture_template', JSON.stringify({ name: 'scarab_tex', rearrange_uv: true })]);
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

  // Bare animation name ("idle") + Molang expression + pre-prefixed animation ("animation.ai_scarab.walk")
  const idleCreated = runCli(['create_animation', JSON.stringify({ name: 'idle', length: 1.5, loop: 'loop' })]);
  check(
    'Headless CLI create_animation("idle") maps to animation.ai_scarab.idle (Recheck #1)',
    idleCreated.bedrock_name === 'animation.ai_scarab.idle',
    JSON.stringify(idleCreated),
  );

  const kfs = runCli(['set_keyframes', JSON.stringify({
    animation: 'idle', // Lookup by bare name
    bones: [
      {
        bone: 'head',
        channel: 'rotation',
        keyframes: [
          { time: 0.0, values: [0, -6, 'math.sin(query.anim_time*180)*2'] },
          { time: 0.75, values: [0, 6, 0] },
          { time: 1.5, values: [0, -6, 0] },
        ],
      },
    ],
  })]);
  check('Headless CLI set_keyframes authors bare animation + Molang channel', kfs.total_keyframes === 3);

  runCli(['create_animation', JSON.stringify({ name: 'animation.ai_scarab.walk', length: 1.0, loop: 'loop' })]);
  runCli(['set_keyframes', JSON.stringify({
    animation: 'animation.ai_scarab.walk',
    bones: [
      {
        bone: 'body',
        channel: 'position',
        keyframes: [
          { time: 0.0, values: [0, 0, 0] },
          { time: 0.5, values: [0, 0.5, 0] },
          { time: 1.0, values: [0, 0, 0] },
        ],
      },
    ],
  })]);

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
  const animExport = runCli(['project_file', JSON.stringify({ action: 'export_animations', path: animPath })]);

  const exportedAnimDoc = JSON.parse(fs.readFileSync(animPath, 'utf8'));
  check(
    'Exported .animation.json namespaces bare "idle" -> "animation.ai_scarab.idle" (Recheck #1)',
    Boolean(exportedAnimDoc.animations?.['animation.ai_scarab.idle']) && !exportedAnimDoc.animations?.idle,
    JSON.stringify(animExport),
  );

  const exportedGeoDoc = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
  check(
    'Exported .geo.json namespaces bare "ai_scarab" -> "geometry.ai_scarab"',
    exportedGeoDoc['minecraft:geometry']?.[0]?.description?.identifier === 'geometry.ai_scarab',
  );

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

  // 4. Open real Blockbench 5.x examples (`forest_fox.bbmodel` bare model_identifier + `sentinel_drone.bbmodel` bare anim)
  for (const exName of ['forest_fox', 'sentinel_drone']) {
    runCli(['project_file', JSON.stringify({
      action: 'open',
      path: path.join(root, 'examples', `${exName}.bbmodel`),
    })]);
    const exGeo = path.join(tmpDir, `${exName}.geo.json`);
    const exAnim = path.join(tmpDir, `${exName}.animation.json`);
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'bedrock_geo', path: exGeo })]);
    runCli(['project_file', JSON.stringify({ action: 'export_animations', path: exAnim })]);
    execFileSync('python3', [path.join(root, 'mobkit', 'validate_bedrock.py'), exGeo, exAnim], { stdio: 'pipe' });
    check(`Headless open+export of examples/${exName}.bbmodel passes validate_bedrock.py`, true);
  }
  // 5. Usecheck F1 nested object strictness: `add_cubes` with misspelled `orign` rejected with zero cubes added
  const beforeOutline = runCli(['list_outline', '{}']);
  const nestedTypo = spawnSync(
    process.execPath,
    [callScript, 'add_cubes', JSON.stringify({ cubes: [{ name: 'bad', from: [0, 0, 0], to: [2, 2, 2], orign: [0, 0, 0] }] })],
    {
      cwd: root,
      env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
      encoding: 'utf8',
    },
  );
  const afterOutline = runCli(['list_outline', '{}']);
  check(
    'Nested object typo ("orign" in add_cubes) rejected with zero cubes added (Usecheck F1)',
    nestedTypo.status !== 0
      && `${nestedTypo.stdout}\n${nestedTypo.stderr}`.includes('orign')
      && JSON.stringify(beforeOutline) === JSON.stringify(afterOutline),
  );

  // 6. Usecheck F2 negative control: exported .geo.json with `size: [0, 0, 0]` MUST fail validate_bedrock.py AND check_addon.py
  const zeroCubeGeo = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
  zeroCubeGeo['minecraft:geometry'][0].bones.find((b) => Array.isArray(b.cubes) && b.cubes.length > 0).cubes[0].size = [0, 0, 0];
  const badGeoPath = path.join(tmpDir, 'zero_cube.geo.json');
  fs.writeFileSync(badGeoPath, JSON.stringify(zeroCubeGeo, null, 2));
  const badGeoCheck = spawnSync('python3', [path.join(root, 'mobkit', 'validate_bedrock.py'), badGeoPath], { encoding: 'utf8' });
  check(
    'Negative control: [0,0,0] cube in .geo.json FAILS mobkit/validate_bedrock.py (Usecheck F2)',
    badGeoCheck.status !== 0 && /degenerate cube size/i.test(`${badGeoCheck.stdout}\n${badGeoCheck.stderr}`),
    badGeoCheck.stdout,
  );

  const badAddonPath = path.join(tmpDir, 'zero_cube.mcaddon');
  execFileSync('python3', [
    path.join(root, 'mobkit', 'make_addon.py'),
    '--id', 'ai_scarab',
    '--name', 'Zero Cube Scarab',
    '--geo', badGeoPath,
    '--texture', pngPath,
    '--animation', animPath,
    '--out', badAddonPath,
  ], { stdio: 'pipe' });
  const badAddonCheck = spawnSync('python3', [path.join(root, 'mobkit', 'check_addon.py'), badAddonPath], { encoding: 'utf8' });
  check(
    'Negative control: [0,0,0] cube inside .mcaddon FAILS mobkit/check_addon.py (Usecheck F2)',
    badAddonCheck.status !== 0 && /degenerate cube size/i.test(`${badAddonCheck.stdout}\n${badAddonCheck.stderr}`),
    badAddonCheck.stdout,
  );

  // 7. Usecheck F5: flat 1-color 128x64 PNG texture emits non-fatal [WARN] in check_addon.py while passing (exit 0)
  const makePngChunk = (type, data) => {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
    return Buffer.concat([lenBuf, body, crcBuf]);
  };
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(128, 0);
  ihdrData.writeUInt32BE(64, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const row = Buffer.alloc(1 + 128 * 4, 0);
  for (let x = 0; x < 128; x++) {
    row[1 + x * 4] = 0x8a;
    row[1 + x * 4 + 1] = 0x8a;
    row[1 + x * 4 + 2] = 0x8a;
    row[1 + x * 4 + 3] = 0xff;
  }
  const rawScanlines = Buffer.concat(Array.from({ length: 64 }, () => row));
  const flatPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk('IHDR', ihdrData),
    makePngChunk('IDAT', zlib.deflateSync(rawScanlines)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
  const flatPngPath = path.join(tmpDir, 'flat_128x64.png');
  const flatAddonPath = path.join(tmpDir, 'flat_skin.mcaddon');
  fs.writeFileSync(flatPngPath, flatPng);
  execFileSync('python3', [
    path.join(root, 'mobkit', 'make_addon.py'),
    '--id', 'ai_scarab',
    '--name', 'Flat Scarab',
    '--geo', geoPath,
    '--texture', flatPngPath,
    '--animation', animPath,
    '--out', flatAddonPath,
  ], { stdio: 'pipe' });
  const flatAddonCheck = spawnSync('python3', [path.join(root, 'mobkit', 'check_addon.py'), flatAddonPath], { encoding: 'utf8' });
  check(
    'Flat 1-color 128x64 PNG passes check_addon.py with non-fatal [WARN] paint_faces hint (Usecheck F5)',
    flatAddonCheck.status === 0 && /\[WARN\].*1 distinct.*paint_faces/i.test(flatAddonCheck.stdout || ''),
    flatAddonCheck.stdout,
  );

  // 7. Recheck-4 coverage: java_block format creation + multi-op paint_texture + per-face paint_faces + genuine Java block JSON export + unsupported mesh export rejection
  const jbCreated = runCli(['create_project', JSON.stringify({
    name: 'brass_lantern',
    format: 'java_block',
    texture_width: 32,
    texture_height: 32,
  })]);
  check('Headless java_block create_project succeeds', jbCreated.created === true && jbCreated.format === 'java_block');

  const jbCubes = runCli(['add_cubes', JSON.stringify({
    cubes: [
      { name: 'base_plate', from: [4, 0, 4], to: [12, 2, 12] },
      { name: 'lantern_core', from: [5, 2, 5], to: [11, 10, 11], origin: [8, 6, 8], rotation: [0, 22.5, 0] },
    ],
  })]);
  check('Headless java_block add_cubes with single-axis rotation succeeds', jbCubes.added === 2);

  runCli(['generate_texture_template', JSON.stringify({ name: 'lantern_tex', rearrange_uv: true })]);
  const jbFacePaint = runCli(['paint_faces', JSON.stringify({
    targets: [
      { element: 'base_plate', faces: ['up', 'down'], color: '#744210' },
      { element: 'base_plate', faces: ['north', 'east', 'south', 'west'], color: '#975a16' },
      { element: 'lantern_core', faces: 'all', color: '#f6e05e' },
    ],
  })]);
  check('Headless per-face paint_faces paints distinct subsets cleanly', jbFacePaint.painted_faces === 12);

  const jbTexPaint = runCli(['paint_texture', JSON.stringify({
    ops: [
      {
        type: 'gradient',
        target: { element: 'lantern_core', faces: ['north', 'south', 'east', 'west'] },
        stops: [
          { at: 0, color: '#fefcbf' },
          { at: 0.5, color: '#ecc94b' },
          { at: 1, color: '#b7791f' },
        ],
      },
      {
        type: 'noise',
        target: { element: 'base_plate', face: 'up' },
        color: '#5f370e',
        color2: '#b7791f',
        density: 0.35,
        seed: 7,
      },
      {
        type: 'rect',
        from: [0, 0],
        to: [3, 3],
        color: '#d69e2e',
        filled: true,
      },
    ],
  })]);
  check(
    'Headless multi-op paint_texture (gradient + noise + rect) executes all 3 ops across 6 target regions',
    jbTexPaint.painted_operations === 3 && jbTexPaint.executed_targets === 6,
    JSON.stringify(jbTexPaint),
  );

  const jbExportPath = path.join(tmpDir, 'brass_lantern.json');
  const jbExported = runCli(['project_file', JSON.stringify({
    action: 'export',
    format: 'java_block',
    path: jbExportPath,
  })]);
  const jbJson = JSON.parse(fs.readFileSync(jbExportPath, 'utf8'));
  const jbPngPath = path.join(tmpDir, 'brass_lantern.png');
  const jbPngExists = fs.existsSync(jbPngPath);
  check(
    'Headless java_block export produces genuine Minecraft Java block/item JSON (elements + faces + single-axis rotation) and PNG',
    jbExported.exported === true &&
      jbExported.format === 'java_block' &&
      !('minecraft:geometry' in jbJson) &&
      Array.isArray(jbJson.elements) &&
      jbJson.elements.length === 2 &&
      jbJson.elements[1].rotation?.axis === 'y' &&
      jbJson.elements[1].rotation?.angle === 22.5 &&
      jbPngExists,
    JSON.stringify(jbJson),
  );

  const colorCountOut = execFileSync(
    'python3',
    [
      '-c',
      `
import struct, sys, zlib
raw = open(sys.argv[1], 'rb').read()
pos = 8
w = h = 0
idat = bytearray()
while pos < len(raw):
    ln = struct.unpack('>I', raw[pos:pos+4])[0]
    tag = raw[pos+4:pos+8]
    chunk = raw[pos+8:pos+8+ln]
    pos += 12 + ln
    if tag == b'IHDR':
        w, h = struct.unpack('>II', chunk[:8])
    elif tag == b'IDAT':
        idat.extend(chunk)
scan = zlib.decompress(bytes(idat))
stride = 1 + w * 4
colors = set()
for y in range(h):
    row = scan[y*stride + 1 : (y+1)*stride]
    for x in range(w):
        rgba = tuple(row[x*4 : x*4+4])
        if rgba[3] > 0:
            colors.add(rgba)
print(len(colors))
`,
      jbPngPath,
    ],
    { encoding: 'utf8' },
  ).trim();
  check(
    'Headless paint_faces + multi-op paint_texture produces rich multi-color PNG (>= 10 distinct non-transparent RGBA colors)',
    Number(colorCountOut) >= 10,
    `distinct_colors=${colorCountOut}`,
  );

  const unsupportedGlb = spawnSync(
    process.execPath,
    [callScript, 'project_file', JSON.stringify({ action: 'export', format: 'glb', path: path.join(tmpDir, 'nope.glb') })],
    {
      cwd: root,
      env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
      encoding: 'utf8',
    },
  );
  check(
    'Headless export_model rejects unsupported mesh codec ("glb") with explicit error instead of silent Bedrock fallback',
    unsupportedGlb.status !== 0 && /requires a Blockbench Studio\/Desktop codec/i.test(`${unsupportedGlb.stdout}\n${unsupportedGlb.stderr}`),
  );
} catch (err) {
  console.error('HEADLESS AI TEST ERROR:', err);
  failures++;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} headless AI check(s) FAILED` : '\nALL HEADLESS AI CLI CHECKS PASSED');
process.exit(failures ? 1 : 0);
