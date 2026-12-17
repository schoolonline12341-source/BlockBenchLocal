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

type ShadeDirection = '' | 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
type JavaBlockVersion = '1.9.0' | '1.21.6' | '1.21.11' | '26.3';

const VALID_SHADE_DIRECTIONS = new Set<string>(['', 'north', 'south', 'east', 'west', 'up', 'down']);
const VALID_JAVA_BLOCK_VERSIONS = new Set<string>(['1.9.0', '1.21.6', '1.21.11', '26.3']);
const VALID_FACE_ROTATIONS = new Set<number>([0, 90, 180, 270]);

interface JavaBlockCapabilities {
  version: JavaBlockVersion;
  rotationSnap225: boolean;
  rotationSingleAxisLimit45: boolean;
  supportsCubeShade: boolean;
  supportsShadeDirectionOverride: boolean;
}

function getJavaBlockCapabilities(rawVersion?: string): JavaBlockCapabilities {
  const versionStr = rawVersion ? String(rawVersion) : '1.9.0';
  if (!VALID_JAVA_BLOCK_VERSIONS.has(versionStr)) {
    throw new Error(
      `Unsupported java_block_version "${versionStr}". Expected one of: "1.9.0", "1.21.6", "1.21.11", "26.3".`,
    );
  }
  const version = versionStr as JavaBlockVersion;
  return {
    version,
    rotationSnap225: version === '1.9.0',
    rotationSingleAxisLimit45: version === '1.9.0' || version === '1.21.6',
    supportsCubeShade: version !== '26.3',
    supportsShadeDirectionOverride: version === '26.3',
  };
}

interface FaceUv {
  uv: [number, number, number, number];
  texture?: number | null;
  rotation?: number;
  cullface?: string;
  tint?: number;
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
  shade?: boolean;
  rescale?: boolean;
  shade_direction_override?: ShadeDirection;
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
  particle?: boolean;
  force_translucent?: boolean;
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
  java_block_version?: JavaBlockVersion;
  ambientocclusion?: boolean;
  front_gui_light?: boolean;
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

const CSS_NAMED_COLORS: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
  red: [255, 0, 0, 255],
  lime: [0, 255, 0, 255],
  green: [0, 128, 0, 255],
  blue: [0, 0, 255, 255],
  yellow: [255, 255, 0, 255],
  cyan: [0, 255, 255, 255],
  aqua: [0, 255, 255, 255],
  magenta: [255, 0, 255, 255],
  fuchsia: [255, 0, 255, 255],
  silver: [192, 192, 192, 255],
  gray: [128, 128, 128, 255],
  grey: [128, 128, 128, 255],
  maroon: [128, 0, 0, 255],
  olive: [128, 128, 0, 255],
  purple: [128, 0, 128, 255],
  teal: [0, 128, 128, 255],
  navy: [0, 0, 128, 255],
  orange: [255, 165, 0, 255],
  brown: [165, 42, 42, 255],
  pink: [255, 192, 203, 255],
  gold: [255, 215, 0, 255],
  coral: [255, 127, 80, 255],
  crimson: [220, 20, 60, 255],
  indigo: [75, 0, 130, 255],
  violet: [238, 130, 238, 255],
  tan: [210, 180, 140, 255],
  beige: [245, 245, 220, 255],
  ivory: [255, 255, 240, 255],
  khaki: [240, 230, 140, 255],
  plum: [221, 160, 221, 255],
  salmon: [250, 128, 114, 255],
  sienna: [160, 82, 45, 255],
  skyblue: [135, 206, 235, 255],
  slategray: [112, 128, 144, 255],
  slategrey: [112, 128, 144, 255],
  steelblue: [70, 130, 180, 255],
  tomato: [255, 99, 71, 255],
  turquoise: [64, 224, 208, 255],
  wheat: [245, 222, 179, 255],
};

/** Deterministic 0..1 hash matching plugin/src/util.ts hash01. */
function hash01(a: number, b: number, seed: number): number {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263) ^ Math.imul((seed | 0) + 1, 951274213);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function parseColor(hexOrCss: string | undefined): [number, number, number, number] {
  if (!hexOrCss) return [0, 0, 0, 255];
  const raw = String(hexOrCss).trim();
  const named = CSS_NAMED_COLORS[raw.toLowerCase()];
  if (named) return [...named] as [number, number, number, number];

  const rgbMatch = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+%?))?\s*\)$/i);
  if (rgbMatch) {
    let a = 255;
    if (rgbMatch[4] !== undefined) {
      const aStr = rgbMatch[4];
      const aNum = aStr.endsWith('%') ? parseFloat(aStr) / 100 : Number(aStr);
      a = Math.max(0, Math.min(255, Math.round(aNum * 255)));
    }
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
      a,
    ];
  }

  const hslMatch = raw.match(/^hsla?\(\s*([-\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%(?:\s*,\s*([\d.]+%?))?\s*\)$/i);
  if (hslMatch) {
    const h = (((Number(hslMatch[1]) % 360) + 360) % 360) / 360;
    const s = Math.max(0, Math.min(1, Number(hslMatch[2]) / 100));
    const l = Math.max(0, Math.min(1, Number(hslMatch[3]) / 100));
    const hue2rgb = (p: number, q: number, t: number) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    let r = l, g = l, b = l;
    if (s !== 0) {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue2rgb(p, q, h + 1 / 3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1 / 3);
    }
    let a = 255;
    if (hslMatch[4] !== undefined) {
      const aStr = hslMatch[4];
      const aNum = aStr.endsWith('%') ? parseFloat(aStr) / 100 : Number(aStr);
      a = Math.max(0, Math.min(255, Math.round(aNum * 255)));
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), a];
  }

  const s = raw.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) {
    return [
      parseInt(s[0] + s[0], 16),
      parseInt(s[1] + s[1], 16),
      parseInt(s[2] + s[2], 16),
      255,
    ];
  }
  if (/^[0-9a-f]{4}$/i.test(s)) {
    return [
      parseInt(s[0] + s[0], 16),
      parseInt(s[1] + s[1], 16),
      parseInt(s[2] + s[2], 16),
      parseInt(s[3] + s[3], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(s)) {
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
      255,
    ];
  }
  if (/^[0-9a-f]{8}$/i.test(s)) {
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
      parseInt(s.slice(6, 8), 16),
    ];
  }
  throw new Error(`Invalid CSS color "${raw}"`);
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
      ...(t.particle ? { particle: true } : {}),
      ...(t.force_translucent ? { force_translucent: true } : {}),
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

function computePerFaceAutoUv(from: Vec3, to: Vec3, tw: number, th: number): Record<string, FaceUv> {
  const clampX = (v: number) => Math.max(0, Math.min(tw, v));
  const clampY = (v: number) => Math.max(0, Math.min(th, v));
  const x0 = clampX(Math.min(from[0], to[0]));
  const x1 = clampX(Math.max(from[0], to[0]));
  const y0 = clampY(th - Math.max(from[1], to[1]));
  const y1 = clampY(th - Math.min(from[1], to[1]));
  const z0 = clampY(Math.min(from[2], to[2]));
  const z1 = clampY(Math.max(from[2], to[2]));
  const zx0 = clampX(Math.min(from[2], to[2]));
  const zx1 = clampX(Math.max(from[2], to[2]));
  return {
    north: { uv: [clampX(tw - x1), y0, clampX(tw - x0), y1], texture: 0 },
    south: { uv: [x0, y0, x1, y1], texture: 0 },
    east: { uv: [clampX(tw - zx1), y0, clampX(tw - zx0), y1], texture: 0 },
    west: { uv: [zx0, y0, zx1, y1], texture: 0 },
    up: { uv: [x0, z0, x1, z1], texture: 0 },
    down: { uv: [x0, clampY(th - z1), x1, clampY(th - z0)], texture: 0 },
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
      box_uv: proj.format !== 'java_block' && proj.format !== 'bedrock_block' && proj.format !== 'free',
    },
    name: proj.name,
    model_identifier: proj.model_identifier,
    ...(proj.java_block_version ? { java_block_version: proj.java_block_version } : {}),
    ...(proj.ambientocclusion !== undefined ? { ambientocclusion: proj.ambientocclusion } : {}),
    ...(proj.front_gui_light !== undefined ? { front_gui_light: proj.front_gui_light } : {}),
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
      ...(e.shade === false ? { shade: false } : {}),
      ...(e.rescale ? { rescale: true } : {}),
      ...(e.shade_direction_override ? { shade_direction_override: e.shade_direction_override } : {}),
      faces: e.faces,
    })),
    outliner,
    textures: proj.textures.map((t, idx) => {
      const png = encodeRgbaPng(t.width, t.height, t.rgba);
      return {
        uuid: t.uuid,
        id: t.id || String(idx),
        name: t.name.endsWith('.png') ? t.name : `${t.name}.png`,
        width: t.width,
        height: t.height,
        uv_width: proj.texture_width,
        uv_height: proj.texture_height,
        ...(t.particle ? { particle: true } : {}),
        ...(t.force_translucent ? { force_translucent: true } : {}),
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

function validateHeadlessShadeProps(
  proj: HeadlessProject,
  cubeName: string,
  shade: unknown,
  shadeDirectionOverride: unknown,
): { shade?: boolean; shade_direction_override?: ShadeDirection } {
  const result: { shade?: boolean; shade_direction_override?: ShadeDirection } = {};
  if (shadeDirectionOverride !== undefined) {
    const dir = String(shadeDirectionOverride);
    if (!VALID_SHADE_DIRECTIONS.has(dir)) {
      throw new Error(
        `Invalid shade_direction_override "${dir}" on "${cubeName}" — expected "" or north/south/east/west/up/down.`,
      );
    }
    if (dir !== '') {
      if (proj.format !== 'java_block') {
        throw new Error(
          `shade_direction_override is a Minecraft Java 26.3+ block model feature (current: ${proj.format}). ` +
          `Call set_project_settings with java_block_version: "26.3" on a java_block project first.`,
        );
      }
      const caps = getJavaBlockCapabilities(proj.java_block_version);
      if (!caps.supportsShadeDirectionOverride) {
        throw new Error(
          `shade_direction_override is a Minecraft Java 26.3+ block model feature (current: java_block ${caps.version}). ` +
          `Call set_project_settings with java_block_version: "26.3" first.`,
        );
      }
    }
    result.shade_direction_override = dir as ShadeDirection;
  }

  if (shade !== undefined) {
    const boolShade = Boolean(shade);
    if (!boolShade && proj.format === 'java_block') {
      const caps = getJavaBlockCapabilities(proj.java_block_version);
      if (!caps.supportsCubeShade) {
        throw new Error(
          `Cube "${cubeName}" sets "shade: false", which was removed in Minecraft Java 26.3; ` +
          `use "shade_direction_override" (e.g. "up") instead, or set java_block_version <= "1.21.11".`,
        );
      }
    }
    result.shade = boolShade;
  }
  return result;
}

interface JavaTexturePlanEntry {
  key: string;
  namespace: string;
  relPath: string;
  sprite: string;
  force_translucent?: boolean;
  texture: HeadlessTexture;
}

interface JavaTexturePlan {
  texturesMap: Record<string, any>;
  entries: JavaTexturePlanEntry[];
}

function sanitizeMcIdSegment(raw: string, fallback = ''): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function parseJavaTextureReference(
  rawName: string,
  fallbackLeaf = 'texture',
): { namespace: string; relPath: string; sprite: string } {
  const trimmed = String(rawName || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\.(png|jpe?g|webp|tga)$/i, '');
  let namespace = 'minecraft';
  let body = trimmed;
  let hasExplicitColon = false;
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx >= 0) {
    hasExplicitColon = true;
    namespace = sanitizeMcIdSegment(trimmed.slice(0, colonIdx), 'minecraft');
    body = trimmed.slice(colonIdx + 1);
  }
  const cleanSegments = body
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .map((seg) => sanitizeMcIdSegment(seg, ''))
    .filter(Boolean);
  let relPath: string;
  if (cleanSegments.length === 0) {
    relPath = `block/${sanitizeMcIdSegment(fallbackLeaf, 'texture')}`;
  } else if (cleanSegments.length === 1 && !hasExplicitColon) {
    relPath = `block/${cleanSegments[0]}`;
  } else {
    relPath = cleanSegments.join('/');
  }
  const sprite = namespace === 'minecraft' ? relPath : `${namespace}:${relPath}`;
  return { namespace, relPath, sprite };
}

function findHeadlessTextureIndex(textures: HeadlessTexture[], query: unknown): number {
  if (typeof query === 'number') {
    return Number.isInteger(query) && query >= 0 && query < textures.length ? query : -1;
  }
  const raw = String(query ?? '').trim();
  if (!raw) return -1;
  const q = raw.replace(/^#/, '');
  const qLower = q.toLowerCase();
  const qNoExt = qLower.replace(/\.(png|jpe?g|webp|tga)$/i, '');
  const directIdx = textures.findIndex((t) => {
    const tLower = t.name.toLowerCase();
    const tNoExt = tLower.replace(/\.(png|jpe?g|webp|tga)$/i, '');
    const ref = parseJavaTextureReference(t.name, 'texture');
    return (
      t.uuid === q ||
      t.id === q ||
      tLower === qLower ||
      tNoExt === qNoExt ||
      ref.sprite === qLower ||
      ref.relPath === qNoExt
    );
  });
  if (directIdx >= 0) return directIdx;
  if (/^\d+$/.test(q)) {
    const numIdx = Number(q);
    if (numIdx >= 0 && numIdx < textures.length) return numIdx;
  }
  return -1;
}

function buildJavaBlockTexturePlan(proj: HeadlessProject): JavaTexturePlan {
  if (proj.textures.length === 0) {
    return { texturesMap: {}, entries: [] };
  }
  const slug = sanitizeMcIdSegment(proj.name || 'custom_block', 'custom_block');
  const usedKeys = new Set<string>();
  const usedLocations = new Set<string>();
  const entries: JavaTexturePlanEntry[] = [];
  const texturesMap: Record<string, any> = {};
  let particleSprite: string | null = null;

  proj.textures.forEach((t, idx) => {
    let key = String(t.id ?? idx).trim() || String(idx);
    if (usedKeys.has(key)) {
      let suffix = idx;
      while (usedKeys.has(String(suffix))) suffix++;
      key = String(suffix);
    }
    usedKeys.add(key);

    const parsed = parseJavaTextureReference(t.name, `${slug}_${idx}`);
    const namespace = parsed.namespace;
    let relPath = parsed.relPath;
    if (usedLocations.has(`${namespace}:${relPath}`)) {
      const baseRel = relPath;
      let n = 1;
      while (usedLocations.has(`${namespace}:${baseRel}_${n}`)) n++;
      relPath = `${baseRel}_${n}`;
    }
    usedLocations.add(`${namespace}:${relPath}`);
    const sprite = namespace === 'minecraft' ? relPath : `${namespace}:${relPath}`;

    const entry: JavaTexturePlanEntry = {
      key,
      namespace,
      relPath,
      sprite,
      ...(t.force_translucent ? { force_translucent: true } : {}),
      texture: t,
    };
    entries.push(entry);

    texturesMap[key] = t.force_translucent
      ? { force_translucent: true, sprite }
      : sprite;

    if (t.particle) {
      particleSprite = sprite;
    } else if (idx === 0 && !particleSprite) {
      particleSprite = sprite;
    }
  });

  if (particleSprite && !('particle' in texturesMap)) {
    texturesMap.particle = particleSprite;
  }

  return { texturesMap, entries };
}

function resolveJavaTextureOutputPath(modelJsonPath: string, namespace: string, relPath: string): string {
  const resolvedModel = path.resolve(modelJsonPath);
  const modelDir = path.dirname(resolvedModel);
  const parsed = path.parse(modelDir);
  const relFromRoot = modelDir.slice(parsed.root.length);
  const segs = relFromRoot ? relFromRoot.split(path.sep).filter(Boolean) : [];
  const relParts = relPath.split('/').filter((s) => s.length > 0 && s !== '.' && s !== '..');
  if (relParts.length === 0) {
    throw new Error(`Invalid empty Java texture path for model "${modelJsonPath}".`);
  }
  const pngRelParts = [...relParts.slice(0, -1), `${relParts[relParts.length - 1]}.png`];

  // 1. Standard Minecraft Java resource-pack layout: .../assets/<modelNs>/models[/...]
  for (let i = segs.length - 3; i >= 0; i--) {
    if (segs[i] === 'assets' && segs[i + 2] === 'models') {
      const assetsRoot = path.join(parsed.root, ...segs.slice(0, i + 1));
      return resolveDiskPath(path.join(assetsRoot, namespace, 'textures', ...pngRelParts));
    }
  }

  // 2. Pack subroot layout: .../models[/block|item|...]
  for (let j = segs.length - 1; j >= Math.max(0, segs.length - 3); j--) {
    if (segs[j] === 'models') {
      const packSubroot = path.join(parsed.root, ...segs.slice(0, j));
      if (namespace === 'minecraft') {
        return resolveDiskPath(path.join(packSubroot, 'textures', ...pngRelParts));
      }
      return resolveDiskPath(path.join(packSubroot, 'assets', namespace, 'textures', ...pngRelParts));
    }
  }

  // 3. Standalone export directory: <modelDir>/textures/<relPath>.png (or <modelDir>/assets/<ns>/textures/<relPath>.png)
  if (namespace === 'minecraft') {
    return resolveDiskPath(path.join(modelDir, 'textures', ...pngRelParts));
  }
  return resolveDiskPath(path.join(modelDir, 'assets', namespace, 'textures', ...pngRelParts));
}

function applyHeadlessFaceSpecs(
  faces: Record<string, FaceUv>,
  rawFaces: Record<string, any>,
  textures: HeadlessTexture[],
): void {
  for (const fk of ['north', 'south', 'east', 'west', 'up', 'down']) {
    const fSpec = rawFaces[fk];
    if (!fSpec) continue;
    if (fSpec.enabled === false || fSpec.texture === null) {
      delete faces[fk];
      continue;
    }
    const base: FaceUv = faces[fk]
      ? { ...faces[fk], uv: [...faces[fk].uv] as [number, number, number, number] }
      : { uv: [0, 0, 16, 16], texture: 0 };
    if (Array.isArray(fSpec.uv) && fSpec.uv.length === 4) {
      base.uv = [Number(fSpec.uv[0]), Number(fSpec.uv[1]), Number(fSpec.uv[2]), Number(fSpec.uv[3])];
    }
    if (fSpec.rotation !== undefined) {
      const rot = Number(fSpec.rotation);
      if (!VALID_FACE_ROTATIONS.has(rot)) {
        throw new Error(`Invalid UV rotation ${fSpec.rotation} on face "${fk}" — expected 0, 90, 180, or 270.`);
      }
      base.rotation = rot;
    }
    if (fSpec.cullface !== undefined) {
      base.cullface = String(fSpec.cullface);
    }
    if (fSpec.tint !== undefined) {
      base.tint = Number(fSpec.tint);
    }
    if (fSpec.texture !== undefined) {
      const idx = findHeadlessTextureIndex(textures, fSpec.texture);
      if (idx >= 0) {
        base.texture = idx;
      } else {
        const q = String(fSpec.texture).trim().replace(/^#/, '');
        if (/^\d+$/.test(q)) {
          base.texture = Number(q);
        } else {
          throw new Error(`Texture "${fSpec.texture}" not found`);
        }
      }
    }
    faces[fk] = base;
  }
}

function validateJavaBlockElement(c: HeadlessCube, javaBlockVersion?: string): string[] {
  const errors: string[] = [];
  let caps: JavaBlockCapabilities;
  try {
    caps = getJavaBlockCapabilities(javaBlockVersion);
  } catch (err: any) {
    return [err?.message || String(err)];
  }

  const inf = Number(c.inflate || 0);
  const effFrom: Vec3 = [c.from[0] - inf, c.from[1] - inf, c.from[2] - inf];
  const effTo: Vec3 = [c.to[0] + inf, c.to[1] + inf, c.to[2] + inf];
  const dx = Math.abs(effTo[0] - effFrom[0]);
  const dy = Math.abs(effTo[1] - effFrom[1]);
  const dz = Math.abs(effTo[2] - effFrom[2]);
  if (dx < 1e-6 && dy < 1e-6 && dz < 1e-6) {
    errors.push(`java_block element "${c.name}" is degenerate ([0, 0, 0] size at [${effFrom.join(', ')}]).`);
  }
  for (let axis = 0; axis < 3; axis++) {
    const fVal = effFrom[axis];
    const tVal = effTo[axis];
    const axisName = ['X', 'Y', 'Z'][axis];
    if (!Number.isFinite(fVal) || !Number.isFinite(tVal) || fVal < -16 - 1e-6 || fVal > 32 + 1e-6 || tVal < -16 - 1e-6 || tVal > 32 + 1e-6) {
      errors.push(
        `java_block element "${c.name}" has out-of-range ${axisName} coordinates (from=[${effFrom.join(', ')}], to=[${effTo.join(', ')}]); ` +
        `Minecraft Java block/item models require all element coordinates within [-16, 32].`,
      );
      break;
    }
    if (fVal > tVal + 1e-6) {
      errors.push(
        `java_block element "${c.name}" has inverted ${axisName} bounds (from[${axisName}]=${fVal} > to[${axisName}]=${tVal}); expected from <= to.`,
      );
      break;
    }
  }

  const [rx, ry, rz] = c.rotation || [0, 0, 0];
  const nonZeroAxes = [
    Math.abs(rx) > 1e-5 ? { axis: 'x', angle: rx } : null,
    Math.abs(ry) > 1e-5 ? { axis: 'y', angle: ry } : null,
    Math.abs(rz) > 1e-5 ? { axis: 'z', angle: rz } : null,
  ].filter((x): x is { axis: string; angle: number } => Boolean(x));

  if (caps.rotationSingleAxisLimit45) {
    if (nonZeroAxes.length > 1) {
      errors.push(
        `java_block (${caps.version}) element "${c.name}" has multi-axis rotation [${rx}, ${ry}, ${rz}]; ` +
        `Minecraft Java < 1.21.11 block/item JSON supports at most one rotation axis per element.`,
      );
    } else if (nonZeroAxes.length === 1) {
      const { axis, angle } = nonZeroAxes[0];
      const allowedSteps = [-45, -22.5, 0, 22.5, 45];
      if (Math.abs(angle) > 45 + 1e-5) {
        errors.push(
          `java_block (${caps.version}) element "${c.name}" has out-of-range rotation angle ${angle}° on ${axis}-axis; ` +
          `Minecraft Java ${caps.version} block/item models require rotation angles within [-45, 45].`,
        );
      } else if (caps.rotationSnap225 && !allowedSteps.some((step) => Math.abs(angle - step) <= 1e-4)) {
        errors.push(
          `java_block (${caps.version}) element "${c.name}" has unsupported rotation angle ${angle}° on ${axis}-axis; ` +
          `Minecraft Java 1.9.0 block/item models require 22.5° steps (-45, -22.5, 0, 22.5, 45); ` +
          `set java_block_version to "1.21.6" for arbitrary [-45, 45] angles or "1.21.11"/"26.3" for unrestricted rotation.`,
        );
      }
    }
  }

  if (c.shade_direction_override && !caps.supportsShadeDirectionOverride) {
    errors.push(
      `java_block (${caps.version}) element "${c.name}" uses shade_direction_override "${c.shade_direction_override}", ` +
      `which requires java_block_version "26.3".`,
    );
  }
  if (c.shade === false && !caps.supportsCubeShade) {
    errors.push(
      `java_block (${caps.version}) element "${c.name}" sets "shade: false", which was removed in Minecraft Java 26.3; ` +
      `use "shade_direction_override" (e.g. "up") instead.`,
    );
  }

  return errors;
}

function serializeJavaBlock(proj: HeadlessProject): Record<string, any> {
  const caps = getJavaBlockCapabilities(proj.java_block_version);
  const tw = Math.max(1, proj.texture_width || 16);
  const th = Math.max(1, proj.texture_height || 16);
  const sx = 16 / tw;
  const sy = 16 / th;
  const texPlan = buildJavaBlockTexturePlan(proj);

  const visibleCubes = proj.elements.filter((e) => e.type !== 'locator' && e.visibility !== false);
  const allErrors: string[] = [];
  for (const c of visibleCubes) {
    allErrors.push(...validateJavaBlockElement(c, caps.version));
  }
  if (allErrors.length) {
    throw new Error(allErrors.join(' '));
  }

  const elements = visibleCubes.map((c) => {
    const inf = Number(c.inflate || 0);
    const effFrom: Vec3 = inf
      ? [c.from[0] - inf, c.from[1] - inf, c.from[2] - inf]
      : c.from;
    const effTo: Vec3 = inf
      ? [c.to[0] + inf, c.to[1] + inf, c.to[2] + inf]
      : c.to;

    const faces: Record<string, any> = {};
    for (const dir of ['north', 'east', 'south', 'west', 'up', 'down']) {
      const f = c.faces[dir];
      if (!f || f.texture === null) continue;
      const rawUv = [f.uv[0] * sx, f.uv[1] * sy, f.uv[2] * sx, f.uv[3] * sy];
      if (rawUv.some((v) => !Number.isFinite(v) || v < -1e-3 || v > 16 + 1e-3)) {
        throw new Error(
          `java_block element "${c.name}" face "${dir}" has out-of-bounds UV [${rawUv.map((v) => Number(v.toFixed(4))).join(', ')}]; ` +
          `normalized Java block UVs must lie within [0, 16].`,
        );
      }
      const faceOut: Record<string, any> = {
        uv: rawUv.map((v) => Number(Math.max(0, Math.min(16, v)).toFixed(4))),
      };
      if (f.rotation) faceOut.rotation = f.rotation;
      if (texPlan.entries.length === 0) {
        faceOut.texture = '#missing';
      } else {
        const texIdx = typeof f.texture === 'number' && f.texture >= 0 && f.texture < texPlan.entries.length
          ? f.texture
          : 0;
        faceOut.texture = `#${texPlan.entries[texIdx].key}`;
      }
      if (f.cullface) faceOut.cullface = f.cullface;
      if (typeof f.tint === 'number' && f.tint >= 0) faceOut.tintindex = f.tint;
      faces[dir] = faceOut;
    }

    const el: Record<string, any> = {
      name: c.name,
      from: effFrom,
      to: effTo,
    };
    if (caps.supportsCubeShade && c.shade === false) {
      el.shade = false;
    }
    if (caps.supportsShadeDirectionOverride && c.shade_direction_override) {
      el.shade_direction_override = c.shade_direction_override;
    }

    const [rx, ry, rz] = c.rotation || [0, 0, 0];
    const nonZeroAxes = [
      Math.abs(rx) > 1e-5 ? { axis: 'x', angle: rx } : null,
      Math.abs(ry) > 1e-5 ? { axis: 'y', angle: ry } : null,
      Math.abs(rz) > 1e-5 ? { axis: 'z', angle: rz } : null,
    ].filter((x): x is { axis: string; angle: number } => Boolean(x));

    if (caps.rotationSingleAxisLimit45) {
      if (nonZeroAxes.length === 1) {
        el.rotation = {
          angle: nonZeroAxes[0].angle,
          axis: nonZeroAxes[0].axis,
          origin: c.origin,
          ...(c.rescale ? { rescale: true } : {}),
        };
      } else if (c.rescale) {
        el.rotation = {
          angle: 0,
          axis: 'y',
          origin: c.origin,
          rescale: true,
        };
      }
    } else {
      if (nonZeroAxes.length > 0 || c.rescale) {
        el.rotation = {
          origin: c.origin,
          x: rx,
          y: ry,
          z: rz,
          ...(c.rescale ? { rescale: true } : {}),
        };
      }
    }

    el.faces = faces;
    return el;
  });

  const out: Record<string, any> = {
    format_version: caps.version,
    credit: 'Made with BlockBenchLocal',
  };
  if (proj.ambientocclusion === false) out.ambientocclusion = false;
  out.texture_size = [tw, th];
  if (Object.keys(texPlan.texturesMap).length > 0) {
    out.textures = texPlan.texturesMap;
  }
  if (proj.front_gui_light === true) out.gui_light = 'front';
  out.elements = elements;
  return out;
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

  const fmt = String(raw?.meta?.model_format || 'bedrock');
  const elements: HeadlessCube[] = (raw?.elements || []).map((e: any) => {
    const uuid = String(e.uuid || randomUUID());
    const from: Vec3 = (Array.isArray(e.from) ? e.from.slice(0, 3) : [0, 0, 0]) as Vec3;
    const to: Vec3 = (Array.isArray(e.to) ? e.to.slice(0, 3) : [1, 1, 1]) as Vec3;
    const uvOffset: [number, number] = Array.isArray(e.uv_offset) ? [e.uv_offset[0] || 0, e.uv_offset[1] || 0] : [0, 0];
    const boxUv = e.box_uv !== false;
    const rawShadeOverride = typeof e.shade_direction_override === 'string' && VALID_SHADE_DIRECTIONS.has(e.shade_direction_override)
      ? (e.shade_direction_override as ShadeDirection)
      : undefined;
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
      box_uv: boxUv,
      uv_offset: uvOffset,
      visibility: e.visibility !== false,
      ...(e.shade === false ? { shade: false } : {}),
      ...(e.rescale ? { rescale: true } : {}),
      ...(rawShadeOverride ? { shade_direction_override: rawShadeOverride } : {}),
      faces: e.faces || (boxUv ? computeDefaultFaces(from, to, uvOffset[0], uvOffset[1]) : computePerFaceAutoUv(from, to, resW, resH)),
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
          ...(t.particle ? { particle: true } : {}),
          ...(t.force_translucent ? { force_translucent: true } : {}),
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
      ...(t.particle ? { particle: true } : {}),
      ...(t.force_translucent ? { force_translucent: true } : {}),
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
  const loadedJavaVersion =
    typeof raw?.java_block_version === 'string' && VALID_JAVA_BLOCK_VERSIONS.has(raw.java_block_version)
      ? (raw.java_block_version as JavaBlockVersion)
      : undefined;
  return {
    name: projName,
    format: fmt,
    model_identifier: normalizeGeometryIdentifier(raw?.model_identifier, projName),
    texture_width: resW,
    texture_height: resH,
    ...(loadedJavaVersion ? { java_block_version: loadedJavaVersion } : {}),
    ...(typeof raw?.ambientocclusion === 'boolean' ? { ambientocclusion: raw.ambientocclusion } : {}),
    ...(typeof raw?.front_gui_light === 'boolean' ? { front_gui_light: raw.front_gui_light } : {}),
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
      const defaultRes = format === 'java_block' || format === 'bedrock_block' ? 16 : 64;
      const tw = Number(params.texture_width || params.resolution?.[0] || defaultRes);
      const th = Number(params.texture_height || params.resolution?.[1] || defaultRes);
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
        ...(p.format === 'java_block' ? { java_block_version: p.java_block_version || '1.9.0' } : {}),
        ...(p.ambientocclusion !== undefined ? { ambientocclusion: p.ambientocclusion } : {}),
        ...(p.front_gui_light !== undefined ? { front_gui_light: p.front_gui_light } : {}),
        group_count: p.groups.length,
        element_count: p.elements.length,
        texture_count: p.textures.length,
        animation_count: p.animations.length,
      };
    }

    case 'set_project_settings': {
      const p = mustProject();
      const oldW = p.texture_width;
      const oldH = p.texture_height;
      if (params.name) p.name = String(params.name);
      if (params.model_identifier) p.model_identifier = String(params.model_identifier);
      if (params.texture_width) p.texture_width = Number(params.texture_width);
      if (params.texture_height) p.texture_height = Number(params.texture_height);
      if (params.modify_uv === true && (p.texture_width !== oldW || p.texture_height !== oldH) && oldW > 0 && oldH > 0) {
        const sx = p.texture_width / oldW;
        const sy = p.texture_height / oldH;
        for (const el of p.elements) {
          el.uv_offset = [el.uv_offset[0] * sx, el.uv_offset[1] * sy];
          for (const fk of Object.keys(el.faces)) {
            const f = el.faces[fk];
            if (f?.uv) {
              f.uv = [f.uv[0] * sx, f.uv[1] * sy, f.uv[2] * sx, f.uv[3] * sy];
            }
          }
        }
      }
      if (params.ambientocclusion !== undefined) p.ambientocclusion = Boolean(params.ambientocclusion);
      if (params.front_gui_light !== undefined) p.front_gui_light = Boolean(params.front_gui_light);
      if (params.java_block_version !== undefined) {
        const caps = getJavaBlockCapabilities(String(params.java_block_version));
        p.java_block_version = caps.version;
      }
      saveStateIfNeeded();
      return {
        updated: true,
        name: p.name,
        model_identifier: p.model_identifier,
        resolution: [p.texture_width, p.texture_height],
        java_block_version: p.java_block_version,
        ...(p.ambientocclusion !== undefined ? { ambientocclusion: p.ambientocclusion } : {}),
        ...(p.front_gui_light !== undefined ? { front_gui_light: p.front_gui_light } : {}),
      };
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
      const staged: HeadlessCube[] = [];

      for (const item of items) {
        const elName = String(item.name || `${kind}_${p.elements.length + staged.length}`);
        const shadeProps = kind === 'locator'
          ? {}
          : validateHeadlessShadeProps(p, elName, item.shade, item.shade_direction_override);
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
        const defaultBoxUv = p.format !== 'java_block' && p.format !== 'bedrock_block' && p.format !== 'free';
        const boxUv = item.box_uv !== undefined ? Boolean(item.box_uv) : defaultBoxUv;
        const computedFaces = boxUv
          ? computeDefaultFaces(from, to, uvOffset[0], uvOffset[1])
          : computePerFaceAutoUv(from, to, p.texture_width || 16, p.texture_height || 16);
        if (item.faces && typeof item.faces === 'object') {
          applyHeadlessFaceSpecs(computedFaces, item.faces, p.textures);
        }
        const el: HeadlessCube = {
          uuid: randomUUID(),
          type: kind,
          name: elName,
          parent: item.parent && item.parent !== 'root' ? String(item.parent) : null,
          from,
          to,
          origin,
          rotation: (Array.isArray(item.rotation) ? item.rotation.slice(0, 3) : [0, 0, 0]) as Vec3,
          inflate: Number(item.inflate || 0),
          mirror_uv: Boolean(item.mirror || item.mirror_uv),
          box_uv: boxUv,
          uv_offset: uvOffset,
          visibility: item.visibility !== false,
          ...(shadeProps.shade === false ? { shade: false } : {}),
          ...(item.rescale !== undefined ? { rescale: Boolean(item.rescale) } : {}),
          ...(shadeProps.shade_direction_override ? { shade_direction_override: shadeProps.shade_direction_override } : {}),
          faces: computedFaces,
        };
        staged.push(el);
        added.push({ uuid: el.uuid, name: el.name, parent: el.parent });
      }
      p.elements.push(...staged);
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
          ...(e.shade === false ? { shade: false } : {}),
          ...(e.rescale ? { rescale: true } : {}),
          ...(e.shade_direction_override ? { shade_direction_override: e.shade_direction_override } : {}),
        })),
      };
    }

    case 'get_element': {
      const p = mustProject();
      const target = String(params.id || params.target || params.name || params.uuid || '');
      const el = p.elements.find((e) => e.name === target || e.uuid === target);
      if (el) return el;
      const grp = p.groups.find((g) => g.name === target || g.uuid === target);
      if (grp) return grp;
      throw new Error(`Element or group not found: "${target}"`);
    }

    case 'update_elements': {
      const p = mustProject();
      const updates = Array.isArray(params.elements)
        ? params.elements
        : Array.isArray(params.updates)
          ? params.updates
          : [params];
      let count = 0;
      for (const u of updates) {
        const key = String(u.id || u.target || u.uuid || u.name || '');
        const el = p.elements.find((e) => e.name === key || e.uuid === key);
        if (el) {
          const shadeProps = validateHeadlessShadeProps(p, el.name, u.shade, u.shade_direction_override);
          if (u.new_name) el.name = String(u.new_name);
          else if (u.name && (u.id || u.target || u.uuid)) el.name = String(u.name);
          if (Array.isArray(u.from)) el.from = u.from.slice(0, 3) as Vec3;
          if (Array.isArray(u.to)) el.to = u.to.slice(0, 3) as Vec3;
          if (Array.isArray(u.origin)) el.origin = u.origin.slice(0, 3) as Vec3;
          if (Array.isArray(u.rotation)) el.rotation = u.rotation.slice(0, 3) as Vec3;
          if (Array.isArray(u.position) && el.type === 'locator') {
            el.from = u.position.slice(0, 3) as Vec3;
            el.to = u.position.slice(0, 3) as Vec3;
          }
          if (u.inflate !== undefined) el.inflate = Number(u.inflate);
          if (u.visibility !== undefined) el.visibility = Boolean(u.visibility);
          if (u.mirror_uv !== undefined) el.mirror_uv = Boolean(u.mirror_uv);
          if (u.box_uv !== undefined) el.box_uv = Boolean(u.box_uv);
          if (u.rescale !== undefined) {
            if (u.rescale) el.rescale = true;
            else delete el.rescale;
          }
          if (shadeProps.shade !== undefined) {
            if (shadeProps.shade === false) el.shade = false;
            else delete el.shade;
          }
          if (shadeProps.shade_direction_override !== undefined) {
            if (shadeProps.shade_direction_override) el.shade_direction_override = shadeProps.shade_direction_override;
            else delete el.shade_direction_override;
          }
          if (u.parent !== undefined) el.parent = u.parent && u.parent !== 'root' ? String(u.parent) : null;
          if (Array.isArray(u.uv_offset)) {
            el.uv_offset = [Number(u.uv_offset[0] || 0), Number(u.uv_offset[1] || 0)];
            if (el.box_uv) {
              el.faces = computeDefaultFaces(el.from, el.to, el.uv_offset[0], el.uv_offset[1]);
            }
          }
          if (u.faces && typeof u.faces === 'object') {
            applyHeadlessFaceSpecs(el.faces, u.faces, p.textures);
          }
          count++;
          continue;
        }
        const grp = p.groups.find((g) => g.name === key || g.uuid === key);
        if (grp) {
          if (u.shade_direction_override !== undefined) {
            throw new Error(`shade_direction_override applies to cubes; "${grp.name}" is a group.`);
          }
          if (u.new_name) grp.name = String(u.new_name);
          else if (u.name && (u.id || u.target || u.uuid)) grp.name = String(u.name);
          if (Array.isArray(u.origin)) grp.origin = u.origin.slice(0, 3) as Vec3;
          if (Array.isArray(u.rotation)) grp.rotation = u.rotation.slice(0, 3) as Vec3;
          if (u.visibility !== undefined) grp.visibility = Boolean(u.visibility);
          if (u.parent !== undefined) grp.parent = u.parent && u.parent !== 'root' ? String(u.parent) : null;
          count++;
          continue;
        }
        throw new Error(`Element or group not found: "${key}"`);
      }
      saveStateIfNeeded();
      return { updated: count };
    }

    case 'delete_elements': {
      const p = mustProject();
      const targets = new Set<string>((params.ids || params.targets || params.elements || []).map(String));
      const before = p.elements.length + p.groups.length;
      p.elements = p.elements.filter((e) => !targets.has(e.name) && !targets.has(e.uuid));
      p.groups = p.groups.filter((g) => !targets.has(g.name) && !targets.has(g.uuid));
      saveStateIfNeeded();
      return { deleted: before - (p.elements.length + p.groups.length) };
    }

    case 'duplicate_elements': {
      const p = mustProject();
      const targets: string[] = (params.ids || params.targets || params.elements || []).map(String);
      const created: string[] = [];
      for (const t of targets) {
        const el = p.elements.find((e) => e.name === t || e.uuid === t);
        if (el) {
          const copy: HeadlessCube = JSON.parse(JSON.stringify(el));
          copy.uuid = randomUUID();
          copy.name = targets.length === 1 && params.name ? String(params.name) : `${el.name}_copy`;
          if (Array.isArray(params.offset)) {
            copy.from = [copy.from[0] + params.offset[0], copy.from[1] + params.offset[1], copy.from[2] + params.offset[2]];
            copy.to = [copy.to[0] + params.offset[0], copy.to[1] + params.offset[1], copy.to[2] + params.offset[2]];
            copy.origin = [copy.origin[0] + params.offset[0], copy.origin[1] + params.offset[1], copy.origin[2] + params.offset[2]];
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
      const targets: string[] = (params.ids || params.targets || params.elements || []).map(String);
      const axis = (params.axis === 'y' || params.axis === 'z' ? params.axis : 'x') as 'x' | 'y' | 'z';
      const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
      const center = params.center !== undefined ? Number(params.center) : p.format === 'java_block' ? 8 : 0;
      const shouldDuplicate = params.duplicate === true;
      const mirrored: string[] = [];
      for (const t of targets) {
        const el = p.elements.find((e) => e.name === t || e.uuid === t);
        if (el) {
          const targetEl: HeadlessCube = shouldDuplicate ? JSON.parse(JSON.stringify(el)) : el;
          if (shouldDuplicate) {
            targetEl.uuid = randomUUID();
            if (params.rename !== false) {
              targetEl.name = el.name.includes('left')
                ? el.name.replace('left', 'right')
                : el.name.includes('right')
                  ? el.name.replace('right', 'left')
                  : `${el.name}_mirrored`;
            }
          }
          const oldFrom = [...el.from] as Vec3;
          const oldTo = [...el.to] as Vec3;
          targetEl.from[axisIdx] = 2 * center - oldTo[axisIdx];
          targetEl.to[axisIdx] = 2 * center - oldFrom[axisIdx];
          targetEl.origin[axisIdx] = 2 * center - el.origin[axisIdx];
          for (let i = 0; i < 3; i++) {
            if (i !== axisIdx) targetEl.rotation[i] = -el.rotation[i];
          }
          targetEl.mirror_uv = !el.mirror_uv;
          if (targetEl.shade_direction_override) {
            const swapMap: Record<string, ShadeDirection> =
              axis === 'x'
                ? { east: 'west', west: 'east' }
                : axis === 'y'
                  ? { up: 'down', down: 'up' }
                  : { north: 'south', south: 'north' };
            if (swapMap[targetEl.shade_direction_override]) {
              targetEl.shade_direction_override = swapMap[targetEl.shade_direction_override];
            }
          }
          if (shouldDuplicate) p.elements.push(targetEl);
          mirrored.push(targetEl.name);
        }
      }
      saveStateIfNeeded();
      return { mirrored: mirrored.length, names: mirrored };
    }

    case 'select_elements': {
      const p = mustProject();
      if (params.mode === 'all') {
        p.selected = p.elements.map((e) => e.uuid);
      } else if (params.mode === 'none') {
        p.selected = [];
      } else {
        p.selected = (params.ids || params.targets || params.elements || []).map(String);
      }
      saveStateIfNeeded();
      return { selected: p.selected };
    }

    // ────────── Textures & Painting ──────────

    case 'create_texture': {
      const p = mustProject();
      let w = Number(params.width || p.texture_width || 64);
      let h = Number(params.height || p.texture_height || 64);
      let rgba: Buffer;
      if (params.data) {
        const b64 = String(params.data).replace(/^data:image\/\w+;base64,/, '');
        const decoded = decodeRgbaPng(Buffer.from(b64, 'base64'));
        w = decoded.width;
        h = decoded.height;
        rgba = Buffer.from(decoded.rgba);
      } else {
        rgba = Buffer.alloc(w * h * 4, 0);
        if (params.fill_color || params.color) {
          const col = parseColor(params.fill_color || params.color);
          for (let i = 0; i < w * h; i++) {
            rgba[i * 4] = col[0];
            rgba[i * 4 + 1] = col[1];
            rgba[i * 4 + 2] = col[2];
            rgba[i * 4 + 3] = col[3];
          }
        }
      }
      const existingIds = new Set(p.textures.map((t) => t.id));
      let nextId = p.textures.length;
      while (existingIds.has(String(nextId))) nextId++;
      if (params.particle) {
        for (const existing of p.textures) delete existing.particle;
      }
      const tex: HeadlessTexture = {
        uuid: randomUUID(),
        id: String(nextId),
        name: String(params.name || `texture_${nextId}`),
        width: w,
        height: h,
        ...(params.particle ? { particle: true } : {}),
        ...(params.force_translucent ? { force_translucent: true } : {}),
        rgba,
      };
      p.textures.push(tex);
      const newIdx = p.textures.length - 1;
      if (params.apply_to_all) {
        for (const el of p.elements) {
          if (el.type === 'locator') continue;
          for (const fk of Object.keys(el.faces)) {
            if (el.faces[fk]) el.faces[fk].texture = newIdx;
          }
        }
      }
      saveStateIfNeeded();
      return {
        created: true,
        uuid: tex.uuid,
        id: tex.id,
        name: tex.name,
        width: w,
        height: h,
        ...(tex.particle ? { particle: true } : {}),
        ...(tex.force_translucent ? { force_translucent: true } : {}),
      };
    }

    case 'import_texture': {
      const p = mustProject();
      if (!params.path) throw new Error('Missing "path" to an image file.');
      const imgPath = resolveDiskPath(String(params.path));
      const decoded = decodeRgbaPng(fs.readFileSync(imgPath));
      const existingIds = new Set(p.textures.map((t) => t.id));
      let nextId = p.textures.length;
      while (existingIds.has(String(nextId))) nextId++;
      if (params.particle) {
        for (const existing of p.textures) delete existing.particle;
      }
      const tex: HeadlessTexture = {
        uuid: randomUUID(),
        id: String(nextId),
        name: String(params.name || path.basename(imgPath)),
        width: decoded.width,
        height: decoded.height,
        ...(params.particle ? { particle: true } : {}),
        ...(params.force_translucent ? { force_translucent: true } : {}),
        rgba: Buffer.from(decoded.rgba),
      };
      p.textures.push(tex);
      saveStateIfNeeded();
      return {
        imported: true,
        uuid: tex.uuid,
        id: tex.id,
        name: tex.name,
        width: tex.width,
        height: tex.height,
        ...(tex.particle ? { particle: true } : {}),
        ...(tex.force_translucent ? { force_translucent: true } : {}),
      };
    }

    case 'apply_texture': {
      const p = mustProject();
      const texIdx = findHeadlessTextureIndex(p.textures, params.texture);
      if (texIdx < 0) throw new Error(`Texture "${params.texture}" not found`);
      const tex = p.textures[texIdx];

      let targetCubes: HeadlessCube[];
      if (Array.isArray(params.elements) && params.elements.length > 0) {
        const matchedCubeSet = new Set<HeadlessCube>();
        for (const rawId of params.elements) {
          const id = String(rawId);
          const lower = id.toLowerCase();
          const direct = p.elements.filter((e) => e.type !== 'locator' && (e.uuid === id || e.name.toLowerCase() === lower));
          const grps = p.groups.filter((g) => g.uuid === id || g.name.toLowerCase() === lower);
          if (!direct.length && !grps.length) {
            throw new Error(`Element or group not found: "${id}"`);
          }
          for (const d of direct) matchedCubeSet.add(d);
          if (grps.length) {
            const gKeys = new Set<string>();
            for (const g of grps) {
              gKeys.add(g.name);
              gKeys.add(g.uuid);
            }
            let grown = true;
            while (grown) {
              grown = false;
              for (const g of p.groups) {
                if (g.parent && gKeys.has(g.parent) && !gKeys.has(g.uuid)) {
                  gKeys.add(g.name);
                  gKeys.add(g.uuid);
                  grown = true;
                }
              }
            }
            for (const e of p.elements) {
              if (e.type !== 'locator' && e.parent !== null && gKeys.has(e.parent)) {
                matchedCubeSet.add(e);
              }
            }
          }
        }
        targetCubes = [...matchedCubeSet];
      } else {
        targetCubes = p.elements.filter((e) => e.type !== 'locator');
      }

      const wantedFaces = Array.isArray(params.faces)
        ? params.faces.map(String)
        : ['north', 'south', 'east', 'west', 'up', 'down'];
      for (const cube of targetCubes) {
        for (const fk of wantedFaces) {
          const f = cube.faces[fk];
          if (!f) continue;
          if (params.mode === 'blank' && f.texture !== undefined && f.texture !== null) continue;
          f.texture = texIdx;
        }
      }
      saveStateIfNeeded();
      return {
        applied_to: Array.isArray(params.elements) && params.elements.length > 0
          ? targetCubes.map((c) => c.name)
          : 'all elements',
        mode: params.mode || 'all',
        texture: tex.name,
      };
    }

    case 'delete_texture': {
      const p = mustProject();
      const query = params.id ?? params.texture ?? params.name;
      const delIdx = findHeadlessTextureIndex(p.textures, query);
      if (delIdx < 0) throw new Error(`Texture "${query}" not found`);
      const [removed] = p.textures.splice(delIdx, 1);
      for (const el of p.elements) {
        if (el.type === 'locator') continue;
        for (const fk of Object.keys(el.faces)) {
          const f = el.faces[fk];
          if (!f || typeof f.texture !== 'number') continue;
          if (f.texture === delIdx) {
            f.texture = p.textures.length > 0 ? 0 : undefined;
          } else if (f.texture > delIdx) {
            f.texture -= 1;
          }
        }
      }
      saveStateIfNeeded();
      return { deleted: removed.name, remaining: p.textures.length };
    }

    case 'set_cube_uv': {
      const p = mustProject();
      const cubes = Array.isArray(params.cubes) ? params.cubes : [];
      if (!cubes.length) throw new Error('set_cube_uv: pass a non-empty "cubes" array.');
      for (const u of cubes) {
        const key = String(u.id || u.target || u.uuid || u.name || '');
        const el = p.elements.find((e) => e.type !== 'locator' && (e.name === key || e.uuid === key));
        if (!el) throw new Error(`Cube not found: "${key}"`);
        if (u.box_uv !== undefined) el.box_uv = Boolean(u.box_uv);
        if (u.mirror_uv !== undefined) el.mirror_uv = Boolean(u.mirror_uv);
        if (Array.isArray(u.uv_offset)) {
          el.uv_offset = [Number(u.uv_offset[0] || 0), Number(u.uv_offset[1] || 0)];
          if (el.box_uv) {
            el.faces = computeDefaultFaces(el.from, el.to, el.uv_offset[0], el.uv_offset[1]);
          }
        }
        if (u.faces && typeof u.faces === 'object') {
          applyHeadlessFaceSpecs(el.faces, u.faces, p.textures);
        }
      }
      saveStateIfNeeded();
      return { updated: cubes.length };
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
          ...(t.particle ? { particle: true } : {}),
          ...(t.force_translucent ? { force_translucent: true } : {}),
        })),
      };
    }

    case 'get_texture': {
      const p = mustProject();
      if (params.layer !== undefined) {
        throw new Error(
          `Texture layers ("layer": "${params.layer}") require a Blockbench Studio/Desktop window; ` +
          `pure-Node headless textures use a single flat RGBA bitmap.`,
        );
      }
      if (!p.textures.length) throw new Error('No texture exists in project');
      const texQuery = params.id ?? params.texture;
      let tex: HeadlessTexture | undefined;
      if (texQuery !== undefined) {
        const idx = findHeadlessTextureIndex(p.textures, texQuery);
        if (idx < 0) throw new Error(`Texture "${texQuery}" not found`);
        tex = p.textures[idx];
      } else {
        tex = p.textures[0];
      }

      if (params.element !== undefined) {
        const elKey = String(params.element);
        const groupKeys = new Set<string>();
        for (const g of p.groups) {
          if (g.uuid === elKey || g.name.toLowerCase() === elKey.toLowerCase()) {
            groupKeys.add(g.name);
            groupKeys.add(g.uuid);
          }
        }
        let grown = true;
        while (grown) {
          grown = false;
          for (const g of p.groups) {
            if (g.parent && groupKeys.has(g.parent) && !groupKeys.has(g.uuid)) {
              groupKeys.add(g.name);
              groupKeys.add(g.uuid);
              grown = true;
            }
          }
        }
        const cubes = elKey === '*' || elKey === '**'
          ? p.elements.filter((e) => e.type !== 'locator')
          : p.elements.filter(
              (e) =>
                e.type !== 'locator' &&
                (e.uuid === elKey || e.name.toLowerCase() === elKey.toLowerCase() || (e.parent !== null && groupKeys.has(e.parent))),
            );
        if (!cubes.length) throw new Error(`No cubes matched element "${elKey}" in get_texture`);
        const wantedFaces = params.faces === 'all'
          ? ['north', 'south', 'east', 'west', 'up', 'down']
          : Array.isArray(params.faces)
            ? params.faces
            : params.face
              ? [params.face]
              : ['north', 'south', 'east', 'west', 'up', 'down'];
        if (texQuery === undefined) {
          for (const c of cubes) {
            let foundFaceTex: HeadlessTexture | undefined;
            for (const fk of wantedFaces) {
              const f = c.faces[fk];
              if (f && typeof f.texture === 'number' && p.textures[f.texture]) {
                foundFaceTex = p.textures[f.texture];
                break;
              }
            }
            if (foundFaceTex) {
              tex = foundFaceTex;
              break;
            }
          }
        }
        const fx = tex.width / (p.texture_width || tex.width);
        const fy = tex.height / (p.texture_height || tex.height);
        const pad = Math.max(0, Number(params.padding ?? 0));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const c of cubes) {
          for (const fk of wantedFaces) {
            const f = c.faces[fk];
            if (!f) continue;
            minX = Math.min(minX, Math.floor((Math.min(f.uv[0], f.uv[2]) - pad) * fx));
            minY = Math.min(minY, Math.floor((Math.min(f.uv[1], f.uv[3]) - pad) * fy));
            maxX = Math.max(maxX, Math.ceil((Math.max(f.uv[0], f.uv[2]) + pad) * fx));
            maxY = Math.max(maxY, Math.ceil((Math.max(f.uv[1], f.uv[3]) + pad) * fy));
          }
        }
        const cx0 = Math.max(0, Math.min(tex.width - 1, minX));
        const cy0 = Math.max(0, Math.min(tex.height - 1, minY));
        const cx1 = Math.max(cx0 + 1, Math.min(tex.width, maxX));
        const cy1 = Math.max(cy0 + 1, Math.min(tex.height, maxY));
        const cw = cx1 - cx0;
        const ch = cy1 - cy0;
        const cropped = Buffer.alloc(cw * ch * 4);
        for (let y = 0; y < ch; y++) {
          const srcRow = ((cy0 + y) * tex.width + cx0) * 4;
          tex.rgba.copy(cropped, y * cw * 4, srcRow, srcRow + cw * 4);
        }
        const png = encodeRgbaPng(cw, ch, cropped);
        return {
          name: tex.name,
          width: cw,
          height: ch,
          crop: [cx0, cy0, cw, ch],
          __image: `data:image/png;base64,${png.toString('base64')}`,
        };
      }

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
      if (params.layer !== undefined) {
        throw new Error(
          `Texture layers ("layer": "${params.layer}") require a Blockbench Studio/Desktop window; ` +
          `pure-Node headless textures use a single flat RGBA bitmap.`,
        );
      }
      if (!p.textures.length) {
        await executeHeadlessCommand('generate_texture_template', { name: `${p.name}_tex` });
      }
      let explicitTex: HeadlessTexture | null = null;
      if (params.texture !== undefined) {
        const idx = findHeadlessTextureIndex(p.textures, params.texture);
        if (idx < 0) throw new Error(`Texture "${params.texture}" not found`);
        explicitTex = p.textures[idx];
      }

      const validFaceKeys = new Set(['north', 'south', 'east', 'west', 'up', 'down']);
      const resolveTargetCubes = (elKey: string): HeadlessCube[] => {
        if (!elKey) throw new Error('paint_faces: each target needs an "element"');
        if (elKey === '*' || elKey === '**') {
          const all = p.elements.filter((e) => e.type !== 'locator');
          if (!all.length) throw new Error('paint_faces: this model has no cubes');
          return all;
        }
        const lower = elKey.toLowerCase();
        const directCube = p.elements.filter((e) => e.type !== 'locator' && (e.uuid === elKey || e.name.toLowerCase() === lower));
        const matchedGroups = p.groups.filter((g) => g.uuid === elKey || g.name.toLowerCase() === lower);
        if (!directCube.length && !matchedGroups.length) {
          throw new Error(`paint_faces: no element or group found with id or name "${elKey}"`);
        }
        const groupKeys = new Set<string>();
        for (const g of matchedGroups) {
          groupKeys.add(g.name);
          groupKeys.add(g.uuid);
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
        const cubes = p.elements.filter(
          (e) =>
            e.type !== 'locator' &&
            (e.uuid === elKey || e.name.toLowerCase() === lower || (e.parent !== null && groupKeys.has(e.parent))),
        );
        if (!cubes.length) {
          throw new Error(`paint_faces: group "${elKey}" holds no cubes`);
        }
        return cubes;
      };

      const targets = Array.isArray(params.targets) ? params.targets : [params];
      if (!targets.length) throw new Error('paint_faces: pass a non-empty "targets" array');

      // Validate all targets up front before mutating pixels
      const jobs: Array<{
        tex: HeadlessTexture;
        x: number;
        y: number;
        w: number;
        h: number;
        rgba: [number, number, number, number];
        opacity: number;
      }> = [];

      for (const item of targets) {
        if (!item.color) throw new Error('paint_faces: each target needs a "color" (CSS string)');
        const rgba = parseColor(item.color);
        const opacity = item.opacity !== undefined ? Math.max(0, Math.min(1, Number(item.opacity))) : 1;
        const elKey = String(item.element || item.target || '');
        const matchingCubes = resolveTargetCubes(elKey);
        const faceList = item.faces === 'all' || !item.faces
          ? ['north', 'east', 'south', 'west', 'up', 'down']
          : (Array.isArray(item.faces) ? item.faces : [item.faces]);
        for (const fn of faceList) {
          if (!validFaceKeys.has(String(fn))) {
            throw new Error(`paint_faces: invalid face "${fn}". Valid: north, south, east, west, up, down.`);
          }
        }
        for (const c of matchingCubes) {
          for (const fname of faceList) {
            const f = c.faces[fname];
            if (!f || f.texture === null) continue;
            const jobTex = explicitTex ?? (
              typeof f.texture === 'number' && p.textures[f.texture]
                ? p.textures[f.texture]
                : p.textures[0]
            );
            const fx = jobTex.width / (p.texture_width || jobTex.width);
            const fy = jobTex.height / (p.texture_height || jobTex.height);
            const x = Math.round(Math.min(f.uv[0], f.uv[2]) * fx);
            const y = Math.round(Math.min(f.uv[1], f.uv[3]) * fy);
            const w = Math.max(1, Math.round(Math.abs(f.uv[2] - f.uv[0]) * fx));
            const h = Math.max(1, Math.round(Math.abs(f.uv[3] - f.uv[1]) * fy));
            jobs.push({ tex: jobTex, x, y, w, h, rgba, opacity });
          }
        }
      }

      const touchedNames: string[] = [];
      for (const job of jobs) {
        const tex = job.tex;
        if (!touchedNames.includes(tex.name)) touchedNames.push(tex.name);
        const sx = Math.max(0, job.x);
        const sy = Math.max(0, job.y);
        const ex = Math.min(tex.width, job.x + job.w);
        const ey = Math.min(tex.height, job.y + job.h);
        for (let py = sy; py < ey; py++) {
          for (let px = sx; px < ex; px++) {
            if (job.opacity >= 1 && job.rgba[3] === 255) {
              setPixel(tex, px, py, job.rgba);
            } else if (job.opacity >= 1) {
              // Overwrite ( matching plugin ctx.clearRect + fillRect at opacity >= 1 )
              setPixel(tex, px, py, job.rgba);
            } else {
              const off = (py * tex.width + px) * 4;
              const srcA = Math.max(0, Math.min(1, (job.rgba[3] / 255) * job.opacity));
              const dstA = tex.rgba[off + 3] / 255;
              const outA = srcA + dstA * (1 - srcA);
              if (outA > 1e-6) {
                tex.rgba[off] = Math.round((job.rgba[0] * srcA + tex.rgba[off] * dstA * (1 - srcA)) / outA);
                tex.rgba[off + 1] = Math.round((job.rgba[1] * srcA + tex.rgba[off + 1] * dstA * (1 - srcA)) / outA);
                tex.rgba[off + 2] = Math.round((job.rgba[2] * srcA + tex.rgba[off + 2] * dstA * (1 - srcA)) / outA);
                tex.rgba[off + 3] = Math.round(outA * 255);
              }
            }
          }
        }
      }
      saveStateIfNeeded();
      return {
        painted_faces: jobs.length,
        painted: jobs.length,
        texture: touchedNames[0] || p.textures[0]?.name || '',
        textures: touchedNames,
      };
    }

    case 'paint_texture': {
      const p = mustProject();
      if (params.layer !== undefined) {
        throw new Error(
          `Texture layers ("layer": "${params.layer}") require a Blockbench Studio/Desktop window; ` +
          `pure-Node headless textures use a single flat RGBA bitmap.`,
        );
      }
      const rawOps = Array.isArray(params.ops)
        ? params.ops
        : Array.isArray(params.operations)
          ? params.operations
          : null;
      if (!rawOps || !rawOps.length) {
        throw new Error('paint_texture: pass a non-empty "ops" array.');
      }

      if (!p.textures.length) {
        await executeHeadlessCommand('create_texture', { name: `${p.name}_tex` });
      }
      let explicitTex: HeadlessTexture | null = null;
      if (params.texture !== undefined) {
        const idx = findHeadlessTextureIndex(p.textures, params.texture);
        if (idx < 0) throw new Error(`Texture "${params.texture}" not found`);
        explicitTex = p.textures[idx];
      }

      // Model-space Y extent across all non-locator cubes for gradient space: "world"
      const modelY: [number, number] = (() => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const el of p.elements) {
          if (el.type === 'locator') continue;
          lo = Math.min(lo, el.from[1], el.to[1]);
          hi = Math.max(hi, el.from[1], el.to[1]);
        }
        return Number.isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
      })();

      const validFaceKeys = new Set(['north', 'south', 'east', 'west', 'up', 'down']);
      const collectTargetCubes = (elKey: string, label: string): HeadlessCube[] => {
        if (!elKey) throw new Error(`${label}: missing target.element`);
        if (elKey === '*' || elKey === '**') {
          const all = p.elements.filter((e) => e.type !== 'locator');
          if (!all.length) throw new Error(`${label}: this model has no cubes`);
          return all;
        }
        const lower = elKey.toLowerCase();
        const directCubes = p.elements.filter((e) => e.type !== 'locator' && (e.uuid === elKey || e.name.toLowerCase() === lower));
        const matchedGroups = p.groups.filter((g) => g.uuid === elKey || g.name.toLowerCase() === lower);
        if (!directCubes.length && !matchedGroups.length) {
          throw new Error(`${label}: no element or group found with id or name "${elKey}"`);
        }
        const groupKeys = new Set<string>();
        for (const g of matchedGroups) {
          groupKeys.add(g.name);
          groupKeys.add(g.uuid);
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
        const cubes = p.elements.filter(
          (e) =>
            e.type !== 'locator' &&
            (e.uuid === elKey || e.name.toLowerCase() === lower || (e.parent !== null && groupKeys.has(e.parent))),
        );
        if (!cubes.length) {
          throw new Error(`${label}: group "${elKey}" holds no cubes`);
        }
        return cubes;
      };

      type HeadlessFaceGeo = {
        rect: [number, number, number, number];
        worldY: [number, number];
        vFlipped: boolean;
      };

      type PreparedHeadlessOp = {
        tex: HeadlessTexture;
        op: Record<string, any>;
        kind: string;
        opacity: number;
        col: [number, number, number, number];
        col2: [number, number, number, number];
        rootCol: [number, number, number, number];
        stops: Array<{ at: number; rgba: [number, number, number, number] }>;
        map: (pt: number[]) => [number, number];
        mapPoint: (pt: number[]) => [number, number];
        geo: HeadlessFaceGeo | null;
      };

      // Expand multi-face / group targets into per-face ops (matching plugin/src/handlers/paint.ts)
      const expandedOps: Array<{ op: Record<string, any>; cube?: HeadlessCube; faceKey?: string; index: number }> = [];
      rawOps.forEach((rawOp: any, idx: number) => {
        const label = `ops[${idx}]`;
        const t = rawOp && rawOp.target;
        if (!t) {
          expandedOps.push({ op: rawOp, index: idx });
          return;
        }
        if (!t.face && !t.faces) {
          throw new Error(`${label}: "target" needs "face" (one key) or "faces" ("all" or a list of keys).`);
        }
        const cubes = collectTargetCubes(String(t.element || ''), label);
        const wanted = t.faces
          ? (t.faces === 'all' ? ['north', 'south', 'east', 'west', 'up', 'down'] : t.faces)
          : [t.face];
        if (!Array.isArray(wanted) || !wanted.length) {
          throw new Error(`${label}: "target.faces" must be "all" or a non-empty array of face keys.`);
        }
        let matched = 0;
        for (const fk of wanted) {
          if (!validFaceKeys.has(String(fk))) {
            throw new Error(`${label}: invalid cube face "${fk}". Valid: north, south, east, west, up, down.`);
          }
        }
        for (const c of cubes) {
          for (const fk of wanted) {
            if (!c.faces[fk] || c.faces[fk].texture === null) continue;
            matched++;
            expandedOps.push({ op: rawOp, cube: c, faceKey: String(fk), index: idx });
          }
        }
        if (!matched) {
          throw new Error(`${label}: no paintable faces matched ${JSON.stringify(wanted)} on "${t.element}".`);
        }
      });

      const validTypes = new Set(['pixel', 'line', 'rect', 'ellipse', 'fill', 'gradient', 'clear', 'jagged_edge', 'noise', 'strands']);

      // Validate and prepare EVERY op before touching any pixel on any texture
      const prepared: PreparedHeadlessOp[] = expandedOps.map(({ op, cube, faceKey, index }) => {
        const rawKind = String(op.type || op.op || '');
        const kind = rawKind === 'fill_rect' ? 'rect' : rawKind === 'set_pixel' || rawKind === 'pixels' ? 'pixel' : rawKind;
        const label = `ops[${index}] (${kind || 'unknown'})`;
        if (!validTypes.has(kind)) {
          throw new Error(`Unknown paint op type "${rawKind}" at ops[${index}]. Valid: ${[...validTypes].join(', ')}.`);
        }
        if ((kind === 'line' || kind === 'rect' || kind === 'clear') && (!Array.isArray(op.from) || !Array.isArray(op.to))) {
          throw new Error(`${label} needs "from" and "to".`);
        }
        if (kind === 'ellipse' && !Array.isArray(op.center)) {
          throw new Error(`${label} needs "center".`);
        }
        if (kind === 'fill' && !Array.isArray(op.at)) {
          throw new Error(`${label} needs "at".`);
        }
        if (kind === 'pixel' && !Array.isArray(op.pixels)) {
          throw new Error(`${label} needs "pixels": [[x,y],...].`);
        }
        if (op.space !== undefined && op.space !== 'face' && op.space !== 'world') {
          throw new Error(`${label}: "space" must be "face" (default) or "world".`);
        }
        if (op.space === 'world' && kind !== 'gradient') {
          throw new Error(`${label}: space "world" is only supported by the gradient op.`);
        }
        if (op.space === 'world' && !cube) {
          throw new Error(`${label}: space "world" needs a face "target" — it derives the sweep from that face's world position.`);
        }
        if (kind === 'jagged_edge' && op.edge !== undefined && !['top', 'bottom', 'left', 'right'].includes(String(op.edge))) {
          throw new Error(`${label}: "edge" must be top, bottom, left or right.`);
        }
        if (kind === 'strands' && op.direction !== undefined && !['down', 'up', 'left', 'right'].includes(String(op.direction))) {
          throw new Error(`${label}: strands "direction" must be down, up, left or right.`);
        }

        const opacity = op.opacity !== undefined ? Math.max(0, Math.min(1, Number(op.opacity))) : 1;
        const col = parseColor(op.color || '#000000');
        const col2 = op.color2 !== undefined
          ? parseColor(op.color2)
          : kind === 'strands'
            ? ([255, 255, 255, 255] as [number, number, number, number])
            : ([0, 0, 0, 0] as [number, number, number, number]);
        const rootCol = op.root_color !== undefined ? parseColor(op.root_color) : col;

        let stops: Array<{ at: number; rgba: [number, number, number, number] }> = [];
        if (kind === 'gradient') {
          if (op.stops !== undefined) {
            if (!Array.isArray(op.stops) || !op.stops.length) {
              throw new Error(`${label}: "stops" must be a non-empty array of {at, color, opacity?}.`);
            }
            stops = op.stops
              .map((st: any) => {
                if (typeof st?.at !== 'number' || !st.color) {
                  throw new Error(`${label}: every entry in "stops" needs a numeric "at" and a "color".`);
                }
                const c = parseColor(st.color);
                if (st.opacity !== undefined) {
                  c[3] = Math.round(c[3] * Math.max(0, Math.min(1, Number(st.opacity))));
                }
                return { at: Math.max(0, Math.min(1, Number(st.at))), rgba: c };
              })
              .sort((a: any, b: any) => a.at - b.at);
          } else {
            stops = [
              { at: 0, rgba: col },
              { at: 1, rgba: col2 },
            ];
          }
        }

        if (cube && faceKey) {
          const face = cube.faces[faceKey];
          const opTex = explicitTex ?? (
            typeof face.texture === 'number' && p.textures[face.texture]
              ? p.textures[face.texture]
              : p.textures[0]
          );
          const fx = opTex.width / (p.texture_width || opTex.width);
          const fy = opTex.height / (p.texture_height || opTex.height);
          const x1 = Math.min(face.uv[0], face.uv[2]) * fx;
          const y1 = Math.min(face.uv[1], face.uv[3]) * fy;
          const w = Math.abs(face.uv[2] - face.uv[0]) * fx;
          const h = Math.abs(face.uv[3] - face.uv[1]) * fy;
          const lo = Math.min(cube.from[1], cube.to[1]);
          const hi = Math.max(cube.from[1], cube.to[1]);
          const worldY: [number, number] = faceKey === 'up' ? [hi, hi] : faceKey === 'down' ? [lo, lo] : [lo, hi];
          const geo: HeadlessFaceGeo = {
            rect: [Math.round(x1), Math.round(y1), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))],
            worldY,
            vFlipped: face.uv[1] > face.uv[3],
          };
          const map = (pt: number[]): [number, number] => [Math.round(x1 + pt[0] * w), Math.round(y1 + pt[1] * h)];
          const mapPoint = (pt: number[]): [number, number] => [
            Math.round(geo.rect[0] + pt[0] * Math.max(0, geo.rect[2] - 1)),
            Math.round(geo.rect[1] + pt[1] * Math.max(0, geo.rect[3] - 1)),
          ];
          return { tex: opTex, op, kind, opacity, col, col2, rootCol, stops, map, mapPoint, geo };
        }
        const opTex = explicitTex ?? p.textures[0];
        const map = (pt: number[]): [number, number] => [Math.round(pt[0]), Math.round(pt[1])];
        return { tex: opTex, op, kind, opacity, col, col2, rootCol, stops, map, mapPoint: map, geo: null };
      });

      const isOutlineOp = (op: Record<string, any>): boolean =>
        op.filled === false || (op.filled == null && op.thickness != null);

      const sampleGradientStops = (
        stops: Array<{ at: number; rgba: [number, number, number, number] }>,
        rawT: number,
      ): [number, number, number, number] => {
        const t = Math.max(0, Math.min(1, rawT));
        if (t <= stops[0].at) return [...stops[0].rgba] as [number, number, number, number];
        const last = stops[stops.length - 1];
        if (t >= last.at) return [...last.rgba] as [number, number, number, number];
        for (let i = 1; i < stops.length; i++) {
          if (t > stops[i].at) continue;
          const a = stops[i - 1];
          const b = stops[i];
          const f = b.at - a.at > 1e-6 ? (t - a.at) / (b.at - a.at) : 0;
          const a0 = a.rgba[3] / 255;
          const a1 = b.rgba[3] / 255;
          const outA = a0 + (a1 - a0) * f;
          if (outA <= 1e-6) return [0, 0, 0, 0];
          // Premultiplied-alpha interpolation matching HTML5 Canvas createLinearGradient
          const r = (a.rgba[0] * a0 * (1 - f) + b.rgba[0] * a1 * f) / outA;
          const g = (a.rgba[1] * a0 * (1 - f) + b.rgba[1] * a1 * f) / outA;
          const bl = (a.rgba[2] * a0 * (1 - f) + b.rgba[2] * a1 * f) / outA;
          return [Math.round(r), Math.round(g), Math.round(bl), Math.round(outA * 255)];
        }
        return [...last.rgba] as [number, number, number, number];
      };

      const touchedTexNames: string[] = [];
      for (const item of prepared) {
        const { tex, op, kind, opacity, col, col2, rootCol, stops, map, mapPoint, geo } = item;
        if (!touchedTexNames.includes(tex.name)) touchedTexNames.push(tex.name);

        // Compute active clip window (explicit op.clip intersected with face rect / texture bounds)
        let clipX0 = geo ? Math.max(0, geo.rect[0]) : 0;
        let clipY0 = geo ? Math.max(0, geo.rect[1]) : 0;
        let clipX1 = geo ? Math.min(tex.width, geo.rect[0] + geo.rect[2]) : tex.width;
        let clipY1 = geo ? Math.min(tex.height, geo.rect[1] + geo.rect[3]) : tex.height;
        if (op.clip && Array.isArray(op.clip.from) && Array.isArray(op.clip.to)) {
          const [ux0, uy0] = map(op.clip.from);
          const [ux1, uy1] = map(op.clip.to);
          const pad = geo ? 0 : 1;
          clipX0 = Math.max(clipX0, Math.min(ux0, ux1));
          clipY0 = Math.max(clipY0, Math.min(uy0, uy1));
          clipX1 = Math.min(clipX1, Math.max(ux0, ux1) + pad);
          clipY1 = Math.min(clipY1, Math.max(uy0, uy1) + pad);
        }

        const plotPixel = (x: number, y: number, rgba: [number, number, number, number], alphaMul = opacity) => {
          const ix = Math.floor(x);
          const iy = Math.floor(y);
          if (ix < clipX0 || iy < clipY0 || ix >= clipX1 || iy >= clipY1) return;
          const off = (iy * tex.width + ix) * 4;
          const srcA = Math.max(0, Math.min(1, (rgba[3] / 255) * alphaMul));
          if (srcA >= 0.999) {
            tex.rgba[off] = rgba[0];
            tex.rgba[off + 1] = rgba[1];
            tex.rgba[off + 2] = rgba[2];
            tex.rgba[off + 3] = 255;
            return;
          }
          if (srcA <= 1e-6) return;
          const dstA = tex.rgba[off + 3] / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA <= 1e-6) return;
          tex.rgba[off] = Math.round((rgba[0] * srcA + tex.rgba[off] * dstA * (1 - srcA)) / outA);
          tex.rgba[off + 1] = Math.round((rgba[1] * srcA + tex.rgba[off + 1] * dstA * (1 - srcA)) / outA);
          tex.rgba[off + 2] = Math.round((rgba[2] * srcA + tex.rgba[off + 2] * dstA * (1 - srcA)) / outA);
          tex.rgba[off + 3] = Math.round(outA * 255);
        };

        const erasePixel = (x: number, y: number) => {
          const ix = Math.floor(x);
          const iy = Math.floor(y);
          if (ix < clipX0 || iy < clipY0 || ix >= clipX1 || iy >= clipY1) return;
          const off = (iy * tex.width + ix) * 4;
          tex.rgba[off] = 0;
          tex.rgba[off + 1] = 0;
          tex.rgba[off + 2] = 0;
          tex.rgba[off + 3] = 0;
        };

        const plotRect = (rx: number, ry: number, rw: number, rh: number, rgba: [number, number, number, number], alphaMul = opacity) => {
          const xStart = Math.max(clipX0, Math.floor(rx));
          const yStart = Math.max(clipY0, Math.floor(ry));
          const xEnd = Math.min(clipX1, Math.floor(rx + rw));
          const yEnd = Math.min(clipY1, Math.floor(ry + rh));
          for (let py = yStart; py < yEnd; py++) {
            for (let px = xStart; px < xEnd; px++) {
              plotPixel(px, py, rgba, alphaMul);
            }
          }
        };

        const eraseRect = (rx: number, ry: number, rw: number, rh: number) => {
          const xStart = Math.max(clipX0, Math.floor(rx));
          const yStart = Math.max(clipY0, Math.floor(ry));
          const xEnd = Math.min(clipX1, Math.floor(rx + rw));
          const yEnd = Math.min(clipY1, Math.floor(ry + rh));
          for (let py = yStart; py < yEnd; py++) {
            for (let px = xStart; px < xEnd; px++) {
              erasePixel(px, py);
            }
          }
        };

        if (kind === 'pixel') {
          for (const pt of op.pixels) {
            const [px, py] = mapPoint(pt);
            plotPixel(px, py, col, opacity);
          }
        } else if (kind === 'line') {
          const [x0, y0] = mapPoint(op.from);
          const [x1, y1] = mapPoint(op.to);
          const t = Math.max(1, Math.round(Number(op.thickness ?? 1)));
          const half = Math.floor((t - 1) / 2);
          // Integer Bresenham matching plugin/src/handlers/paintops.ts
          const stamped = new Set<number>();
          let x = x0;
          let y = y0;
          const dx = Math.abs(x1 - x0);
          const dy = -Math.abs(y1 - y0);
          const sxStep = x0 < x1 ? 1 : -1;
          const syStep = y0 < y1 ? 1 : -1;
          let err = dx + dy;
          for (;;) {
            for (let oy = 0; oy < t; oy++) {
              for (let ox = 0; ox < t; ox++) {
                const px = x - half + ox;
                const py = y - half + oy;
                if (px >= clipX0 && py >= clipY0 && px < clipX1 && py < clipY1) {
                  stamped.add(py * tex.width + px);
                }
              }
            }
            if (x === x1 && y === y1) break;
            const e2 = 2 * err;
            if (e2 >= dy) {
              err += dy;
              x += sxStep;
            }
            if (e2 <= dx) {
              err += dx;
              y += syStep;
            }
          }
          for (const idx of stamped) {
            plotPixel(idx % tex.width, Math.floor(idx / tex.width), col, opacity);
          }
        } else if (kind === 'rect') {
          const [x0, y0] = map(op.from);
          const [x1, y1] = map(op.to);
          const rx = Math.min(x0, x1);
          const ry = Math.min(y0, y1);
          const rw = Math.abs(x1 - x0) + (geo ? 0 : 1);
          const rh = Math.abs(y1 - y0) + (geo ? 0 : 1);
          if (isOutlineOp(op)) {
            const t = Math.max(1, Math.round(Number(op.thickness ?? 1)));
            for (let py = ry; py < ry + rh; py++) {
              for (let px = rx; px < rx + rw; px++) {
                if (py < ry + t || py >= ry + rh - t || px < rx + t || px >= rx + rw - t) {
                  plotPixel(px, py, col, opacity);
                }
              }
            }
          } else {
            plotRect(rx, ry, rw, rh, col, opacity);
          }
        } else if (kind === 'ellipse') {
          const [cx, cy] = map(op.center);
          const scaleX = geo ? geo.rect[2] : 1;
          const scaleY = geo ? geo.rect[3] : 1;
          const rawRx = Array.isArray(op.radius) ? Number(op.radius[0]) : Number(op.radius ?? (geo ? 0.25 : 4));
          const rawRy = Array.isArray(op.radius) ? Number(op.radius[1]) : Number(op.radius ?? (geo ? 0.25 : 4));
          const rx = Math.max(0.5, rawRx * scaleX);
          const ry = Math.max(0.5, rawRy * scaleY);
          const outline = isOutlineOp(op);
          const t = Math.max(1, Math.round(Number(op.thickness ?? 1)));
          const irx = rx - t > 0 ? rx - t : 0.5;
          const iry = ry - t > 0 ? ry - t : 0.5;
          for (let py = Math.floor(cy - ry); py <= Math.ceil(cy + ry); py++) {
            for (let px = Math.floor(cx - rx); px <= Math.ceil(cx + rx); px++) {
              const nx = (px + 0.5 - cx) / rx;
              const ny = (py + 0.5 - cy) / ry;
              const d = nx * nx + ny * ny;
              if (outline) {
                const nx2 = (px + 0.5 - cx) / irx;
                const ny2 = (py + 0.5 - cy) / iry;
                if (d <= 1 && nx2 * nx2 + ny2 * ny2 > 1) {
                  plotPixel(px, py, col, opacity);
                }
              } else if (d <= 1) {
                plotPixel(px, py, col, opacity);
              }
            }
          }
        } else if (kind === 'fill') {
          const [sx, sy] = mapPoint(op.at);
          if (sx >= clipX0 && sy >= clipY0 && sx < clipX1 && sy < clipY1) {
            const startOff = (sy * tex.width + sx) * 4;
            const targetR = tex.rgba[startOff];
            const targetG = tex.rgba[startOff + 1];
            const targetB = tex.rgba[startOff + 2];
            const targetA = tex.rgba[startOff + 3];
            const fillRgba: [number, number, number, number] = [
              col[0],
              col[1],
              col[2],
              Math.max(0, Math.min(255, Math.round(col[3] * opacity))),
            ];
            const tol = Math.max(0, Number(op.tolerance ?? 0)) * 2.55 * 4;
            if (
              !(targetR === fillRgba[0] && targetG === fillRgba[1] && targetB === fillRgba[2] && targetA === fillRgba[3])
            ) {
              const visited = new Uint8Array(tex.width * tex.height);
              const stack: number[] = [sy * tex.width + sx];
              visited[sy * tex.width + sx] = 1;
              while (stack.length) {
                const cur = stack.pop()!;
                const cx = cur % tex.width;
                const cy = Math.floor(cur / tex.width);
                const off = cur * 4;
                const dist =
                  Math.abs(tex.rgba[off] - targetR) +
                  Math.abs(tex.rgba[off + 1] - targetG) +
                  Math.abs(tex.rgba[off + 2] - targetB) +
                  Math.abs(tex.rgba[off + 3] - targetA);
                if (dist > tol) continue;
                tex.rgba[off] = fillRgba[0];
                tex.rgba[off + 1] = fillRgba[1];
                tex.rgba[off + 2] = fillRgba[2];
                tex.rgba[off + 3] = fillRgba[3];
                const neighbors = [
                  [cx + 1, cy],
                  [cx - 1, cy],
                  [cx, cy + 1],
                  [cx, cy - 1],
                ];
                for (const [nx, ny] of neighbors) {
                  if (nx < clipX0 || ny < clipY0 || nx >= clipX1 || ny >= clipY1) continue;
                  const nIdx = ny * tex.width + nx;
                  if (!visited[nIdx]) {
                    visited[nIdx] = 1;
                    stack.push(nIdx);
                  }
                }
              }
            }
          }
        } else if (kind === 'gradient') {
          if (op.space === 'world' && geo) {
            const [fy0, fy1] = geo.worldY;
            const [my0, my1] = Array.isArray(op.range) && op.range.length === 2
              ? [Number(op.range[0]), Number(op.range[1])]
              : modelY;
            const [rx, ry, rw, rh] = geo.rect;
            if (Math.abs(fy1 - fy0) < 1e-6) {
              const t = my1 === my0 ? 0 : 1 - (fy1 - my0) / (my1 - my0);
              const flatCol = sampleGradientStops(stops, t);
              plotRect(rx, ry, rw, rh, flatCol, opacity);
            } else {
              for (let py = Math.max(clipY0, ry); py < Math.min(clipY1, ry + rh); py++) {
                const v = (py + 0.5 - ry) / rh;
                const worldHeight = geo.vFlipped ? fy0 + v * (fy1 - fy0) : fy1 - v * (fy1 - fy0);
                const t = my1 === my0 ? 0 : 1 - (worldHeight - my0) / (my1 - my0);
                const rowCol = sampleGradientStops(stops, t);
                for (let px = Math.max(clipX0, rx); px < Math.min(clipX1, rx + rw); px++) {
                  plotPixel(px, py, rowCol, opacity);
                }
              }
            }
          } else {
            const [gx0, gy0] = op.from ? map(op.from) : (geo ? map([0, 0]) : [0, 0]);
            const [gx1, gy1] = op.to ? map(op.to) : (geo ? map([0, 1]) : [0, tex.height]);
            const dx = gx1 - gx0;
            const dy = gy1 - gy0;
            const len2 = dx * dx + dy * dy;
            for (let py = clipY0; py < clipY1; py++) {
              for (let px = clipX0; px < clipX1; px++) {
                const t = len2 > 1e-9 ? ((px + 0.5 - gx0) * dx + (py + 0.5 - gy0) * dy) / len2 : 0;
                const pixCol = sampleGradientStops(stops, t);
                plotPixel(px, py, pixCol, opacity);
              }
            }
          }
        } else if (kind === 'clear') {
          const [x0, y0] = map(op.from);
          const [x1, y1] = map(op.to);
          const rx = Math.min(x0, x1);
          const ry = Math.min(y0, y1);
          const rw = Math.abs(x1 - x0) + (geo ? 0 : 1);
          const rh = Math.abs(y1 - y0) + (geo ? 0 : 1);
          eraseRect(rx, ry, rw, rh);
        } else if (kind === 'noise' || kind === 'strands' || kind === 'jagged_edge') {
          const fromPt = op.from ?? [0, 0];
          const toPt = op.to ?? (geo ? [1, 1] : [tex.width - 1, tex.height - 1]);
          const [ax0, ay0] = map(fromPt);
          const [ax1, ay1] = map(toPt);
          const rx = Math.min(ax0, ax1);
          const ry = Math.min(ay0, ay1);
          const rw = Math.abs(ax1 - ax0) + (geo ? 0 : 1);
          const rh = Math.abs(ay1 - ay0) + (geo ? 0 : 1);
          const seed = Number(op.seed ?? 1);

          if (kind === 'noise') {
            const density = Math.max(0, Math.min(1, Number(op.density ?? 0.15)));
            for (let yy = 0; yy < rh; yy++) {
              for (let xx = 0; xx < rw; xx++) {
                if (hash01(rx + xx, ry + yy, seed) >= density) continue;
                const pick = op.color2 !== undefined && hash01(rx + xx, ry + yy, seed + 7) < 0.5 ? col2 : col;
                plotPixel(rx + xx, ry + yy, pick, opacity);
              }
            }
          } else if (kind === 'strands') {
            const dir = String(op.direction || 'down');
            const vertical = dir === 'down' || dir === 'up';
            const along = vertical ? rw : rh;
            const across = vertical ? rh : rw;
            if (rw >= 1 && rh >= 1 && along >= 1 && across >= 1) {
              const density = Math.max(0, Math.min(2, Number(op.density ?? 0.15)));
              const range = Array.isArray(op.length) ? op.length : [0.1, 0.3];
              const lmin = Math.max(0.01, Math.min(1, Number(range[0] ?? 0.1)));
              const lmax = Math.max(lmin, Math.min(1, Number(range[1] ?? 0.3)));
              const lightRatio = Math.max(0, Math.min(1, Number(op.light_ratio ?? 0.35)));
              const lightAlpha = Number(op.opacity2 ?? 0.6);
              const count = Math.max(1, Math.round(rw * rh * density));
              for (let i = 0; i < count; i++) {
                const a = Math.min(along - 1, Math.floor(hash01(i, 1, seed) * along));
                const len = Math.max(1, Math.min(across, Math.round(across * (lmin + hash01(i, 2, seed) * (lmax - lmin)))));
                const off = Math.floor(hash01(i, 3, seed) * Math.max(1, across - len + 1));
                const isLight = hash01(i, 4, seed) < lightRatio;
                const strandCol = isLight ? col2 : col;
                const strandAlpha = opacity * (isLight ? lightAlpha : 1);
                if (dir === 'down') plotRect(rx + a, ry + off, 1, len, strandCol, strandAlpha);
                else if (dir === 'up') plotRect(rx + a, ry + across - off - len, 1, len, strandCol, strandAlpha);
                else if (dir === 'right') plotRect(rx + off, ry + a, len, 1, strandCol, strandAlpha);
                else plotRect(rx + across - off - len, ry + a, len, 1, strandCol, strandAlpha);
              }
              const root = Math.max(0, Math.min(1, Number(op.root ?? 0)));
              if (root > 0) {
                const t = Math.max(1, Math.round(across * root));
                if (dir === 'down') plotRect(rx, ry + rh - t, rw, t, rootCol, opacity);
                else if (dir === 'up') plotRect(rx, ry, rw, t, rootCol, opacity);
                else if (dir === 'right') plotRect(rx + rw - t, ry, t, rh, rootCol, opacity);
                else plotRect(rx, ry, t, rh, rootCol, opacity);
              }
            }
          } else {
            // jagged_edge: triangular fur teeth along top | bottom | left | right
            const edge = String(op.edge || 'top');
            const vertical = edge === 'left' || edge === 'right';
            const span = vertical ? rh : rw;
            const maxDepth = Math.max(1, Math.round(Number(op.depth ?? Math.max(2, (vertical ? rw : rh) * 0.4))));
            const minDepth = Math.max(0, Math.round(Number(op.min_depth ?? 0)));
            const toothW = Math.max(1, Math.round(Number(op.tooth_width ?? 2)));
            const erase = (op.mode ?? 'erase') === 'erase';
            for (let i = 0; i < span; i++) {
              const k = Math.floor(i / toothW);
              const peak = minDepth + hash01(k, 3, seed) * (maxDepth - minDepth);
              const pFrac = toothW === 1 ? 0.5 : (i % toothW) / (toothW - 1 || 1);
              const tri = 1 - Math.abs(2 * pFrac - 1);
              const d = Math.round(minDepth + (peak - minDepth) * (1 - tri) + (1 - tri));
              if (d <= 0) continue;
              let tx: number;
              let ty: number;
              let tw: number;
              let th: number;
              if (edge === 'top') {
                tx = rx + i;
                ty = ry;
                tw = 1;
                th = Math.min(d, rh);
              } else if (edge === 'bottom') {
                tx = rx + i;
                ty = ry + rh - Math.min(d, rh);
                tw = 1;
                th = Math.min(d, rh);
              } else if (edge === 'left') {
                tx = rx;
                ty = ry + i;
                tw = Math.min(d, rw);
                th = 1;
              } else {
                tx = rx + rw - Math.min(d, rw);
                ty = ry + i;
                tw = Math.min(d, rw);
                th = 1;
              }
              if (erase) eraseRect(tx, ty, tw, th);
              else plotRect(tx, ty, tw, th, col, opacity);
            }
          }
        }
      }

      saveStateIfNeeded();
      return {
        painted: true,
        ops_applied: prepared.length,
        ops_requested: rawOps.length,
        painted_operations: rawOps.length,
        executed_targets: prepared.length,
        texture: touchedTexNames[0] || p.textures[0]?.name || '',
        textures: touchedTexNames,
      };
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

      const javaViolations: string[] = [];
      if (p.format === 'java_block') {
        for (const c of cubes) {
          javaViolations.push(...validateJavaBlockElement(c, p.java_block_version));
        }
      }

      const grounded = cubes.length === 0 ? true : Math.abs(minY) <= 0.5;
      return {
        valid: zeroVolume.length === 0 && javaViolations.length === 0,
        bounds: cubes.length ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null,
        grounded_at_y0: grounded,
        zero_volume_cubes: zeroVolume,
        ungrouped_cubes: ungrouped,
        obb_intersections: overlaps,
        java_block_violations: javaViolations.length ? javaViolations : undefined,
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
      // Validate and serialize BEFORE creating directories or writing any artifact on disk (Recheck-5 F2 & Recheck-7 N3)
      const doc = fmt === 'bbmodel'
        ? serializeBbmodel(p)
        : fmt === 'java_block'
          ? serializeJavaBlock(p)
          : serializeBedrockGeo(p);
      const serialized = JSON.stringify(doc, null, 2) + '\n';

      const pendingPngWrites: Array<{ key?: string; sprite?: string; path: string; bytes: Buffer }> = [];
      if (fmt === 'java_block' && params.export_texture !== false) {
        const texPlan = buildJavaBlockTexturePlan(p);
        for (const entry of texPlan.entries) {
          const pngPath = resolveJavaTextureOutputPath(target, entry.namespace, entry.relPath);
          if (pngPath === target) {
            throw new Error(`Java texture output path "${pngPath}" collides with model JSON path.`);
          }
          pendingPngWrites.push({
            key: entry.key,
            sprite: entry.sprite,
            path: pngPath,
            bytes: encodeRgbaPng(entry.texture.width, entry.texture.height, entry.texture.rgba),
          });
        }
      } else if (fmt === 'bedrock_geo' && p.textures[0] && params.export_texture !== false) {
        const pngPath = target.replace(/(\.geo)?\.json$/i, '.png');
        if (pngPath !== target) {
          pendingPngWrites.push({
            path: pngPath,
            bytes: encodeRgbaPng(p.textures[0].width, p.textures[0].height, p.textures[0].rgba),
          });
        }
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, serialized);
      for (const w of pendingPngWrites) {
        fs.mkdirSync(path.dirname(w.path), { recursive: true });
        fs.writeFileSync(w.path, w.bytes);
      }

      const outResult: Record<string, any> = { exported: true, format: fmt, path: target };
      if (fmt === 'java_block') {
        outResult.texture_paths = pendingPngWrites.map((w) => w.path);
        outResult.textures = Object.fromEntries(
          pendingPngWrites.map((w) => [w.key!, { sprite: w.sprite!, path: w.path }]),
        );
      } else if (pendingPngWrites.length > 0) {
        outResult.texture_paths = pendingPngWrites.map((w) => w.path);
      }
      return outResult;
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
