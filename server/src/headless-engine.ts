// Pure-Node Headless Modeling, Texturing, Animation & Validation Engine (`BB_PURE_HEADLESS=1`).
//
// Allows AI agents, CLI scripts (`scripts/call-tool.mjs`), and CI pipelines to run
// BlockBenchLocal's core modeling, UV packing, RGBA PNG painting, keyframe animation,
// OBB geometry validation, and `.bbmodel` / `.geo.json` / `.animation.json` export tools
// with ZERO browser, ZERO Electron, and ZERO WebGL required.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';

export const pureHeadlessEnabled = /^(1|true|yes|on)$/i.test(process.env.BB_PURE_HEADLESS ?? '');

type Vec3 = [number, number, number];
type AnimScalar = number | string;
type AnimVec3 = [AnimScalar, AnimScalar, AnimScalar];

function sanitizeSlug(raw: string, fallback = 'model'): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

export function normalizeGeometryIdentifier(rawId: string | undefined, fallbackName: string): string {
  const trimmed = String(rawId || '').trim();
  const body = trimmed.replace(/^geometry\./i, '');
  const segments = body
    .split('.')
    .map((s) => sanitizeSlug(s, ''))
    .filter(Boolean);
  if (segments.length === 0) {
    return `geometry.${sanitizeSlug(fallbackName, 'model')}`;
  }
  return `geometry.${segments.join('.')}`;
}

export function normalizeAnimationIdentifier(rawName: string | undefined, projectName: string): string {
  const trimmed = String(rawName || '').trim();
  if (/^animation\./i.test(trimmed)) {
    const rest = trimmed.replace(/^animation\./i, '');
    const segments = rest
      .split('.')
      .map((s) => sanitizeSlug(s, ''))
      .filter(Boolean);
    if (segments.length > 0) {
      return `animation.${segments.join('.')}`;
    }
  }
  const proj = sanitizeSlug(projectName, 'model');
  const clipSegments = trimmed
    .split('.')
    .map((s) => sanitizeSlug(s, ''))
    .filter(Boolean);
  const clip = clipSegments.length > 0 ? clipSegments.join('.') : 'idle';
  return `animation.${proj}.${clip}`;
}

function parseAnimScalar(v: unknown): AnimScalar {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return 0;
    const n = Number(t);
    return Number.isFinite(n) ? n : t;
  }
  return 0;
}

function parseAnimVec3(raw: unknown): AnimVec3 {
  if (Array.isArray(raw)) {
    return [parseAnimScalar(raw[0]), parseAnimScalar(raw[1]), parseAnimScalar(raw[2])];
  }
  if (typeof raw === 'number' || typeof raw === 'string') {
    const s = parseAnimScalar(raw);
    return [s, s, s];
  }
  return [0, 0, 0];
}

interface FaceUv {
  uv: [number, number, number, number];
  texture?: number | null;
  rotation?: number;
}

interface HeadlessCube {
  uuid: string;
  type: 'cube' | 'plane' | 'locator';
  name: string;
  parent: string | null; // group name or uuid
  from: Vec3;
  to: Vec3;
  origin: Vec3;
  rotation: Vec3;
  inflate: number;
  mirror_uv: boolean;
  box_uv: boolean;
  uv_offset: [number, number];
  visibility: boolean;
  faces: Record<string, FaceUv>;
}

interface HeadlessGroup {
  uuid: string;
  name: string;
  parent: string | null;
  origin: Vec3;
  rotation: Vec3;
  visibility: boolean;
}

interface HeadlessTexture {
  uuid: string;
  id: string;
  name: string;
  width: number;
  height: number;
  rgba: Buffer; // width * height * 4
}

interface HeadlessKeyframe {
  uuid: string;
  bone: string;
  channel: 'rotation' | 'position' | 'scale';
  time: number;
  values: AnimVec3;
  interpolation: string;
}

interface HeadlessAnimation {
  uuid: string;
  name: string;
  length: number;
  loop: 'once' | 'hold' | 'loop';
  snapping: number;
  keyframes: HeadlessKeyframe[];
}

interface HeadlessProject {
  name: string;
  format: string;
  model_identifier: string;
  texture_width: number;
  texture_height: number;
  groups: HeadlessGroup[];
  elements: HeadlessCube[];
  textures: HeadlessTexture[];
  animations: HeadlessAnimation[];
  selected: string[];
}

let currentProject: HeadlessProject | null = null;
let loadedFromDisk = false;

// ───────────────────── Pure-JS CRC32 & RGBA PNG Codec ─────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function encodeRgbaPng(width: number, height: number, rgba: Buffer): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodeRgbaPng(png: Buffer): { width: number; height: number; rgba: Buffer } {
  if (png.length < 24 || png[0] !== 137 || png[1] !== 80 || png[2] !== 78 || png[3] !== 71) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatParts: Buffer[] = [];

  while (offset + 8 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      colorType = data[9];
      if (depth !== 8 || (colorType !== 6 && colorType !== 2)) {
        // Fallback blank buffer if indexed/grayscale
        return { width, height, rgba: Buffer.alloc(width * height * 4, 255) };
      }
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = width * channels;
  const unfiltered = Buffer.alloc(width * height * channels);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const srcStart = y * (rowBytes + 1) + 1;
    const dstStart = y * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const xByte = raw[srcStart + i];
      const left = i >= channels ? unfiltered[dstStart + i - channels] : 0;
      const up = y > 0 ? unfiltered[dstStart - rowBytes + i] : 0;
      const upLeft = (y > 0 && i >= channels) ? unfiltered[dstStart - rowBytes + i - channels] : 0;
      let val = xByte;
      if (filter === 1) val = (xByte + left) & 0xff;
      else if (filter === 2) val = (xByte + up) & 0xff;
      else if (filter === 3) val = (xByte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (xByte + paethPredictor(left, up, upLeft)) & 0xff;
      unfiltered[dstStart + i] = val;
    }
  }

  if (channels === 4) {
    return { width, height, rgba: unfiltered };
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    rgba[p * 4] = unfiltered[p * 3];
    rgba[p * 4 + 1] = unfiltered[p * 3 + 1];
    rgba[p * 4 + 2] = unfiltered[p * 3 + 2];
    rgba[p * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

function parseColor(hexOrCss: string | undefined): [number, number, number, number] {
  if (!hexOrCss) return [255, 255, 255, 255];
  const raw = String(hexOrCss).trim();
  const rgbMatch = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    const a = rgbMatch[4] !== undefined ? Math.max(0, Math.min(255, Math.round(Number(rgbMatch[4]) * (Number(rgbMatch[4]) <= 1 ? 255 : 1)))) : 255;
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
      a,
    ];
  }
  const s = raw.replace(/^#/, '');
  if (s.length === 3) {
    return [
      parseInt(s[0] + s[0], 16) || 0,
      parseInt(s[1] + s[1], 16) || 0,
      parseInt(s[2] + s[2], 16) || 0,
      255,
    ];
  }
  if (s.length === 6) {
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
      255,
    ];
  }
  if (s.length === 8) {
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
      parseInt(s.slice(6, 8), 16) || 255,
    ];
  }
  return [200, 200, 200, 255];
}

function setPixel(tex: HeadlessTexture, x: number, y: number, rgba: [number, number, number, number]) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= tex.width || iy >= tex.height) return;
  const off = (iy * tex.width + ix) * 4;
  tex.rgba[off] = rgba[0];
  tex.rgba[off + 1] = rgba[1];
  tex.rgba[off + 2] = rgba[2];
  tex.rgba[off + 3] = rgba[3];
}

function fillRect(tex: HeadlessTexture, x0: number, y0: number, w: number, h: number, rgba: [number, number, number, number]) {
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(tex.width, Math.ceil(x0 + w));
  const ey = Math.min(tex.height, Math.ceil(y0 + h));
  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      setPixel(tex, x, y, rgba);
    }
  }
}

// ───────────────────── Persistence Across CLI Invocations ─────────────────────

function getStateFilePath(): string | null {
  return process.env.BB_HEADLESS_STATE_FILE || null;
}

function loadStateIfNeeded() {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  const statePath = getStateFilePath();
  if (!statePath || !fs.existsSync(statePath)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (!raw || !raw.name) return;
    currentProject = {
      ...raw,
      textures: (raw.textures || []).map((t: any) => ({
        ...t,
        rgba: Buffer.from(t.rgba_b64 || '', 'base64'),
      })),
    };
  } catch {
    // Ignore corrupt state file
  }
}

function saveStateIfNeeded() {
  const statePath = getStateFilePath();
  if (!statePath) return;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  if (!currentProject) {
    if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
    return;
  }
  const serializable = {
    ...currentProject,
    textures: currentProject.textures.map((t) => ({
      uuid: t.uuid,
      id: t.id,
      name: t.name,
      width: t.width,
      height: t.height,
      rgba_b64: t.rgba.toString('base64'),
    })),
  };
  fs.writeFileSync(statePath, JSON.stringify(serializable));
}

function mustProject(): HeadlessProject {
  loadStateIfNeeded();
  if (!currentProject) {
    throw new Error('No project is open in headless mode. Call create_project or project_file (action: "open") first.');
  }
  return currentProject;
}

function resolveDiskPath(rawPath: string): string {
  if (!rawPath) throw new Error('Path is required');
  if (rawPath.startsWith('/workspace/output/')) {
    const outRoot = process.env.BB_OUTPUT_DIR || path.resolve(process.cwd(), 'output');
    return path.resolve(outRoot, rawPath.slice('/workspace/output/'.length));
  }
  if (rawPath.startsWith('/workspace/examples/')) {
    return path.resolve(process.cwd(), 'examples', rawPath.slice('/workspace/examples/'.length));
  }
  return path.resolve(process.cwd(), rawPath);
}

// ───────────────────── Box-UV & Per-Face UV Calculation ─────────────────────

function computeDefaultFaces(from: Vec3, to: Vec3, u0: number, v0: number): Record<string, FaceUv> {
  const dx = Math.max(1, Math.round(Math.abs(to[0] - from[0])));
  const dy = Math.max(1, Math.round(Math.abs(to[1] - from[1])));
  const dz = Math.max(1, Math.round(Math.abs(to[2] - from[2])));
  return {
    north: { uv: [u0 + dz, v0 + dz, u0 + dz + dx, v0 + dz + dy], texture: 0 },
    east: { uv: [u0, v0 + dz, u0 + dz, v0 + dz + dy], texture: 0 },
    south: { uv: [u0 + dz * 2 + dx, v0 + dz, u0 + dz * 2 + dx * 2, v0 + dz + dy], texture: 0 },
    west: { uv: [u0 + dz + dx, v0 + dz, u0 + dz * 2 + dx, v0 + dz + dy], texture: 0 },
    up: { uv: [u0 + dz + dx, v0 + dz, u0 + dz, v0], texture: 0 },
    down: { uv: [u0 + dz + dx * 2, v0, u0 + dz + dx, v0 + dz], texture: 0 },
  };
}

// ───────────────────── OBB Separating Axis Theorem (SAT) Math ─────────────────────

interface Obb3 {
  name: string;
  center: Vec3;
  axes: [Vec3, Vec3, Vec3];
  half: Vec3;
}

function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function rotZyx(deg: Vec3): [Vec3, Vec3, Vec3] {
  const [rx, ry, rz] = deg.map(degToRad);
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // Intrinsic Z * Y * X columns
  const col0: Vec3 = [cz * cy, sz * cy, -sy];
  const col1: Vec3 = [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx];
  const col2: Vec3 = [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx];
  return [col0, col1, col2];
}

function matVec(cols: [Vec3, Vec3, Vec3], v: Vec3): Vec3 {
  return [
    cols[0][0] * v[0] + cols[1][0] * v[1] + cols[2][0] * v[2],
    cols[0][1] * v[0] + cols[1][1] * v[1] + cols[2][1] * v[2],
    cols[0][2] * v[0] + cols[1][2] * v[1] + cols[2][2] * v[2],
  ];
}

function cubeToObb(cube: HeadlessCube): Obb3 {
  const inf = cube.inflate || 0;
  const min: Vec3 = [
    Math.min(cube.from[0], cube.to[0]) - inf,
    Math.min(cube.from[1], cube.to[1]) - inf,
    Math.min(cube.from[2], cube.to[2]) - inf,
  ];
  const max: Vec3 = [
    Math.max(cube.from[0], cube.to[0]) + inf,
    Math.max(cube.from[1], cube.to[1]) + inf,
    Math.max(cube.from[2], cube.to[2]) + inf,
  ];
  const half: Vec3 = [
    (max[0] - min[0]) * 0.5,
    (max[1] - min[1]) * 0.5,
    (max[2] - min[2]) * 0.5,
  ];
  const localMid: Vec3 = [
    (min[0] + max[0]) * 0.5 - cube.origin[0],
    (min[1] + max[1]) * 0.5 - cube.origin[1],
    (min[2] + max[2]) * 0.5 - cube.origin[2],
  ];
  const axes = rotZyx(cube.rotation || [0, 0, 0]);
  const rotatedMid = matVec(axes, localMid);
  const center: Vec3 = [
    cube.origin[0] + rotatedMid[0],
    cube.origin[1] + rotatedMid[1],
    cube.origin[2] + rotatedMid[2],
  ];
  return { name: cube.name, center, axes, half };
}

function obbPenetration(a: Obb3, b: Obb3): number {
  const diff: Vec3 = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
  const candidates: Vec3[] = [
    a.axes[0], a.axes[1], a.axes[2],
    b.axes[0], b.axes[1], b.axes[2],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      candidates.push(cross3(a.axes[i], b.axes[j]));
    }
  }
  let minOverlap = Infinity;
  for (const rawAxis of candidates) {
    const len = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
    if (len < 1e-6) continue;
    const axis: Vec3 = [rawAxis[0] / len, rawAxis[1] / len, rawAxis[2] / len];
    const ra =
      a.half[0] * Math.abs(dot3(a.axes[0], axis)) +
      a.half[1] * Math.abs(dot3(a.axes[1], axis)) +
      a.half[2] * Math.abs(dot3(a.axes[2], axis));
    const rb =
      b.half[0] * Math.abs(dot3(b.axes[0], axis)) +
      b.half[1] * Math.abs(dot3(b.axes[1], axis)) +
      b.half[2] * Math.abs(dot3(b.axes[2], axis));
    const dist = Math.abs(dot3(diff, axis));
    const overlap = ra + rb - dist;
    if (overlap <= 1e-4) return 0; // Separating axis found!
    if (overlap < minOverlap) minOverlap = overlap;
  }
  return minOverlap === Infinity ? 0 : minOverlap;
}

// ───────────────────── Exporters (`.bbmodel`, `.geo.json`, `.animation.json`) ─────────────────────

function serializeBbmodel(proj: HeadlessProject): Record<string, any> {
  const groupChildren = new Map<string | null, HeadlessGroup[]>();
  const elemByParent = new Map<string | null, HeadlessCube[]>();
  for (const g of proj.groups) {
    const list = groupChildren.get(g.parent) || [];
    list.push(g);
    groupChildren.set(g.parent, list);
  }
  for (const el of proj.elements) {
    const list = elemByParent.get(el.parent) || [];
    list.push(el);
    elemByParent.set(el.parent, list);
  }

  function buildOutlinerNode(g: HeadlessGroup): Record<string, any> {
    const subGroups = (groupChildren.get(g.name) || []).concat(groupChildren.get(g.uuid) || []);
    const seen = new Set<string>();
    const childNodes: Array<Record<string, any> | string> = [];
    for (const sg of subGroups) {
      if (seen.has(sg.uuid)) continue;
      seen.add(sg.uuid);
      childNodes.push(buildOutlinerNode(sg));
    }
    const elems = (elemByParent.get(g.name) || []).concat(elemByParent.get(g.uuid) || []);
    for (const el of elems) {
      if (seen.has(el.uuid)) continue;
      seen.add(el.uuid);
      childNodes.push(el.uuid);
    }
    return {
      uuid: g.uuid,
      name: g.name,
      origin: g.origin,
      rotation: g.rotation,
      visibility: g.visibility,
      isOpen: true,
      children: childNodes,
    };
  }

  const rootGroups = proj.groups.filter((g) => !g.parent);
  const rootElems = proj.elements.filter((e) => !e.parent).map((e) => e.uuid);
  const outliner = [...rootGroups.map(buildOutlinerNode), ...rootElems];

  return {
    meta: {
      format_version: '4.10',
      model_format: proj.format || 'bedrock',
      box_uv: true,
    },
    name: proj.name,
    model_identifier: proj.model_identifier,
    visible_box: [1, 1, 0],
    resolution: { width: proj.texture_width, height: proj.texture_height },
    elements: proj.elements.map((e) => ({
      uuid: e.uuid,
      type: e.type === 'locator' ? 'locator' : 'cube',
      name: e.name,
      from: e.from,
      to: e.to,
      origin: e.origin,
      rotation: e.rotation,
      inflate: e.inflate,
      mirror_uv: e.mirror_uv,
      box_uv: e.box_uv,
      uv_offset: e.uv_offset,
      visibility: e.visibility,
      faces: e.faces,
    })),
    outliner,
    textures: proj.textures.map((t, idx) => {
      const png = encodeRgbaPng(t.width, t.height, t.rgba);
      return {
        uuid: t.uuid,
        id: String(idx),
        name: t.name.endsWith('.png') ? t.name : `${t.name}.png`,
        width: t.width,
        height: t.height,
        uv_width: proj.texture_width,
        uv_height: proj.texture_height,
        source: `data:image/png;base64,${png.toString('base64')}`,
      };
    }),
    animations: proj.animations.map((a) => {
      const animators: Record<string, any> = {};
      for (const kf of a.keyframes) {
        const grp = proj.groups.find((g) => g.name === kf.bone || g.uuid === kf.bone);
        const key = grp ? grp.uuid : kf.bone;
        if (!animators[key]) {
          animators[key] = { name: grp ? grp.name : kf.bone, type: 'bone', keyframes: [] };
        }
        animators[key].keyframes.push({
          uuid: kf.uuid,
          channel: kf.channel,
          time: kf.time,
          interpolation: kf.interpolation || 'linear',
          data_points: [{ x: kf.values[0], y: kf.values[1], z: kf.values[2] }],
        });
      }
      return {
        uuid: a.uuid,
        name: a.name,
        loop: a.loop,
        length: a.length,
        snapping: a.snapping,
        animators,
      };
    }),
  };
}

function serializeBedrockGeo(proj: HeadlessProject): Record<string, any> {
  let minX = -8, maxX = 8, maxY = 24, minZ = -8, maxZ = 8;
  for (const e of proj.elements) {
    minX = Math.min(minX, e.from[0], e.to[0]);
    maxX = Math.max(maxX, e.from[0], e.to[0]);
    maxY = Math.max(maxY, e.from[1], e.to[1]);
    minZ = Math.min(minZ, e.from[2], e.to[2]);
    maxZ = Math.max(maxZ, e.from[2], e.to[2]);
  }
  const visWidth = Math.max(1, Math.ceil(Math.max(maxX - minX, maxZ - minZ) / 16) + 1);
  const visHeight = Math.max(1, Math.ceil(maxY / 16) + 1);

  const bones: Array<Record<string, any>> = [];
  const groups = proj.groups.length
    ? proj.groups
    : [{ uuid: 'root', name: 'root', parent: null, origin: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3, visibility: true }];

  for (const g of groups) {
    const cubes = proj.elements
      .filter((e) => e.type !== 'locator' && (e.parent === g.name || e.parent === g.uuid || (!e.parent && g === groups[0])))
      .map((c) => {
        const size: Vec3 = [
          Math.round((c.to[0] - c.from[0]) * 1000) / 1000,
          Math.round((c.to[1] - c.from[1]) * 1000) / 1000,
          Math.round((c.to[2] - c.from[2]) * 1000) / 1000,
        ];
        const entry: Record<string, any> = {
          origin: c.from,
          size,
          uv: c.box_uv ? c.uv_offset : c.faces,
        };
        if (c.inflate) entry.inflate = c.inflate;
        if (c.mirror_uv) entry.mirror = true;
        if (c.rotation && (c.rotation[0] || c.rotation[1] || c.rotation[2])) {
          entry.pivot = c.origin;
          entry.rotation = [-c.rotation[0], -c.rotation[1], c.rotation[2]];
        }
        return entry;
      });

    const bone: Record<string, any> = {
      name: g.name,
      pivot: g.origin,
    };
    if (g.parent) {
      const parentGrp = proj.groups.find((p) => p.name === g.parent || p.uuid === g.parent);
      if (parentGrp) bone.parent = parentGrp.name;
    }
    if (g.rotation && (g.rotation[0] || g.rotation[1] || g.rotation[2])) {
      bone.rotation = [-g.rotation[0], -g.rotation[1], g.rotation[2]];
    }
    if (cubes.length) bone.cubes = cubes;
    bones.push(bone);
  }

  return {
    format_version: '1.12.0',
    'minecraft:geometry': [
      {
        description: {
          identifier: normalizeGeometryIdentifier(proj.model_identifier, proj.name),
          texture_width: proj.texture_width,
          texture_height: proj.texture_height,
          visible_bounds_width: visWidth,
          visible_bounds_height: visHeight,
          visible_bounds_offset: [0, Number((visHeight * 0.5).toFixed(2)), 0],
        },
        bones,
      },
    ],
  };
}

function serializeJavaBlock(proj: HeadlessProject): Record<string, any> {
  const tw = Math.max(1, proj.texture_width || 16);
  const th = Math.max(1, proj.texture_height || 16);
  const sx = 16 / tw;
  const sy = 16 / th;
  const slug =
    String(proj.name || 'custom_block')
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'custom_block';

  const elements = proj.elements
    .filter((e) => e.type !== 'locator' && e.visibility !== false)
    .map((c) => {
      const faces: Record<string, any> = {};
      for (const dir of ['north', 'east', 'south', 'west', 'up', 'down']) {
        const f = c.faces[dir];
        if (!f) continue;
        faces[dir] = {
          uv: [
            Number((f.uv[0] * sx).toFixed(4)),
            Number((f.uv[1] * sy).toFixed(4)),
            Number((f.uv[2] * sx).toFixed(4)),
            Number((f.uv[3] * sy).toFixed(4)),
          ],
          texture: '#0',
        };
      }
      const el: Record<string, any> = {
        name: c.name,
        from: c.from,
        to: c.to,
        faces,
      };
      const [rx, ry, rz] = c.rotation || [0, 0, 0];
      const nonZeroAxes = [
        rx !== 0 ? { axis: 'x', angle: rx } : null,
        ry !== 0 ? { axis: 'y', angle: ry } : null,
        rz !== 0 ? { axis: 'z', angle: rz } : null,
      ].filter((x): x is { axis: string; angle: number } => Boolean(x));
      if (nonZeroAxes.length === 1) {
        el.rotation = {
          angle: nonZeroAxes[0].angle,
          axis: nonZeroAxes[0].axis,
          origin: c.origin,
        };
      } else if (nonZeroAxes.length > 1) {
        throw new Error(
          `java_block element "${c.name}" has multi-axis rotation [${rx}, ${ry}, ${rz}]; ` +
          `Minecraft Java block/item JSON supports a single rotation axis per element.`,
        );
      }
      return el;
    });

  return {
    credit: 'Made with BlockBenchLocal',
    texture_size: [tw, th],
    textures: {
      '0': `block/${slug}`,
      particle: `block/${slug}`,
    },
    elements,
  };
}

function findAnimation(proj: HeadlessProject, query: string | undefined): HeadlessAnimation | undefined {
  if (!query) return proj.animations[0];
  const q = String(query).trim();
  const qNorm = normalizeAnimationIdentifier(q, proj.name);
  return proj.animations.find(
    (a) =>
      a.uuid === q ||
      a.name === q ||
      normalizeAnimationIdentifier(a.name, proj.name) === q ||
      normalizeAnimationIdentifier(a.name, proj.name) === qNorm,
  );
}

function serializeBedrockAnimations(proj: HeadlessProject, filterNames?: string[]): Record<string, any> {
  const animations: Record<string, any> = {};
  const allowed = Array.isArray(filterNames) && filterNames.length > 0
    ? new Set(
        filterNames
          .map((f) => findAnimation(proj, f)?.uuid)
          .filter((u): u is string => Boolean(u)),
      )
    : null;

  for (const a of proj.animations) {
    if (allowed && !allowed.has(a.uuid)) continue;
    const bones: Record<string, any> = {};
    for (const kf of a.keyframes) {
      if (!bones[kf.bone]) bones[kf.bone] = {};
      if (!bones[kf.bone][kf.channel]) bones[kf.bone][kf.channel] = {};
      const tKey = String(Number(kf.time.toFixed(4)));
      bones[kf.bone][kf.channel][tKey] = kf.values;
    }
    const animKey = normalizeAnimationIdentifier(a.name, proj.name);
    animations[animKey] = {
      loop: a.loop === 'loop' ? true : a.loop === 'hold' ? 'hold_on_last_frame' : false,
      animation_length: a.length,
      bones,
    };
  }
  return {
    format_version: '1.8.0',
    animations,
  };
}

function loadBbmodelIntoProject(raw: any): HeadlessProject {
  const resW = Number(raw?.resolution?.width || 64);
  const resH = Number(raw?.resolution?.height || 64);
  const groups: HeadlessGroup[] = [];
  const elemParentMap = new Map<string, string>();
  const topGroupsByUuid = new Map<string, any>();
  for (const tg of raw?.groups || []) {
    if (tg && tg.uuid) topGroupsByUuid.set(String(tg.uuid), tg);
  }

  function walkOutliner(nodes: any[], parentName: string | null) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (typeof node === 'string') {
        if (parentName) elemParentMap.set(node, parentName);
      } else if (node && typeof node === 'object') {
        const meta = (node.uuid && topGroupsByUuid.get(String(node.uuid))) || {};
        const gName = String(node.name || meta.name || 'bone');
        const originSrc = Array.isArray(node.origin) ? node.origin : meta.origin;
        const rotSrc = Array.isArray(node.rotation) ? node.rotation : meta.rotation;
        groups.push({
          uuid: String(node.uuid || meta.uuid || randomUUID()),
          name: gName,
          parent: parentName,
          origin: (Array.isArray(originSrc) ? originSrc.slice(0, 3) : [0, 0, 0]) as Vec3,
          rotation: (Array.isArray(rotSrc) ? rotSrc.slice(0, 3) : [0, 0, 0]) as Vec3,
          visibility: (node.visibility ?? meta.visibility) !== false,
        });
        walkOutliner(node.children || [], gName);
      }
    }
  }
  walkOutliner(raw?.outliner || [], null);

  const elements: HeadlessCube[] = (raw?.elements || []).map((e: any) => {
    const uuid = String(e.uuid || randomUUID());
    const from: Vec3 = (Array.isArray(e.from) ? e.from.slice(0, 3) : [0, 0, 0]) as Vec3;
    const to: Vec3 = (Array.isArray(e.to) ? e.to.slice(0, 3) : [1, 1, 1]) as Vec3;
    const uvOffset: [number, number] = Array.isArray(e.uv_offset) ? [e.uv_offset[0] || 0, e.uv_offset[1] || 0] : [0, 0];
    return {
      uuid,
      type: e.type === 'locator' ? 'locator' : 'cube',
      name: String(e.name || 'cube'),
      parent: elemParentMap.get(uuid) || null,
      from,
      to,
      origin: (Array.isArray(e.origin) ? e.origin.slice(0, 3) : [0, 0, 0]) as Vec3,
      rotation: (Array.isArray(e.rotation) ? e.rotation.slice(0, 3) : [0, 0, 0]) as Vec3,
      inflate: Number(e.inflate || 0),
      mirror_uv: Boolean(e.mirror_uv),
      box_uv: e.box_uv !== false,
      uv_offset: uvOffset,
      visibility: e.visibility !== false,
      faces: e.faces || computeDefaultFaces(from, to, uvOffset[0], uvOffset[1]),
    };
  });

  const textures: HeadlessTexture[] = (raw?.textures || []).map((t: any, idx: number) => {
    const src = String(t.source || '');
    const m = /^data:image\/png;base64,(.+)$/.exec(src);
    if (m) {
      try {
        const decoded = decodeRgbaPng(Buffer.from(m[1], 'base64'));
        return {
          uuid: String(t.uuid || randomUUID()),
          id: String(t.id ?? idx),
          name: String(t.name || `texture_${idx}`),
          width: decoded.width,
          height: decoded.height,
          rgba: decoded.rgba,
        };
      } catch {
        // fall through
      }
    }
    const w = Number(t.width || resW);
    const h = Number(t.height || resH);
    return {
      uuid: String(t.uuid || randomUUID()),
      id: String(t.id ?? idx),
      name: String(t.name || `texture_${idx}`),
      width: w,
      height: h,
      rgba: Buffer.alloc(w * h * 4, 0),
    };
  });

  const animations: HeadlessAnimation[] = (raw?.animations || []).map((a: any) => {
    const keyframes: HeadlessKeyframe[] = [];
    for (const [animKey, animator] of Object.entries<any>(a?.animators || {})) {
      const boneName = animator?.name || groups.find((g) => g.uuid === animKey)?.name || animKey;
      for (const kf of animator?.keyframes || []) {
        const dp = kf?.data_points?.[0] || {};
        keyframes.push({
          uuid: String(kf.uuid || randomUUID()),
          bone: String(boneName),
          channel: (kf.channel || 'rotation') as 'rotation' | 'position' | 'scale',
          time: Number(kf.time || 0),
          values: [parseAnimScalar(dp.x), parseAnimScalar(dp.y), parseAnimScalar(dp.z)],
          interpolation: String(kf.interpolation || 'linear'),
        });
      }
    }
    return {
      uuid: String(a.uuid || randomUUID()),
      name: String(a.name || 'animation.model.idle'),
      length: Number(a.length || 1),
      loop: (a.loop === 'once' || a.loop === 'hold' ? a.loop : 'loop') as 'once' | 'hold' | 'loop',
      snapping: Number(a.snapping || 24),
      keyframes,
    };
  });

  const projName = String(raw?.name || 'model');
  return {
    name: projName,
    format: String(raw?.meta?.model_format || 'bedrock'),
    model_identifier: normalizeGeometryIdentifier(raw?.model_identifier, projName),
    texture_width: resW,
    texture_height: resH,
    groups,
    elements,
    textures,
    animations,
    selected: [],
  };
}

// ───────────────────── Command Dispatcher ─────────────────────

export async function executeHeadlessCommand(command: string, params: any = {}): Promise<any> {
  loadStateIfNeeded();

  switch (command) {
    case 'get_status': {
      return {
        connected: true,
        runtime_mode: 'pure-headless-node',
        blockbench_version: '5.2.2-headless',
        project_open: Boolean(currentProject),
        project: currentProject
          ? {
              name: currentProject.name,
              format: currentProject.format,
              model_identifier: currentProject.model_identifier,
              groups: currentProject.groups.length,
              elements: currentProject.elements.length,
              textures: currentProject.textures.length,
              animations: currentProject.animations.length,
            }
          : null,
        note: 'Running in zero-GUI pure-Node headless engine. 57/75 modeling, UV, PNG painting, animation, validation, and export tools run natively without a browser.',
      };
    }

    case 'list_formats': {
      return {
        formats: [
          { id: 'bedrock', name: 'Bedrock Entity', box_uv: true, animation_mode: true },
          { id: 'bedrock_block', name: 'Bedrock Block', box_uv: false, animation_mode: false },
          { id: 'java_block', name: 'Java Block/Item', box_uv: false, animation_mode: false },
          { id: 'free', name: 'Generic Model', box_uv: false, animation_mode: true },
          { id: 'skin', name: 'Minecraft Skin', box_uv: true, animation_mode: false },
        ],
      };
    }

    case 'create_project': {
      const name = String(params.name || 'untitled').trim();
      const format = String(params.format || 'bedrock');
      const tw = Number(params.texture_width || params.resolution?.[0] || 64);
      const th = Number(params.texture_height || params.resolution?.[1] || 64);
      currentProject = {
        name,
        format,
        model_identifier: normalizeGeometryIdentifier(params.model_identifier, name),
        texture_width: tw,
        texture_height: th,
        groups: [],
        elements: [],
        textures: [],
        animations: [],
        selected: [],
      };
      saveStateIfNeeded();
      return {
        created: true,
        name: currentProject.name,
        format: currentProject.format,
        model_identifier: currentProject.model_identifier,
        resolution: [tw, th],
      };
    }

    case 'get_project_info': {
      const p = mustProject();
      return {
        name: p.name,
        format: p.format,
        model_identifier: p.model_identifier,
        texture_width: p.texture_width,
        texture_height: p.texture_height,
        group_count: p.groups.length,
        element_count: p.elements.length,
        texture_count: p.textures.length,
        animation_count: p.animations.length,
      };
    }

    case 'set_project_settings': {
      const p = mustProject();
      if (params.name) p.name = String(params.name);
      if (params.model_identifier) p.model_identifier = String(params.model_identifier);
      if (params.texture_width) p.texture_width = Number(params.texture_width);
      if (params.texture_height) p.texture_height = Number(params.texture_height);
      saveStateIfNeeded();
      return { updated: true, name: p.name, model_identifier: p.model_identifier, resolution: [p.texture_width, p.texture_height] };
    }

    case 'close_project': {
      currentProject = null;
      saveStateIfNeeded();
      return { closed: true };
    }

    case 'add_groups': {
      const p = mustProject();
      const items = Array.isArray(params.groups) ? params.groups : [params];
      const added: Array<{ uuid: string; name: string; parent: string | null }> = [];
      for (const item of items) {
        const g: HeadlessGroup = {
          uuid: randomUUID(),
          name: String(item.name || `bone_${p.groups.length}`),
          parent: item.parent ? String(item.parent) : null,
          origin: (Array.isArray(item.origin) ? item.origin.slice(0, 3) : [0, 0, 0]) as Vec3,
          rotation: (Array.isArray(item.rotation) ? item.rotation.slice(0, 3) : [0, 0, 0]) as Vec3,
          visibility: item.visibility !== false,
        };
        p.groups.push(g);
        added.push({ uuid: g.uuid, name: g.name, parent: g.parent });
      }
      saveStateIfNeeded();
      return { added_groups: added.length, groups: added };
    }

    case 'add_cubes':
    case 'add_planes':
    case 'add_locators': {
      const p = mustProject();
      const kind: 'cube' | 'plane' | 'locator' =
        command === 'add_planes' ? 'plane' : command === 'add_locators' ? 'locator' : 'cube';
      const listKey = command === 'add_planes' ? 'planes' : command === 'add_locators' ? 'locators' : 'cubes';
      const items = Array.isArray(params[listKey]) ? params[listKey] : [params];
      const added: Array<{ uuid: string; name: string; parent: string | null }> = [];

      for (const item of items) {
        const pos: Vec3 = Array.isArray(item.position) ? (item.position.slice(0, 3) as Vec3) : [0, 0, 0];
        const from: Vec3 = kind === 'locator'
          ? pos
          : ((Array.isArray(item.from) ? item.from.slice(0, 3) : [0, 0, 0]) as Vec3);
        const to: Vec3 = kind === 'locator'
          ? pos
          : ((Array.isArray(item.to) ? item.to.slice(0, 3) : [from[0] + 2, from[1] + 2, from[2] || 0]) as Vec3);
        const origin: Vec3 = Array.isArray(item.origin)
          ? (item.origin.slice(0, 3) as Vec3)
          : [(from[0] + to[0]) * 0.5, (from[1] + to[1]) * 0.5, (from[2] + to[2]) * 0.5];
        const uvOffset: [number, number] = Array.isArray(item.uv_offset)
          ? [Number(item.uv_offset[0] || 0), Number(item.uv_offset[1] || 0)]
          : [0, 0];
        const el: HeadlessCube = {
          uuid: randomUUID(),
          type: kind,
          name: String(item.name || `${kind}_${p.elements.length}`),
          parent: item.parent ? String(item.parent) : null,
          from,
          to,
          origin,
          rotation: (Array.isArray(item.rotation) ? item.rotation.slice(0, 3) : [0, 0, 0]) as Vec3,
          inflate: Number(item.inflate || 0),
          mirror_uv: Boolean(item.mirror || item.mirror_uv),
          box_uv: item.box_uv !== false,
          uv_offset: uvOffset,
          visibility: item.visibility !== false,
          faces: computeDefaultFaces(from, to, uvOffset[0], uvOffset[1]),
        };
        p.elements.push(el);
        added.push({ uuid: el.uuid, name: el.name, parent: el.parent });
      }
      saveStateIfNeeded();
      return { added: added.length, elements: added };
    }

    case 'list_outline': {
      const p = mustProject();
      return {
        groups: p.groups.map((g) => ({
          uuid: g.uuid,
          name: g.name,
          parent: g.parent,
          origin: g.origin,
          rotation: g.rotation,
        })),
        elements: p.elements.map((e) => ({
          uuid: e.uuid,
          type: e.type,
          name: e.name,
          parent: e.parent,
          from: e.from,
          to: e.to,
          origin: e.origin,
          rotation: e.rotation,
        })),
      };
    }

    case 'get_element': {
      const p = mustProject();
      const target = String(params.target || params.name || params.uuid || '');
      const el = p.elements.find((e) => e.name === target || e.uuid === target);
      if (el) return el;
      const grp = p.groups.find((g) => g.name === target || g.uuid === target);
      if (grp) return grp;
      throw new Error(`Element or group not found: "${target}"`);
    }

    case 'update_elements': {
      const p = mustProject();
      const updates = Array.isArray(params.updates) ? params.updates : [params];
      let count = 0;
      for (const u of updates) {
        const key = String(u.target || u.name || u.uuid || '');
        const el = p.elements.find((e) => e.name === key || e.uuid === key);
        if (el) {
          if (u.new_name) el.name = String(u.new_name);
          if (Array.isArray(u.from)) el.from = u.from.slice(0, 3) as Vec3;
          if (Array.isArray(u.to)) el.to = u.to.slice(0, 3) as Vec3;
          if (Array.isArray(u.origin)) el.origin = u.origin.slice(0, 3) as Vec3;
          if (Array.isArray(u.rotation)) el.rotation = u.rotation.slice(0, 3) as Vec3;
          if (u.inflate !== undefined) el.inflate = Number(u.inflate);
          if (u.parent !== undefined) el.parent = u.parent ? String(u.parent) : null;
          if (Array.isArray(u.uv_offset)) {
            el.uv_offset = [Number(u.uv_offset[0] || 0), Number(u.uv_offset[1] || 0)];
            el.faces = computeDefaultFaces(el.from, el.to, el.uv_offset[0], el.uv_offset[1]);
          }
          count++;
          continue;
        }
        const grp = p.groups.find((g) => g.name === key || g.uuid === key);
        if (grp) {
          if (u.new_name) grp.name = String(u.new_name);
          if (Array.isArray(u.origin)) grp.origin = u.origin.slice(0, 3) as Vec3;
          if (Array.isArray(u.rotation)) grp.rotation = u.rotation.slice(0, 3) as Vec3;
          if (u.parent !== undefined) grp.parent = u.parent ? String(u.parent) : null;
          count++;
        }
      }
      saveStateIfNeeded();
      return { updated: count };
    }

    case 'delete_elements': {
      const p = mustProject();
      const targets = new Set<string>((params.targets || params.elements || []).map(String));
      const before = p.elements.length + p.groups.length;
      p.elements = p.elements.filter((e) => !targets.has(e.name) && !targets.has(e.uuid));
      p.groups = p.groups.filter((g) => !targets.has(g.name) && !targets.has(g.uuid));
      saveStateIfNeeded();
      return { deleted: before - (p.elements.length + p.groups.length) };
    }

    case 'duplicate_elements': {
      const p = mustProject();
      const targets: string[] = (params.targets || params.elements || []).map(String);
      const created: string[] = [];
      for (const t of targets) {
        const el = p.elements.find((e) => e.name === t || e.uuid === t);
        if (el) {
          const copy: HeadlessCube = JSON.parse(JSON.stringify(el));
          copy.uuid = randomUUID();
          copy.name = `${el.name}_copy`;
          if (Array.isArray(params.offset)) {
            copy.from = [copy.from[0] + params.offset[0], copy.from[1] + params.offset[1], copy.from[2] + params.offset[2]];
            copy.to = [copy.to[0] + params.offset[0], copy.to[1] + params.offset[1], copy.to[2] + params.offset[2]];
          }
          p.elements.push(copy);
          created.push(copy.name);
        }
      }
      saveStateIfNeeded();
      return { duplicated: created.length, names: created };
    }

    case 'mirror_elements': {
      const p = mustProject();
      const targets: string[] = (params.targets || params.elements || []).map(String);
      const mirrored: string[] = [];
      for (const t of targets) {
        const el = p.elements.find((e) => e.name === t || e.uuid === t);
        if (el) {
          const copy: HeadlessCube = JSON.parse(JSON.stringify(el));
          copy.uuid = randomUUID();
          copy.name = el.name.includes('left')
            ? el.name.replace('left', 'right')
            : el.name.includes('right')
              ? el.name.replace('right', 'left')
              : `${el.name}_mirrored`;
          copy.from = [-el.to[0], el.from[1], el.from[2]];
          copy.to = [-el.from[0], el.to[1], el.to[2]];
          copy.origin = [-el.origin[0], el.origin[1], el.origin[2]];
          copy.rotation = [el.rotation[0], -el.rotation[1], -el.rotation[2]];
          copy.mirror_uv = !el.mirror_uv;
          p.elements.push(copy);
          mirrored.push(copy.name);
        }
      }
      saveStateIfNeeded();
      return { mirrored: mirrored.length, names: mirrored };
    }

    case 'select_elements': {
      const p = mustProject();
      p.selected = (params.targets || params.elements || []).map(String);
      saveStateIfNeeded();
      return { selected: p.selected };
    }

    // ────────── Textures & Painting ──────────

    case 'create_texture': {
      const p = mustProject();
      const w = Number(params.width || p.texture_width || 64);
      const h = Number(params.height || p.texture_height || 64);
      const rgba = Buffer.alloc(w * h * 4, 0);
      if (params.fill_color || params.color) {
        const col = parseColor(params.fill_color || params.color);
        for (let i = 0; i < w * h; i++) {
          rgba[i * 4] = col[0];
          rgba[i * 4 + 1] = col[1];
          rgba[i * 4 + 2] = col[2];
          rgba[i * 4 + 3] = col[3];
        }
      }
      const tex: HeadlessTexture = {
        uuid: randomUUID(),
        id: String(p.textures.length),
        name: String(params.name || `texture_${p.textures.length}`),
        width: w,
        height: h,
        rgba,
      };
      p.textures.push(tex);
      saveStateIfNeeded();
      return { created: true, uuid: tex.uuid, name: tex.name, width: w, height: h };
    }

    case 'generate_texture_template': {
      const p = mustProject();
      // Shelf-pack non-overlapping box-UVs across all cubes!
      let cursorU = 0;
      let cursorV = 0;
      let rowH = 0;
      let maxU = 16;
      for (const c of p.elements) {
        if (c.type === 'locator') continue;
        const dx = Math.max(1, Math.ceil(Math.abs(c.to[0] - c.from[0])));
        const dy = Math.max(1, Math.ceil(Math.abs(c.to[1] - c.from[1])));
        const dz = Math.max(1, Math.ceil(Math.abs(c.to[2] - c.from[2])));
        const bw = 2 * (dx + dz);
        const bh = dz + dy;
        if (cursorU + bw > 64 && cursorU > 0) {
          cursorU = 0;
          cursorV += rowH + 1;
          rowH = 0;
        }
        c.box_uv = true;
        c.uv_offset = [cursorU, cursorV];
        c.faces = computeDefaultFaces(c.from, c.to, cursorU, cursorV);
        cursorU += bw + 1;
        if (bh > rowH) rowH = bh;
        if (cursorU > maxU) maxU = cursorU;
      }
      const neededW = Math.max(p.texture_width, 1 << Math.ceil(Math.log2(Math.max(16, maxU))));
      const neededH = Math.max(p.texture_height, 1 << Math.ceil(Math.log2(Math.max(16, cursorV + rowH))));
      p.texture_width = neededW;
      p.texture_height = neededH;

      const rgba = Buffer.alloc(neededW * neededH * 4, 0);
      if (params.color) {
        const col = parseColor(params.color);
        for (let i = 0; i < neededW * neededH; i++) {
          rgba[i * 4] = col[0];
          rgba[i * 4 + 1] = col[1];
          rgba[i * 4 + 2] = col[2];
          rgba[i * 4 + 3] = col[3];
        }
      }
      const tex: HeadlessTexture = {
        uuid: randomUUID(),
        id: '0',
        name: String(params.name || `${p.name}_texture`),
        width: neededW,
        height: neededH,
        rgba,
      };
      p.textures = [tex];
      saveStateIfNeeded();
      return { generated: true, name: tex.name, width: neededW, height: neededH, packed_cubes: p.elements.length };
    }

    case 'list_textures': {
      const p = mustProject();
      return {
        textures: p.textures.map((t) => ({
          uuid: t.uuid,
          id: t.id,
          name: t.name,
          width: t.width,
          height: t.height,
        })),
      };
    }

    case 'get_texture': {
      const p = mustProject();
      const tex = p.textures.find((t) => t.name === params.texture || t.uuid === params.texture || t.id === String(params.texture)) || p.textures[0];
      if (!tex) throw new Error('No texture exists in project');
      const png = encodeRgbaPng(tex.width, tex.height, tex.rgba);
      return {
        name: tex.name,
        width: tex.width,
        height: tex.height,
        __image: `data:image/png;base64,${png.toString('base64')}`,
      };
    }

    case 'paint_faces': {
      const p = mustProject();
      if (!p.textures.length) {
        await executeHeadlessCommand('generate_texture_template', { name: `${p.name}_tex` });
      }
      const tex = p.textures[0];
      const targets = Array.isArray(params.targets) ? params.targets : [params];
      let painted = 0;

      for (const item of targets) {
        const elKey = String(item.element || item.target || '');
        const matchingCubes = p.elements.filter(
          (e) => e.name === elKey || e.uuid === elKey || e.parent === elKey,
        );
        const base = parseColor(item.color || '#7c8ba1');
        const faceList = item.faces === 'all' || !item.faces
          ? ['north', 'east', 'south', 'west', 'up', 'down']
          : (Array.isArray(item.faces) ? item.faces : [item.faces]);

        for (const c of matchingCubes) {
          for (const fname of faceList) {
            const f = c.faces[fname];
            if (!f) continue;
            // Subtle directional shading so 3D faces read cleanly!
            const shade = fname === 'up' ? 1.08 : fname === 'down' ? 0.78 : (fname === 'east' || fname === 'west') ? 0.90 : 1.0;
            const shaded: [number, number, number, number] = [
              Math.min(255, Math.round(base[0] * shade)),
              Math.min(255, Math.round(base[1] * shade)),
              Math.min(255, Math.round(base[2] * shade)),
              base[3],
            ];
            const x0 = Math.min(f.uv[0], f.uv[2]);
            const y0 = Math.min(f.uv[1], f.uv[3]);
            const w = Math.max(1, Math.abs(f.uv[2] - f.uv[0]));
            const h = Math.max(1, Math.abs(f.uv[3] - f.uv[1]));
            fillRect(tex, x0, y0, w, h, shaded);
            painted++;
          }
        }
      }
      saveStateIfNeeded();
      return { painted_faces: painted, texture: tex.name };
    }

    case 'paint_texture': {
      const p = mustProject();
      if (!p.textures.length) {
        await executeHeadlessCommand('create_texture', { name: `${p.name}_tex` });
      }
      const tex = p.textures.find((t) => t.name === params.texture || t.uuid === params.texture) || p.textures[0];
      const rawOps = Array.isArray(params.ops)
        ? params.ops
        : Array.isArray(params.operations)
          ? params.operations
          : [params];

      const blendPixel = (x: number, y: number, rgba: [number, number, number, number], opacityMul = 1) => {
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        if (ix < 0 || iy < 0 || ix >= tex.width || iy >= tex.height) return;
        const off = (iy * tex.width + ix) * 4;
        const srcA = Math.max(0, Math.min(1, (rgba[3] / 255) * opacityMul));
        if (srcA >= 0.999) {
          setPixel(tex, ix, iy, rgba);
          return;
        }
        const dstA = tex.rgba[off + 3] / 255;
        const outA = srcA + dstA * (1 - srcA);
        if (outA <= 1e-6) return;
        tex.rgba[off] = Math.round((rgba[0] * srcA + tex.rgba[off] * dstA * (1 - srcA)) / outA);
        tex.rgba[off + 1] = Math.round((rgba[1] * srcA + tex.rgba[off + 1] * dstA * (1 - srcA)) / outA);
        tex.rgba[off + 2] = Math.round((rgba[2] * srcA + tex.rgba[off + 2] * dstA * (1 - srcA)) / outA);
        tex.rgba[off + 3] = Math.round(outA * 255);
      };

      const collectTargetCubes = (elKey: string): HeadlessCube[] => {
        if (elKey === '*') return p.elements.filter((e) => e.type !== 'locator');
        const groupKeys = new Set<string>();
        const queue = p.groups.filter((g) => g.name === elKey || g.uuid === elKey).map((g) => [g.name, g.uuid]);
        for (const [gn, gu] of queue) {
          groupKeys.add(gn);
          groupKeys.add(gu);
        }
        let changed = true;
        while (changed) {
          changed = false;
          for (const g of p.groups) {
            if (g.parent && groupKeys.has(g.parent) && !groupKeys.has(g.uuid)) {
              groupKeys.add(g.name);
              groupKeys.add(g.uuid);
              changed = true;
            }
          }
        }
        return p.elements.filter(
          (e) =>
            e.type !== 'locator' &&
            (e.name === elKey || e.uuid === elKey || (e.parent !== null && groupKeys.has(e.parent))),
        );
      };

      const resolveBoxes = (op: Record<string, any>) => {
        if (!op.target) {
          return [{ x0: 0, y0: 0, w: tex.width, h: tex.height, normalized: false }];
        }
        const cubes = collectTargetCubes(String(op.target.element || '*'));
        const faceList = op.target.faces === 'all'
          ? ['north', 'east', 'south', 'west', 'up', 'down']
          : Array.isArray(op.target.faces)
            ? op.target.faces
            : op.target.face
              ? [op.target.face]
              : ['north', 'east', 'south', 'west', 'up', 'down'];
        const boxes: Array<{ x0: number; y0: number; w: number; h: number; normalized: boolean }> = [];
        for (const c of cubes) {
          for (const fn of faceList) {
            const f = c.faces[fn];
            if (!f) continue;
            const x0 = Math.min(f.uv[0], f.uv[2]);
            const y0 = Math.min(f.uv[1], f.uv[3]);
            const w = Math.max(1, Math.abs(f.uv[2] - f.uv[0]));
            const h = Math.max(1, Math.abs(f.uv[3] - f.uv[1]));
            boxes.push({ x0, y0, w, h, normalized: true });
          }
        }
        return boxes;
      };

      let executed = 0;
      for (const op of rawOps) {
        const kind = String(op.type || op.op || 'rect');
        const opacity = op.opacity !== undefined ? Math.max(0, Math.min(1, Number(op.opacity))) : 1;
        const col = parseColor(op.color || '#ffffff');
        const col2 = parseColor(op.color2 || op.color || '#000000');
        const boxes = resolveBoxes(op);

        for (const box of boxes) {
          const mapX = (v: number) => (box.normalized ? box.x0 + v * box.w : v);
          const mapY = (v: number) => (box.normalized ? box.y0 + v * box.h : v);
          const rx0 = Array.isArray(op.from) ? Math.floor(mapX(Number(op.from[0]))) : Math.floor(Number(op.x ?? box.x0));
          const ry0 = Array.isArray(op.from) ? Math.floor(mapY(Number(op.from[1]))) : Math.floor(Number(op.y ?? box.y0));
          const rx1 = Array.isArray(op.to)
            ? Math.ceil(mapX(Number(op.to[0])) + (box.normalized ? 0 : 1))
            : op.width !== undefined || op.w !== undefined
              ? rx0 + Math.max(1, Number(op.width ?? op.w))
              : box.x0 + box.w;
          const ry1 = Array.isArray(op.to)
            ? Math.ceil(mapY(Number(op.to[1])) + (box.normalized ? 0 : 1))
            : op.height !== undefined || op.h !== undefined
              ? ry0 + Math.max(1, Number(op.height ?? op.h))
              : box.y0 + box.h;
          const sx = Math.max(0, Math.min(rx0, rx1));
          const ex = Math.min(tex.width, Math.max(rx0, rx1));
          const sy = Math.max(0, Math.min(ry0, ry1));
          const ey = Math.min(tex.height, Math.max(ry0, ry1));

          if (kind === 'fill_rect' || kind === 'rect' || kind === 'fill') {
            const filled = op.filled !== false;
            for (let y = sy; y < ey; y++) {
              for (let x = sx; x < ex; x++) {
                if (filled || x === sx || x === ex - 1 || y === sy || y === ey - 1) {
                  blendPixel(x, y, col, opacity);
                }
              }
            }
          } else if (kind === 'clear') {
            for (let y = sy; y < ey; y++) {
              for (let x = sx; x < ex; x++) {
                setPixel(tex, x, y, [0, 0, 0, 0]);
              }
            }
          } else if (kind === 'pixel' || kind === 'set_pixel' || kind === 'pixels') {
            if (Array.isArray(op.pixels)) {
              for (const px of op.pixels) {
                const pxX = Array.isArray(px) ? mapX(Number(px[0])) : Number(px.x ?? 0);
                const pxY = Array.isArray(px) ? mapY(Number(px[1])) : Number(px.y ?? 0);
                const pxCol = !Array.isArray(px) && px.color ? parseColor(px.color) : col;
                blendPixel(pxX, pxY, pxCol, opacity);
              }
            } else {
              blendPixel(Number(op.x ?? sx), Number(op.y ?? sy), col, opacity);
            }
          } else if (kind === 'line') {
            const lx0 = Array.isArray(op.from) ? mapX(Number(op.from[0])) : Number(op.x1 ?? op.x ?? sx);
            const ly0 = Array.isArray(op.from) ? mapY(Number(op.from[1])) : Number(op.y1 ?? op.y ?? sy);
            const lx1 = Array.isArray(op.to) ? mapX(Number(op.to[0])) : Number(op.x2 ?? lx0);
            const ly1 = Array.isArray(op.to) ? mapY(Number(op.to[1])) : Number(op.y2 ?? ly0);
            const steps = Math.max(1, Math.ceil(Math.hypot(lx1 - lx0, ly1 - ly0)));
            const halfT = Math.max(0, Math.floor((Number(op.thickness || 1) - 1) / 2));
            for (let s = 0; s <= steps; s++) {
              const cx = Math.round(lx0 + ((lx1 - lx0) * s) / steps);
              const cy = Math.round(ly0 + ((ly1 - ly0) * s) / steps);
              for (let dy = -halfT; dy <= halfT; dy++) {
                for (let dx = -halfT; dx <= halfT; dx++) {
                  blendPixel(cx + dx, cy + dy, col, opacity);
                }
              }
            }
          } else if (kind === 'ellipse') {
            const cx = Array.isArray(op.center) ? mapX(Number(op.center[0])) : (sx + ex) * 0.5;
            const cy = Array.isArray(op.center) ? mapY(Number(op.center[1])) : (sy + ey) * 0.5;
            const radX = Array.isArray(op.radius)
              ? Math.max(0.5, Number(op.radius[0]) * (box.normalized ? box.w : 1))
              : Math.max(0.5, Number(op.radius ?? 1) * (box.normalized ? box.w : 1));
            const radY = Array.isArray(op.radius)
              ? Math.max(0.5, Number(op.radius[1]) * (box.normalized ? box.h : 1))
              : Math.max(0.5, Number(op.radius ?? 1) * (box.normalized ? box.h : 1));
            for (let y = Math.floor(cy - radY); y <= Math.ceil(cy + radY); y++) {
              for (let x = Math.floor(cx - radX); x <= Math.ceil(cx + radX); x++) {
                const d = ((x - cx) / radX) ** 2 + ((y - cy) / radY) ** 2;
                if (d <= 1.0) blendPixel(x, y, col, opacity);
              }
            }
          } else if (kind === 'gradient') {
            const stops: Array<{ at: number; rgba: [number, number, number, number] }> = Array.isArray(op.stops) && op.stops.length
              ? op.stops
                  .map((st: any) => {
                    const c = parseColor(st.color);
                    if (st.opacity !== undefined) c[3] = Math.round(Math.max(0, Math.min(1, Number(st.opacity))) * 255);
                    return { at: Number(st.at ?? 0), rgba: c };
                  })
                  .sort((a: any, b: any) => a.at - b.at)
              : [
                  { at: 0, rgba: col },
                  { at: 1, rgba: col2 },
                ];
            const spanH = Math.max(1, ey - sy - 1);
            for (let y = sy; y < ey; y++) {
              const t = ey - sy <= 1 ? 0 : (y - sy) / spanH;
              let s0 = stops[0];
              let s1 = stops[stops.length - 1];
              for (let i = 0; i < stops.length - 1; i++) {
                if (t >= stops[i].at && t <= stops[i + 1].at) {
                  s0 = stops[i];
                  s1 = stops[i + 1];
                  break;
                }
              }
              const seg = s1.at - s0.at;
              const u = seg <= 1e-6 ? 0 : Math.max(0, Math.min(1, (t - s0.at) / seg));
              const mixed: [number, number, number, number] = [
                Math.round(s0.rgba[0] + (s1.rgba[0] - s0.rgba[0]) * u),
                Math.round(s0.rgba[1] + (s1.rgba[1] - s0.rgba[1]) * u),
                Math.round(s0.rgba[2] + (s1.rgba[2] - s0.rgba[2]) * u),
                Math.round(s0.rgba[3] + (s1.rgba[3] - s0.rgba[3]) * u),
              ];
              for (let x = sx; x < ex; x++) {
                blendPixel(x, y, mixed, opacity);
              }
            }
          } else if (kind === 'noise' || kind === 'strands' || kind === 'jagged_edge') {
            let state = (Math.floor(Number(op.seed ?? 1)) >>> 0) || 1;
            const nextRand = () => {
              state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
              return state / 0x100000000;
            };
            if (kind === 'jagged_edge') {
              const maxD = Math.max(1, Math.round(Number(op.depth ?? Math.max(1, (ey - sy) * 0.4))));
              const minD = Math.max(0, Math.round(Number(op.min_depth ?? 0)));
              const tw = Math.max(1, Math.round(Number(op.tooth_width ?? 2)));
              const erase = op.mode !== 'color';
              for (let x = sx; x < ex; x += tw) {
                const cut = minD + Math.floor(nextRand() * Math.max(1, maxD - minD + 1));
                for (let dx = 0; dx < tw && x + dx < ex; dx++) {
                  for (let dy = 0; dy < cut && sy + dy < ey; dy++) {
                    if (erase) setPixel(tex, x + dx, sy + dy, [0, 0, 0, 0]);
                    else blendPixel(x + dx, sy + dy, col, opacity);
                  }
                }
              }
            } else {
              const density = Math.max(0, Math.min(1, Number(op.density ?? 0.15)));
              for (let y = sy; y < ey; y++) {
                for (let x = sx; x < ex; x++) {
                  if (nextRand() < density) {
                    const pick = op.color2 && nextRand() < 0.5 ? col2 : col;
                    blendPixel(x, y, pick, opacity);
                  }
                }
              }
            }
          }
          executed++;
        }
      }
      saveStateIfNeeded();
      return { painted_operations: rawOps.length, executed_targets: executed, texture: tex.name };
    }

    // ────────── Animations & Keyframes ──────────

    case 'create_animation': {
      const p = mustProject();
      const rawName = String(params.name || `animation.${sanitizeSlug(p.name)}.idle`).trim();
      const anim: HeadlessAnimation = {
        uuid: randomUUID(),
        name: rawName,
        length: Number(params.length || 1.0),
        loop: (params.loop === 'once' || params.loop === 'hold' ? params.loop : 'loop') as 'once' | 'hold' | 'loop',
        snapping: Number(params.snapping || 24),
        keyframes: [],
      };
      p.animations.push(anim);
      saveStateIfNeeded();
      return {
        created: true,
        uuid: anim.uuid,
        name: anim.name,
        bedrock_name: normalizeAnimationIdentifier(anim.name, p.name),
        length: anim.length,
        loop: anim.loop,
      };
    }

    case 'list_animations': {
      const p = mustProject();
      return {
        animations: p.animations.map((a) => ({
          uuid: a.uuid,
          name: a.name,
          bedrock_name: normalizeAnimationIdentifier(a.name, p.name),
          length: a.length,
          loop: a.loop,
          keyframe_count: a.keyframes.length,
        })),
      };
    }

    case 'get_animation': {
      const p = mustProject();
      const a = findAnimation(p, params.animation ?? params.name);
      if (!a) throw new Error('Animation not found');
      return { ...a, bedrock_name: normalizeAnimationIdentifier(a.name, p.name) };
    }

    case 'delete_animation': {
      const p = mustProject();
      const target = findAnimation(p, params.id ?? params.animation ?? params.name);
      if (!target) throw new Error('Animation not found');
      p.animations = p.animations.filter((a) => a.uuid !== target.uuid);
      saveStateIfNeeded();
      return { deleted: true, uuid: target.uuid, name: target.name };
    }

    case 'set_keyframes': {
      const p = mustProject();
      const animName = String(params.animation || p.animations[0]?.name || '');
      let anim = findAnimation(p, animName);
      if (!anim) {
        anim = {
          uuid: randomUUID(),
          name: animName || `animation.${sanitizeSlug(p.name)}.idle`,
          length: 1.0,
          loop: 'loop',
          snapping: 24,
          keyframes: [],
        };
        p.animations.push(anim);
      }
      // Support both canonical MCP schema `bones: [{ bone, channel, keyframes: [...] }]`
      // and flat `keyframes: [{ bone, channel, time, values }]`
      let countSet = 0;
      if (Array.isArray(params.bones)) {
        for (const bEntry of params.bones) {
          const bone = String(bEntry.bone || 'root');
          const channel = (bEntry.channel || 'rotation') as 'rotation' | 'position' | 'scale';
          if (bEntry.replace) {
            anim.keyframes = anim.keyframes.filter((x) => !(x.bone === bone && x.channel === channel));
          }
          for (const k of bEntry.keyframes || []) {
            const time = Number(k.time || 0);
            const vals = parseAnimVec3(k.values);
            anim.keyframes = anim.keyframes.filter((x) => !(x.bone === bone && x.channel === channel && Math.abs(x.time - time) < 1e-5));
            anim.keyframes.push({
              uuid: randomUUID(),
              bone,
              channel,
              time,
              values: vals,
              interpolation: String(k.interpolation || 'linear'),
            });
            if (time > anim.length) anim.length = time;
            countSet++;
          }
        }
      } else {
        const list = Array.isArray(params.keyframes) ? params.keyframes : [params];
        for (const k of list) {
          const time = Number(k.time || 0);
          const bone = String(k.bone || k.group || 'root');
          const channel = (k.channel || 'rotation') as 'rotation' | 'position' | 'scale';
          const vals = k.values !== undefined
            ? parseAnimVec3(k.values)
            : [parseAnimScalar(k.x), parseAnimScalar(k.y), parseAnimScalar(k.z)] as AnimVec3;
          anim.keyframes = anim.keyframes.filter((x) => !(x.bone === bone && x.channel === channel && Math.abs(x.time - time) < 1e-5));
          anim.keyframes.push({
            uuid: randomUUID(),
            bone,
            channel,
            time,
            values: vals,
            interpolation: String(k.interpolation || 'linear'),
          });
          if (time > anim.length) anim.length = time;
          countSet++;
        }
      }
      saveStateIfNeeded();
      return {
        animation: anim.name,
        bedrock_name: normalizeAnimationIdentifier(anim.name, p.name),
        keyframes_set: countSet,
        total_keyframes: anim.keyframes.length,
      };
    }

    // ────────── Validation & Geometry Queries ──────────

    case 'validate_model': {
      const p = mustProject();
      const cubes = p.elements.filter((e) => e.type === 'cube');
      const zeroVolume: string[] = [];
      const ungrouped: string[] = [];
      const overlaps: Array<{ a: string; b: string; penetration: number }> = [];

      let minY = Infinity, maxY = -Infinity;
      let minX = Infinity, maxX = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;

      const obbs: Obb3[] = [];
      for (const c of cubes) {
        const dx = Math.abs(c.to[0] - c.from[0]);
        const dy = Math.abs(c.to[1] - c.from[1]);
        const dz = Math.abs(c.to[2] - c.from[2]);
        if (dx < 1e-4 && dy < 1e-4 && dz < 1e-4) zeroVolume.push(c.name);
        if (!c.parent && p.groups.length > 0) ungrouped.push(c.name);

        minX = Math.min(minX, c.from[0], c.to[0]);
        maxX = Math.max(maxX, c.from[0], c.to[0]);
        minY = Math.min(minY, c.from[1], c.to[1]);
        maxY = Math.max(maxY, c.from[1], c.to[1]);
        minZ = Math.min(minZ, c.from[2], c.to[2]);
        maxZ = Math.max(maxZ, c.from[2], c.to[2]);
        obbs.push(cubeToObb(c));
      }

      for (let i = 0; i < obbs.length; i++) {
        for (let j = i + 1; j < obbs.length; j++) {
          const pen = obbPenetration(obbs[i], obbs[j]);
          if (pen > 0.05) {
            overlaps.push({ a: obbs[i].name, b: obbs[j].name, penetration: Number(pen.toFixed(3)) });
          }
        }
      }

      const grounded = cubes.length === 0 ? true : Math.abs(minY) <= 0.5;
      return {
        valid: zeroVolume.length === 0,
        bounds: cubes.length ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null,
        grounded_at_y0: grounded,
        zero_volume_cubes: zeroVolume,
        ungrouped_cubes: ungrouped,
        obb_intersections: overlaps,
      };
    }

    case 'query_geometry': {
      const p = mustProject();
      const cubes = p.elements.filter((e) => e.type === 'cube');
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const c of cubes) {
        minX = Math.min(minX, c.from[0], c.to[0]);
        minY = Math.min(minY, c.from[1], c.to[1]);
        minZ = Math.min(minZ, c.from[2], c.to[2]);
        maxX = Math.max(maxX, c.from[0], c.to[0]);
        maxY = Math.max(maxY, c.from[1], c.to[1]);
        maxZ = Math.max(maxZ, c.from[2], c.to[2]);
      }
      return {
        cube_count: cubes.length,
        group_count: p.groups.length,
        bounds: cubes.length
          ? {
              min: [minX, minY, minZ],
              max: [maxX, maxY, maxZ],
              size: [maxX - minX, maxY - minY, maxZ - minZ],
            }
          : null,
      };
    }

    // ────────── File Open / Save / Export ──────────

    case 'open_project': {
      const target = resolveDiskPath(String(params.path || ''));
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      currentProject = loadBbmodelIntoProject(raw);
      saveStateIfNeeded();
      return {
        opened: true,
        path: target,
        name: currentProject.name,
        groups: currentProject.groups.length,
        elements: currentProject.elements.length,
        textures: currentProject.textures.length,
        animations: currentProject.animations.length,
      };
    }

    case 'save_project': {
      const p = mustProject();
      const target = resolveDiskPath(String(params.path || `output/${p.name}.bbmodel`));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(serializeBbmodel(p), null, 2) + '\n');
      return { saved: true, path: target };
    }

    case 'get_model_json': {
      const p = mustProject();
      const fmt = String(params.format || (p.format === 'java_block' ? 'java_block' : 'bedrock_geo'));
      if (fmt === 'bbmodel') return serializeBbmodel(p);
      if (fmt === 'bedrock_geo') return serializeBedrockGeo(p);
      if (fmt === 'java_block') return serializeJavaBlock(p);
      throw new Error(
        `Format "${fmt}" is not supported by pure-Node headless get_model_json ` +
        `(supported: bbmodel, bedrock_geo, java_block). Connect a Blockbench Studio/Desktop window for "${fmt}".`,
      );
    }

    case 'export_model': {
      const p = mustProject();
      const fmt = String(params.format || (p.format === 'java_block' ? 'java_block' : 'bedrock_geo'));
      const defaultExt = fmt === 'bbmodel' ? '.bbmodel' : fmt === 'java_block' ? '.json' : '.geo.json';
      const target = resolveDiskPath(String(params.path || `output/${p.name}${defaultExt}`));
      if (fmt !== 'bbmodel' && fmt !== 'bedrock_geo' && fmt !== 'java_block') {
        throw new Error(
          `Export format "${fmt}" requires a Blockbench Studio/Desktop codec ` +
          `(pure-Node headless supports: bbmodel, bedrock_geo, java_block).`,
        );
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fmt === 'bbmodel') {
        fs.writeFileSync(target, JSON.stringify(serializeBbmodel(p), null, 2) + '\n');
      } else if (fmt === 'java_block') {
        fs.writeFileSync(target, JSON.stringify(serializeJavaBlock(p), null, 2) + '\n');
        if (p.textures[0] && params.export_texture !== false) {
          const pngPath = target.replace(/\.json$/i, '.png');
          if (pngPath !== target) {
            fs.writeFileSync(pngPath, encodeRgbaPng(p.textures[0].width, p.textures[0].height, p.textures[0].rgba));
          }
        }
      } else {
        fs.writeFileSync(target, JSON.stringify(serializeBedrockGeo(p), null, 2) + '\n');
        // Also write first texture PNG alongside if requested or present
        if (p.textures[0] && params.export_texture !== false) {
          const pngPath = target.replace(/(\.geo)?\.json$/i, '.png');
          if (pngPath !== target) {
            fs.writeFileSync(pngPath, encodeRgbaPng(p.textures[0].width, p.textures[0].height, p.textures[0].rgba));
          }
        }
      }
      return { exported: true, format: fmt, path: target };
    }

    case 'export_animations': {
      const p = mustProject();
      const target = resolveDiskPath(String(params.path || `output/${p.name}.animation.json`));
      const doc = serializeBedrockAnimations(p, Array.isArray(params.animations) ? params.animations : undefined);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(doc, null, 2) + '\n');
      const keys = Object.keys(doc.animations || {});
      return { exported: true, path: target, animations: keys.length, animation_keys: keys };
    }

    default: {
      throw new Error(
        `Tool command "${command}" requires a WebGL/Blockbench viewport (Bucket A renderer tool). ` +
        `Open Blockbench Studio (` + `node bundles/mcp-http-server.js` + ` -> http://127.0.0.1:8080/) ` +
        `or use get_texture / validate_model / query_geometry / viewer/build_viewer.py in pure headless mode.`,
      );
    }
  }
}
