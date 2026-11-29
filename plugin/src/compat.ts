// Cross-version Blockbench API compatibility & Web-Studio filesystem shim.
//
// Keeps the MCP bridge working across:
//   1. Frozen Blockbench 5.2.2 Desktop (Windows / macOS / Linux Electron)
//   2. Frozen Self-Hosted Blockbench 5.2.2 Web Studio (any modern browser, zero Electron install)
//   3. Older (5.0–5.1) and newer (5.3+ / 6.x+) Blockbench versions whose internal globals evolve

declare const isApp: boolean | undefined;

export interface CompatReport {
  runtime_mode: 'desktop' | 'web-studio' | 'web';
  blockbench_version: string;
  shims_applied: string[];
  studio_fs_enabled: boolean;
}

const appliedShims = new Set<string>();
let installed = false;

function markShim(name: string) {
  appliedShims.add(name);
}

/** True when running inside the self-hosted BlockBenchLocal Web Studio over HTTP(S). */
export function isWebStudioRuntime(): boolean {
  const g: any = globalThis as any;
  const desktop = typeof isApp !== 'undefined' ? !!isApp : !!g.isApp;
  if (desktop) return false;
  if (g.__BB_STUDIO_MODE__ === true) return true;
  const loc = g.location;
  if (loc && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
    // Only treat as self-hosted Studio when served from our Studio server (not official web.blockbench.net)
    return !/\.blockbench\.net$/i.test(loc.hostname || '');
  }
  return false;
}

/** Resolve the WebSocket URL the plugin should dial into. */
export function resolveBridgeWebSocketUrl(port: number): string {
  const g: any = globalThis as any;
  if (typeof g.__BB_MCP_WS_URL__ === 'string' && g.__BB_MCP_WS_URL__) {
    return g.__BB_MCP_WS_URL__;
  }
  const loc = g.location;
  if (isWebStudioRuntime() && loc) {
    const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${loc.host}/blockbench`;
  }
  return `ws://127.0.0.1:${port}/blockbench`;
}

/** Lightweight POSIX/Windows-tolerant PathModule polyfill for web mode or future API changes. */
function createPathPolyfill() {
  const sep = '/';
  const normalizeSlashes = (p: string) => String(p || '').replace(/\\/g, '/');
  const normalize = (p: string): string => {
    const s = normalizeSlashes(p);
    if (!s) return '.';
    const isAbs = s.startsWith('/') || /^[a-zA-Z]:\//.test(s);
    const drive = /^[a-zA-Z]:/.exec(s)?.[0] || '';
    const body = drive ? s.slice(drive.length) : s;
    const parts = body.split('/');
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (out.length && out[out.length - 1] !== '..') out.pop();
        else if (!isAbs) out.push('..');
      } else {
        out.push(part);
      }
    }
    const prefix = drive ? `${drive}/` : (isAbs ? '/' : '');
    return prefix + out.join('/') || (isAbs ? '/' : '.');
  };
  const isAbsolute = (p: string): boolean => {
    const s = normalizeSlashes(p);
    return s.startsWith('/') || /^[a-zA-Z]:\//.test(s);
  };
  const join = (...parts: string[]): string => {
    const filtered = parts.filter((x) => x != null && String(x).length > 0);
    if (!filtered.length) return '.';
    return normalize(filtered.join('/'));
  };
  const resolve = (...parts: string[]): string => {
    let resolved = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      if (!p) continue;
      resolved = resolved ? `${p}/${resolved}` : String(p);
      if (isAbsolute(p)) break;
    }
    if (!isAbsolute(resolved)) {
      resolved = `/workspace/output/${resolved}`;
    }
    return normalize(resolved);
  };
  const dirname = (p: string): string => {
    const s = normalize(p).replace(/\/+$/, '');
    const idx = s.lastIndexOf('/');
    if (idx < 0) return '.';
    if (idx === 0) return '/';
    return s.slice(0, idx);
  };
  const basename = (p: string, ext?: string): string => {
    const s = normalizeSlashes(p).replace(/\/+$/, '');
    const idx = s.lastIndexOf('/');
    const base = idx >= 0 ? s.slice(idx + 1) : s;
    return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
  };
  const extname = (p: string): string => {
    const base = basename(p);
    const idx = base.lastIndexOf('.');
    return idx > 0 ? base.slice(idx) : '';
  };
  const relative = (from: string, to: string): string => {
    const f = resolve(from).split('/').filter(Boolean);
    const t = resolve(to).split('/').filter(Boolean);
    let common = 0;
    while (common < f.length && common < t.length && f[common] === t[common]) common++;
    const up = new Array(f.length - common).fill('..');
    return [...up, ...t.slice(common)].join('/') || '.';
  };
  return { sep, delimiter: ':', normalize, isAbsolute, join, resolve, dirname, basename, extname, relative };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out.buffer;
}

/** Install Web-Studio virtual filesystem hooks backed by /__studio/fs/* when running in a browser. */
function installWebStudioFilesystem(g: any) {
  if (!isWebStudioRuntime()) return;
  if (!g.Blockbench) return;

  const studioHeaders = (): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (typeof g.__BB_STUDIO_TOKEN__ === 'string' && g.__BB_STUDIO_TOKEN__) {
      h['Authorization'] = `Bearer ${g.__BB_STUDIO_TOKEN__}`;
    }
    return h;
  };

  // 1. Virtual SystemInfo paths so get_status / get_project_info report real server-backed paths
  if (!g.SystemInfo) {
    const rootOut = (typeof g.__BB_STUDIO_OUTPUT_DIR__ === 'string' && g.__BB_STUDIO_OUTPUT_DIR__) || '/workspace/output';
    g.SystemInfo = {
      home_directory: rootOut,
      desktop_directory: rootOut,
      temp_directory: `${rootOut}/tmp`,
      appdata_directory: rootOut,
      user_data_directory: rootOut,
      platform: 'web-studio',
    };
    markShim('SystemInfo.web-studio');
  }

  // 2. Patch Blockbench.writeFile (which no-ops when !isApp in upstream Blockbench)
  const origWriteFile = g.Blockbench.writeFile?.bind(g.Blockbench);
  g.Blockbench.writeFile = function studioWriteFile(
    filePath: string,
    options: any = {},
    callback?: (savedPath: string) => void,
  ) {
    if (!filePath) return origWriteFile?.(filePath, options, callback);
    if (options?.custom_writer) {
      options.custom_writer(options.content, filePath, callback);
      return;
    }

    const sendPayload = async () => {
      let encoding: 'utf8' | 'base64' = 'utf8';
      let payload = '';
      const content = options?.content;

      if (typeof content === 'string') {
        if (options?.savetype === 'image' && content.startsWith('data:')) {
          encoding = 'base64';
          payload = content.split(',')[1] || '';
        } else if (content.startsWith('data:image/') && /\.(png|jpe?g|webp|gif)$/i.test(filePath)) {
          encoding = 'base64';
          payload = content.split(',')[1] || '';
        } else {
          encoding = 'utf8';
          payload = content;
        }
      } else if (content instanceof ArrayBuffer) {
        encoding = 'base64';
        payload = arrayBufferToBase64(content);
      } else if (ArrayBuffer.isView(content)) {
        encoding = 'base64';
        payload = arrayBufferToBase64(content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer);
      } else if (typeof Blob !== 'undefined' && content instanceof Blob) {
        encoding = 'base64';
        payload = arrayBufferToBase64(await content.arrayBuffer());
      } else if (content != null) {
        encoding = 'utf8';
        payload = typeof content === 'object' ? JSON.stringify(content, null, 2) : String(content);
      }

      const res = await fetch('/__studio/fs/write', {
        method: 'POST',
        headers: studioHeaders(),
        body: JSON.stringify({ path: filePath, content: payload, encoding }),
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => res.statusText);
        console.error(`[MCP Compat] Studio writeFile failed for ${filePath}: ${msg}`);
        return;
      }
      const data: any = await res.json().catch(() => ({ path: filePath }));
      callback?.(data.path || filePath);
    };

    void sendPayload();
  };
  markShim('Blockbench.writeFile.web-studio');

  // 3. Patch Blockbench.read for string file paths while preserving browser File[] drag-and-drop
  const origRead = g.Blockbench.read?.bind(g.Blockbench);
  g.Blockbench.read = function studioRead(files: any[], options: any = {}, callback?: (results: any[]) => void) {
    if (!Array.isArray(files) || !files.length || typeof files[0] !== 'string') {
      return origRead?.(files, options, callback);
    }
    const readType = options?.readtype || 'text';
    const binary = readType === 'buffer' || readType === 'binary';

    void (async () => {
      const results: any[] = [];
      for (const filePath of files) {
        const qs = new URLSearchParams({ path: filePath, encoding: binary || readType === 'image' ? 'base64' : 'utf8' });
        const res = await fetch(`/__studio/fs/read?${qs.toString()}`, { headers: studioHeaders() });
        if (!res.ok) {
          const detail = await res.text().catch(() => res.statusText);
          console.error(`[MCP Compat] Studio read failed for ${filePath}: ${detail}`);
          if (options?.errorbox !== false && g.Blockbench?.showQuickMessage) {
            g.Blockbench.showQuickMessage(`File not found: ${filePath}`, 2500);
          }
          return;
        }
        const payload: any = await res.json();
        const name = g.PathModule ? g.PathModule.basename(filePath) : String(filePath).split(/[\\/]/).pop();
        let content: any = payload.content;
        if (readType === 'image') {
          const ext = (name.split('.').pop() || 'png').toLowerCase();
          const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
          content = payload.encoding === 'base64' ? `data:${mime};base64,${payload.content}` : payload.content;
        } else if (binary && payload.encoding === 'base64') {
          content = base64ToArrayBuffer(payload.content);
        }
        results.push({ name, path: payload.path || filePath, content });
      }
      callback?.(results);
    })();
  };
  markShim('Blockbench.read.web-studio');

  // 4. Patch Codec.prototype.write when native `fs` is null (upstream calls fs.existsSync(path))
  if (g.Codec?.prototype && (!g.fs || typeof g.fs.existsSync !== 'function')) {
    g.Codec.prototype.write = function studioCodecWrite(content: any, targetPath: string) {
      g.Blockbench.writeFile(targetPath, { content }, (savedPath: string) => {
        try { this.afterSave?.(savedPath); } catch { /* optional UI bookkeeping */ }
      });
    };
    markShim('Codec.prototype.write.web-studio');
  }
}

/** Install cross-version Blockbench API compatibility shims (idempotent). */
export function installApiCompatShim(): CompatReport {
  const g: any = globalThis as any;
  if (installed) return getCompatReport();
  installed = true;

  // 1. PathModule fallback (null on Blockbench Web or if moved in a future release)
  if (typeof g.PathModule === 'undefined' || g.PathModule === null) {
    g.PathModule = createPathPolyfill();
    markShim('PathModule.polyfill');
  }

  // 2. Settings.add <-> new Setting compatibility (changed between Blockbench 5.0/5.1 and 5.2+)
  if (g.Settings && typeof g.Settings.add !== 'function' && typeof g.Setting === 'function') {
    g.Settings.add = (id: string, opts: any) => new g.Setting(id, opts);
    markShim('Settings.add->new_Setting');
  }
  if (typeof g.Setting !== 'function' && g.Settings && typeof g.Settings.add === 'function') {
    g.Setting = function CompatSetting(id: string, opts: any) {
      return g.Settings.add(id, opts);
    };
    markShim('new_Setting->Settings.add');
  }
  if (g.Settings && typeof g.Settings.get === 'function') {
    const origGet = g.Settings.get.bind(g.Settings);
    g.Settings.get = (id: string) => {
      try {
        return origGet(id);
      } catch {
        return g.settings?.[id]?.value;
      }
    };
  }

  // 3. BoneAnimator channel aliases: `animator.rotations` <-> `animator.rotation`
  //    Guards against the classic plural/singular mismatch across Blockbench & MCP versions.
  if (g.BoneAnimator?.prototype) {
    const proto = g.BoneAnimator.prototype;
    const aliasPairs: [string, string][] = [
      ['rotations', 'rotation'],
      ['positions', 'position'],
      ['scales', 'scale'],
    ];
    for (const [plural, singular] of aliasPairs) {
      if (!(plural in proto)) {
        Object.defineProperty(proto, plural, {
          configurable: true,
          enumerable: false,
          get() { return this[singular] ?? this.keyframes?.filter((k: any) => k.channel === singular) ?? []; },
        });
        markShim(`BoneAnimator.${plural}->${singular}`);
      }
    }
  }

  // 4. Safe ModelProject / Outliner / Preview fallbacks if future versions rename convenience getters
  if (g.ModelProject && !Array.isArray(g.ModelProject.all) && Array.isArray(g.Project?.all)) {
    Object.defineProperty(g.ModelProject, 'all', {
      configurable: true,
      get: () => g.Project.all,
    });
    markShim('ModelProject.all.fallback');
  }

  // 5. Web-Studio virtual filesystem & SystemInfo hooks
  installWebStudioFilesystem(g);

  const report = getCompatReport();
  g.BlockbenchMCPCompat = report;
  return report;
}

export function getCompatReport(): CompatReport {
  const g: any = globalThis as any;
  const desktop = typeof isApp !== 'undefined' ? !!isApp : !!g.isApp;
  return {
    runtime_mode: desktop ? 'desktop' : (isWebStudioRuntime() ? 'web-studio' : 'web'),
    blockbench_version: g.Blockbench?.version || 'unknown',
    shims_applied: Array.from(appliedShims),
    studio_fs_enabled: appliedShims.has('Blockbench.writeFile.web-studio'),
  };
}
