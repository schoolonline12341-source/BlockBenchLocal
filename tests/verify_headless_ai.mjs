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
  const jbPngPath = path.join(tmpDir, 'textures', 'block', 'lantern_tex.png');
  const jbPngExists = fs.existsSync(jbPngPath);
  const jbNoOrphanStemPng = !fs.existsSync(path.join(tmpDir, 'brass_lantern.png'));
  check(
    'Headless java_block export produces genuine Minecraft Java block/item JSON (elements + faces + single-axis rotation) and matching resource-pack PNG',
    jbExported.exported === true &&
      jbExported.format === 'java_block' &&
      !('minecraft:geometry' in jbJson) &&
      jbJson.textures?.['0'] === 'block/lantern_tex' &&
      jbJson.textures?.particle === 'block/lantern_tex' &&
      Array.isArray(jbExported.texture_paths) &&
      jbExported.texture_paths.length === 1 &&
      jbExported.texture_paths[0] === jbPngPath &&
      Array.isArray(jbJson.elements) &&
      jbJson.elements.length === 2 &&
      jbJson.elements[1].rotation?.axis === 'y' &&
      jbJson.elements[1].rotation?.angle === 22.5 &&
      jbPngExists &&
      jbNoOrphanStemPng,
    JSON.stringify({ jbExported, jbJson }),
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

  // Helper to decode filter-0 RGBA PNGs emitted by headless-engine for pixel-exact assertions
  const readPngPixels = (pngFilePath) => {
    const raw = fs.readFileSync(pngFilePath);
    let pos = 8;
    let width = 0;
    let height = 0;
    const idatChunks = [];
    while (pos + 8 <= raw.length) {
      const len = raw.readUInt32BE(pos);
      const tag = raw.subarray(pos + 4, pos + 8).toString('ascii');
      const data = raw.subarray(pos + 8, pos + 8 + len);
      pos += 12 + len;
      if (tag === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
      } else if (tag === 'IDAT') {
        idatChunks.push(data);
      } else if (tag === 'IEND') {
        break;
      }
    }
    const scan = zlib.inflateSync(Buffer.concat(idatChunks));
    const stride = 1 + width * 4;
    const rgba = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      scan.copy(rgba, y * width * 4, y * stride + 1, y * stride + 1 + width * 4);
    }
    const pixelAt = (x, y) => {
      const off = (y * width + x) * 4;
      return [rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]];
    };
    return { width, height, rgba, pixelAt };
  };

  const exportFirstTex = (tag) => {
    const dir = path.join(tmpDir, `texprobe_${tag}`);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(
      process.execPath,
      [callScript, '--images', dir, 'get_texture', '{}'],
      {
        cwd: root,
        env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
        stdio: 'pipe',
      },
    );
    return readPngPixels(path.join(dir, 'get_texture_0.png'));
  };

  // 8. Recheck-5 F1 pixel-exact regression suite across all paint_texture ops/options

  // Probe 1: 64x64 dark atlas + red 4x4 patch [0..3,0..3] + bucket fill {at:[1,1], tolerance:0, color:"#00ff00"}
  runCli(['create_project', JSON.stringify({ name: 'f1_fill_probe', format: 'free', texture_width: 64, texture_height: 64 })]);
  runCli(['create_texture', JSON.stringify({ name: 'atlas', width: 64, height: 64, fill_color: '#111111' })]);
  runCli(['paint_texture', JSON.stringify({
    ops: [
      { type: 'rect', from: [0, 0], to: [3, 3], color: '#ff0000' },
      { type: 'fill', at: [1, 1], tolerance: 0, color: '#00ff00' },
    ],
  })]);
  {
    const img = exportFirstTex('fill');
    let greenCount = 0;
    let darkCount = 0;
    let greenOutsidePatch = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const [r, g, b, a] = img.pixelAt(x, y);
        if (r === 0 && g === 255 && b === 0 && a === 255) {
          greenCount++;
          if (x > 3 || y > 3) greenOutsidePatch++;
        } else if (r === 17 && g === 17 && b === 17 && a === 255) {
          darkCount++;
        }
      }
    }
    check(
      'Recheck-5 F1: bucket fill {at:[1,1], tolerance:0} floods ONLY connected 4x4 patch (16 green, 4080 untouched dark)',
      greenCount === 16 && greenOutsidePatch === 0 && darkCount === 4080,
      `green=${greenCount}, outside=${greenOutsidePatch}, dark=${darkCount}`,
    );
  }

  // Probe 2: strands vs noise (same target, seed, and colors) + strands direction & root band
  const runSingleTexOp = (tag, opObj) => {
    runCli(['create_project', JSON.stringify({ name: `f1_${tag}`, format: 'free', texture_width: 32, texture_height: 32 })]);
    runCli(['create_texture', JSON.stringify({ name: 'surf', width: 32, height: 32, fill_color: '#1a202c' })]);
    runCli(['paint_texture', JSON.stringify({ ops: [opObj] })]);
    return exportFirstTex(tag);
  };
  {
    const noiseImg = runSingleTexOp('noise', {
      type: 'noise',
      color: '#8b5a2b',
      color2: '#f6e05e',
      density: 0.2,
      seed: 9,
    });
    const strandsDown = runSingleTexOp('strands_down', {
      type: 'strands',
      color: '#8b5a2b',
      color2: '#f6e05e',
      density: 0.2,
      direction: 'down',
      length: [0.25, 0.45],
      root: 0.125,
      root_color: '#2d1a0b',
      seed: 9,
    });
    const strandsRight = runSingleTexOp('strands_right', {
      type: 'strands',
      color: '#8b5a2b',
      color2: '#f6e05e',
      density: 0.2,
      direction: 'right',
      length: [0.25, 0.45],
      seed: 9,
    });
    const rootPixel = strandsDown.pixelAt(16, 31);
    check(
      'Recheck-5 F1: strands differs from noise on identical seed/colors, honours direction (down vs right), and paints root band',
      !noiseImg.rgba.equals(strandsDown.rgba) &&
        !strandsDown.rgba.equals(strandsRight.rgba) &&
        rootPixel[0] === 0x2d && rootPixel[1] === 0x1a && rootPixel[2] === 0x0b,
      `rootPixel=${JSON.stringify(rootPixel)}`,
    );
  }

  // Probe 3: ellipse filled:true vs filled:false AND rect filled:false outline
  {
    const ellFilled = runSingleTexOp('ell_filled', {
      type: 'ellipse',
      center: [16, 16],
      radius: [8, 8],
      color: '#ff00ff',
      filled: true,
    });
    const ellOutline = runSingleTexOp('ell_outline', {
      type: 'ellipse',
      center: [16, 16],
      radius: [8, 8],
      color: '#ff00ff',
      filled: false,
    });
    const countMagenta = (img) => {
      let n = 0;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const [r, g, b] = img.pixelAt(x, y);
          if (r === 255 && g === 0 && b === 255) n++;
        }
      }
      return n;
    };
    const filledCenter = ellFilled.pixelAt(16, 16);
    const outlineCenter = ellOutline.pixelAt(16, 16);
    check(
      'Recheck-5 F1: ellipse filled:false draws hollow ring (center untouched) distinct from filled:true disc',
      !ellFilled.rgba.equals(ellOutline.rgba) &&
        filledCenter[0] === 255 &&
        outlineCenter[0] === 0x1a &&
        countMagenta(ellFilled) > countMagenta(ellOutline) * 2 &&
        countMagenta(ellOutline) >= 24,
      `filledCount=${countMagenta(ellFilled)}, outlineCount=${countMagenta(ellOutline)}`,
    );

    const rectOutline = runSingleTexOp('rect_outline', {
      type: 'rect',
      from: [4, 4],
      to: [11, 11],
      color: '#00ffff',
      filled: false,
    });
    check(
      'Recheck-5 F1: rect filled:false draws perimeter only and leaves interior untouched',
      rectOutline.pixelAt(4, 4)[1] === 255 && rectOutline.pixelAt(7, 7)[1] === 0x20,
    );
  }

  // Probe 4: gradient space:"face" vs space:"world" across stacked cubes at different Y heights
  {
    const buildStackedAndPaint = (spaceMode) => {
      runCli(['create_project', JSON.stringify({ name: `grad_${spaceMode}`, format: 'bedrock', texture_width: 64, texture_height: 64 })]);
      runCli(['add_cubes', JSON.stringify({
        cubes: [
          { name: 'lower_cube', from: [0, 0, 0], to: [8, 8, 8] },
          { name: 'upper_cube', from: [0, 8, 0], to: [8, 16, 8] },
        ],
      })]);
      runCli(['generate_texture_template', JSON.stringify({ name: 'stack_tex', rearrange_uv: true })]);
      runCli(['paint_texture', JSON.stringify({
        ops: [
          {
            type: 'gradient',
            target: { element: '*', faces: ['north'] },
            space: spaceMode,
            stops: [
              { at: 0, color: '#ffffff' },
              { at: 1, color: '#000000' },
            ],
          },
        ],
      })]);
      const full = exportFirstTex(`grad_full_${spaceMode}`);
      const cropFace = (elName) => {
        const dir = path.join(tmpDir, `crop_${spaceMode}_${elName}`);
        fs.mkdirSync(dir, { recursive: true });
        execFileSync(
          process.execPath,
          [callScript, '--images', dir, 'get_texture', JSON.stringify({ element: elName, face: 'north' })],
          {
            cwd: root,
            env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
            stdio: 'pipe',
          },
        );
        return readPngPixels(path.join(dir, 'get_texture_0.png'));
      };
      return { full, lower: cropFace('lower_cube'), upper: cropFace('upper_cube') };
    };

    const faceGrad = buildStackedAndPaint('face');
    const worldGrad = buildStackedAndPaint('world');
    const avgRed = (img) => {
      let sum = 0;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) sum += img.pixelAt(x, y)[0];
      }
      return sum / (img.width * img.height);
    };
    check(
      'Recheck-5 F1: gradient space:"world" differs from space:"face" and places upper cube in bright half and lower cube in dark half',
      !faceGrad.full.rgba.equals(worldGrad.full.rgba) &&
        Math.abs(avgRed(faceGrad.upper) - avgRed(faceGrad.lower)) < 1 &&
        avgRed(worldGrad.upper) > 170 &&
        avgRed(worldGrad.lower) < 85,
      `face=[${avgRed(faceGrad.upper).toFixed(1)}, ${avgRed(faceGrad.lower).toFixed(1)}] world=[${avgRed(worldGrad.upper).toFixed(1)}, ${avgRed(worldGrad.lower).toFixed(1)}]`,
    );
  }

  // Probe 5: jagged_edge across edge:"top" | "left" | "bottom" | "right" + unsupported layer rejection
  {
    const cutEdge = (edge) => {
      runCli(['create_project', JSON.stringify({ name: `jag_${edge}`, format: 'free', texture_width: 16, texture_height: 16 })]);
      runCli(['create_texture', JSON.stringify({ name: 'card', width: 16, height: 16, fill_color: '#ffffff' })]);
      runCli(['paint_texture', JSON.stringify({
        ops: [{ type: 'jagged_edge', edge, depth: 5, min_depth: 2, tooth_width: 3, mode: 'erase', seed: 5 }],
      })]);
      return exportFirstTex(`jag_${edge}`);
    };
    const jagTop = cutEdge('top');
    const jagLeft = cutEdge('left');
    const jagBottom = cutEdge('bottom');
    const jagRight = cutEdge('right');

    const countTransparentInBand = (img, x0, y0, x1, y1) => {
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (img.pixelAt(x, y)[3] === 0) n++;
        }
      }
      return n;
    };
    check(
      'Recheck-5 F1: jagged_edge honours edge:"top"|"left"|"bottom"|"right" with distinct directional silhouette cuts',
      !jagTop.rgba.equals(jagLeft.rgba) &&
        !jagTop.rgba.equals(jagBottom.rgba) &&
        !jagLeft.rgba.equals(jagRight.rgba) &&
        countTransparentInBand(jagTop, 0, 0, 16, 6) > 16 &&
        countTransparentInBand(jagTop, 0, 10, 16, 16) === 0 &&
        countTransparentInBand(jagLeft, 0, 0, 6, 16) > 16 &&
        countTransparentInBand(jagLeft, 10, 0, 16, 16) === 0 &&
        countTransparentInBand(jagBottom, 0, 10, 16, 16) > 16 &&
        countTransparentInBand(jagBottom, 0, 0, 16, 6) === 0 &&
        countTransparentInBand(jagRight, 10, 0, 16, 16) > 16 &&
        countTransparentInBand(jagRight, 0, 0, 6, 16) === 0,
    );

    const layerUnsupported = spawnSync(
      process.execPath,
      [callScript, 'paint_texture', JSON.stringify({ layer: 'shading', ops: [{ type: 'rect', from: [0, 0], to: [2, 2], color: '#ff0000' }] })],
      {
        cwd: root,
        env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
        encoding: 'utf8',
      },
    );
    check(
      'Recheck-5 F1: headless paint_texture rejects unsupported "layer" option explicitly instead of overwriting base bitmap',
      layerUnsupported.status !== 0 && /Texture layers/i.test(`${layerUnsupported.stdout}\n${layerUnsupported.stderr}`),
    );
  }

  // 9. Recheck-5 F2: Java block coordinate [-16, 32] & rotation [-45, 45] (22.5° step) validation + no artifact left on failure
  {
    // Default 16x16 java_block positive control WITHOUT generate_texture_template
    runCli(['create_project', JSON.stringify({ name: 'valid_pillar', format: 'java_block' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'shaft', from: [2, 0, 2], to: [14, 16, 14], origin: [8, 8, 8], rotation: [0, -22.5, 0] }],
    })]);
    const validPillarOut = path.join(tmpDir, 'valid_pillar.json');
    const validPillarRes = runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: validPillarOut })]);
    const validPillarDoc = JSON.parse(fs.readFileSync(validPillarOut, 'utf8'));
    check(
      'Recheck-5 F2 positive control: default 16x16 java_block with -22.5° rotation exports valid JSON',
      validPillarRes.exported === true &&
        validPillarDoc.elements.length === 1 &&
        validPillarDoc.elements[0].rotation?.angle === -22.5,
    );

    // Exact Recheck-5 F2 reproduction: from:[-20,0,0], to:[40,16,16], rotation:[0,90,0]
    runCli(['create_project', JSON.stringify({ name: 'bad_java_repro', format: 'java_block' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'oversize_rot90', from: [-20, 0, 0], to: [40, 16, 16], rotation: [0, 90, 0] }],
    })]);
    const badHealth = runCli(['validate_model', '{}']);
    check(
      'Recheck-5 F2: validate_model flags out-of-range coordinates and 90° rotation on java_block',
      badHealth.valid === false && Array.isArray(badHealth.java_block_violations) && badHealth.java_block_violations.length >= 2,
      JSON.stringify(badHealth),
    );

    const badSubdir = path.join(tmpDir, 'should_not_exist');
    const badJavaPath = path.join(badSubdir, 'bad_java.json');
    const badExport = spawnSync(
      process.execPath,
      [callScript, 'project_file', JSON.stringify({ action: 'export', format: 'java_block', path: badJavaPath })],
      {
        cwd: root,
        env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
        encoding: 'utf8',
      },
    );
    const badMsg = `${badExport.stdout}\n${badExport.stderr}`;
    check(
      'Recheck-5 F2: invalid java_block export ([-20,0,0]..[40,16,16], rot 90°) fails naming element & limits and creates NO file/dir',
      badExport.status !== 0 &&
        badMsg.includes('oversize_rot90') &&
        badMsg.includes('[-16, 32]') &&
        badMsg.includes('[-45, 45]') &&
        !fs.existsSync(badJavaPath) &&
        !fs.existsSync(badSubdir),
      badMsg,
    );

    // Non-22.5°-step rotation (e.g. 15°) with valid coordinates also fails cleanly
    runCli(['create_project', JSON.stringify({ name: 'bad_java_step', format: 'java_block' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'bad_step_cube', from: [0, 0, 0], to: [16, 16, 16], rotation: [15, 0, 0] }],
    })]);
    const badStepPath = path.join(tmpDir, 'bad_step.json');
    const badStepExport = spawnSync(
      process.execPath,
      [callScript, 'project_file', JSON.stringify({ action: 'export', format: 'java_block', path: badStepPath })],
      {
        cwd: root,
        env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
        encoding: 'utf8',
      },
    );
    check(
      'Recheck-5 F2: java_block rejects non-22.5°-step rotation (15°) and leaves no output file',
      badStepExport.status !== 0 &&
        /bad_step_cube[\s\S]*22\.5/i.test(`${badStepExport.stdout}\n${badStepExport.stderr}`) &&
        !fs.existsSync(badStepPath),
    );
  }

  // 10. Recheck-6 N1 & N2: Java version capability matrix (1.9.0 / 1.21.6 / 1.21.11 / 26.3) + shade / rescale / shade_direction_override
  {
    const runFailCli = (args) =>
      spawnSync(process.execPath, [callScript, ...args], {
        cwd: root,
        env: { ...process.env, BB_BRIDGE_PORT: '19299', BB_PURE_HEADLESS: '1', BB_HEADLESS_STATE_FILE: stateFile },
        encoding: 'utf8',
      });

    // N1(a) & N2 Probe 1: 1.9.0 with rotation:[0,22.5,0], rescale:true, shade:false
    runCli(['create_project', JSON.stringify({ name: 'java_190_props', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.9.0' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{
        name: 'tilted_unshaded',
        from: [2, 0, 2],
        to: [14, 16, 14],
        origin: [8, 8, 8],
        rotation: [0, 22.5, 0],
        rescale: true,
        shade: false,
      }],
    })]);
    const out190Path = path.join(tmpDir, 'java_190_props.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: out190Path })]);
    const out190 = JSON.parse(fs.readFileSync(out190Path, 'utf8'));
    check(
      'Recheck-6 N2 (1.9.0): export retains shade:false and rotation.rescale:true with legacy axis/angle shape',
      out190.format_version === '1.9.0' &&
        out190.elements.length === 1 &&
        out190.elements[0].shade === false &&
        out190.elements[0].rotation?.axis === 'y' &&
        out190.elements[0].rotation?.angle === 22.5 &&
        out190.elements[0].rotation?.rescale === true &&
        !('x' in (out190.elements[0].rotation || {})) &&
        !('shade_direction_override' in out190.elements[0]),
      JSON.stringify(out190.elements[0]),
    );

    // 1.9.0 negative: multi-axis [22.5, 22.5, 0] rejected
    runCli(['create_project', JSON.stringify({ name: 'java_190_multi', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.9.0' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'multi_190', from: [0, 0, 0], to: [16, 16, 16], rotation: [22.5, 22.5, 0] }],
    })]);
    const bad190MultiPath = path.join(tmpDir, 'bad_190_multi.json');
    const bad190Multi = runFailCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: bad190MultiPath })]);
    check(
      'Recheck-6 N1 (1.9.0): multi-axis rotation [22.5, 22.5, 0] is rejected and creates no file',
      bad190Multi.status !== 0 &&
        /multi-axis rotation/i.test(`${bad190Multi.stdout}\n${bad190Multi.stderr}`) &&
        !fs.existsSync(bad190MultiPath),
    );

    // N1(b): 1.21.6 positive — arbitrary 15° single-axis rotation within [-45, 45] succeeds as legacy axis/angle
    runCli(['create_project', JSON.stringify({ name: 'java_1216_ok', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.21.6' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{
        name: 'arbitrary_15deg',
        from: [1, 0, 1],
        to: [15, 16, 15],
        origin: [8, 8, 8],
        rotation: [15, 0, 0],
        rescale: true,
        shade: false,
      }],
    })]);
    const health1216 = runCli(['validate_model', '{}']);
    const out1216Path = path.join(tmpDir, 'java_1216_ok.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: out1216Path })]);
    const out1216 = JSON.parse(fs.readFileSync(out1216Path, 'utf8'));
    check(
      'Recheck-6 N1 & N2 (1.21.6): arbitrary 15° single-axis rotation succeeds as legacy axis/angle with rescale:true and shade:false',
      health1216.valid === true &&
        out1216.format_version === '1.21.6' &&
        out1216.elements.length === 1 &&
        out1216.elements[0].shade === false &&
        out1216.elements[0].rotation?.axis === 'x' &&
        out1216.elements[0].rotation?.angle === 15 &&
        out1216.elements[0].rotation?.rescale === true &&
        !('x' in (out1216.elements[0].rotation || {})),
      JSON.stringify(out1216.elements[0]),
    );

    // N1(b) negative 1: 1.21.6 rejects 50° (> 45°)
    runCli(['create_project', JSON.stringify({ name: 'java_1216_50deg', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.21.6' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'too_steep_50', from: [0, 0, 0], to: [16, 16, 16], rotation: [50, 0, 0] }],
    })]);
    const bad1216SteepHealth = runCli(['validate_model', '{}']);
    const bad1216SteepPath = path.join(tmpDir, 'bad_1216_50.json');
    const bad1216Steep = runFailCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: bad1216SteepPath })]);
    check(
      'Recheck-6 N1 (1.21.6): 50° rotation (> ±45°) is rejected by validate_model and export_model without writing a file',
      bad1216SteepHealth.valid === false &&
        bad1216Steep.status !== 0 &&
        /too_steep_50[\s\S]*\[-45, 45\]/i.test(`${bad1216Steep.stdout}\n${bad1216Steep.stderr}`) &&
        !fs.existsSync(bad1216SteepPath),
    );

    // N1(b) negative 2: 1.21.6 rejects multi-axis [15, 10, 0]
    runCli(['create_project', JSON.stringify({ name: 'java_1216_multi', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.21.6' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'multi_1216', from: [0, 0, 0], to: [16, 16, 16], rotation: [15, 10, 0] }],
    })]);
    const bad1216MultiPath = path.join(tmpDir, 'bad_1216_multi.json');
    const bad1216Multi = runFailCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: bad1216MultiPath })]);
    check(
      'Recheck-6 N1 (1.21.6): multi-axis rotation [15, 10, 0] is rejected without writing a file',
      bad1216Multi.status !== 0 &&
        /multi_1216[\s\S]*one rotation axis/i.test(`${bad1216Multi.stdout}\n${bad1216Multi.stderr}`) &&
        !fs.existsSync(bad1216MultiPath),
    );

    // N1(c): 1.21.11 accepts multi-axis and >45° rotation using x/y/z + retains shade:false & rescale:true, while rejecting shade_direction_override
    runCli(['create_project', JSON.stringify({ name: 'java_12111_ok', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.21.11' })]);
    const bad12111ShadeDir = runFailCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'premature_override', from: [0, 0, 0], to: [16, 16, 16], shade_direction_override: 'up' }],
    })]);
    check(
      'Recheck-6 N2 (1.21.11): non-empty shade_direction_override is explicitly rejected before 26.3',
      bad12111ShadeDir.status !== 0 && /26\.3/i.test(`${bad12111ShadeDir.stdout}\n${bad12111ShadeDir.stderr}`),
    );

    runCli(['add_cubes', JSON.stringify({
      cubes: [
        { name: 'multi_xyz', from: [2, 2, 2], to: [14, 14, 14], origin: [8, 8, 8], rotation: [15, 30, -10] },
        { name: 'wide_60deg', from: [4, 0, 4], to: [12, 16, 12], origin: [8, 8, 8], rotation: [0, 60, 0], rescale: true, shade: false },
      ],
    })]);
    const out12111Path = path.join(tmpDir, 'java_12111_ok.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: out12111Path })]);
    const out12111 = JSON.parse(fs.readFileSync(out12111Path, 'utf8'));
    check(
      'Recheck-6 N1 & N2 (1.21.11): multi-axis [15,30,-10] and 60° rotations export x/y/z representation with rescale:true and shade:false',
      out12111.format_version === '1.21.11' &&
        out12111.elements.length === 2 &&
        out12111.elements[0].rotation?.x === 15 &&
        out12111.elements[0].rotation?.y === 30 &&
        out12111.elements[0].rotation?.z === -10 &&
        !('axis' in (out12111.elements[0].rotation || {})) &&
        out12111.elements[1].shade === false &&
        out12111.elements[1].rotation?.y === 60 &&
        out12111.elements[1].rotation?.rescale === true,
      JSON.stringify(out12111.elements),
    );

    // N2 Probe 2 (26.3): shade_direction_override:"up", rescale:true, update_elements, .bbmodel round-trip, and explicit shade:false rejection
    runCli(['create_project', JSON.stringify({ name: 'java_263_ok', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '26.3' })]);
    const bad263LegacyShade = runFailCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'legacy_shade_cube', from: [0, 0, 0], to: [16, 16, 16], shade: false }],
    })]);
    check(
      'Recheck-6 N2 (26.3): deprecated shade:false is explicitly rejected on 26.3 instead of silently dropped',
      bad263LegacyShade.status !== 0 &&
        /shade_direction_override/i.test(`${bad263LegacyShade.stdout}\n${bad263LegacyShade.stderr}`),
    );

    runCli(['add_cubes', JSON.stringify({
      cubes: [
        { name: 'cap_up', from: [0, 8, 0], to: [16, 16, 16], shade_direction_override: 'up' },
        { name: 'beam_263', from: [4, 0, 4], to: [12, 8, 12], origin: [8, 4, 8], rotation: [12, -55, 5], rescale: true, shade_direction_override: 'east' },
      ],
    })]);
    const out263Path = path.join(tmpDir, 'java_263_ok.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: out263Path })]);
    const out263 = JSON.parse(fs.readFileSync(out263Path, 'utf8'));
    check(
      'Recheck-6 N2 (26.3): export emits shade_direction_override:"up"/"east" and x/y/z rotation.rescale:true without legacy shade',
      out263.format_version === '26.3' &&
        out263.elements.length === 2 &&
        out263.elements[0].shade_direction_override === 'up' &&
        !('shade' in out263.elements[0]) &&
        out263.elements[1].shade_direction_override === 'east' &&
        out263.elements[1].rotation?.x === 12 &&
        out263.elements[1].rotation?.y === -55 &&
        out263.elements[1].rotation?.z === 5 &&
        out263.elements[1].rotation?.rescale === true,
      JSON.stringify(out263.elements),
    );

    // Verify update_elements + .bbmodel save/open round-trip preserves shade_direction_override & rescale
    runCli(['update_elements', JSON.stringify({
      elements: [{ id: 'cap_up', shade_direction_override: 'north', rescale: true }],
    })]);
    const bb263Path = path.join(tmpDir, 'java_263_roundtrip.bbmodel');
    runCli(['project_file', JSON.stringify({ action: 'save', path: bb263Path })]);
    runCli(['project_file', JSON.stringify({ action: 'close', force: true })]);
    runCli(['project_file', JSON.stringify({ action: 'open', path: bb263Path })]);
    const out263RtPath = path.join(tmpDir, 'java_263_roundtrip.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: out263RtPath })]);
    const out263Rt = JSON.parse(fs.readFileSync(out263RtPath, 'utf8'));
    check(
      'Recheck-6 N2: update_elements and .bbmodel save/open round-trip preserve java_block_version, shade_direction_override, and rescale',
      out263Rt.format_version === '26.3' &&
        out263Rt.elements[0].shade_direction_override === 'north' &&
        out263Rt.elements[0].rotation?.rescale === true &&
        out263Rt.elements[1].shade_direction_override === 'east' &&
        out263Rt.elements[1].rotation?.rescale === true,
      JSON.stringify(out263Rt.elements),
    );

    // Cross-version upgrade guard: setting shade:false on 1.21.6 and later switching java_block_version to 26.3 rejects on export
    runCli(['create_project', JSON.stringify({ name: 'upgrade_guard', format: 'java_block' })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '1.21.6' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'old_unshaded', from: [0, 0, 0], to: [16, 16, 16], shade: false }],
    })]);
    runCli(['set_project_settings', JSON.stringify({ java_block_version: '26.3' })]);
    const upgradeGuardPath = path.join(tmpDir, 'upgrade_guard.json');
    const upgradeGuardExport = runFailCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: upgradeGuardPath })]);
    check(
      'Recheck-6 N2: upgrading a shade:false project from 1.21.6 to 26.3 fails export explicitly rather than silently dropping shade:false',
      upgradeGuardExport.status !== 0 &&
        /old_unshaded[\s\S]*shade_direction_override/i.test(`${upgradeGuardExport.stdout}\n${upgradeGuardExport.stderr}`) &&
        !fs.existsSync(upgradeGuardPath),
    );
  }

  // 11. Recheck-7 N3: Java texture map names match emitted PNG files (single custom-named texture, multi-texture, resource-pack & namespace layouts)
  {
    const listPngFilesRecursive = (dir) => {
      const out = [];
      if (!fs.existsSync(dir)) return out;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listPngFilesRecursive(full));
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) out.push(full);
      }
      return out.sort();
    };

    const resolveJavaSpriteFromModel = (modelJsonPath, rawTexVal) => {
      const sprite = typeof rawTexVal === 'string' ? rawTexVal : rawTexVal?.sprite;
      if (typeof sprite !== 'string' || !sprite) return null;
      const colon = sprite.indexOf(':');
      const ns = colon >= 0 ? sprite.slice(0, colon) : 'minecraft';
      const rel = colon >= 0 ? sprite.slice(colon + 1) : sprite;
      const modelDir = path.dirname(path.resolve(modelJsonPath));
      const parsed = path.parse(modelDir);
      const segs = modelDir.slice(parsed.root.length).split(path.sep).filter(Boolean);
      for (let i = segs.length - 3; i >= 0; i--) {
        if (segs[i] === 'assets' && segs[i + 2] === 'models') {
          const assetsRoot = path.join(parsed.root, ...segs.slice(0, i + 1));
          return path.join(assetsRoot, ns, 'textures', ...rel.split('/')) + '.png';
        }
      }
      if (ns === 'minecraft') {
        return path.join(modelDir, 'textures', ...rel.split('/')) + '.png';
      }
      return path.join(modelDir, 'assets', ns, 'textures', ...rel.split('/')) + '.png';
    };

    const sameRgba = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

    // Probe 1 (Exact N3 Case 1): single texture named "lamp_skin", exported to "lamp_model_single.json"
    const n3SingleDir = path.join(tmpDir, 'n3_single');
    runCli(['create_project', JSON.stringify({ name: 'lamp_proj', format: 'java_block', texture_width: 16, texture_height: 16 })]);
    runCli(['create_texture', JSON.stringify({ name: 'lamp_skin', width: 16, height: 16, fill_color: '#ffaa22' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'lamp_body', from: [4, 0, 4], to: [12, 12, 12] }],
    })]);
    const singleJsonPath = path.join(n3SingleDir, 'lamp_model_single.json');
    const singleExportRes = runCli(['project_file', JSON.stringify({
      action: 'export',
      format: 'java_block',
      path: singleJsonPath,
    })]);
    const singleDoc = JSON.parse(fs.readFileSync(singleJsonPath, 'utf8'));
    const singlePngFiles = listPngFilesRecursive(n3SingleDir);
    const singleExpectedPng = path.join(n3SingleDir, 'textures', 'block', 'lamp_skin.png');
    const singleResolvedPaths = Object.values(singleDoc.textures || {}).map((v) => resolveJavaSpriteFromModel(singleJsonPath, v));
    const singleImg = readPngPixels(singleExpectedPng);
    check(
      'Recheck-7 N3 (single custom texture): lamp_model_single.json maps "0" & "particle" to "block/lamp_skin" and emits matching textures/block/lamp_skin.png with exact pixels (no orphan lamp_model_single.png)',
      singleExportRes.exported === true &&
        singleDoc.textures?.['0'] === 'block/lamp_skin' &&
        singleDoc.textures?.particle === 'block/lamp_skin' &&
        singlePngFiles.length === 1 &&
        singlePngFiles[0] === singleExpectedPng &&
        !fs.existsSync(path.join(n3SingleDir, 'lamp_model_single.png')) &&
        singleResolvedPaths.every((p) => p === singleExpectedPng && fs.existsSync(p)) &&
        singleImg.width === 16 &&
        singleImg.height === 16 &&
        sameRgba(singleImg.pixelAt(8, 8), [255, 170, 34, 255]),
      JSON.stringify({ singleExportRes, textures: singleDoc.textures, singlePngFiles }),
    );

    // Probe 2 (Exact N3 Case 2): two textures "gold_glass" & "wood_base" exported to "multi_tex_block.json" + apply_texture + per-face paint_faces
    const n3MultiDir = path.join(tmpDir, 'n3_multi');
    runCli(['create_project', JSON.stringify({ name: 'multi_tex_block', format: 'java_block', texture_width: 16, texture_height: 16 })]);
    runCli(['create_texture', JSON.stringify({
      name: 'gold_glass',
      width: 16,
      height: 16,
      fill_color: '#102030',
      force_translucent: true,
    })]);
    runCli(['create_texture', JSON.stringify({
      name: 'wood_base',
      width: 16,
      height: 16,
      fill_color: '#302010',
      particle: true,
    })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [
        { name: 'glass_cage', from: [3, 4, 3], to: [13, 14, 13] },
        { name: 'oak_plinth', from: [2, 0, 2], to: [14, 4, 14] },
      ],
    })]);
    runCli(['apply_texture', JSON.stringify({ texture: 'gold_glass', elements: ['glass_cage'] })]);
    runCli(['apply_texture', JSON.stringify({ texture: 'wood_base', elements: ['oak_plinth'] })]);
    const multiPaintRes = runCli(['paint_faces', JSON.stringify({
      targets: [
        { element: 'glass_cage', faces: 'all', color: '#ffd700' },
        { element: 'oak_plinth', faces: 'all', color: '#8b4513' },
      ],
    })]);
    const multiJsonPath = path.join(n3MultiDir, 'multi_tex_block.json');
    const multiExportRes = runCli(['project_file', JSON.stringify({
      action: 'export',
      format: 'java_block',
      path: multiJsonPath,
    })]);
    const multiDoc = JSON.parse(fs.readFileSync(multiJsonPath, 'utf8'));
    const multiPngFiles = listPngFilesRecursive(n3MultiDir);
    const goldPngPath = path.join(n3MultiDir, 'textures', 'block', 'gold_glass.png');
    const woodPngPath = path.join(n3MultiDir, 'textures', 'block', 'wood_base.png');
    const allMultiEntriesResolve = Object.entries(multiDoc.textures || {}).every(([, val]) => {
      const resolved = resolveJavaSpriteFromModel(multiJsonPath, val);
      return Boolean(resolved && fs.existsSync(resolved));
    });
    const allFaceRefsValid = multiDoc.elements.every((el) =>
      Object.values(el.faces).every((f) => {
        const key = String(f.texture || '').replace(/^#/, '');
        return key in (multiDoc.textures || {});
      }),
    );
    const goldImg = readPngPixels(goldPngPath);
    const woodImg = readPngPixels(woodPngPath);
    check(
      'Recheck-7 N3 (multi-texture Java export): emits both gold_glass.png & wood_base.png matching doc.textures, preserves #0/#1 face bindings, force_translucent, string particle, and distinct per-texture painted pixels',
      multiExportRes.exported === true &&
        multiPaintRes.painted_faces === 12 &&
        multiDoc.textures?.['0']?.sprite === 'block/gold_glass' &&
        multiDoc.textures?.['0']?.force_translucent === true &&
        multiDoc.textures?.['1'] === 'block/wood_base' &&
        multiDoc.textures?.particle === 'block/wood_base' &&
        multiDoc.elements[0].faces.north.texture === '#0' &&
        multiDoc.elements[1].faces.north.texture === '#1' &&
        allMultiEntriesResolve &&
        allFaceRefsValid &&
        multiPngFiles.length === 2 &&
        multiPngFiles.includes(goldPngPath) &&
        multiPngFiles.includes(woodPngPath) &&
        !fs.existsSync(path.join(n3MultiDir, 'multi_tex_block.png')) &&
        sameRgba(goldImg.pixelAt(8, 6), [255, 215, 0, 255]) &&
        sameRgba(woodImg.pixelAt(8, 8), [139, 69, 19, 255]),
      JSON.stringify({ multiExportRes, textures: multiDoc.textures, multiPngFiles }),
    );

    // Probe 3: Full Minecraft Java resource-pack layout (assets/<ns>/models/block/...) + custom namespace + item/... + .bbmodel round-trip
    const n3RpRoot = path.join(tmpDir, 'n3_resourcepack');
    runCli(['create_project', JSON.stringify({ name: 'rp_lantern', format: 'java_block', texture_width: 16, texture_height: 16 })]);
    runCli(['create_texture', JSON.stringify({ name: 'lanternmod:block/amber_lens', width: 16, height: 16, fill_color: '#ff8800' })]);
    runCli(['create_texture', JSON.stringify({ name: 'item/iron_chain', width: 16, height: 16, fill_color: '#a0aec0' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [
        {
          name: 'lens',
          from: [4, 2, 4],
          to: [12, 10, 12],
          faces: {
            north: { texture: '#0' },
            south: { texture: '#0' },
            east: { texture: '#0' },
            west: { texture: '#0' },
            up: { texture: '#0' },
            down: { texture: '#0' },
          },
        },
        {
          name: 'chain',
          from: [7, 10, 7],
          to: [9, 16, 9],
          faces: {
            north: { texture: 'item/iron_chain' },
            south: { texture: 'item/iron_chain' },
            east: { texture: 'item/iron_chain' },
            west: { texture: 'item/iron_chain' },
            up: { texture: 'item/iron_chain' },
            down: { texture: 'item/iron_chain' },
          },
        },
      ],
    })]);
    const rpBbmodelPath = path.join(tmpDir, 'n3_rp_roundtrip.bbmodel');
    runCli(['project_file', JSON.stringify({ action: 'save', path: rpBbmodelPath })]);
    runCli(['project_file', JSON.stringify({ action: 'close', force: true })]);
    runCli(['project_file', JSON.stringify({ action: 'open', path: rpBbmodelPath })]);

    const rpModelPath = path.join(n3RpRoot, 'assets', 'lanternmod', 'models', 'block', 'rp_lantern.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: rpModelPath })]);
    const rpDoc = JSON.parse(fs.readFileSync(rpModelPath, 'utf8'));
    const rpPngFiles = listPngFilesRecursive(n3RpRoot);
    const expectedLensPng = path.join(n3RpRoot, 'assets', 'lanternmod', 'textures', 'block', 'amber_lens.png');
    const expectedChainPng = path.join(n3RpRoot, 'assets', 'minecraft', 'textures', 'item', 'iron_chain.png');
    const lensImg = readPngPixels(expectedLensPng);
    const chainImg = readPngPixels(expectedChainPng);
    check(
      'Recheck-7 N3 (resource-pack layout & custom namespace + .bbmodel round-trip): resolves assets/<ns>/textures/... for every namespace and folder',
      rpDoc.textures?.['0'] === 'lanternmod:block/amber_lens' &&
        rpDoc.textures?.['1'] === 'item/iron_chain' &&
        rpDoc.elements[0].faces.north.texture === '#0' &&
        rpDoc.elements[1].faces.north.texture === '#1' &&
        rpPngFiles.length === 2 &&
        rpPngFiles.includes(expectedLensPng) &&
        rpPngFiles.includes(expectedChainPng) &&
        Object.values(rpDoc.textures).every((v) => fs.existsSync(resolveJavaSpriteFromModel(rpModelPath, v))) &&
        sameRgba(lensImg.pixelAt(4, 4), [255, 136, 0, 255]) &&
        sameRgba(chainImg.pixelAt(4, 4), [160, 174, 192, 255]),
      JSON.stringify({ textures: rpDoc.textures, rpPngFiles }),
    );

    // Probe 4: Duplicate texture name deduplication + path-traversal sanitization
    const n3DedupDir = path.join(tmpDir, 'n3_dedup');
    runCli(['create_project', JSON.stringify({ name: 'dedup_block', format: 'java_block', texture_width: 16, texture_height: 16 })]);
    runCli(['create_texture', JSON.stringify({ name: 'panel', width: 16, height: 16, fill_color: '#ff0000' })]);
    runCli(['create_texture', JSON.stringify({ name: 'panel', width: 16, height: 16, fill_color: '#00ff00' })]);
    runCli(['create_texture', JSON.stringify({ name: '../../escape_attempt', width: 16, height: 16, fill_color: '#0000ff' })]);
    runCli(['add_cubes', JSON.stringify({
      cubes: [{ name: 'cube_all', from: [0, 0, 0], to: [16, 16, 16] }],
    })]);
    const dedupJsonPath = path.join(n3DedupDir, 'dedup_block.json');
    runCli(['project_file', JSON.stringify({ action: 'export', format: 'java_block', path: dedupJsonPath })]);
    const dedupDoc = JSON.parse(fs.readFileSync(dedupJsonPath, 'utf8'));
    const dedupPngs = listPngFilesRecursive(n3DedupDir);
    const p0 = resolveJavaSpriteFromModel(dedupJsonPath, dedupDoc.textures['0']);
    const p1 = resolveJavaSpriteFromModel(dedupJsonPath, dedupDoc.textures['1']);
    const p2 = resolveJavaSpriteFromModel(dedupJsonPath, dedupDoc.textures['2']);
    check(
      'Recheck-7 N3 (collision deduplication & traversal safety): duplicate texture names get distinct sprites/PNGs without clobbering pixels and "../" segments stay inside textures/',
      dedupDoc.textures['0'] === 'block/panel' &&
        dedupDoc.textures['1'] === 'block/panel_1' &&
        dedupDoc.textures['2'] === 'block/escape_attempt' &&
        dedupPngs.length === 3 &&
        p0.startsWith(n3DedupDir + path.sep) &&
        p1.startsWith(n3DedupDir + path.sep) &&
        p2.startsWith(n3DedupDir + path.sep) &&
        sameRgba(readPngPixels(p0).pixelAt(0, 0), [255, 0, 0, 255]) &&
        sameRgba(readPngPixels(p1).pixelAt(0, 0), [0, 255, 0, 255]) &&
        sameRgba(readPngPixels(p2).pixelAt(0, 0), [0, 0, 255, 255]),
      JSON.stringify({ textures: dedupDoc.textures, dedupPngs }),
    );
  }
} catch (err) {
  console.error('HEADLESS AI TEST ERROR:', err);
  failures++;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} headless AI check(s) FAILED` : '\nALL HEADLESS AI CLI CHECKS PASSED');
process.exit(failures ? 1 : 0);
