/*! BlockBenchLocal 1.11.1-local.7 — Blockbench MCP Plugin (Desktop + Web Studio + API Compat Shim)
 * Base MCP Copyright (C) 2026 Renas Demirbas (GPL-3.0-or-later)
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
"use strict";
(() => {
  // plugin/src/compat.ts
  var appliedShims = /* @__PURE__ */ new Set();
  var installed = false;
  function markShim(name) {
    appliedShims.add(name);
  }
  function isWebStudioRuntime() {
    const g = globalThis;
    const desktop = typeof isApp !== "undefined" ? !!isApp : !!g.isApp;
    if (desktop) return false;
    if (g.__BB_STUDIO_MODE__ === true) return true;
    const loc = g.location;
    if (loc && (loc.protocol === "http:" || loc.protocol === "https:")) {
      return !/\.blockbench\.net$/i.test(loc.hostname || "");
    }
    return false;
  }
  function resolveBridgeWebSocketUrl(port) {
    const g = globalThis;
    if (typeof g.__BB_MCP_WS_URL__ === "string" && g.__BB_MCP_WS_URL__) {
      return g.__BB_MCP_WS_URL__;
    }
    const loc = g.location;
    if (isWebStudioRuntime() && loc) {
      const proto = loc.protocol === "https:" ? "wss:" : "ws:";
      return `${proto}//${loc.host}/blockbench`;
    }
    return `ws://127.0.0.1:${port}/blockbench`;
  }
  function createPathPolyfill() {
    const sep = "/";
    const normalizeSlashes = (p) => String(p || "").replace(/\\/g, "/");
    const normalize = (p) => {
      const s = normalizeSlashes(p);
      if (!s) return ".";
      const isAbs = s.startsWith("/") || /^[a-zA-Z]:\//.test(s);
      const drive = /^[a-zA-Z]:/.exec(s)?.[0] || "";
      const body = drive ? s.slice(drive.length) : s;
      const parts = body.split("/");
      const out = [];
      for (const part of parts) {
        if (!part || part === ".") continue;
        if (part === "..") {
          if (out.length && out[out.length - 1] !== "..") out.pop();
          else if (!isAbs) out.push("..");
        } else {
          out.push(part);
        }
      }
      const prefix = drive ? `${drive}/` : isAbs ? "/" : "";
      return prefix + out.join("/") || (isAbs ? "/" : ".");
    };
    const isAbsolute = (p) => {
      const s = normalizeSlashes(p);
      return s.startsWith("/") || /^[a-zA-Z]:\//.test(s);
    };
    const join = (...parts) => {
      const filtered = parts.filter((x) => x != null && String(x).length > 0);
      if (!filtered.length) return ".";
      return normalize(filtered.join("/"));
    };
    const resolve = (...parts) => {
      let resolved = "";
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
    const dirname = (p) => {
      const s = normalize(p).replace(/\/+$/, "");
      const idx = s.lastIndexOf("/");
      if (idx < 0) return ".";
      if (idx === 0) return "/";
      return s.slice(0, idx);
    };
    const basename = (p, ext) => {
      const s = normalizeSlashes(p).replace(/\/+$/, "");
      const idx = s.lastIndexOf("/");
      const base = idx >= 0 ? s.slice(idx + 1) : s;
      return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
    };
    const extname = (p) => {
      const base = basename(p);
      const idx = base.lastIndexOf(".");
      return idx > 0 ? base.slice(idx) : "";
    };
    const relative = (from, to) => {
      const f = resolve(from).split("/").filter(Boolean);
      const t = resolve(to).split("/").filter(Boolean);
      let common = 0;
      while (common < f.length && common < t.length && f[common] === t[common]) common++;
      const up = new Array(f.length - common).fill("..");
      return [...up, ...t.slice(common)].join("/") || ".";
    };
    return { sep, delimiter: ":", normalize, isAbsolute, join, resolve, dirname, basename, extname, relative };
  }
  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 32768;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function base64ToArrayBuffer(b64) {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out.buffer;
  }
  function installWebStudioFilesystem(g) {
    if (!isWebStudioRuntime()) return;
    if (!g.Blockbench) return;
    const studioHeaders = () => {
      const h = { "Content-Type": "application/json" };
      if (typeof g.__BB_STUDIO_TOKEN__ === "string" && g.__BB_STUDIO_TOKEN__) {
        h["Authorization"] = `Bearer ${g.__BB_STUDIO_TOKEN__}`;
      }
      return h;
    };
    if (!g.SystemInfo) {
      const rootOut = typeof g.__BB_STUDIO_OUTPUT_DIR__ === "string" && g.__BB_STUDIO_OUTPUT_DIR__ || "/workspace/output";
      g.SystemInfo = {
        home_directory: rootOut,
        desktop_directory: rootOut,
        temp_directory: `${rootOut}/tmp`,
        appdata_directory: rootOut,
        user_data_directory: rootOut,
        platform: "web-studio"
      };
      markShim("SystemInfo.web-studio");
    }
    const origWriteFile = g.Blockbench.writeFile?.bind(g.Blockbench);
    g.Blockbench.writeFile = function studioWriteFile(filePath, options = {}, callback) {
      if (!filePath) return origWriteFile?.(filePath, options, callback);
      if (options?.custom_writer) {
        options.custom_writer(options.content, filePath, callback);
        return;
      }
      const sendPayload = async () => {
        let encoding = "utf8";
        let payload = "";
        const content = options?.content;
        if (typeof content === "string") {
          if (options?.savetype === "image" && content.startsWith("data:")) {
            encoding = "base64";
            payload = content.split(",")[1] || "";
          } else if (content.startsWith("data:image/") && /\.(png|jpe?g|webp|gif)$/i.test(filePath)) {
            encoding = "base64";
            payload = content.split(",")[1] || "";
          } else {
            encoding = "utf8";
            payload = content;
          }
        } else if (content instanceof ArrayBuffer) {
          encoding = "base64";
          payload = arrayBufferToBase64(content);
        } else if (ArrayBuffer.isView(content)) {
          encoding = "base64";
          payload = arrayBufferToBase64(content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength));
        } else if (typeof Blob !== "undefined" && content instanceof Blob) {
          encoding = "base64";
          payload = arrayBufferToBase64(await content.arrayBuffer());
        } else if (content != null) {
          encoding = "utf8";
          payload = typeof content === "object" ? JSON.stringify(content, null, 2) : String(content);
        }
        const res = await fetch("/__studio/fs/write", {
          method: "POST",
          headers: studioHeaders(),
          body: JSON.stringify({ path: filePath, content: payload, encoding })
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => res.statusText);
          console.error(`[MCP Compat] Studio writeFile failed for ${filePath}: ${msg}`);
          return;
        }
        const data = await res.json().catch(() => ({ path: filePath }));
        callback?.(data.path || filePath);
      };
      void sendPayload();
    };
    markShim("Blockbench.writeFile.web-studio");
    const origRead = g.Blockbench.read?.bind(g.Blockbench);
    g.Blockbench.read = function studioRead(files, options = {}, callback) {
      if (!Array.isArray(files) || !files.length || typeof files[0] !== "string") {
        return origRead?.(files, options, callback);
      }
      const readType = options?.readtype || "text";
      const binary = readType === "buffer" || readType === "binary";
      void (async () => {
        const results = [];
        for (const filePath of files) {
          const qs = new URLSearchParams({ path: filePath, encoding: binary || readType === "image" ? "base64" : "utf8" });
          const res = await fetch(`/__studio/fs/read?${qs.toString()}`, { headers: studioHeaders() });
          if (!res.ok) {
            const detail = await res.text().catch(() => res.statusText);
            console.error(`[MCP Compat] Studio read failed for ${filePath}: ${detail}`);
            if (options?.errorbox !== false && g.Blockbench?.showQuickMessage) {
              g.Blockbench.showQuickMessage(`File not found: ${filePath}`, 2500);
            }
            return;
          }
          const payload = await res.json();
          const name = g.PathModule ? g.PathModule.basename(filePath) : String(filePath).split(/[\\/]/).pop();
          let content = payload.content;
          if (readType === "image") {
            const ext = (name.split(".").pop() || "png").toLowerCase();
            const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
            content = payload.encoding === "base64" ? `data:${mime};base64,${payload.content}` : payload.content;
          } else if (binary && payload.encoding === "base64") {
            content = base64ToArrayBuffer(payload.content);
          }
          results.push({ name, path: payload.path || filePath, content });
        }
        callback?.(results);
      })();
    };
    markShim("Blockbench.read.web-studio");
    if (g.Codec?.prototype && (!g.fs || typeof g.fs.existsSync !== "function")) {
      g.Codec.prototype.write = function studioCodecWrite(content, targetPath) {
        g.Blockbench.writeFile(targetPath, { content }, (savedPath) => {
          try {
            this.afterSave?.(savedPath);
          } catch {
          }
        });
      };
      markShim("Codec.prototype.write.web-studio");
    }
  }
  function installApiCompatShim() {
    const g = globalThis;
    if (installed) return getCompatReport();
    installed = true;
    if (typeof g.PathModule === "undefined" || g.PathModule === null) {
      g.PathModule = createPathPolyfill();
      markShim("PathModule.polyfill");
    }
    if (g.Settings && typeof g.Settings.add !== "function" && typeof g.Setting === "function") {
      g.Settings.add = (id, opts) => new g.Setting(id, opts);
      markShim("Settings.add->new_Setting");
    }
    if (typeof g.Setting !== "function" && g.Settings && typeof g.Settings.add === "function") {
      g.Setting = function CompatSetting(id, opts) {
        return g.Settings.add(id, opts);
      };
      markShim("new_Setting->Settings.add");
    }
    if (g.Settings && typeof g.Settings.get === "function") {
      const origGet = g.Settings.get.bind(g.Settings);
      g.Settings.get = (id) => {
        try {
          return origGet(id);
        } catch {
          return g.settings?.[id]?.value;
        }
      };
    }
    if (g.BoneAnimator?.prototype) {
      const proto = g.BoneAnimator.prototype;
      const aliasPairs = [
        ["rotations", "rotation"],
        ["positions", "position"],
        ["scales", "scale"]
      ];
      for (const [plural, singular] of aliasPairs) {
        if (!(plural in proto)) {
          Object.defineProperty(proto, plural, {
            configurable: true,
            enumerable: false,
            get() {
              return this[singular] ?? this.keyframes?.filter((k) => k.channel === singular) ?? [];
            }
          });
          markShim(`BoneAnimator.${plural}->${singular}`);
        }
      }
    }
    if (g.ModelProject && !Array.isArray(g.ModelProject.all) && Array.isArray(g.Project?.all)) {
      Object.defineProperty(g.ModelProject, "all", {
        configurable: true,
        get: () => g.Project.all
      });
      markShim("ModelProject.all.fallback");
    }
    installWebStudioFilesystem(g);
    const report = getCompatReport();
    g.BlockbenchMCPCompat = report;
    return report;
  }
  function getCompatReport() {
    const g = globalThis;
    const desktop = typeof isApp !== "undefined" ? !!isApp : !!g.isApp;
    return {
      runtime_mode: desktop ? "desktop" : isWebStudioRuntime() ? "web-studio" : "web",
      blockbench_version: g.Blockbench?.version || "unknown",
      shims_applied: Array.from(appliedShims),
      studio_fs_enabled: appliedShims.has("Blockbench.writeFile.web-studio")
    };
  }

  // plugin/src/timers.ts
  var native = {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window)
  };
  var nodeTimers = null;
  function getNodeTimers() {
    if (nodeTimers !== null) return nodeTimers;
    nodeTimers = false;
    try {
      const scopedRequire = eval('typeof require === "function" ? require : null');
      const mod = scopedRequire && scopedRequire("timers");
      if (mod && typeof mod.setTimeout === "function" && typeof mod.setInterval === "function") {
        nodeTimers = mod;
      }
    } catch {
    }
    return nodeTimers;
  }
  var handles = /* @__PURE__ */ new Map();
  var nextId = -1;
  function schedule(kind, fn, delay, args) {
    const timers = getNodeTimers();
    if (!timers || !document.hidden || typeof fn !== "function") {
      return kind === "timeout" ? native.setTimeout(fn, delay, ...args) : native.setInterval(fn, delay, ...args);
    }
    const id = nextId--;
    const ms = Math.max(0, Number(delay) || 0);
    const run = () => {
      if (kind === "timeout") handles.delete(id);
      try {
        fn(...args);
      } catch (err2) {
        console.error("[MCP] error in timer callback:", err2);
      }
    };
    handles.set(id, { handle: kind === "timeout" ? timers.setTimeout(run, ms) : timers.setInterval(run, ms), kind });
    return id;
  }
  function cancel(id) {
    const entry = typeof id === "number" ? handles.get(id) : void 0;
    if (!entry) {
      native.clearTimeout(id);
      return;
    }
    handles.delete(id);
    const timers = getNodeTimers();
    if (entry.kind === "timeout") timers.clearTimeout(entry.handle);
    else timers.clearInterval(entry.handle);
  }
  var shims = {
    setTimeout: (fn, delay, ...args) => schedule("timeout", fn, delay, args),
    setInterval: (fn, delay, ...args) => schedule("interval", fn, delay, args),
    clearTimeout: cancel,
    clearInterval: cancel
  };
  var installed2 = false;
  function installUnthrottledTimers() {
    if (installed2) return true;
    if (!getNodeTimers()) return false;
    window.setTimeout = shims.setTimeout;
    window.setInterval = shims.setInterval;
    window.clearTimeout = shims.clearTimeout;
    window.clearInterval = shims.clearInterval;
    window.__mcp_native_setTimeout = native.setTimeout;
    window.__mcp_timer_backend = "node-timers";
    installed2 = true;
    return true;
  }
  function uninstallUnthrottledTimers() {
    if (!installed2) return;
    if (window.setTimeout === shims.setTimeout) window.setTimeout = native.setTimeout;
    if (window.setInterval === shims.setInterval) window.setInterval = native.setInterval;
    if (window.clearTimeout === shims.clearTimeout) window.clearTimeout = native.clearTimeout;
    if (window.clearInterval === shims.clearInterval) window.clearInterval = native.clearInterval;
    const timers = getNodeTimers();
    if (timers) {
      handles.forEach(({ handle, kind }) => {
        if (kind === "timeout") timers.clearTimeout(handle);
        else timers.clearInterval(handle);
      });
    }
    handles.clear();
    delete window.__mcp_native_setTimeout;
    delete window.__mcp_timer_backend;
    installed2 = false;
  }
  function unthrottledTimersActive() {
    return installed2;
  }
  function timerStatus() {
    return {
      unthrottled: installed2,
      backend: installed2 ? "node-timers" : "native (throttled while the window is hidden)",
      window_hidden: document.hidden,
      pending: handles.size
    };
  }

  // plugin/src/registry.ts
  var handlers = /* @__PURE__ */ new Map();
  function register(name, handler) {
    handlers.set(name, handler);
  }
  function getHandler(name) {
    return handlers.get(name);
  }
  function listCommands() {
    return [...handlers.keys()];
  }
  var externalTools = /* @__PURE__ */ new Map();
  var externalToolsListener = () => {
  };
  function onExternalToolsChange(fn) {
    externalToolsListener = fn;
  }
  function listExternalTools() {
    return [...externalTools.values()];
  }
  function registerExternalTool(def, handler) {
    const name = def?.name;
    if (typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(name)) {
      throw new Error('BlockbenchMCP.registerTool: "name" must be 1-64 characters of A-Z, a-z, 0-9, "_", "-" or ".".');
    }
    if (typeof def.description !== "string" || !def.description) {
      throw new Error(`BlockbenchMCP.registerTool("${name}"): "description" is required \u2014 it is all the model reads to decide when to call the tool.`);
    }
    if (typeof handler !== "function") {
      throw new Error(`BlockbenchMCP.registerTool("${name}"): the second argument must be the handler function.`);
    }
    const inputSchema = def.inputSchema ?? { type: "object", properties: {} };
    if (inputSchema.type !== "object") {
      throw new Error(`BlockbenchMCP.registerTool("${name}"): "inputSchema" must be a JSON Schema with type "object".`);
    }
    if (handlers.has(name)) {
      throw new Error(`BlockbenchMCP.registerTool: "${name}" is already taken by a built-in or another plugin's tool.`);
    }
    const tool = { name, title: def.title, description: def.description, inputSchema, annotations: def.annotations };
    handlers.set(name, handler);
    externalTools.set(name, tool);
    externalToolsListener();
    return {
      delete() {
        if (externalTools.get(name) !== tool) return;
        externalTools.delete(name);
        handlers.delete(name);
        externalToolsListener();
      }
    };
  }
  var CommandError = class extends Error {
  };
  function fail(message) {
    throw new CommandError(message);
  }
  function requireProject() {
    if (!Project) {
      fail('No project is open in Blockbench. Use create_project first (or project_file action "open" to load an existing file).');
    }
  }

  // plugin/src/util.ts
  function resolveNode(id) {
    if (!id) fail("Missing element id. Pass a uuid or name from list_outline.");
    const byUuid = OutlinerNode.uuids[id];
    if (byUuid) return byUuid;
    const lower = String(id).toLowerCase();
    const nodes = Project.groups.concat(Project.elements);
    const matches = nodes.filter((n) => n.name.toLowerCase() === lower);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      fail(`Multiple nodes are named "${id}" (${matches.map((m) => m.uuid).join(", ")}). Use the uuid instead \u2014 see list_outline.`);
    }
    if (lower === "root") {
      fail('"root" is the special parent keyword (top level of the outliner), not a selectable node, and this model has no group named "root" either. To target the whole model pass "*" (every cube); to target a bone pass its name \u2014 see list_outline.');
    }
    fail(`No element or group found with id or name "${id}". Use list_outline to see available nodes.`);
  }
  function resolveGroup(id) {
    if (id && !OutlinerNode.uuids[id]) {
      const lower = String(id).toLowerCase();
      const groups = Project.groups.filter((g) => g.name.toLowerCase() === lower);
      if (groups.length === 1) return groups[0];
      if (groups.length > 1) fail(`Multiple groups are named "${id}" (${groups.map((g) => g.uuid).join(", ")}). Use the uuid instead \u2014 see list_outline.`);
    }
    const node = resolveNode(id);
    if (node instanceof Group) return node;
    fail(`Node "${id}" is a ${node.type}, not a group/bone. Use list_outline to find groups.`);
  }
  function cancelCreate(created) {
    for (const n of [...created].reverse()) {
      if (!OutlinerNode.uuids[n.uuid]) continue;
      if (n instanceof Group) n.remove(false);
      else n.remove();
    }
    Undo.cancelEdit(true);
  }
  function resolveParent(id) {
    if (!id || id === "root") return "root";
    return resolveGroup(id);
  }
  function resolveTexture(id, optional = false) {
    if (!id) {
      const tex = Texture.selected || Texture.getDefault();
      if (tex) return tex;
      if (optional) return void 0;
      fail("No texture specified and none selected. Use create_texture or list_textures first.");
    }
    const found = Texture.all.find((t) => t.uuid === id) || Texture.all.find((t) => t.name === id) || Texture.all.find((t) => t.name.replace(/\.png$/i, "") === String(id).replace(/\.png$/i, ""));
    if (!found) fail(`Texture "${id}" not found. Use list_textures to see available textures.`);
    return found;
  }
  function resolveAnimation(id) {
    if (!id) {
      if (Animation.selected) return Animation.selected;
      if (Animation.all.length === 1) return Animation.all[0];
      fail("No animation specified and none selected. Pass the animation name or uuid \u2014 see list_animations.");
    }
    const found = Animation.all.find((a) => a.uuid === id) || Animation.all.find((a) => a.name === id);
    if (!found) fail(`Animation "${id}" not found. Use list_animations to see available animations.`);
    return found;
  }
  function systemPaths(detailed = false) {
    const info = typeof SystemInfo !== "undefined" && SystemInfo || {};
    const out = {
      home: info.home_directory,
      desktop: info.desktop_directory,
      temp: info.temp_directory,
      platform: info.platform,
      separator: typeof PathModule !== "undefined" ? PathModule.sep : void 0,
      note: 'project_file save/export / eval_code(result_file) need ABSOLUTE paths \u2014 build one from these. "last_used" is the folder the user last saved that file type to.'
    };
    if (detailed) {
      out.appdata = info.appdata_directory;
      out.blockbench_user_data = info.user_data_directory;
      try {
        const dialogPaths = typeof StateMemory !== "undefined" && StateMemory.dialog_paths || null;
        if (dialogPaths) out.last_used = { ...dialogPaths };
      } catch {
      }
      try {
        const recent = typeof recent_projects !== "undefined" && recent_projects || [];
        out.recent_projects = recent.slice(0, 5).map((p) => p.path).filter(Boolean);
      } catch {
      }
    }
    return out;
  }
  function vec3(value, fallback) {
    if (value == null) return fallback;
    if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== "number" || !isFinite(n))) {
      fail(`Expected a [x, y, z] number array, got ${JSON.stringify(value)}`);
    }
    return value;
  }
  function clampInt(value, min, max) {
    return Math.max(min, Math.min(max, Math.round(value)));
  }
  function describeNode(node, deep = false) {
    const base = { uuid: node.uuid, name: node.name, type: node.type };
    if (node.parent && node.parent !== "root") base.parent = node.parent.name;
    if (node instanceof Group) {
      base.origin = node.origin.slice();
      base.rotation = node.rotation.slice();
      base.children = node.children.length;
      if (node.visibility === false) base.visibility = false;
    } else if (node instanceof Cube) {
      base.from = node.from.slice();
      base.to = node.to.slice();
      base.origin = node.origin.slice();
      base.rotation = node.rotation.slice();
      if (node.inflate) base.inflate = node.inflate;
      if (node.shade_direction_override) base.shade_direction_override = node.shade_direction_override;
      base.box_uv = node.box_uv;
      if (node.box_uv) base.uv_offset = node.uv_offset.slice();
      if (node.visibility === false) base.visibility = false;
      if (deep) {
        base.faces = {};
        for (const fkey in node.faces) {
          const face = node.faces[fkey];
          const tex = face.texture === null ? null : face.texture === false ? false : face.getTexture()?.name ?? face.texture;
          base.faces[fkey] = { uv: face.uv.slice(), rotation: face.rotation, texture: tex };
        }
      }
    } else if (node instanceof Mesh) {
      base.origin = node.origin.slice();
      base.rotation = node.rotation.slice();
      base.vertex_count = Object.keys(node.vertices).length;
      base.face_count = Object.keys(node.faces).length;
      const armature = node.getArmature?.();
      if (armature) base.armature = armature.name;
      if (deep) {
        base.vertices = {};
        for (const vkey in node.vertices) base.vertices[vkey] = node.vertices[vkey].slice();
        base.faces = {};
        for (const fkey in node.faces) {
          const face = node.faces[fkey];
          const uv = {};
          for (const vkey of face.vertices) uv[vkey] = (face.uv[vkey] || [0, 0]).slice();
          base.faces[fkey] = { vertices: face.vertices.slice(), uv, texture: face.getTexture()?.name ?? face.texture };
        }
      }
    } else if (typeof ArmatureBone !== "undefined" && node instanceof ArmatureBone) {
      base.origin = node.origin.slice();
      base.head = node.getWorldCenter().toArray().map((c) => Math.round(c * 1e3) / 1e3);
      base.rotation = node.rotation.slice();
      base.length = node.length;
      if (node.connected) base.connected = true;
      base.weighted_vertices = Object.keys(node.vertex_weights || {}).length;
      if (node.children?.length) base.children = node.children.length;
    } else if (typeof Armature !== "undefined" && node instanceof Armature) {
      base.bones = node.getAllBones().length;
      base.meshes = node.children.filter((c) => c instanceof Mesh).map((c) => c.name);
      base.children = node.children.length;
    } else if (typeof BoundingBox !== "undefined" && node instanceof BoundingBox) {
      base.from = node.from.slice();
      base.to = node.to.slice();
      if (node.function?.length) base.function = node.function.slice();
    } else {
      if (node.position) base.position = node.position.slice?.() ?? node.position;
      if (node.rotation) base.rotation = node.rotation.slice?.() ?? node.rotation;
      if (node.type === "null_object") {
        if (node.ik_target) base.ik_target = nodeLabel(node.ik_target);
        if (node.ik_source) base.ik_source = nodeLabel(node.ik_source);
        if (node.ik_pole) base.ik_pole = nodeLabel(node.ik_pole);
        if (node.lock_ik_target_rotation) base.lock_ik_target_rotation = true;
      }
    }
    return base;
  }
  function nodeLabel(uuid) {
    const node = OutlinerNode.uuids[uuid];
    return node ? node.name : `${uuid} (missing)`;
  }
  function featureSupport() {
    const has = (fn) => {
      try {
        return !!fn();
      } catch {
        return false;
      }
    };
    return {
      texture_layer_groups: has(() => typeof TextureLayerGroup !== "undefined"),
      ik_poles: has(() => NullObject.properties.ik_pole),
      movable_reference_models: has(() => typeof PreviewModel !== "undefined" && StateMemory.preview_model_customization),
      reference_image_planes: has(() => ReferenceImage.properties.plane_position),
      shade_direction_override: has(() => Cube.properties.shade_direction_override),
      generic_bounding_boxes: has(() => Formats.free?.bounding_boxes),
      gltf_merge_armature: has(() => Codecs.gltf.export_options?.merge_armature),
      force_translucent_textures: has(() => Texture.properties.force_translucent),
      armature_ik: has(() => ArmatureBone && NullObject.properties.ik_pole),
      auto_vertex_weights: has(() => BarItems.calculate_vertex_weights),
      pbr_materials: has(() => Formats.free?.pbr),
      molang_format_flag: has(() => ModelFormat.properties.molang)
    };
  }
  function describeTexture(tex) {
    return {
      uuid: tex.uuid,
      name: tex.name,
      width: tex.width,
      height: tex.height,
      uv_width: tex.getUVWidth(),
      uv_height: tex.getUVHeight(),
      internal: !!tex.internal,
      path: tex.path || void 0,
      particle: !!tex.particle,
      render_mode: tex.render_mode,
      force_translucent: tex.force_translucent || void 0,
      pbr_channel: tex.pbr_channel !== "color" ? tex.pbr_channel : void 0,
      group: tex.group || void 0,
      // Painting lands on ONE layer of a layered texture — worth knowing up front.
      layers: tex.layers_enabled ? { count: tex.layers.filter((l) => l.type !== "layer_group").length, groups: tex.layers.filter((l) => l.type === "layer_group").length, active: tex.getActiveLayer?.()?.name } : void 0
    };
  }
  function refreshElements(elements, aspects) {
    const els = elements.filter((e) => e instanceof OutlinerElement);
    const groups = elements.filter((e) => e instanceof Group);
    if (els.length) {
      Canvas.updateView({
        elements: els,
        element_aspects: aspects || { transform: true, geometry: true, faces: true, uv: true }
      });
    }
    if (groups.length) {
      Canvas.updateAllBones(groups);
      for (const g of groups) {
        g.forEachChild((child) => child.preview_controller?.updateTransform?.(child));
      }
    }
  }
  function textureCoverage(texture) {
    try {
      const canvas = texture.canvas;
      const w = canvas.width, h = canvas.height;
      if (!w || !h) return { visible_pixels: 0, sampled_pixels: 0, fully_transparent: true };
      const stride = w * h > 1024 * 1024 ? 4 : 1;
      const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
      let visible = 0, sampled = 0;
      for (let y = 0; y < h; y += stride) {
        for (let x = 0; x < w; x += stride) {
          sampled++;
          if (data[(y * w + x) * 4 + 3] > 0) visible++;
        }
      }
      return { visible_pixels: visible * stride * stride, sampled_pixels: sampled, fully_transparent: visible === 0 };
    } catch {
      return { visible_pixels: -1, sampled_pixels: 0, fully_transparent: false };
    }
  }
  var FACE_KEYS = ["north", "south", "east", "west", "up", "down"];
  function hash01(a, b, seed) {
    let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263) ^ Math.imul((seed | 0) + 1, 951274213);
    h = Math.imul(h ^ h >>> 13, 1274126177);
    h = (h ^ h >>> 16) >>> 0;
    return h / 4294967296;
  }

  // plugin/src/hytale.ts
  var HYTALE_FORMATS = ["hytale_character", "hytale_prop"];
  var MAX_NODE_COUNT = 255;
  var INSTALL_HINT = 'Install the official "Hytale Models" plugin (File > Plugins > Available, search "Hytale"), then retry.';
  function isHytaleFormat(id = Format?.id) {
    return !!id && HYTALE_FORMATS.includes(id);
  }
  function requireHytalePlugin() {
    if (!Codecs.blockymodel || !Formats.hytale_character) {
      fail(`The Hytale Models plugin is not loaded in Blockbench, so the Hytale formats and .blockymodel / .blockyanim files are unavailable. ${INSTALL_HINT}`);
    }
  }
  function blockymodelCodec() {
    requireHytalePlugin();
    if (!isHytaleFormat()) {
      fail(`.blockymodel export needs a Hytale project, but the current format is "${Format.id}". Create one with create_project format "hytale_character" or "hytale_prop", or open a .blockymodel file.`);
    }
    return Codecs.blockymodel;
  }
  var qualifiesAsMainShape = (el) => el instanceof Cube && el.rotation.every((v) => v === 0);
  function nodeCount() {
    const inCollection = (el) => Collection.all.some((c) => c.contains(el));
    let count = 0;
    for (const group of Group.all) {
      if (group.export === false || inCollection(group)) continue;
      count++;
      const main = group.children.find(qualifiesAsMainShape);
      count += group.children.filter((c) => c instanceof Cube && c.export !== false && c !== main).length;
    }
    count += Outliner.root.filter((el) => el instanceof Cube && el.export !== false).length;
    return count;
  }
  function hytaleExportWarnings() {
    const warnings = [];
    const nodes = nodeCount();
    if (nodes > MAX_NODE_COUNT) {
      warnings.push(`The model has ${nodes} nodes; Hytale displays at most ${MAX_NODE_COUNT}. Merge small cubes or move parts into attachments.`);
    }
    for (const tex of Texture.all) {
      if (tex.uv_width !== tex.width || tex.uv_height !== tex.height) {
        warnings.push(`Texture "${tex.name}" is ${tex.width}x${tex.height} px but its UV size is ${tex.uv_width}x${tex.uv_height}; Hytale maps 1 texture pixel per unit. Fix with resize_texture at its current size and update_uv_size: true.`);
      }
    }
    const meshes = Project.elements.filter((el) => el instanceof Mesh).length;
    if (meshes) warnings.push(`${meshes} mesh element(s) are not part of the .blockymodel; Hytale models are cubes and quads only.`);
    const fractional = Cube.all.filter((c) => c.export !== false && c.size().some((v) => Math.abs(v - Math.round(v)) > 1e-4));
    if (fractional.length) {
      warnings.push(`${fractional.length} cube(s) have non-integer sizes (e.g. "${fractional[0].name}"), which misaligns their UVs. Use whole-unit sizes and the cube "stretch" for fine scaling.`);
    }
    return warnings;
  }
  function writeBlockyanims(animations, path) {
    requireHytalePlugin();
    const singleFile = /\.blockyanim$/i.test(path);
    if (singleFile && animations.length > 1) {
      fail(`Hytale stores one animation per .blockyanim file, but ${animations.length} animations were selected. Pass a folder as "path" (each animation is written as <name>.blockyanim), or pick one animation.`);
    }
    const written = [];
    for (const anim of animations) {
      const file = singleFile ? path : PathModule.join(path, `${anim.name.replace(/[\\/:*?"<>|]/g, "_")}.blockyanim`);
      anim.path = file;
      anim.save();
      written.push(file);
    }
    return written;
  }

  // plugin/src/handlers/io.ts
  var EXPORT_FORMATS = {
    bbmodel: { codec: () => Codecs.project, extension: "bbmodel" },
    bedrock_geo: { codec: () => Codecs.bedrock, extension: "json", note: "Bedrock geometry (.geo.json). Merges into the target file if it already contains other geometries." },
    java_block: { codec: () => Codecs.java_block, extension: "json" },
    gltf: { codec: () => Codecs.gltf, extension: "gltf", options: { encoding: "ascii" } },
    glb: { codec: () => Codecs.gltf, extension: "glb", options: { encoding: "binary" } },
    obj: { codec: () => Codecs.obj, extension: "obj", note: "Also writes .mtl and texture files next to the .obj." },
    fbx: { codec: () => Codecs.fbx, extension: "fbx" },
    dae: { codec: () => Codecs.collada, extension: "dae" },
    stl: { codec: () => Codecs.stl, extension: "stl" },
    optifine_jem: { codec: () => Codecs.optifine_entity, extension: "jem" },
    blockymodel: { codec: blockymodelCodec, extension: "blockymodel", note: 'Hytale model (Hytale Models plugin). Animations are separate .blockyanim files: project_file action "export_animations".' }
  };
  register("export_model", async (params) => {
    requireProject();
    const format = params.format;
    const spec = EXPORT_FORMATS[format];
    if (!spec) fail(`Unknown export format "${format}". Valid: ${Object.keys(EXPORT_FORMATS).join(", ")}`);
    const codec = spec.codec();
    if (!codec) fail(`The codec for "${format}" is not available in this Blockbench instance.`);
    if (!params.path) fail(`Pass an absolute output "path" (should end in .${spec.extension}).`);
    const options = { ...spec.options || {}, ...params.options || {} };
    let content = codec.compile(Object.keys(options).length ? options : void 0);
    if (content instanceof Promise) content = await content;
    codec.write(content, params.path);
    const size = typeof content === "string" ? content.length : content?.byteLength ?? 0;
    const warnings = format === "blockymodel" ? hytaleExportWarnings() : [];
    return { exported: format, path: params.path, bytes: size, note: spec.note, warnings: warnings.length ? warnings : void 0 };
  });
  register("get_model_json", async (params) => {
    requireProject();
    const format = params.format || "bedrock_geo";
    const spec = EXPORT_FORMATS[format];
    if (!spec) fail(`Unknown format "${format}". Valid: ${Object.keys(EXPORT_FORMATS).join(", ")}`);
    const codec = spec.codec();
    let content = codec.compile({ ...spec.options || {}, ...params.options || {} });
    if (content instanceof Promise) content = await content;
    if (typeof content !== "string") fail(`Format "${format}" produces binary output \u2014 use project_file action "export" with a path instead.`);
    const maxLength = params.max_length ?? 6e4;
    const truncated = content.length > maxLength;
    return {
      format,
      length: content.length,
      truncated,
      content: truncated ? content.slice(0, maxLength) + "\n... [truncated]" : content
    };
  });
  register("export_animations", (params) => {
    requireProject();
    if (!Format.animation_mode) fail(`Format "${Format.id}" has no animations.`);
    if (!params.path) fail(isHytaleFormat() ? 'Pass an absolute output "path": a folder (one <name>.blockyanim per animation) or a .blockyanim file for a single animation.' : 'Pass an absolute output "path" (e.g. C:/.../model.animation.json).');
    const animations = Array.isArray(params.animations) && params.animations.length ? params.animations.map((id) => resolveAnimation(id)) : Animation.all;
    if (!animations.length) fail("There are no animations to export. Create one with create_animation.");
    if (isHytaleFormat()) {
      return { exported: animations.map((a) => a.name), format: "blockyanim", files: writeBlockyanims(animations, params.path) };
    }
    const codec = AnimationCodec.codecs.bedrock;
    if (!codec) fail("Bedrock animation codec unavailable.");
    const compiled = codec.compileFile(animations);
    Blockbench.writeFile(params.path, { content: JSON.stringify(compiled, null, "	") });
    animations.forEach((a) => {
      a.path = params.path;
      a.saved = true;
    });
    return { exported: animations.map((a) => a.name), path: params.path };
  });
  function readText(path) {
    return new Promise((resolve, reject) => {
      try {
        Blockbench.read([path], { readtype: "text", errorbox: false }, (files) => resolve(files[0].content));
      } catch (err2) {
        reject(err2);
      }
    });
  }
  async function loadModelFromDisk(path, params = {}) {
    const content = await readText(path);
    const args = isJavaChildModel(content) ? { resolve_parent: params.resolve_parents !== false } : void 0;
    loadModelFile({ path, name: PathModule.basename(path), content }, args);
    return content;
  }
  function isJavaChildModel(content) {
    try {
      const model = JSON.parse(content);
      return !!model && typeof model.parent === "string" && !model.elements && !model.format_version;
    } catch {
      return false;
    }
  }
  register("import_model", async (params) => {
    if (!params.path) fail('Missing absolute "path" to a model file.');
    if (params.merge && Project) {
      const content = await readText(params.path);
      let model;
      try {
        model = JSON.parse(content);
      } catch {
        fail("File is not valid JSON \u2014 merge import supports bedrock .geo.json.");
      }
      Codecs.bedrock.parse(model, params.path, { import_to_current_project: true });
      return { imported: params.path, mode: "merge", format: Format.id };
    }
    await loadModelFromDisk(params.path, params);
    if (!Project) fail("Blockbench did not recognize this file format.");
    return { imported: params.path, mode: "new_project", format: Format.id, project: Project.uuid };
  });

  // plugin/src/handlers/project.ts
  var FORMAT_NOTES = {
    free: "Generic model. Most flexible: meshes, armatures, animations, per-texture UV size. Animations are saved inside the .bbmodel only.",
    bedrock: "Minecraft Bedrock entity (.geo.json). Cubes only, groups act as bones, animations export to .animation.json.",
    bedrock_block: "Minecraft Bedrock block/item geometry. No animations. Has display transforms and a 30x30x30 size limit.",
    java_block: "Minecraft Java block/item model. Cubes only, no bone rig, rotation limited to 22.5-degree steps on one axis (per element) unless targeting 1.21.11+. java_block_version 26.3 adds per-cube shade_direction_override. Display transforms supported.",
    modded_entity: "Java Edition modded entity class export (1.12-1.17 templates). Box UV, bones, animations resolved to code.",
    optifine_entity: "OptiFine JEM entity model.",
    skin: 'Minecraft skin / entity texture editor. create_project takes "skin_model" (steve, alex, cushion, any mob...) and builds that template with a texture to paint.',
    image: "2D image editing format.",
    hytale_character: `Hytale character or attachment (.blockymodel, Hytale Models plugin). A block is 64 units; 1 texture pixel per unit, one texture per model. Models face +Z (south). Cubes and quads only (no meshes); whole-unit cube sizes, use "stretch" for fine scaling. Each group's first unrotated cube is its shape, so a group plus one cube is one node; max 255 nodes. Animations run at 60 FPS and export one .blockyanim per animation.`,
    hytale_prop: "Hytale prop or block model (.blockymodel, Hytale Models plugin). A block is 32 units; otherwise the same rules as hytale_character."
  };
  function formatInfo(format) {
    return {
      id: format.id,
      name: format.name,
      notes: FORMAT_NOTES[format.id],
      capabilities: {
        animation_mode: !!format.animation_mode,
        animation_files: !!format.animation_files,
        bone_rig: !!format.bone_rig,
        box_uv: !!format.box_uv,
        optional_box_uv: !!format.optional_box_uv,
        single_texture: !!format.single_texture,
        per_texture_uv_size: !!format.per_texture_uv_size,
        meshes: !!format.meshes,
        locators: !!format.locators,
        rotate_cubes: !!format.rotate_cubes,
        rotation_limit: !!format.rotation_limit,
        display_mode: !!format.display_mode,
        centered_grid: !!format.centered_grid,
        texture_meshes: !!format.texture_meshes,
        armature_rig: !!format.armature_rig,
        bounding_boxes: !!format.bounding_boxes,
        pbr: !!format.pbr,
        // 5.2: false means animations take plain numbers only (no Molang expressions).
        molang: format.molang !== false
      }
    };
  }
  register("list_formats", () => {
    return Object.keys(Formats).map((id) => formatInfo(Formats[id]));
  });
  function createSkinProject(params) {
    Formats.skin.new();
    const dialog = Dialog.open;
    if (!dialog || dialog.id !== "skin") fail("The skin model dialog did not open \u2014 cannot pick a skin template.");
    const options = dialog.form_config?.model?.options || {};
    const model = params.skin_model || "steve";
    if (!options[model] || model === "flat_texture") {
      dialog.cancel();
      const valid = Object.keys(options).filter((k) => k !== "flat_texture");
      fail(`Unknown skin_model "${model}". Available templates (${valid.length}): ${valid.join(", ")}. For a plain 2D texture use format "image".`);
    }
    const values = { model, texture_source: "template", resolution: params.skin_resolution ?? 1, pose: params.skin_pose !== false, layer_template: false };
    if (params.skin_edition) values.game_edition = params.skin_edition === "bedrock" ? "bedrock_edition" : "java_edition";
    if (params.skin_variant) values.variant = params.skin_variant;
    dialog.setFormValues(values, true);
    dialog.confirm();
    if (!Project || Format.id !== "skin") fail(`Creating the "${model}" skin project failed.`);
  }
  register("create_project", (params) => {
    const id = params.format || "bedrock";
    const format = Formats[id];
    if (!format) {
      if (isHytaleFormat(id)) requireHytalePlugin();
      fail(`Unknown format "${id}". Available formats: ${Object.keys(Formats).join(", ")}`);
    }
    if (params.skin_model && id !== "skin") fail('"skin_model" only applies to format "skin".');
    if (id === "skin") createSkinProject(params);
    else newProject(format);
    if (params.name) {
      Project.name = params.name;
      if (Format.model_identifier) {
        Project.model_identifier = params.model_identifier || params.name.toLowerCase().replace(/[^a-z0-9._]/g, "_");
      }
    }
    if (params.texture_width) Project.texture_width = params.texture_width;
    if (params.texture_height) Project.texture_height = params.texture_height;
    return {
      uuid: Project.uuid,
      name: Project.name,
      format: Format.id,
      skin_model: Format.id === "skin" ? Project.skin_model : void 0,
      texture_size: [Project.texture_width, Project.texture_height],
      bones: Format.id === "skin" ? getAllGroups().map((g) => g.name) : void 0,
      format_capabilities: formatInfo(Format).capabilities,
      format_notes: FORMAT_NOTES[Format.id]
    };
  });
  var CONVENTIONS = {
    units: "1 unit = 1/16 block; a standard block is 16x16x16. Y is up, ground plane is y=0.",
    axes: '+X = east, +Z = south, -Z = north. Entities are conventionally modeled facing NORTH (-Z); the "north" camera preset shows the front.',
    rotation: "Degrees, Euler order ZYX (X applied first, then Y, then Z \u2014 matches Minecraft/Bedrock). +X swings a hanging limb FORWARD (toward -Z). +Y yaws counterclockwise seen from above (east turns toward north). +Z rolls the top toward west.",
    animation: "Keyframe rotation channels use the same convention, rotating around the bone (group) origin/pivot."
  };
  register("get_project_info", () => {
    requireProject();
    const groups = getAllGroups();
    return {
      conventions: CONVENTIONS,
      uuid: Project.uuid,
      name: Project.name,
      model_identifier: Project.model_identifier,
      format: formatInfo(Format),
      mode: Mode.selected?.id,
      texture_size: [Project.texture_width, Project.texture_height],
      box_uv: Project.box_uv,
      save_path: Project.save_path || void 0,
      export_path: Project.export_path || void 0,
      paths: systemPaths(true),
      saved: Project.saved,
      counts: {
        cubes: Cube.all.length,
        meshes: Mesh.all.length,
        groups: groups.length,
        locators: Project.elements.filter((e) => e.type === "locator").length,
        ik_controllers: Project.elements.filter((e) => e.type === "null_object" && e.ik_target).length || void 0,
        bounding_boxes: Project.elements.filter((e) => e.type === "bounding_box").length || void 0,
        textures: Texture.all.length,
        animations: Animation.all.length
      },
      bones: groups.map((g) => ({
        name: g.name,
        uuid: g.uuid,
        parent: g.parent === "root" ? "root" : g.parent.name
      })),
      textures: Texture.all.map(describeTexture),
      animations: Animation.all.map((a) => ({ uuid: a.uuid, name: a.name, length: a.length, loop: a.loop })),
      open_tabs: ModelProject.all.map((p) => ({ uuid: p.uuid, name: p.getDisplayName(), selected: p.selected }))
    };
  });
  register("set_project_settings", (params) => {
    requireProject();
    const changed = [];
    if (params.name != null) {
      Project.name = params.name;
      changed.push("name");
    }
    if (params.model_identifier != null) {
      Project.model_identifier = params.model_identifier;
      changed.push("model_identifier");
    }
    if (params.ambientocclusion != null) {
      Project.ambientocclusion = params.ambientocclusion;
      changed.push("ambientocclusion");
    }
    if (params.front_gui_light != null) {
      Project.front_gui_light = params.front_gui_light;
      changed.push("front_gui_light");
    }
    if (params.visible_box != null) {
      Project.visible_box = params.visible_box;
      changed.push("visible_box");
    }
    if (params.java_block_version != null) {
      Project.java_block_version = params.java_block_version;
      changed.push("java_block_version");
    }
    if (params.bedrock_animation_mode != null) {
      Project.bedrock_animation_mode = params.bedrock_animation_mode;
      changed.push("bedrock_animation_mode");
    }
    if (params.texture_width != null || params.texture_height != null) {
      const width = params.texture_width ?? Project.texture_width;
      const height = params.texture_height ?? Project.texture_height;
      UVSizeUtil.adjustProjectResolution(width, height, params.modify_uv === true);
      changed.push("texture_size");
    }
    if (!changed.length) fail("No settings provided. Pass at least one of: name, model_identifier, texture_width/texture_height, ambientocclusion, front_gui_light, visible_box, java_block_version, bedrock_animation_mode.");
    return { changed, name: Project.name, texture_size: [Project.texture_width, Project.texture_height] };
  });
  register("open_project", async (params) => {
    if (!params.path) fail("Missing path to a model file (.bbmodel, .geo.json, block model .json, .jem, ...).");
    await loadModelFromDisk(params.path, params);
    requireProject();
    return { uuid: Project.uuid, name: Project.name, format: Format.id };
  });
  register("save_project", (params) => {
    requireProject();
    const path = params.path || Project.save_path;
    if (!path) fail('Project has no save path yet. Pass an absolute "path" ending in .bbmodel.');
    if (!/\.bbmodel$/i.test(path)) fail('project_file "save" writes the Blockbench project file \u2014 path must end in .bbmodel. Use action "export" for other formats.');
    const content = Codecs.project.compile();
    Codecs.project.write(content, path);
    return { saved: true, path };
  });
  register("select_project_tab", (params) => {
    const project = ModelProject.all.find((p) => p.uuid === params.uuid) || ModelProject.all.find((p) => p.name === params.uuid || p.getDisplayName() === params.uuid);
    if (!project) fail(`No open project tab matches "${params.uuid}". Open tabs: ${ModelProject.all.map((p) => `${p.getDisplayName()} (${p.uuid})`).join(", ") || "none"}`);
    const ok = project.select();
    if (!ok) fail("Could not select that project tab (it may be locked).");
    return { selected: project.uuid, name: project.getDisplayName() };
  });
  register("close_project", async (params) => {
    requireProject();
    const name = Project.getDisplayName();
    const closed = await Project.close(params.force === true);
    if (!closed) fail('Project was not closed \u2014 it has unsaved changes. Pass force: true to discard them, or project_file action "save" first.');
    return { closed: name };
  });

  // plugin/src/handlers/symmetry.ts
  var AXIS_INDEX = { x: 0, y: 1, z: 2 };
  function defaultMirrorCenter() {
    return Format.centered_grid ? 0 : 8;
  }
  function matchCase(sample, replacement) {
    if (sample === sample.toUpperCase() && sample !== sample.toLowerCase()) return replacement.toUpperCase();
    if (sample[0] === sample[0].toUpperCase() && sample[0] !== sample[0].toLowerCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  }
  function mirrorName(name) {
    const swapped = name.replace(/left|right/gi, (m) => matchCase(m, m.toLowerCase() === "left" ? "right" : "left"));
    if (swapped !== name) return swapped;
    const swapLetter = (ch) => matchCase(ch, ch.toLowerCase() === "l" ? "r" : "l");
    const suffix = name.match(/^(.*[_.\-])([lr])(\d*)$/i);
    if (suffix) return suffix[1] + swapLetter(suffix[2]) + suffix[3];
    const prefix = name.match(/^([lr])([_.\-].*)$/i);
    if (prefix) return swapLetter(prefix[1]) + prefix[2];
    return name;
  }
  function reflectRotation(rotation, axis) {
    const r = [rotation[0], rotation[1], rotation[2]];
    for (let i = 0; i < 3; i++) {
      if (i !== axis) r[i] = -r[i];
    }
    return r;
  }
  var AXIS_FACES = {
    0: ["east", "west"],
    1: ["up", "down"],
    2: ["north", "south"]
  };
  function mirrorNodeInPlace(node, axis, center) {
    const reflect = (value) => 2 * center - value;
    if (node instanceof Cube) {
      const from = node.from.slice();
      const to = node.to.slice();
      node.from[axis] = reflect(to[axis]);
      node.to[axis] = reflect(from[axis]);
      node.origin[axis] = reflect(node.origin[axis]);
      node.rotation.replace(reflectRotation(node.rotation, axis));
      if (node.box_uv) {
        if (axis === 0) node.mirror_uv = !node.mirror_uv;
      } else {
        const [fa, fb] = AXIS_FACES[axis];
        const A = node.faces[fa], B = node.faces[fb];
        const snap = (f) => ({
          uv: f.uv.slice(),
          rotation: f.rotation,
          tint: f.tint,
          cullface: f.cullface,
          material_name: f.material_name,
          enabled: f.enabled,
          texture: f.texture
          // raw storage: uuid | false | null
        });
        const write = (face, s) => {
          face.uv.splice(0, face.uv.length, ...s.uv);
          face.rotation = s.rotation;
          face.tint = s.tint;
          face.cullface = s.cullface;
          face.material_name = s.material_name;
          face.enabled = s.enabled;
          face.texture = s.texture;
        };
        const a = snap(A), b = snap(B);
        write(A, b);
        write(B, a);
      }
    } else if (node instanceof Group) {
      node.origin[axis] = reflect(node.origin[axis]);
      node.rotation.replace(reflectRotation(node.rotation, axis));
    } else if (node instanceof Mesh) {
      node.origin[axis] = reflect(node.origin[axis]);
      node.rotation.replace(reflectRotation(node.rotation, axis));
      for (const vkey in node.vertices) {
        node.vertices[vkey][axis] = -node.vertices[vkey][axis];
      }
      for (const fkey in node.faces) {
        node.faces[fkey].vertices.reverse();
      }
    } else {
      if (node.position) node.position[axis] = reflect(node.position[axis]);
      if (node.rotation?.length === 3) node.rotation.replace(reflectRotation(node.rotation, axis));
    }
  }
  function collectSubtree(node, out) {
    out.push(node);
    node.children?.forEach((c) => collectSubtree(c, out));
  }
  register("mirror_elements", (params) => {
    requireProject();
    if (!Array.isArray(params.ids) || !params.ids.length) fail('Pass "ids" \u2014 element/group uuids or names to mirror.');
    const axisName = params.axis || "x";
    const axis = AXIS_INDEX[axisName];
    if (axis == null) fail(`Invalid axis "${params.axis}". Valid: x, y, z.`);
    const center = typeof params.center === "number" ? params.center : defaultMirrorCenter();
    const duplicate = params.duplicate === true;
    const rename = params.rename !== false;
    const roots = params.ids.map((id) => resolveNode(id));
    const rootSet = new Set(roots);
    const topRoots = roots.filter((n) => {
      let p = n.parent;
      while (p && p !== "root") {
        if (rootSet.has(p)) return false;
        p = p.parent;
      }
      return true;
    });
    const preNodes = [];
    if (!duplicate) topRoots.forEach((r) => collectSubtree(r, preNodes));
    Undo.initEdit({
      outliner: true,
      elements: preNodes.filter((n) => n instanceof OutlinerElement),
      groups: preNodes.filter((n) => n instanceof Group),
      selection: true
    });
    const produced = [];
    try {
      for (const root of topRoots) {
        const originalNames = [];
        const origList = [];
        collectSubtree(root, origList);
        origList.forEach((n) => originalNames.push(n.name));
        const target = duplicate ? root.duplicate() : root;
        const subtree = [];
        collectSubtree(target, subtree);
        subtree.forEach((node, i) => {
          mirrorNodeInPlace(node, axis, center);
          if (rename) {
            const original = originalNames[i] ?? node.name;
            const next = mirrorName(original);
            if (next !== original) {
              node.name = next;
              node.createUniqueName?.();
            } else if (duplicate) {
              node.createUniqueName?.();
            }
          }
        });
        produced.push(target);
      }
    } catch (err2) {
      cancelCreate(duplicate ? produced : []);
      throw err2;
    }
    const flat = [];
    produced.forEach((n) => collectSubtree(n, flat));
    refreshElements(flat);
    Canvas.updateAllBones(flat.filter((n) => n instanceof Group));
    Canvas.updateAllUVs();
    Undo.finishEdit(duplicate ? "MCP: Mirror-duplicate elements" : "MCP: Mirror elements", {
      outliner: true,
      elements: flat.filter((n) => n instanceof OutlinerElement),
      groups: flat.filter((n) => n instanceof Group),
      selection: true
    });
    return {
      mode: duplicate ? "duplicated" : "in_place",
      axis: axisName,
      center,
      affected: produced.map((n) => ({ name: n.name, uuid: n.uuid }))
    };
  });
  function negate(value) {
    if (typeof value === "number") return -value;
    const str = String(value ?? "0").trim();
    if (!str || str === "0") return 0;
    if (/^-?\d+(\.\d+)?$/.test(str)) return -parseFloat(str);
    if (str.startsWith("-(") && str.endsWith(")")) {
      let depth = 0;
      let spansWhole = true;
      for (let i = 1; i < str.length; i++) {
        const c = str[i];
        if (c === "(") depth++;
        else if (c === ")") {
          depth--;
          if (depth === 0 && i !== str.length - 1) {
            spansWhole = false;
            break;
          }
        }
      }
      if (spansWhole && depth === 0) return str.slice(2, -1);
    }
    return `-(${str})`;
  }
  function mirrorAxes(channel) {
    if (channel === "rotation") return [false, true, true];
    if (channel === "position") return [true, false, false];
    return [false, false, false];
  }
  function transformTriple(dp, flips, mirror) {
    const axes = ["x", "y", "z"];
    const out = {};
    axes.forEach((axisKey, i) => {
      const v = dp[axisKey];
      out[axisKey] = mirror && flips[i] ? negate(v) : v;
    });
    return out;
  }
  register("mirror_keyframes", (params) => {
    requireProject();
    if (!Format.animation_mode) fail(`Format "${Format.id}" does not support animations.`);
    const anim = resolveAnimation(params.animation);
    const mirrorValues = params.mirror_values !== false;
    const replace = params.replace !== false;
    const wrap = params.wrap !== false;
    const channels = Array.isArray(params.channels) && params.channels.length ? params.channels : ["rotation", "position", "scale"];
    const globalPhase = params.phase_offset ?? 0;
    const len = anim.length || anim.getMaxLength() || 0;
    let mappings = Array.isArray(params.mappings) ? params.mappings.slice() : [];
    const skipped = [];
    if (!mappings.length) {
      for (const key in anim.animators) {
        if (key === "effects") continue;
        const animator = anim.animators[key];
        if (!animator.keyframes.length || !animator.name) continue;
        const partner = mirrorName(animator.name);
        if (partner === animator.name) continue;
        const partnerGroup = Project.groups.find((g) => g.name === partner) || Project.groups.find((g) => g.name.toLowerCase() === partner.toLowerCase());
        if (!partnerGroup) {
          skipped.push(`${animator.name} (no bone named "${partner}")`);
          continue;
        }
        const partnerAnimator = anim.animators[partnerGroup.uuid];
        if (partnerAnimator && partnerAnimator.keyframes.length) {
          skipped.push(`${animator.name} \u2192 ${partner} (target already has keyframes; pass explicit mappings to overwrite)`);
          continue;
        }
        mappings.push({ from: animator.name, to: partner });
      }
      if (!mappings.length) {
        fail(`No left/right bone pairs could be auto-detected in "${anim.name}"${skipped.length ? ` (skipped: ${skipped.join("; ")})` : ""}. Pass explicit "mappings": [{from, to, phase_offset?}].`);
      }
    }
    const snapshots = mappings.map((m) => {
      const srcNode = resolveNode(m.from);
      const srcAnimator = anim.animators[srcNode.uuid];
      if (!srcAnimator || !srcAnimator.keyframes.length) {
        fail(`Bone "${m.from}" has no keyframes in "${anim.name}". See get_animation.`);
      }
      return {
        mapping: m,
        dstNode: resolveNode(m.to),
        keyframes: srcAnimator.keyframes.filter((kf) => kf.transform && channels.includes(kf.channel)).map((kf) => ({
          time: kf.time,
          channel: kf.channel,
          interpolation: kf.interpolation,
          uniform: kf.uniform,
          data_points: kf.data_points.map((dp) => ({ x: dp.x, y: dp.y, z: dp.z })),
          bezier: kf.interpolation === "bezier" ? {
            left_time: kf.bezier_left_time.slice(),
            left_value: kf.bezier_left_value.slice(),
            right_time: kf.bezier_right_time.slice(),
            right_value: kf.bezier_right_value.slice(),
            linked: kf.bezier_linked
          } : null
        }))
      };
    });
    Undo.initEdit({ animations: [anim] });
    const summary = [];
    try {
      for (const snap of snapshots) {
        const dstAnimator = anim.getBoneAnimator(snap.dstNode);
        if (!dstAnimator) fail(`Could not create an animator for "${snap.mapping.to}".`);
        const phase = snap.mapping.phase_offset ?? globalPhase;
        const byChannel = {};
        for (const kf of snap.keyframes) (byChannel[kf.channel] ??= []).push(kf);
        let copied = 0;
        for (const channel of Object.keys(byChannel)) {
          if (replace) {
            [...dstAnimator[channel]].forEach((kf) => kf.remove());
          }
          const flips = mirrorAxes(channel);
          const placed = [];
          for (const src of byChannel[channel]) {
            let t = src.time + phase;
            if (wrap && len > 0) {
              t = (t % len + len) % len;
              if (Math.abs(t) < 1e-9) t = 0;
            }
            placed.push({ time: t, src });
          }
          if (wrap && len > 0) {
            const atZero = placed.find((p) => p.time === 0);
            const atLen = placed.some((p) => Math.abs(p.time - len) < 1e-9);
            if (atZero && !atLen) placed.push({ time: len, src: atZero.src });
          }
          for (const p of placed) {
            const dataPoints = p.src.data_points.map((dp) => transformTriple(dp, flips, mirrorValues));
            const kf = dstAnimator.addKeyframe({
              time: Timeline.snapTime(p.time, anim),
              channel,
              interpolation: p.src.interpolation,
              uniform: p.src.uniform,
              data_points: dataPoints
            });
            if (p.src.bezier) {
              kf.bezier_left_time.replace(p.src.bezier.left_time);
              kf.bezier_right_time.replace(p.src.bezier.right_time);
              const lv = p.src.bezier.left_value.slice();
              const rv = p.src.bezier.right_value.slice();
              if (mirrorValues) {
                const flips2 = mirrorAxes(channel);
                for (let i = 0; i < 3; i++) {
                  if (flips2[i]) {
                    lv[i] = -lv[i];
                    rv[i] = -rv[i];
                  }
                }
              }
              kf.bezier_left_value.replace(lv);
              kf.bezier_right_value.replace(rv);
              if (p.src.bezier.linked != null) kf.bezier_linked = p.src.bezier.linked;
            }
            kf.replaceOthers([]);
            copied++;
          }
        }
        dstAnimator.addToTimeline();
        summary.push({ from: snap.mapping.from, to: snap.mapping.to, phase_offset: phase, keyframes: copied });
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    anim.setLength(Math.max(anim.length, anim.getMaxLength()));
    Undo.finishEdit("MCP: Mirror keyframes", { animations: [anim] });
    Animator.preview();
    return {
      animation: anim.name,
      mirrored: summary,
      skipped: skipped.length ? skipped : void 0,
      note: mirrorValues ? "Values were X-mirrored: rotation [x,-y,-z], position [-x,y,z], scale unchanged." : "Values copied verbatim (mirror_values: false)."
    };
  });

  // plugin/src/handlers/elements.ts
  function applyFaceData(cube, facesParam) {
    for (const fkey in facesParam) {
      if (!cube.faces[fkey]) fail(`Invalid cube face "${fkey}". Valid faces: north, south, east, west, up, down.`);
      const data = facesParam[fkey];
      const face = cube.faces[fkey];
      if (data.texture !== void 0) {
        face.extend({ texture: data.texture === null || data.texture === false ? data.texture : resolveTexture(data.texture).uuid });
      }
      if (data.uv) face.uv = data.uv.slice();
      if (data.rotation != null) face.rotation = data.rotation;
      if (data.cullface != null) face.cullface = data.cullface;
      if (data.tint != null) face.tint = data.tint;
      if (data.enabled != null) face.enabled = data.enabled;
    }
  }
  var SHADE_DIRECTIONS = ["", "north", "south", "east", "west", "up", "down"];
  function checkShadeOverride(value) {
    if (!Cube.properties?.shade_direction_override) fail("shade_direction_override needs Blockbench 5.2 or newer.");
    if (!SHADE_DIRECTIONS.includes(value)) fail(`shade_direction_override must be one of: ${SHADE_DIRECTIONS.map((d) => d || '"" (none)').join(", ")}.`);
    if (value && !Format.java_cube_shade_direction_override) {
      fail(`shade_direction_override is a Minecraft Java 26.3+ block model feature. ${Format.id === "java_block" ? 'Raise the project first: set_project_settings {"java_block_version": "26.3"}.' : `The current format is "${Format.id}"; it only applies to java_block.`}`);
    }
    return value;
  }
  function applyIkFields(nullObject, def) {
    const ref = (id, label, allowed, kinds) => {
      if (id === null || id === "") return "";
      const node = resolveNode(id);
      if (node === nullObject) fail(`${label}: a null object cannot reference itself.`);
      if (!allowed(node)) fail(`${label}: "${node.name}" is a ${node.type}; expected ${kinds}.`);
      return node.uuid;
    };
    const isBone = (n) => n instanceof Group || typeof ArmatureBone !== "undefined" && n instanceof ArmatureBone;
    if (def.ik_target !== void 0) {
      nullObject.ik_target = ref(def.ik_target, "ik_target", (n) => isBone(n) || n instanceof Locator, "a bone (group) or locator \u2014 the END of the chain");
    }
    if (def.ik_source !== void 0) {
      nullObject.ik_source = ref(def.ik_source, "ik_source", isBone, "a bone (group) \u2014 the START of the chain");
    }
    if (def.ik_pole !== void 0) {
      if (!NullObject.properties?.ik_pole) fail("ik_pole needs Blockbench 5.2 or newer.");
      nullObject.ik_pole = ref(def.ik_pole, "ik_pole", (n) => n instanceof Group || n instanceof Locator || n instanceof NullObject, "a locator, null object or group");
    }
    if (def.lock_ik_target_rotation !== void 0) nullObject.lock_ik_target_rotation = !!def.lock_ik_target_rotation;
    const target = nullObject.ik_target && OutlinerNode.uuids[nullObject.ik_target];
    const source = nullObject.ik_source ? OutlinerNode.uuids[nullObject.ik_source] : nullObject.parent;
    if (target && source && source !== "root" && !target.isChildOf(source)) {
      fail(`IK chain is broken: target "${target.name}" is not inside ${nullObject.ik_source ? `ik_source "${source.name}"` : `the null object's parent "${source.name}"`}. The chain runs from the source down to the target.`);
    }
  }
  register("add_groups", (params) => {
    requireProject();
    if (!Array.isArray(params.groups) || !params.groups.length) fail('Pass a "groups" array with at least one group definition.');
    Undo.initEdit({ outliner: true, groups: [] });
    const created = [];
    try {
      for (const def of params.groups) {
        const parent = resolveParent(def.parent);
        const group = new Group({
          name: def.name || "bone",
          origin: vec3(def.origin, Format.centered_grid ? [0, 0, 0] : [8, 8, 8]),
          rotation: vec3(def.rotation, [0, 0, 0])
        });
        if (def.bedrock_binding) group.bedrock_binding = def.bedrock_binding;
        if (def.color != null) group.color = def.color;
        if (def.visibility === false) group.visibility = false;
        group.addTo(parent === "root" ? void 0 : parent);
        group.isOpen = true;
        if (group.getTypeBehavior("unique_name")) group.createUniqueName();
        group.init();
        created.push(group);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    Canvas.updateAllBones(created);
    Undo.finishEdit("MCP: Add groups", { outliner: true, groups: created });
    return { created: created.map((g) => ({ name: g.name, uuid: g.uuid, parent: g.parent === "root" ? "root" : g.parent.name })) };
  });
  register("add_cubes", (params) => {
    requireProject();
    if (!Array.isArray(params.cubes) || !params.cubes.length) fail('Pass a "cubes" array with at least one cube definition ({name, from, to, ...}).');
    const defaultTexture = params.texture ? resolveTexture(params.texture) : Texture.getDefault() || void 0;
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const created = [];
    try {
      for (const def of params.cubes) {
        const from = vec3(def.from);
        const to = vec3(def.to);
        if (!from || !to) fail(`Cube "${def.name || "?"}" needs "from" and "to" [x,y,z] coordinates.`);
        const parent = def.parent != null ? resolveParent(def.parent) : "root";
        const data = {
          name: def.name || "cube",
          from,
          to,
          origin: vec3(def.origin, parent !== "root" && Format.bone_rig ? parent.origin.slice() : [0, 0, 0]),
          rotation: vec3(def.rotation, [0, 0, 0]),
          inflate: def.inflate || 0,
          autouv: def.autouv ?? 0,
          mirror_uv: def.mirror_uv === true,
          visibility: def.visibility !== false,
          shade: def.shade !== false
        };
        if (def.box_uv != null) data.box_uv = def.box_uv;
        if (def.uv_offset) data.uv_offset = def.uv_offset.slice();
        if (def.color != null) data.color = def.color;
        if (def.rescale != null) data.rescale = def.rescale;
        if (def.shade_direction_override != null) data.shade_direction_override = checkShadeOverride(def.shade_direction_override);
        const cube = new Cube(data).init();
        if (parent !== "root") cube.addTo(parent);
        const tex = def.texture !== void 0 ? def.texture === null || def.texture === false ? void 0 : resolveTexture(def.texture) : defaultTexture;
        if (tex) cube.applyTexture(tex, true);
        if (!cube.box_uv && !def.faces) cube.mapAutoUV();
        if (def.faces) applyFaceData(cube, def.faces);
        created.push(cube);
        if (def.mirror === true) {
          const twin = cube.duplicate();
          mirrorNodeInPlace(twin, 0, defaultMirrorCenter());
          const twinName = mirrorName(cube.name);
          twin.name = twinName !== cube.name ? twinName : `${cube.name}_m`;
          twin.createUniqueName?.();
          if (parent !== "root") {
            const mirrorParentName = mirrorName(parent.name);
            if (mirrorParentName !== parent.name) {
              const mirrorParent = Project.groups.find((g) => g.name === mirrorParentName);
              if (mirrorParent) {
                twin.addTo(mirrorParent);
                if (!def.origin) twin.origin.replace(mirrorParent.origin.slice());
              }
            }
          }
          created.push(twin);
        }
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created);
    Undo.finishEdit("MCP: Add cubes", { outliner: true, elements: created, selection: true });
    return { created: created.map((c) => ({ name: c.name, uuid: c.uuid, parent: c.parent === "root" ? "root" : c.parent.name })) };
  });
  register("add_meshes", (params) => {
    requireProject();
    if (!Format.meshes) fail(`The current format "${Format.id}" does not support meshes \u2014 only cubes. Use the "free" (Generic Model) format for meshes, or build the shape from cubes.`);
    if (!Array.isArray(params.meshes) || !params.meshes.length) fail('Pass a "meshes" array with at least one mesh definition.');
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const created = [];
    try {
      for (const def of params.meshes) {
        if (!def.vertices || typeof def.vertices !== "object" || !Object.keys(def.vertices).length) {
          fail(`Mesh "${def.name || "?"}" needs a "vertices" object: {"a": [x,y,z], "b": [...], ...}`);
        }
        const mesh = new Mesh({
          name: def.name || "mesh",
          vertices: {},
          origin: vec3(def.position ?? def.origin, [0, 0, 0]),
          rotation: vec3(def.rotation, [0, 0, 0])
        });
        for (const vkey in def.vertices) {
          mesh.vertices[vkey] = vec3(def.vertices[vkey]);
        }
        const tex = def.texture ? resolveTexture(def.texture) : Texture.getDefault() || void 0;
        const faceKeys = [];
        for (const faceDef of def.faces || []) {
          const verts = faceDef.vertices;
          if (!Array.isArray(verts) || verts.length < 3 || verts.length > 4) {
            fail(`Each mesh face needs 3 or 4 vertex keys, got ${JSON.stringify(verts)}`);
          }
          for (const v of verts) {
            if (!mesh.vertices[v]) fail(`Face references unknown vertex key "${v}" in mesh "${def.name || "?"}".`);
          }
          const face = new MeshFace(mesh, { vertices: verts, uv: faceDef.uv || {}, texture: tex?.uuid });
          faceKeys.push(...mesh.addFaces(face));
        }
        if (def.parent != null && def.parent !== "root") mesh.addTo(resolveParent(def.parent));
        mesh.init();
        if (!def.faces?.some((f) => f.uv)) {
          try {
            UVEditor.setAutoSize(null, true, Object.keys(mesh.faces));
          } catch {
          }
        }
        created.push(mesh);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created);
    Undo.finishEdit("MCP: Add meshes", { outliner: true, elements: created, selection: true });
    return { created: created.map((m) => ({ name: m.name, uuid: m.uuid, vertices: Object.keys(m.vertices).length, faces: Object.keys(m.faces).length })) };
  });
  var HEDRONS = ["icosphere", "octahedron", "dodecahedron"];
  register("add_mesh_primitive", (params) => {
    requireProject();
    if (!Format.meshes) fail(`The current format "${Format.id}" does not support meshes. Use the "free" format, or approximate the shape with cubes.`);
    const shape = params.shape;
    const diameter = params.diameter ?? 16;
    const r = diameter / 2;
    const height = params.height ?? 16;
    const sides = Math.max(3, Math.min(64, Math.round(params.sides ?? 16)));
    const name = params.name || shape;
    const vertices = {};
    const faces = [];
    let vi = 0;
    const V = (x, y, z) => {
      const key = `v${vi++}`;
      vertices[key] = [x, y, z];
      return key;
    };
    const TAU = Math.PI * 2;
    if (shape === "plane") {
      const a = V(-r, 0, -r), b = V(r, 0, -r), c = V(r, 0, r), d = V(-r, 0, r);
      faces.push({ vertices: [a, d, c, b] });
    } else if (shape === "pyramid") {
      const a = V(-r, 0, -r), b = V(r, 0, -r), c = V(r, 0, r), d = V(-r, 0, r), top = V(0, height, 0);
      faces.push({ vertices: [a, b, c, d] });
      faces.push({ vertices: [top, b, a] }, { vertices: [top, c, b] }, { vertices: [top, d, c] }, { vertices: [top, a, d] });
    } else if (shape === "cylinder" || shape === "cone") {
      const topR = shape === "cone" ? 0 : r;
      const bottom = [], top = [];
      for (let i = 0; i < sides; i++) {
        const angle = i / sides * TAU;
        bottom.push(V(Math.cos(angle) * r, 0, Math.sin(angle) * r));
        if (shape === "cylinder") top.push(V(Math.cos(angle) * topR, height, Math.sin(angle) * topR));
      }
      const apex = shape === "cone" ? V(0, height, 0) : null;
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        if (shape === "cylinder") faces.push({ vertices: [bottom[i], top[i], top[j], bottom[j]] });
        else faces.push({ vertices: [bottom[i], apex, bottom[j]] });
      }
      const cap = (ring, y, down) => {
        if (ring.length <= 4) {
          faces.push({ vertices: down ? ring : [...ring].reverse() });
          return;
        }
        const c = V(0, y, 0);
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          faces.push({ vertices: down ? [a, b, c] : [b, a, c] });
        }
      };
      cap(bottom, 0, true);
      if (shape === "cylinder") cap(top, height, false);
    } else if (shape === "sphere") {
      const rings = Math.max(3, Math.round(sides / 2));
      const grid = [];
      for (let ring = 1; ring < rings; ring++) {
        const phi = ring / rings * Math.PI;
        const y = Math.cos(phi) * r;
        const ringR = Math.sin(phi) * r;
        const row = [];
        for (let i = 0; i < sides; i++) {
          const angle = i / sides * TAU;
          row.push(V(Math.cos(angle) * ringR, y + r, Math.sin(angle) * ringR));
        }
        grid.push(row);
      }
      const top = V(0, diameter, 0), bottom = V(0, 0, 0);
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        faces.push({ vertices: [top, grid[0][j], grid[0][i]] });
        for (let ring = 0; ring < grid.length - 1; ring++) {
          faces.push({ vertices: [grid[ring][i], grid[ring][j], grid[ring + 1][j], grid[ring + 1][i]] });
        }
        faces.push({ vertices: [grid[grid.length - 1][i], grid[grid.length - 1][j], bottom] });
      }
    } else if (shape === "torus") {
      const minor = (params.minor_diameter ?? diameter / 4) / 2;
      const minorSides = Math.max(3, Math.round(params.minor_sides ?? Math.max(6, sides / 2)));
      const grid = [];
      for (let i = 0; i < sides; i++) {
        const u = i / sides * TAU;
        const row = [];
        for (let j = 0; j < minorSides; j++) {
          const v = j / minorSides * TAU;
          const x = (r + minor * Math.cos(v)) * Math.cos(u);
          const z = (r + minor * Math.cos(v)) * Math.sin(u);
          const y = minor * Math.sin(v) + minor;
          row.push(V(x, y, z));
        }
        grid.push(row);
      }
      for (let i = 0; i < sides; i++) {
        const i2 = (i + 1) % sides;
        for (let j = 0; j < minorSides; j++) {
          const j2 = (j + 1) % minorSides;
          faces.push({ vertices: [grid[i][j], grid[i][j2], grid[i2][j2], grid[i2][j]] });
        }
      }
    } else if (HEDRONS.includes(shape)) {
      const maxDetail = 4;
      const detail = Math.max(0, Math.min(maxDetail, Math.round(params.detail ?? (shape === "icosphere" ? 1 : 0))));
      const Geometry = shape === "octahedron" ? THREE.OctahedronGeometry : shape === "dodecahedron" ? THREE.DodecahedronGeometry : THREE.IcosahedronGeometry;
      const geometry = new Geometry(r, detail);
      const pos = geometry.attributes.position;
      let minY = Infinity;
      for (let i = 0; i < pos.count; i++) minY = Math.min(minY, pos.getY(i));
      const byKey = /* @__PURE__ */ new Map();
      const vertexAt = (i) => {
        const x = pos.getX(i), y = pos.getY(i) - minY, z = pos.getZ(i);
        const key = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
        let vkey = byKey.get(key);
        if (!vkey) {
          vkey = V(x, y, z);
          byKey.set(key, vkey);
        }
        return vkey;
      };
      for (let i = 0; i + 2 < pos.count; i += 3) {
        const tri = [vertexAt(i), vertexAt(i + 1), vertexAt(i + 2)];
        if (new Set(tri).size === 3) faces.push({ vertices: tri });
      }
      geometry.dispose?.();
    } else {
      fail(`Unknown primitive shape "${shape}". Valid: plane, pyramid, cylinder, cone, sphere, torus, icosphere, octahedron, dodecahedron.`);
    }
    const result = getHandlerResult("add_meshes", {
      meshes: [{
        name,
        parent: params.parent,
        position: params.position,
        rotation: params.rotation,
        vertices,
        faces,
        texture: params.texture
      }]
    });
    return result;
  });
  function getHandlerResult(command, params) {
    const handler = getHandler(command);
    if (!handler) fail(`Internal error: missing handler ${command}`);
    return handler(params);
  }
  var PLANE_SPANS = {
    north: { widthAxis: 0, heightAxis: 1, flatAxis: 2, faces: ["north", "south"] },
    south: { widthAxis: 0, heightAxis: 1, flatAxis: 2, faces: ["south", "north"] },
    east: { widthAxis: 2, heightAxis: 1, flatAxis: 0, faces: ["east", "west"] },
    west: { widthAxis: 2, heightAxis: 1, flatAxis: 0, faces: ["west", "east"] },
    up: { widthAxis: 0, heightAxis: 2, flatAxis: 1, faces: ["up", "down"] },
    down: { widthAxis: 0, heightAxis: 2, flatAxis: 1, faces: ["down", "up"] }
  };
  register("add_planes", (params) => {
    requireProject();
    const defs = Array.isArray(params.planes) ? params.planes.slice() : [];
    for (const strip of params.strips || []) {
      const from = vec3(strip.from);
      const to = vec3(strip.to);
      if (!from || !to) fail('Each strip needs "from" and "to" [x,y,z] \u2014 the base line the tufts grow from.');
      const count = Math.max(1, Math.min(64, Math.round(strip.count ?? 6)));
      const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
      const horizLen = Math.hypot(dx, dz);
      const yaw = horizLen > 1e-6 ? -Math.atan2(dz, dx) * 180 / Math.PI : 0;
      const segLen = (horizLen || Math.abs(dy) || 1) / count;
      const width = strip.width ?? segLen * (1 + (strip.overlap ?? 0.3));
      const height = strip.height ?? 4;
      const tilt = strip.tilt ?? 0;
      const jitter = Math.max(0, Math.min(1, strip.jitter ?? 0.25));
      const seed = strip.seed ?? 1;
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const base = [from[0] + dx * t, from[1] + dy * t, from[2] + dz * t];
        const h = height * (1 + (hash01(i, 1, seed) * 2 - 1) * jitter * 0.5);
        const tiltSign = strip.alternate_tilt ? i % 2 === 0 ? 1 : -1 : 1;
        const tiltI = tilt * tiltSign + (hash01(i, 2, seed) * 2 - 1) * jitter * 12;
        defs.push({
          name: `${strip.name_prefix || "fur"}_${i}`,
          parent: strip.parent,
          at: base,
          width,
          height: h,
          // Always a north-frame card: yaw aligns the width to the from→to
          // line for ANY direction, and tilt (X, innermost in ZYX) then rotates
          // around the card's true base edge. A per-facing frame would break
          // both for east/west strips.
          facing: "north",
          rotation: [tiltI, yaw, 0],
          texture: strip.texture,
          uv: strip.uv,
          double_sided: strip.double_sided
        });
      }
    }
    if (!defs.length) fail('Pass "planes" and/or "strips". A plane: {at: [x,y,z] (base center), width, height, facing, rotation?, texture?}.');
    if (defs.length > 256) fail(`Too many planes in one call (${defs.length} > 256). Split into batches.`);
    const defaultTexture = params.texture ? resolveTexture(params.texture) : Texture.getDefault() || void 0;
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const created = [];
    try {
      for (const def of defs) {
        const at = vec3(def.at);
        if (!at) fail(`Plane "${def.name || "?"}" needs "at" [x,y,z] \u2014 the center of its base edge.`);
        const spec = PLANE_SPANS[def.facing || "north"];
        if (!spec) fail(`Invalid facing "${def.facing}". Valid: north, south, east, west, up, down.`);
        const w = Math.abs(def.width ?? 4);
        const h = Math.abs(def.height ?? 4);
        const from = [at[0], at[1], at[2]];
        const to = [at[0], at[1], at[2]];
        from[spec.widthAxis] -= w / 2;
        to[spec.widthAxis] += w / 2;
        to[spec.heightAxis] += h;
        const parent = def.parent != null ? resolveParent(def.parent) : "root";
        const cube = new Cube({
          name: def.name || "plane",
          from,
          to,
          origin: vec3(def.origin, at),
          // pivot at the base → tilting rotates around the attachment edge
          rotation: vec3(def.rotation, [0, 0, 0]),
          autouv: 0,
          shade: def.shade !== false,
          visibility: true
        }).init();
        if (parent !== "root") cube.addTo(parent);
        const tex = def.texture !== void 0 ? def.texture === null ? void 0 : resolveTexture(def.texture) : defaultTexture;
        if (tex) cube.applyTexture(tex, true);
        const [front, back] = spec.faces;
        for (const fkey in cube.faces) {
          if (fkey === front) continue;
          if (fkey === back && def.double_sided !== false) continue;
          cube.faces[fkey].extend({ texture: null });
        }
        if (def.uv) {
          cube.faces[front].uv = def.uv.slice();
          if (def.double_sided !== false) {
            cube.faces[back].uv = [def.uv[2], def.uv[1], def.uv[0], def.uv[3]];
          }
        }
        created.push(cube);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created);
    Undo.finishEdit("MCP: Add planes", { outliner: true, elements: created, selection: true });
    return {
      created: created.map((c) => ({ name: c.name, uuid: c.uuid, parent: c.parent === "root" ? "root" : c.parent.name })),
      note: 'Planes are zero-thickness cubes with only their two large faces active. Paint fur silhouettes with paint_texture jagged_edge (mode "erase") on their UVs.'
    };
  });
  register("add_locators", (params) => {
    requireProject();
    if (!Format.locators) fail(`Format "${Format.id}" does not support locators. They exist in bedrock-style formats (attachment points for particles/items/leads).`);
    if (!Array.isArray(params.locators) || !params.locators.length) fail('Pass "locators": [{name, position: [x,y,z], parent?, rotation?}].');
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const created = [];
    try {
      for (const def of params.locators) {
        const parent = resolveParent(def.parent);
        const locator = new Locator({
          name: def.name || "locator",
          position: vec3(def.position, [0, 0, 0]),
          rotation: vec3(def.rotation, [0, 0, 0])
        });
        if (parent !== "root") locator.addTo(parent);
        locator.init();
        if (parent === "root" && locator.parent !== "root") locator.addTo("root");
        created.push(locator);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created);
    Undo.finishEdit("MCP: Add locators", { outliner: true, elements: created, selection: true });
    return { created: created.map((l) => ({ name: l.name, uuid: l.uuid, parent: l.parent === "root" ? "root" : l.parent.name })) };
  });
  register("add_bounding_boxes", (params) => {
    requireProject();
    if (typeof BoundingBox === "undefined") fail("Bounding boxes need Blockbench 5.1 or newer.");
    if (!Format.bounding_boxes) {
      fail(`Format "${Format.id}" has no bounding boxes. They exist in the bedrock formats and (since Blockbench 5.2) the generic "free" format.`);
    }
    if (!Array.isArray(params.boxes) || !params.boxes.length) fail('Pass "boxes": [{name, from: [x,y,z], to: [x,y,z], function?: ["collision"|"hitbox"], parent?}].');
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const created = [];
    try {
      for (const def of params.boxes) {
        const from = vec3(def.from), to = vec3(def.to);
        if (!from || !to) fail(`Bounding box "${def.name || "?"}" needs "from" and "to".`);
        const fn = def.function ?? [];
        for (const f of fn) if (!["collision", "hitbox"].includes(f)) fail(`Bounding box function "${f}" is invalid. Valid: collision, hitbox.`);
        const parent = resolveParent(def.parent);
        const box = new BoundingBox({ name: def.name || "bounding_box", from, to, function: fn.slice() });
        if (def.color != null) box.color = def.color;
        if (parent !== "root") box.addTo(parent);
        box.init();
        created.push(box);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created, { transform: true, geometry: true });
    Undo.finishEdit("MCP: Add bounding boxes", { outliner: true, elements: created, selection: true });
    return {
      created: created.map((b) => ({ name: b.name, uuid: b.uuid, from: b.from.slice(), to: b.to.slice(), function: b.function?.slice() })),
      note: "Bounding boxes are wireframe helpers (collision/hitbox) \u2014 they are hidden in screenshots and exported only by formats that support them."
    };
  });

  // plugin/src/handlers/outline.ts
  register("list_outline", (params) => {
    requireProject();
    const includeElements = params?.include_elements !== false;
    const maxDepth = params?.max_depth ?? 32;
    const walk = (nodes, depth) => {
      const out = [];
      for (const node of nodes) {
        if (node instanceof Group || includeElements && Array.isArray(node.children) && node.children.length) {
          const entry = describeNode(node);
          entry.children = depth < maxDepth ? walk(node.children, depth + 1) : `[${node.children.length} children]`;
          out.push(entry);
        } else if (includeElements) {
          out.push(describeNode(node));
        }
      }
      return out;
    };
    return {
      format: Format.id,
      texture_size: [Project.texture_width, Project.texture_height],
      root: walk(Outliner.root, 1)
    };
  });
  register("get_element", (params) => {
    requireProject();
    return describeNode(resolveNode(params.id), true);
  });
  register("update_elements", (params) => {
    requireProject();
    if (!Array.isArray(params.elements) || !params.elements.length) fail('Pass an "elements" array of {id, ...changes}.');
    const nodes = params.elements.map((def) => resolveNode(def.id));
    const elements = nodes.filter((n) => n instanceof OutlinerElement);
    const groups = nodes.filter((n) => n instanceof Group);
    Undo.initEdit({ elements, groups, outliner: true, selection: true });
    const updated = [];
    try {
      params.elements.forEach((def, i) => {
        const node = nodes[i];
        const data = {};
        for (const key of ["name", "origin", "rotation", "from", "to", "inflate", "visibility", "autouv", "shade", "mirror_uv", "uv_offset", "color", "box_uv", "rescale", "bedrock_binding"]) {
          if (def[key] !== void 0) data[key] = def[key];
        }
        if (def.shade_direction_override !== void 0) {
          if (!(node instanceof Cube)) fail(`shade_direction_override applies to cubes; "${node.name}" is a ${node.type}.`);
          data.shade_direction_override = checkShadeOverride(def.shade_direction_override ?? "");
        }
        if (def.function !== void 0) {
          if (typeof BoundingBox === "undefined" || !(node instanceof BoundingBox)) fail(`"function" applies to bounding boxes; "${node.name}" is a ${node.type}.`);
          data.function = def.function.slice();
        }
        if (Object.keys(data).length) node.extend(data);
        if (def.position !== void 0 && node.position) node.position.replace(def.position);
        if (["ik_target", "ik_source", "ik_pole", "lock_ik_target_rotation"].some((k) => def[k] !== void 0)) {
          if (node.type !== "null_object") fail(`IK settings (ik_target/ik_source/ik_pole/lock_ik_target_rotation) belong to null objects; "${node.name}" is a ${node.type}. Create one with add_ik_controllers.`);
          applyIkFields(node, def);
        }
        if (def.faces && node instanceof Cube) applyFaceData(node, def.faces);
        if (def.vertices && node instanceof Mesh) {
          for (const vkey in def.vertices) {
            if (def.vertices[vkey] === null) delete node.vertices[vkey];
            else node.vertices[vkey] = vec3(def.vertices[vkey]);
          }
        }
        if (def.parent !== void 0) {
          const parent = resolveParent(def.parent);
          node.addTo(parent === "root" ? "root" : parent, def.parent_index ?? -1);
        }
        if (def.name !== void 0 && node.getTypeBehavior?.("unique_name")) node.createUniqueName();
        updated.push(node.uuid);
      });
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    refreshElements(nodes);
    Canvas.updateAllUVs();
    Undo.finishEdit("MCP: Update elements", { elements, groups, outliner: true, selection: true });
    return { updated };
  });
  register("delete_elements", (params) => {
    requireProject();
    if (!Array.isArray(params.ids) || !params.ids.length) fail('Pass an "ids" array of uuids or names to delete.');
    const nodes = params.ids.map((id) => resolveNode(id));
    const elements = [];
    const groups = [];
    for (const node of nodes) {
      if (node instanceof Group) {
        groups.push(node);
        node.forEachChild((child) => {
          (child.type === "group" ? groups : elements).push(child);
        });
      } else {
        elements.push(node);
      }
    }
    const animations = Animation.all.filter((a) => groups.some((g) => a.animators?.[g.uuid]));
    Undo.initEdit({ elements, groups, outliner: true, selection: true, animations });
    for (const node of nodes) {
      if (OutlinerNode.uuids[node.uuid]) node.remove(false);
    }
    updateSelection();
    Undo.finishEdit("MCP: Delete elements", { elements: [], groups: [], outliner: true, selection: true, animations });
    return { deleted: nodes.map((n) => n.name) };
  });
  register("duplicate_elements", (params) => {
    requireProject();
    if (!Array.isArray(params.ids) || !params.ids.length) fail('Pass an "ids" array of uuids or names to duplicate.');
    const offset = params.offset ? vec3(params.offset) : null;
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    const clones = [];
    try {
      for (const id of params.ids) {
        const node = resolveNode(id);
        const clone = node.duplicate();
        if (params.name && params.ids.length === 1) {
          clone.name = params.name;
          clone.createUniqueName?.();
        }
        if (offset) {
          const moveNode = (n) => {
            if (n instanceof Cube) {
              n.from.forEach((_, i) => {
                n.from[i] += offset[i];
                n.to[i] += offset[i];
                n.origin[i] += offset[i];
              });
            } else if (n.origin) {
              n.origin.forEach((_, i) => {
                n.origin[i] += offset[i];
              });
            } else if (n.position) {
              n.position.forEach((_, i) => {
                n.position[i] += offset[i];
              });
            }
            if (n.children) n.children.forEach(moveNode);
          };
          moveNode(clone);
        }
        clones.push(clone);
      }
    } catch (err2) {
      cancelCreate(clones);
      throw err2;
    }
    const flat = [];
    const collect = (n) => {
      flat.push(n);
      n.children?.forEach(collect);
    };
    clones.forEach(collect);
    refreshElements(flat);
    Undo.finishEdit("MCP: Duplicate elements", { outliner: true, elements: flat.filter((n) => n instanceof OutlinerElement), selection: true });
    return { created: clones.map((c) => ({ name: c.name, uuid: c.uuid })) };
  });
  register("select_elements", (params) => {
    requireProject();
    if (params.mode === "none") {
      unselectAllElements();
      updateSelection();
      return { selected: 0 };
    }
    if (params.mode === "all") {
      unselectAllElements();
      Project.elements.forEach((el) => el.markAsSelected());
      updateSelection();
      return { selected: Project.elements.length };
    }
    if (!Array.isArray(params.ids) || !params.ids.length) fail('Pass "ids" array, or mode: "all" | "none".');
    unselectAllElements();
    let count = 0;
    for (const id of params.ids) {
      const node = resolveNode(id);
      if (node instanceof Group) {
        node.multiSelect();
        count++;
      } else {
        node.markAsSelected();
        count++;
      }
    }
    updateSelection();
    return { selected: count };
  });

  // plugin/src/handlers/geometry.ts
  function getScene() {
    return Canvas.scene || window.scene;
  }
  function boneOf(el) {
    let p = el.parent;
    while (p && p !== "root") {
      if (p instanceof Group) return p;
      p = p.parent;
    }
    return null;
  }
  function worldCorners(el) {
    const mesh = el.mesh;
    if (!mesh || !mesh.geometry) return null;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bb = mesh.geometry.boundingBox;
    if (!bb || !isFinite(bb.min.x) || !isFinite(bb.max.x)) return null;
    const corners = [];
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          corners.push(new THREE.Vector3(x, y, z).applyMatrix4(mesh.matrixWorld));
        }
      }
    }
    return corners;
  }
  function worldAxes(el) {
    const m = el.mesh.matrixWorld;
    const raw = [0, 1, 2].map((i) => new THREE.Vector3().setFromMatrixColumn(m, i));
    const fallback = (i) => new THREE.Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
    const edges = raw.map((v, i) => v.lengthSq() > 1e-10 ? v.clone().normalize() : fallback(i));
    const normals = raw.map((_, i) => {
      const n = new THREE.Vector3().crossVectors(raw[(i + 1) % 3], raw[(i + 2) % 3]);
      return n.lengthSq() > 1e-10 ? n.normalize() : edges[i];
    });
    return { edges, normals };
  }
  function projectOnAxis(corners, axis) {
    let min = Infinity, max = -Infinity;
    for (const c of corners) {
      const d = c.dot(axis);
      if (d < min) min = d;
      if (d > max) max = d;
    }
    return [min, max];
  }
  function satPenetration(cornersA, axesA, cornersB, axesB) {
    const axes = [...axesA.normals, ...axesB.normals];
    for (const a of axesA.edges) {
      for (const b of axesB.edges) {
        const cross2 = new THREE.Vector3().crossVectors(a, b);
        if (cross2.lengthSq() > 1e-8) axes.push(cross2.normalize());
      }
    }
    let minOverlap = Infinity;
    for (const axis of axes) {
      const [a0, a1] = projectOnAxis(cornersA, axis);
      const [b0, b1] = projectOnAxis(cornersB, axis);
      const overlap = Math.min(a1, b1) - Math.max(a0, b0);
      if (overlap <= 0) return null;
      if (overlap < minOverlap) minOverlap = overlap;
    }
    return minOverlap;
  }
  function samplePoses(spec, sample) {
    requireProject();
    const prevMode = Mode.selected?.id;
    const prevAnim = Animation.selected;
    const prevTime = Timeline.time;
    const restore = () => {
      try {
        if (prevMode === "animate") {
          try {
            Modes.options.animate.select();
          } catch {
          }
          if (prevAnim) {
            try {
              prevAnim.select();
            } catch {
            }
            Timeline.setTime(prevTime);
            Animator.preview();
          }
        } else if (prevMode && Mode.selected?.id !== prevMode) {
          try {
            Modes.options[prevMode]?.select();
          } catch {
          }
        }
        getScene().updateMatrixWorld(true);
      } catch {
      }
    };
    if (!spec.animation) {
      const wasAnimate = prevMode === "animate";
      if (wasAnimate) {
        try {
          Modes.options.edit.select();
        } catch {
        }
      }
      getScene().updateMatrixWorld(true);
      try {
        return [sample(null)];
      } finally {
        if (wasAnimate) restore();
      }
    }
    if (!Format.animation_mode) fail(`Format "${Format.id}" does not support animations \u2014 omit "animation" to inspect the rest pose.`);
    const anim = resolveAnimation(spec.animation);
    try {
      Modes.options.animate.select();
    } catch {
    }
    anim.select();
    let times;
    if (Array.isArray(spec.times) && spec.times.length) {
      times = spec.times.slice(0, 32);
    } else if (typeof spec.time === "number") {
      times = [spec.time];
    } else {
      const len = anim.length || anim.getMaxLength() || 1;
      times = Array.from({ length: 8 }, (_, i) => Math.round(i / 7 * len * 1e3) / 1e3);
    }
    const results = [];
    try {
      for (const t of times) {
        Timeline.setTime(Math.max(0, t));
        Animator.preview();
        getScene().updateMatrixWorld(true);
        results.push(sample(t));
      }
    } finally {
      restore();
    }
    return results;
  }
  function round3(n) {
    return Math.round(n * 1e3) / 1e3;
  }
  function vec3Round(v) {
    return [round3(v.x), round3(v.y), round3(v.z)];
  }
  register("query_geometry", (params) => {
    requireProject();
    const filter = Array.isArray(params.elements) && params.elements.length ? params.elements.map((id) => resolveNode(id)) : null;
    const targets = (filter ? filter.flatMap((n) => {
      if (n instanceof Group) {
        const els = [];
        n.forEachChild((c) => {
          if (c.faces) els.push(c);
        });
        return els;
      }
      return [n];
    }) : Project.elements).filter((el) => (el instanceof Cube || el instanceof Mesh) && el.visibility !== false && el.mesh);
    if (!targets.length) fail('No visible cubes or meshes found to measure. Check "elements" ids with list_outline.');
    const sweepCount = Array.isArray(params.times) && params.times.length ? Math.min(params.times.length, 32) : typeof params.time === "number" || !params.animation ? 1 : 8;
    const multiTime = sweepCount > 1;
    const includeElements = params.include_elements ?? (!multiTime && targets.length <= 150);
    const includeBones = params.include_bones ?? !multiTime;
    const samples = samplePoses(params, (time) => {
      const modelBox = new THREE.Box3();
      let lowest = null;
      let highest = null;
      const elements = [];
      for (const el of targets) {
        const corners = worldCorners(el);
        if (!corners) continue;
        const box = new THREE.Box3().setFromPoints(corners);
        modelBox.union(box);
        for (const c of corners) {
          if (!lowest || c.y < lowest.y) lowest = { y: round3(c.y), at: vec3Round(c), element: el.name };
          if (!highest || c.y > highest.y) highest = { y: round3(c.y), element: el.name };
        }
        if (includeElements) {
          elements.push({
            name: el.name,
            type: el.type,
            bone: boneOf(el)?.name,
            min: vec3Round(box.min),
            max: vec3Round(box.max),
            center: vec3Round(box.getCenter(new THREE.Vector3()))
          });
        }
      }
      const out = {
        time: time ?? void 0,
        model_aabb: {
          min: vec3Round(modelBox.min),
          max: vec3Round(modelBox.max),
          size: vec3Round(modelBox.getSize(new THREE.Vector3())),
          center: vec3Round(modelBox.getCenter(new THREE.Vector3()))
        },
        lowest_point: lowest,
        highest_y: highest?.y,
        ground_clearance: lowest ? lowest.y : void 0
      };
      if (includeElements) out.elements = elements;
      if (includeBones) {
        out.bones = getAllGroups().filter((g) => g.mesh).map((g) => ({
          name: g.name,
          world_pivot: vec3Round(g.mesh.getWorldPosition(new THREE.Vector3()))
        }));
      }
      return out;
    });
    const result = params.animation ? { animation: params.animation, samples, units: "1 unit = 1/16 block; y=0 is the floor" } : { ...samples[0], units: "1 unit = 1/16 block; y=0 is the floor" };
    return result;
  });
  function collectIntersections(tolerance, includeSameBone, maxPairs) {
    const solids = Project.elements.filter((el) => (el instanceof Cube || el instanceof Mesh) && el.visibility !== false && el.mesh);
    const data = solids.map((el) => ({
      el,
      corners: worldCorners(el),
      axes: null,
      bone: boneOf(el)
    })).filter((d) => d.corners);
    const hits = [];
    for (let i = 0; i < data.length; i++) {
      for (let j = i + 1; j < data.length; j++) {
        const A = data[i], B = data[j];
        if (!includeSameBone && A.bone && A.bone === B.bone) continue;
        if (!A.axes) A.axes = worldAxes(A.el);
        if (!B.axes) B.axes = worldAxes(B.el);
        const pen = satPenetration(A.corners, A.axes, B.corners, B.axes);
        if (pen != null && pen > tolerance) {
          hits.push({
            a: A.el.name,
            b: B.el.name,
            bone_a: A.bone?.name ?? "root",
            bone_b: B.bone?.name ?? "root",
            penetration: round3(pen),
            approx: A.el instanceof Mesh || B.el instanceof Mesh ? "mesh uses bounding-box approximation" : void 0
          });
        }
      }
    }
    hits.sort((a, b) => b.penetration - a.penetration);
    if (hits.length > maxPairs) {
      const truncated = hits.length;
      hits.length = maxPairs;
      hits.push({ note: `...${truncated - maxPairs} more pairs truncated (raise max_pairs to see all)` });
    }
    return hits;
  }
  function aabbGap(a, b) {
    return ["x", "y", "z"].map((k) => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k]));
  }
  function solidParentBone(bone, solidBones) {
    let p = bone?.parent;
    while (p && p !== "root") {
      if (p instanceof Group && solidBones.has(p)) return p;
      p = p.parent;
    }
    return null;
  }
  function collectDetached(tolerance, maxItems) {
    const data = Project.elements.filter((el) => (el instanceof Cube || el instanceof Mesh) && el.visibility !== false && el.mesh).map((el) => {
      const corners = worldCorners(el);
      return corners && { el, bone: boneOf(el), box: new THREE.Box3().setFromPoints(corners) };
    }).filter(Boolean);
    if (data.length < 2) return [];
    const solidBones = new Set(data.map((d) => d.bone));
    const parentOf = new Map([...solidBones].map((b) => [b, solidParentBone(b, solidBones)]));
    const related = (a, b) => a === b || parentOf.get(a) === b || parentOf.get(b) === a || parentOf.get(a) === parentOf.get(b);
    const root = data.map((_, i) => i);
    const find = (i) => root[i] === i ? i : root[i] = find(root[i]);
    const pairs = [];
    for (let i = 0; i < data.length; i++) {
      for (let j = i + 1; j < data.length; j++) {
        if (!related(data[i].bone, data[j].bone)) continue;
        const gap = aabbGap(data[i].box, data[j].box);
        if (gap.every((g) => g <= tolerance)) root[find(i)] = find(j);
        else pairs.push({ i, j, gap, dist: Math.hypot(...gap) });
      }
    }
    const depth = (bone) => {
      let n = 0;
      for (let p = bone; p && p !== "root"; p = p.parent) n++;
      return n;
    };
    const clusters = /* @__PURE__ */ new Map();
    data.forEach((d, i) => {
      const c = clusters.get(find(i)) || { size: 0, depth: Infinity };
      clusters.set(find(i), { size: c.size + 1, depth: Math.min(c.depth, depth(d.bone)) });
    });
    const main = [...clusters.entries()].sort((a, b) => b[1].size - a[1].size || a[1].depth - b[1].depth)[0][0];
    const out = [];
    data.forEach((d, i) => {
      if (find(i) === main) return;
      let best = null;
      let bestInMain = false;
      for (const p of pairs) {
        if (p.i !== i && p.j !== i) continue;
        const other2 = find(p.i === i ? p.j : p.i);
        if (other2 === find(i)) continue;
        const inMain = other2 === main;
        if (!best || inMain && !bestInMain || inMain === bestInMain && p.dist < best.dist) {
          best = p;
          bestInMain = inMain;
        }
      }
      const other = best ? data[best.i === i ? best.j : best.i] : null;
      out.push({
        element: d.el.name,
        bone: d.bone?.name ?? "root",
        nearest: other?.el.name,
        nearest_bone: other ? other.bone?.name ?? "root" : void 0,
        gap: best ? best.gap.map(round3) : void 0,
        distance: best ? round3(best.dist) : void 0,
        note: other ? void 0 : "no solid in its own, parent, child or sibling bone to attach to"
      });
    });
    out.sort((a, b) => (b.distance ?? -1) - (a.distance ?? -1));
    if (out.length > maxItems) {
      const total = out.length;
      out.length = maxItems;
      out.push({ note: `...${total - maxItems} more detached elements truncated (raise max_pairs to see all)` });
    }
    return out;
  }
  function staticChecks() {
    const findings = [];
    const add3 = (level, type, message, elements) => {
      findings.push({ level, type, message, elements: elements?.slice(0, 20) });
    };
    const degenerate = Cube.all.filter((c) => {
      const dims = [0, 1, 2].map((i) => Math.abs(c.to[i] - c.from[i]) + 2 * (c.inflate || 0));
      return dims.filter((d) => d < 1e-5).length >= 2;
    });
    if (degenerate.length) add3("warning", "degenerate_cubes", `${degenerate.length} cube(s) have 2+ zero-size axes (line/point cubes render as nothing)`, degenerate.map((c) => c.name));
    if (Format.bone_rig) {
      const rootCubes = Project.elements.filter((el) => el.faces && !boneOf(el));
      if (rootCubes.length) add3("warning", "unparented_elements", `${rootCubes.length} element(s) are not inside any group (bone) \u2014 they cannot be animated`, rootCubes.map((e) => e.name));
    }
    const blankTextures = Texture.all.filter((t) => textureCoverage(t).fully_transparent);
    if (blankTextures.length) {
      add3(
        "error",
        "transparent_texture",
        `${blankTextures.length} texture(s) are fully transparent (no visible pixels) \u2014 faces using them render invisible in Blockbench, in screenshots and in game. Paint them or recreate with a fill_color.`,
        blankTextures.map((t) => t.name)
      );
    }
    if (!Texture.all.length && (Cube.all.length || Mesh.all.length)) {
      add3("info", "no_textures", "The model has no textures yet. Use generate_texture_template after modeling.");
    } else if (Texture.all.length && !Format.single_texture) {
      const untextured = [];
      for (const cube of Cube.all) {
        for (const fkey in cube.faces) {
          const face = cube.faces[fkey];
          if (face.texture === false && face.enabled !== false) {
            untextured.push(`${cube.name}.${fkey}`);
            break;
          }
        }
      }
      if (untextured.length) add3("warning", "untextured_faces", `${untextured.length} cube(s) have untextured faces`, untextured);
    }
    const uvOOB = [];
    for (const cube of Cube.all) {
      if (cube.box_uv) {
        const dims = [0, 1, 2].map((i) => Math.abs(cube.to[i] - cube.from[i]));
        const w = 2 * (dims[2] + dims[0]);
        const h = dims[2] + dims[1];
        const uvW = Project.getUVWidth ? Project.getUVWidth() : Project.texture_width;
        const uvH = Project.getUVHeight ? Project.getUVHeight() : Project.texture_height;
        if (cube.uv_offset[0] + w > uvW + 0.01 || cube.uv_offset[1] + h > uvH + 0.01 || cube.uv_offset[0] < -0.01 || cube.uv_offset[1] < -0.01) {
          uvOOB.push(`${cube.name} (box UV ${cube.uv_offset.join(",")} + ${Math.ceil(w)}x${Math.ceil(h)})`);
        }
      } else {
        for (const fkey in cube.faces) {
          const face = cube.faces[fkey];
          if (face.texture === null || face.enabled === false) continue;
          const tex = face.getTexture?.();
          const uvW = tex?.getUVWidth?.() ?? Project.texture_width;
          const uvH = tex?.getUVHeight?.() ?? Project.texture_height;
          const [u0, v0, u1, v1] = face.uv;
          if (Math.min(u0, u1) < -0.01 || Math.min(v0, v1) < -0.01 || Math.max(u0, u1) > uvW + 0.01 || Math.max(v0, v1) > uvH + 0.01) {
            uvOOB.push(`${cube.name}.${fkey}`);
          }
        }
      }
    }
    if (uvOOB.length) add3("warning", "uv_out_of_bounds", `${uvOOB.length} face UV(s) extend beyond the texture UV size`, uvOOB);
    if (Format.bone_rig) {
      const seen = /* @__PURE__ */ new Map();
      for (const g of getAllGroups()) seen.set(g.name, (seen.get(g.name) || 0) + 1);
      const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([name, n]) => `${name} \xD7${n}`);
      if (dupes.length) add3("error", "duplicate_bone_names", "Duplicate bone (group) names break bedrock export and name-based tools", dupes);
    }
    if (Format.rotation_limit) {
      const allowed = [-45, -22.5, 0, 22.5, 45];
      const bad = Cube.all.filter((c) => {
        const nonZero = c.rotation.filter((r) => Math.abs(r) > 1e-5);
        if (!nonZero.length) return false;
        return nonZero.length > 1 || !allowed.includes(nonZero[0]);
      });
      if (bad.length) add3("error", "rotation_limit", `${bad.length} cube(s) violate the format rotation limit (one axis, steps of 22.5\xB0)`, bad.map((c) => c.name));
    }
    for (const tex of Texture.all) {
      const rx = tex.width / (tex.getUVWidth() || 1);
      const ry = tex.height / (tex.getUVHeight() || 1);
      if (Math.abs(rx - Math.round(rx)) > 1e-6 || Math.abs(ry - Math.round(ry)) > 1e-6 || Math.round(rx) !== Math.round(ry)) {
        add3("info", "texture_density", `Texture "${tex.name}" (${tex.width}x${tex.height}) is not an integer multiple of its UV size (${tex.getUVWidth()}x${tex.getUVHeight()}) \u2014 pixels may sample unevenly`);
      }
    }
    let faceCount = 0;
    for (const cube of Cube.all) {
      for (const fkey in cube.faces) {
        const f = cube.faces[fkey];
        if (f.texture !== null && f.enabled !== false) faceCount++;
      }
    }
    for (const mesh of Mesh.all) faceCount += Object.keys(mesh.faces).length;
    let maxDepth = 0;
    const depthWalk = (nodes, d) => {
      for (const n of nodes) {
        if (n instanceof Group) {
          maxDepth = Math.max(maxDepth, d);
          depthWalk(n.children, d + 1);
        }
      }
    };
    depthWalk(Outliner.root, 1);
    const stats = {
      cubes: Cube.all.length,
      meshes: Mesh.all.length,
      faces: faceCount,
      bones: getAllGroups().length,
      max_bone_depth: maxDepth,
      locators: Project.elements.filter((e) => e.type === "locator").length,
      textures: Texture.all.map((t) => `${t.name} ${t.width}x${t.height}`),
      animations: Animation.all.length,
      keyframes: Animation.all.reduce((n, a) => {
        let c = 0;
        for (const k in a.animators) c += a.animators[k].keyframes.length;
        return n + c;
      }, 0)
    };
    return { findings, stats };
  }
  register("validate_model", (params) => {
    requireProject();
    const tolerance = params.tolerance ?? 0.01;
    const includeSameBone = params.include_same_bone === true;
    const maxPairs = clampInt(params.max_pairs ?? 40, 1, 500);
    const runChecks = params.checks !== false;
    const runIntersections = params.intersections !== false;
    const out = {};
    if (runChecks) {
      const { findings, stats } = staticChecks();
      out.findings = findings;
      out.stats = stats;
      out.ok = !findings.some((f) => f.level === "error");
    }
    const runDetached = params.detached !== false;
    if (runIntersections || runDetached) {
      const count = (list) => list.filter((h) => !h.note || h.element).length;
      const samples = samplePoses(params.animation ? params : {}, (time) => ({
        time,
        intersections: runIntersections ? collectIntersections(tolerance, includeSameBone, maxPairs) : void 0,
        detached: runDetached ? collectDetached(tolerance, maxPairs) : void 0
      }));
      if (params.animation) {
        out.animation = params.animation;
        out.by_time = samples.map((s) => ({
          time: s.time,
          count: s.intersections ? count(s.intersections) : void 0,
          intersections: s.intersections,
          detached_count: s.detached ? count(s.detached) : void 0,
          detached: s.detached
        }));
      } else {
        const s = samples[0];
        if (s.intersections) {
          out.intersections = s.intersections;
          out.intersection_count = count(s.intersections);
        }
        if (s.detached) {
          out.detached = s.detached;
          out.detached_count = count(s.detached);
        }
      }
      if (runIntersections) out.intersection_note = "Overlaps within the same bone are skipped by default (intentional in blocky modeling). penetration is in model units (1/16 block).";
      if (runDetached) out.detached_note = "detached = cube/mesh not touching the main body through its own, parent, child or sibling bones; gap is the world-space [x,y,z] distance in units to the nearest such neighbour.";
    }
    return out;
  });

  // plugin/src/handlers/layers.ts
  var BLEND_MODES = ["default", "set_opacity", "color", "multiply", "add", "darken", "lighten", "screen", "overlay", "difference", "alpha_mask"];
  var hasLayerGroups = () => typeof TextureLayerGroup !== "undefined";
  var isGroup = (item) => item?.type === "layer_group";
  function solveOrder(tex) {
    if (typeof TextureLayerItem !== "undefined" && TextureLayerItem.solveLayerOrder) {
      tex.layers.replace(TextureLayerItem.solveLayerOrder(tex.layers));
    }
  }
  function findLayer(tex, id) {
    if (!tex.layers_enabled) return null;
    const lower = String(id).toLowerCase();
    return tex.layers.find((l) => l.uuid === id) || tex.layers.find((l) => String(l.name).toLowerCase() === lower) || null;
  }
  function requireLayer(tex, id, label) {
    if (!id) fail(`${label}: pass the layer name or uuid.`);
    const layer = findLayer(tex, id);
    if (!layer) {
      fail(`${label}: texture "${tex.name}" has no layer "${id}". Layers: ${tex.layers_enabled ? tex.layers.map((l) => l.name).join(", ") || "none" : "layers are not enabled on this texture"}.`);
    }
    return layer;
  }
  function requireGroup(tex, id, label) {
    const group = requireLayer(tex, id, label);
    if (!isGroup(group)) fail(`${label}: "${group.name}" is a pixel layer, not a layer group.`);
    return group;
  }
  function enableLayers(tex) {
    if (tex.layers_enabled) return false;
    if (!tex.internal) tex.convertToInternal();
    tex.activateLayers(false);
    return true;
  }
  function toLayerOpacity(value) {
    const pct = value <= 1 ? value * 100 : value;
    return Math.max(0, Math.min(100, pct));
  }
  function describeLayer(tex, layer) {
    const out = {
      uuid: layer.uuid,
      name: layer.name,
      type: isGroup(layer) ? "group" : "layer",
      parent: layer.parent_uuid ? tex.layers.find((l) => l.uuid === layer.parent_uuid)?.name ?? null : null,
      visible: layer.visible !== false
    };
    if (!isGroup(layer)) {
      out.opacity = Math.round(layer.opacity) / 100;
      out.blend_mode = layer.blend_mode;
      out.offset = layer.offset?.slice();
      out.size = [layer.width, layer.height];
    }
    if (tex.selected_layer === layer) out.active = true;
    return out;
  }
  function layerTree(tex) {
    return {
      texture: tex.name,
      layers_enabled: !!tex.layers_enabled,
      order: "bottom \u2192 top (later layers draw over earlier ones)",
      layers: tex.layers_enabled ? tex.layers.map((l) => describeLayer(tex, l)) : []
    };
  }
  function createPixelLayer(tex, def) {
    const layer = new TextureLayer({
      name: def.name || `layer #${tex.layers.length + 1}`,
      offset: [0, 0]
    }, tex);
    layer.setSize(tex.width, tex.height);
    if (def.opacity != null) layer.opacity = toLayerOpacity(def.opacity);
    if (def.blend_mode != null) layer.blend_mode = def.blend_mode;
    if (def.visible === false) layer.visible = false;
    if (def.fill_color) {
      layer.ctx.fillStyle = def.fill_color;
      layer.ctx.fillRect(0, 0, layer.width, layer.height);
    }
    if (def.parent && def.parent !== "root") layer.parent_uuid = requireGroup(tex, def.parent, "add_layer").uuid;
    insertLayer(tex, layer, def);
    return layer;
  }
  function insertLayer(tex, item, def) {
    const list = tex.layers;
    if (list.includes(item)) list.remove(item);
    const anchorId = def.above ?? def.below;
    if (anchorId) {
      const anchor = requireLayer(tex, anchorId, "layer position");
      if (anchor === item) fail(`A layer cannot be placed relative to itself ("${item.name}").`);
      const idx = list.indexOf(anchor);
      list.splice(def.above ? idx + 1 : idx, 0, item);
      if (def.parent === void 0) item.parent_uuid = anchor.parent_uuid || "";
    } else if (def.index != null) {
      list.splice(Math.max(0, Math.min(list.length, Math.round(def.index))), 0, item);
    } else {
      list.push(item);
    }
    solveOrder(tex);
  }
  function paintTarget(tex, layerName) {
    if (!layerName) {
      const target = tex.getActiveCanvas ? tex.getActiveCanvas() : tex;
      const layer2 = target !== tex ? target : null;
      return { canvas: target.canvas, ctx: target.ctx, offset: layer2?.offset?.slice() || [0, 0], layer: layer2, created: false };
    }
    enableLayers(tex);
    let layer = findLayer(tex, layerName);
    let created = false;
    if (layer && isGroup(layer)) fail(`"${layer.name}" is a layer GROUP \u2014 paint into one of its layers, or pass a new layer name to create one.`);
    if (!layer) {
      layer = createPixelLayer(tex, { name: layerName });
      created = true;
    }
    return { canvas: layer.canvas, ctx: layer.ctx, offset: layer.offset.slice(), layer, created };
  }
  function commitBitmap(tex) {
    if (!tex.internal) tex.convertToInternal();
    tex.updateChangesAfterEdit();
  }
  function refreshUi() {
    try {
      updateInterfacePanels();
    } catch {
    }
    try {
      BARS.updateConditions();
    } catch {
    }
    try {
      UVEditor.vue?.$forceUpdate?.();
    } catch {
    }
  }
  register("texture_layers", (params) => {
    requireProject();
    const tex = resolveTexture(params.texture);
    const ops = Array.isArray(params.ops) ? params.ops : [];
    if (!ops.length) return layerTree(tex);
    const OPS = ["enable", "disable", "add_layer", "add_group", "update", "delete", "merge_down", "ungroup", "select"];
    ops.forEach((op, i) => {
      if (!OPS.includes(op?.op)) fail(`ops[${i}]: unknown op "${op?.op}". Valid: ${OPS.join(", ")}.`);
      if (op.blend_mode != null && !BLEND_MODES.includes(op.blend_mode)) fail(`ops[${i}]: blend_mode must be one of ${BLEND_MODES.join(", ")}.`);
      if ((op.op === "add_group" || op.op === "ungroup") && !hasLayerGroups()) {
        fail(`ops[${i}]: layer groups need Blockbench 5.2 or newer (this is ${Blockbench.version}).`);
      }
    });
    Undo.initEdit({ textures: [tex], bitmap: true });
    const log = [];
    try {
      for (const op of ops) {
        switch (op.op) {
          case "enable":
            log.push(enableLayers(tex) ? "enabled layers (current image became the base layer)" : "layers were already enabled");
            break;
          case "disable": {
            if (!tex.layers_enabled) {
              log.push("layers were already disabled");
              break;
            }
            tex.updateLayerChanges(true);
            tex.layers_enabled = false;
            tex.selected_layer = null;
            tex.layers.empty();
            try {
              if (UVEditor.vue) UVEditor.vue.layer = null;
            } catch {
            }
            log.push("flattened all layers into the texture and disabled layers");
            break;
          }
          case "add_layer": {
            enableLayers(tex);
            const layer = createPixelLayer(tex, op);
            log.push(`added layer "${layer.name}"`);
            break;
          }
          case "add_group": {
            enableLayers(tex);
            const group = new TextureLayerGroup({ name: op.name || "Layer Group" }, tex);
            if (op.parent && op.parent !== "root") group.parent_uuid = requireGroup(tex, op.parent, "add_group").uuid;
            else group.parent_uuid = "";
            insertLayer(tex, group, op);
            for (const id of op.layers || []) {
              const child = requireLayer(tex, id, "add_group.layers");
              if (child === group) continue;
              child.parent_uuid = group.uuid;
            }
            solveOrder(tex);
            log.push(`added group "${group.name}"${op.layers?.length ? ` holding ${op.layers.length} layer(s)` : ""}`);
            break;
          }
          case "update": {
            const layer = requireLayer(tex, op.layer, "update");
            if (op.name != null) layer.name = op.name;
            if (op.visible != null) {
              layer.visible = op.visible;
              if (isGroup(layer)) layer.getAllChildren().forEach((c) => {
                if ("visible" in c) c.visible = op.visible;
              });
            }
            if (!isGroup(layer)) {
              if (op.opacity != null) layer.opacity = toLayerOpacity(op.opacity);
              if (op.blend_mode != null) layer.blend_mode = op.blend_mode;
              if (op.offset) layer.offset.replace([Math.round(op.offset[0]), Math.round(op.offset[1])]);
            } else if (op.opacity != null || op.blend_mode != null || op.offset) {
              fail(`update: "${layer.name}" is a group \u2014 opacity, blend_mode and offset belong to its pixel layers.`);
            }
            if (op.parent !== void 0) {
              if (op.parent === null || op.parent === "root") layer.parent_uuid = "";
              else {
                const parent = requireGroup(tex, op.parent, "update.parent");
                if (parent === layer || isGroup(layer) && layer.getAllChildren().includes(parent)) fail(`update: "${layer.name}" cannot be moved into itself.`);
                layer.parent_uuid = parent.uuid;
              }
            }
            if (op.above || op.below || op.index != null) insertLayer(tex, layer, { ...op, parent: op.parent });
            else solveOrder(tex);
            log.push(`updated "${layer.name}"`);
            break;
          }
          case "delete": {
            const layer = requireLayer(tex, op.layer, "delete");
            const doomed = isGroup(layer) ? [layer, ...layer.getAllChildren()] : [layer];
            if (tex.layers.filter((l) => !doomed.includes(l) && !isGroup(l)).length === 0) {
              fail(`delete: "${layer.name}" holds the last pixel layer of "${tex.name}". Use op "disable" to flatten instead.`);
            }
            doomed.forEach((l) => tex.layers.remove(l));
            if (doomed.includes(tex.selected_layer)) tex.selected_layer = tex.layers.find((l) => !isGroup(l)) || null;
            log.push(`deleted "${layer.name}"${doomed.length > 1 ? ` and ${doomed.length - 1} nested item(s)` : ""}`);
            break;
          }
          case "merge_down": {
            const layer = requireLayer(tex, op.layer, "merge_down");
            if (isGroup(layer)) fail("merge_down: pick a pixel layer, not a group.");
            const below = tex.layers[tex.layers.indexOf(layer) - 1];
            if (!below || isGroup(below)) fail(`merge_down: there is no pixel layer directly below "${layer.name}".`);
            layer.mergeDown(false);
            log.push(`merged "${layer.name}" into "${below.name}"`);
            break;
          }
          case "ungroup": {
            const group = requireGroup(tex, op.layer, "ungroup");
            for (const l of tex.layers) if (l.parent_uuid === group.uuid) l.parent_uuid = group.parent_uuid || "";
            tex.layers.remove(group);
            solveOrder(tex);
            log.push(`dissolved group "${group.name}" (its layers moved up one level)`);
            break;
          }
          case "select": {
            const layer = requireLayer(tex, op.layer, "select");
            tex.selected_layer = layer;
            tex.layers.forEach((l) => {
              l.multi_selected = l === layer;
            });
            log.push(`"${layer.name}" is now the active layer (Blockbench's brush and untargeted paint ops draw on it)`);
            break;
          }
        }
      }
      if (tex.layers_enabled) tex.updateLayerChanges(true);
      else tex.updateChangesAfterEdit();
      tex.saved = false;
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Texture layers", { textures: [tex], bitmap: true });
    refreshUi();
    return { ...layerTree(tex), applied: log };
  });

  // plugin/src/surface.ts
  var sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  var dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  var cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  var norm3 = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  function polygonNormal(pts) {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      x += (a[1] - b[1]) * (a[2] + b[2]);
      y += (a[2] - b[2]) * (a[0] + b[0]);
      z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return norm3([x, y, z]);
  }
  function isSurfaceElement(el) {
    return el instanceof Cube || el instanceof Mesh;
  }
  function collectSurfaceElements(id, context) {
    if (id === "*" || id === "**" || id == null) {
      const all = Project.elements.filter(isSurfaceElement);
      if (!all.length) fail(`${context}: this model has no cubes or meshes.`);
      return all;
    }
    const node = resolveNode(id);
    const out = [];
    const walk = (n) => {
      if (isSurfaceElement(n)) out.push(n);
      n.children?.forEach(walk);
    };
    walk(node);
    if (out.length) return out;
    if (node instanceof Group) {
      let descendants = 0;
      const count = (g) => g.children?.forEach((c) => {
        descendants++;
        count(c);
      });
      count(node);
      const withSurfaces = Project.groups.filter((g) => g !== node && g.children?.some(isSurfaceElement)).map((g) => g.name);
      fail(
        `${context}: group "${node.name}" holds no cubes or meshes (${node.children?.length ?? 0} direct children, ${descendants} descendants \u2014 an empty rig bone). Pass "*" for every cube and mesh in the model (${Project.elements.filter(isSurfaceElement).length} total)` + (withSurfaces.length ? `, or one of the groups that do hold them: ${withSurfaces.slice(0, 12).join(", ")}${withSurfaces.length > 12 ? ", \u2026" : ""}.` : ".")
      );
    }
    fail(`${context}: "${node.name}" is a ${node.type} and contains no cubes or meshes. Pass "*" for the whole model.`);
  }
  function worldOf(el, local, v) {
    v.set(local[0], local[1], local[2]);
    el.mesh.localToWorld(v);
    return [v.x, v.y, v.z];
  }
  function texScale(tex) {
    return [tex.width / tex.getUVWidth(), tex.height / tex.getUVHeight()];
  }
  function cubeFaces(cube, fallbackTex, keys) {
    const inf = cube.inflate || 0;
    const f = cube.from.map((c, i) => c - inf - cube.origin[i]);
    const t = cube.to.map((c, i) => c + inf - cube.origin[i]);
    const corners = [
      [t[0], t[1], t[2]],
      [t[0], t[1], f[2]],
      [t[0], f[1], t[2]],
      [t[0], f[1], f[2]],
      [f[0], t[1], t[2]],
      [f[0], t[1], f[2]],
      [f[0], f[1], t[2]],
      [f[0], f[1], f[2]]
    ];
    const ORDER = {
      east: [1, 0, 3, 2],
      west: [4, 5, 6, 7],
      up: [1, 5, 0, 4],
      down: [2, 6, 3, 7],
      south: [0, 4, 2, 6],
      north: [5, 1, 7, 3]
    };
    const v = new THREE.Vector3();
    const out = [];
    for (const key of keys || FACE_KEYS) {
      const face = cube.faces[key];
      if (!face || face.texture === null || face.enabled === false) continue;
      const tex = face.getTexture?.() || fallbackTex;
      if (!tex) continue;
      const [sx, sy] = texScale(tex);
      const pts = [[face.uv[0], face.uv[1]], [face.uv[2], face.uv[1]], [face.uv[2], face.uv[3]], [face.uv[0], face.uv[3]]];
      let rot = face.rotation || 0;
      while (rot > 0) {
        rot -= 90;
        pts.splice(0, 0, pts.pop());
      }
      const idx = ORDER[key];
      const perim = [0, 1, 3, 2];
      const uvOf = [1, 0, 3, 2];
      const world = perim.map((i) => worldOf(cube, corners[idx[i]], v));
      out.push({
        el: cube,
        key,
        tex,
        isMesh: false,
        px: uvOf.map((i) => [pts[i][0] * sx, pts[i][1] * sy]),
        world,
        normal: polygonNormal(world)
      });
    }
    return out;
  }
  function meshFaces(mesh, fallbackTex, keys) {
    const v = new THREE.Vector3();
    const out = [];
    for (const key of keys || Object.keys(mesh.faces)) {
      const face = mesh.faces[key];
      if (!face || face.vertices.length < 3) continue;
      if (face.texture === null) continue;
      const tex = face.getTexture?.() || fallbackTex;
      if (!tex) continue;
      const [sx, sy] = texScale(tex);
      const vkeys = face.getSortedVertices();
      const world = vkeys.map((k) => worldOf(mesh, mesh.vertices[k], v));
      out.push({
        el: mesh,
        key,
        tex,
        isMesh: true,
        vkeys,
        px: vkeys.map((k) => [(face.uv[k]?.[0] ?? 0) * sx, (face.uv[k]?.[1] ?? 0) * sy]),
        world,
        normal: polygonNormal(world)
      });
    }
    return out;
  }
  function surfaceFaces(elements, opts = {}) {
    (Canvas.scene || window.scene)?.updateMatrixWorld(true);
    const filter = !opts.faces || opts.faces === "all" ? null : opts.faces;
    const out = [];
    for (const el of elements) {
      if (!el.mesh) continue;
      if (el instanceof Cube) {
        const keys = filter ? filter.filter((k) => FACE_KEYS.includes(k)) : null;
        if (filter && !keys.length) continue;
        out.push(...cubeFaces(el, opts.texture, keys));
      } else if (el instanceof Mesh) {
        const keys = filter ? filter.filter((k) => el.faces[k]) : null;
        if (filter && !keys.length) continue;
        out.push(...meshFaces(el, opts.texture, keys));
      }
    }
    return opts.texture ? out.filter((f) => f.tex === opts.texture) : out;
  }
  function forEachTexel(face, cb, mode = "center") {
    const strict = mode === "strict", conservative = mode === "conservative";
    const n = face.px.length;
    const seen = /* @__PURE__ */ new Set();
    const W = face.tex.width, H = face.tex.height;
    for (let i = 1; i + 1 < n; i++) {
      const a = face.px[0], b = face.px[i], c = face.px[i + 1];
      const wa = face.world[0], wb = face.world[i], wc = face.world[i + 1];
      const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(den) < 1e-9) continue;
      const pad = conservative ? 1 : 0;
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])) - pad);
      const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])) + pad);
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])) - pad);
      const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])) + pad);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / den;
          const l2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / den;
          const l3 = 1 - l1 - l2;
          const e = strict ? 1e-4 : -1e-6;
          if (l1 < e || l2 < e || l3 < e) {
            if (!conservative) continue;
            const pc = [px, py];
            if (Math.min(segDist(pc, a, b), segDist(pc, b, c), segDist(pc, c, a)) > 0.7072) continue;
          }
          const id = y * W + x;
          if (seen.has(id)) continue;
          seen.add(id);
          cb(x, y, [
            wa[0] * l1 + wb[0] * l2 + wc[0] * l3,
            wa[1] * l1 + wb[1] * l2 + wc[1] * l3,
            wa[2] * l1 + wb[2] * l2 + wc[2] * l3
          ], i, l1, l2, l3);
        }
      }
    }
  }
  function faceMask(face, mode = "center") {
    const xs = face.px.map((p) => p[0]), ys = face.px.map((p) => p[1]);
    const pad = mode === "conservative" ? 1 : 0;
    const x = Math.max(0, Math.floor(Math.min(...xs)) - pad);
    const y = Math.max(0, Math.floor(Math.min(...ys)) - pad);
    const w = Math.max(1, Math.min(face.tex.width, Math.ceil(Math.max(...xs)) + pad) - x);
    const h = Math.max(1, Math.min(face.tex.height, Math.ceil(Math.max(...ys)) + pad) - y);
    const bits = new Uint8Array(w * h);
    let count = 0;
    forEachTexel(face, (tx, ty) => {
      if (tx < x || ty < y || tx >= x + w || ty >= y + h) return;
      const i = (ty - y) * w + (tx - x);
      if (!bits[i]) {
        bits[i] = 1;
        count++;
      }
    }, mode);
    return { x, y, w, h, bits, count };
  }
  function worldArea(pts) {
    let acc = [0, 0, 0];
    for (let i = 1; i + 1 < pts.length; i++) {
      const c = cross3(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0]));
      acc = [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2]];
    }
    return Math.hypot(acc[0], acc[1], acc[2]) / 2;
  }
  function pixelArea(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
  }
  function modelYRange() {
    let lo = Infinity, hi = -Infinity;
    for (const f of surfaceFaces(Project.elements.filter(isSurfaceElement))) {
      for (const p of f.world) {
        lo = Math.min(lo, p[1]);
        hi = Math.max(hi, p[1]);
      }
    }
    return Number.isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
  }
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }
  function targetFaceKeys(el, faces) {
    if (el instanceof Cube) return faces === "all" ? FACE_KEYS.slice() : faces.filter((k) => FACE_KEYS.includes(k));
    const all = Object.keys(el.faces);
    if (faces === "all") return all;
    const direct = faces.filter((k) => el.faces[k]);
    const dirs = faces.filter((k) => FACE_KEYS.includes(k));
    if (!dirs.length) return direct;
    const byDir = new Set(direct);
    for (const f of surfaceFaces([el])) {
      const [x, y, z] = f.normal;
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
      const dir = ay >= ax && ay >= az ? y > 0 ? "up" : "down" : ax >= az ? x > 0 ? "east" : "west" : z > 0 ? "south" : "north";
      if (dirs.includes(dir)) byDir.add(f.key);
    }
    return [...byDir];
  }

  // plugin/src/handlers/textures.ts
  function dismissTemplateProgress() {
    const dialog = Dialog.open;
    if (!dialog || dialog.id !== "generate_template_progress") return false;
    try {
      dialog.cancel();
    } catch {
      try {
        dialog.close(1);
      } catch {
        return false;
      }
    }
    return true;
  }
  function throttlingHint() {
    if (!document.hidden || unthrottledTimersActive()) return "";
    return " The Blockbench window is hidden and the unthrottled-timer patch is not active, so Chromium is throttling Blockbench's progress loop to roughly one step per second. Bring the window to the front and retry.";
  }
  async function awaitTextureLoad(texture, timeoutMs = 3e3) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (texture.width > 0 && texture.height > 0 && texture.img?.complete !== false) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return texture.width > 0;
  }
  async function awaitTextureSettle(texture, timeoutMs = 3e3, stableMs = 400) {
    const start = Date.now();
    let lastW = texture.width, lastH = texture.height;
    let stableSince = Date.now();
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 30));
      if (texture.width !== lastW || texture.height !== lastH) {
        lastW = texture.width;
        lastH = texture.height;
        stableSince = Date.now();
        continue;
      }
      if (texture.width > 0 && texture.img?.complete !== false && Date.now() - stableSince >= stableMs) return;
    }
  }
  function requireForceTranslucent(params) {
    if (params.force_translucent && !Texture.properties.force_translucent) fail(`force_translucent needs Blockbench 5.2.2 or newer (this is ${Blockbench.version}).`);
  }
  register("create_texture", async (params) => {
    requireProject();
    requireForceTranslucent(params);
    const width = clampInt(params.width ?? Project.texture_width ?? 16, 1, 4096);
    const height = clampInt(params.height ?? Project.texture_height ?? 16, 1, 4096);
    const name = params.name || "texture";
    let dataUrl;
    if (params.data) {
      dataUrl = params.data.startsWith("data:") ? params.data : `data:image/png;base64,${params.data}`;
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx2 = canvas.getContext("2d");
      if (params.fill_color) {
        ctx2.fillStyle = params.fill_color;
        ctx2.fillRect(0, 0, width, height);
      }
      dataUrl = canvas.toDataURL("image/png");
    }
    Undo.initEdit({ textures: [], selected_texture: true });
    const texture = new Texture({
      name: /\.\w{3,4}$/.test(name) ? name : `${name}.png`,
      uv_width: width,
      uv_height: height
    }).fromDataURL(dataUrl);
    if (params.pbr_channel) texture.pbr_channel = params.pbr_channel;
    if (params.render_mode) texture.render_mode = params.render_mode;
    if (params.force_translucent) texture.force_translucent = true;
    texture.add(false);
    if (params.particle) texture.enableParticle();
    texture.select();
    Undo.finishEdit("MCP: Create texture", { textures: [texture], selected_texture: true, bitmap: true });
    const loaded = await awaitTextureLoad(texture);
    Canvas.updateAllFaces(texture);
    Canvas.updateAllUVs();
    if (params.apply_to_all) {
      unselectAllElements();
      Project.elements.forEach((el) => el.markAsSelected?.());
      updateSelection();
      texture.apply(true);
    }
    const out = describeTexture(texture);
    const cov = textureCoverage(texture);
    out.visible_pixels = cov.visible_pixels;
    if (!loaded) {
      out.note = 'Texture bitmap did not finish loading within 3s \u2014 check the "data" payload.';
    } else if (cov.fully_transparent) {
      out.warning = 'This texture is FULLY TRANSPARENT (no visible pixels). Faces using it render invisible \u2014 the model will look like it disappeared and screenshots will come back blank. Paint it (paint_faces / paint_texture) or pass "fill_color" / non-empty "data".';
    }
    return out;
  });
  function pixelDensityParam(value) {
    const d = Number(value ?? 16);
    if (!Number.isFinite(d) || d < 1 || d > 512) fail(`pixel_density must be 1-512 (16 = 1 texture px per model unit, 256 = 16 px); got ${value}.`);
    return Math.round(d);
  }
  async function runTextureTemplate(o) {
    const texture = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const dismissed = dismissTemplateProgress();
        reject(new Error(
          `Texture template generation timed out after 30s.${dismissed ? " Its progress dialog was cancelled, so Blockbench is not left blocked behind a modal." : ""} Try a lower pixel_density, or pass "elements" to template fewer elements at a time.${throttlingHint()}`
        ));
      }, 3e4);
      try {
        TextureGenerator.addBitmap({
          name: o.name,
          folder: "block",
          type: "template",
          // String on purpose: 5.1.5's addBitmap guard coerces non-array numbers
          // to [16,16], but a numeric STRING survives it and generateTemplate
          // divides it by 16 to get the pixel density multiplier.
          resolution: String(o.pixelDensity),
          rearrange_uv: o.rearrange_uv,
          color: o.color ? window.tinycolor(o.color) : void 0,
          power: o.power,
          padding: o.padding,
          particle: "auto",
          compress: false,
          double_use: false,
          combine_polys: o.combine_polys,
          max_edge_angle: o.max_edge_angle,
          max_island_angle: o.max_island_angle
        }, (tex) => {
          clearTimeout(timer);
          resolve(tex);
        });
      } catch (err2) {
        clearTimeout(timer);
        reject(err2);
      }
    });
    await awaitTextureSettle(texture);
    return texture;
  }
  register("generate_texture_template", async (params) => {
    requireProject();
    if (!Texture.all.length || params.new_texture !== false) {
      unselectAllElements();
      const targets = Array.isArray(params.elements) && params.elements.length ? params.elements.map((id) => resolveNode(id)) : Project.elements;
      targets.forEach((el) => el.markAsSelected?.());
      updateSelection();
    }
    const pixelDensity = pixelDensityParam(params.pixel_density);
    const texture = await runTextureTemplate({
      name: params.name || `${Project.name || "model"}_texture`,
      pixelDensity,
      rearrange_uv: params.rearrange_uv !== false,
      color: params.color,
      power: params.power_of_two !== false,
      padding: params.padding === true,
      combine_polys: false,
      max_edge_angle: 36,
      max_island_angle: 45
    });
    Canvas.updateAllUVs();
    Canvas.updateAllFaces();
    return { generated: true, texture: describeTexture(texture), note: "Element UVs were re-arranged onto the new template texture." };
  });
  register("list_textures", () => {
    requireProject();
    return Texture.all.map(describeTexture);
  });
  register("delete_texture", (params) => {
    requireProject();
    const texture = resolveTexture(params.id);
    const name = texture.name;
    Undo.initEdit({ textures: [texture] });
    texture.remove(true);
    Undo.finishEdit("MCP: Delete texture", { textures: [] });
    Canvas.updateAllFaces();
    return { deleted: name, remaining: Texture.all.length };
  });
  function faceCropRegion(params, explicitTexture) {
    const keys = params.face ? [params.face] : !params.faces || params.faces === "all" ? FACE_KEYS : params.faces;
    const els = collectSurfaceElements(params.element, "get_texture");
    const cubes = els.filter((e) => e instanceof Cube);
    const byTexture = /* @__PURE__ */ new Map();
    for (const mesh of els.filter((e) => e instanceof Mesh)) {
      const wanted = params.face ? [params.face] : !params.faces || params.faces === "all" ? "all" : params.faces;
      const sfs = surfaceFaces([mesh], { faces: targetFaceKeys(mesh, wanted), texture: explicitTexture || void 0 });
      for (const f of sfs) {
        const fx2 = f.tex.width / f.tex.getUVWidth(), fy2 = f.tex.height / f.tex.getUVHeight();
        const xs = f.px.map((p) => p[0] / fx2), ys = f.px.map((p) => p[1] / fy2);
        if (!byTexture.has(f.tex)) byTexture.set(f.tex, []);
        byTexture.get(f.tex).push({ label: `${mesh.name}.${f.key}`, uv: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
      }
    }
    for (const cube of cubes) {
      for (const k of keys) {
        const face = cube.faces[k];
        if (!face || face.texture === null || face.enabled === false) continue;
        const tex = face.getTexture?.() || explicitTexture;
        if (!tex) continue;
        if (!byTexture.has(tex)) byTexture.set(tex, []);
        byTexture.get(tex).push({ label: `${cube.name}.${k}`, uv: face.uv.slice() });
      }
    }
    if (!byTexture.size) {
      fail(`No textured faces matched element "${params.element}" / faces ${JSON.stringify(keys)}. Check the face keys, or assign a texture with apply_texture.`);
    }
    let texture = explicitTexture;
    if (texture && !byTexture.has(texture)) {
      fail(`None of the matched faces use texture "${texture.name}". They use: ${[...byTexture.keys()].map((t) => t.name).join(", ")}.`);
    }
    if (!texture) {
      if (byTexture.size > 1) {
        fail(`Those faces span ${byTexture.size} textures (${[...byTexture.entries()].map(([t, l]) => `${t.name}: ${l.length} faces`).join(", ")}). Pass "id" to choose one.`);
      }
      texture = [...byTexture.keys()][0];
    }
    const faces = byTexture.get(texture);
    const fx = texture.width / texture.getUVWidth();
    const fy = texture.height / texture.getUVHeight();
    const pad = params.padding ?? 0;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    const rects = faces.map((f) => {
      const rx1 = Math.min(f.uv[0], f.uv[2]) * fx, rx2 = Math.max(f.uv[0], f.uv[2]) * fx;
      const ry1 = Math.min(f.uv[1], f.uv[3]) * fy, ry2 = Math.max(f.uv[1], f.uv[3]) * fy;
      x1 = Math.min(x1, rx1);
      y1 = Math.min(y1, ry1);
      x2 = Math.max(x2, rx2);
      y2 = Math.max(y2, ry2);
      return { face: f.label, uv: f.uv, pixel_rect: [Math.floor(rx1), Math.floor(ry1), Math.ceil(rx2), Math.ceil(ry2)] };
    });
    const px = Math.max(0, Math.floor(x1 - pad * fx));
    const py = Math.max(0, Math.floor(y1 - pad * fy));
    const pw = Math.min(texture.width, Math.ceil(x2 + pad * fx)) - px;
    const ph = Math.min(texture.height, Math.ceil(y2 + pad * fy)) - py;
    if (pw < 1 || ph < 1) fail(`The matched faces have a zero-size UV rect (${pw}x${ph} px) \u2014 nothing to crop. Run generate_texture_template or uv action "inspect".`);
    return { texture, region: { x: px, y: py, width: pw, height: ph }, faces: rects };
  }
  function isolatedLayerCanvas(texture, layerId) {
    const layer = findLayer(texture, layerId);
    if (!layer) {
      fail(`Texture "${texture.name}" has no layer "${layerId}". ${texture.layers_enabled ? `Layers: ${texture.layers.map((l) => l.name).join(", ")}.` : "Layers are not enabled on it \u2014 see texture_layers."}`);
    }
    if (layer.type === "layer_group") fail(`"${layer.name}" is a layer group; pick one of its pixel layers.`);
    const canvas = document.createElement("canvas");
    canvas.width = texture.width;
    canvas.height = texture.height;
    const ctx2 = canvas.getContext("2d");
    ctx2.imageSmoothingEnabled = false;
    ctx2.drawImage(layer.canvas, layer.offset[0], layer.offset[1], layer.scaled_width ?? layer.width, layer.scaled_height ?? layer.height);
    return { canvas, layer };
  }
  register("get_texture", (params) => {
    requireProject();
    const explicit = params.id ? resolveTexture(params.id) : null;
    const crop = params.element ? faceCropRegion(params, explicit) : null;
    const texture = crop ? crop.texture : resolveTexture(params.id);
    const maxSize = clampInt(params.max_size ?? 512, 16, 2048);
    const isolated = params.layer ? isolatedLayerCanvas(texture, params.layer) : null;
    const source = isolated ? isolated.canvas : texture.canvas;
    const srcX = crop ? crop.region.x : 0;
    const srcY = crop ? crop.region.y : 0;
    const srcW = crop ? crop.region.width : texture.width;
    const srcH = crop ? crop.region.height : texture.height;
    let dataUrl;
    if (!crop && texture.width <= maxSize && texture.height <= maxSize && params.scale == null) {
      dataUrl = source.toDataURL("image/png");
    } else {
      const scale = Math.min(maxSize / srcW, maxSize / srcH, params.scale ?? Infinity);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      const ctx2 = canvas.getContext("2d");
      ctx2.imageSmoothingEnabled = scale > 1 ? false : true;
      ctx2.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, canvas.width, canvas.height);
      dataUrl = canvas.toDataURL("image/png");
    }
    const cov = textureCoverage(texture);
    return {
      ...describeTexture(texture),
      showing_layer: isolated ? isolated.layer.name : void 0,
      visible_pixels: cov.visible_pixels,
      cropped_to: crop ? { ...crop.region, faces: crop.faces, zoom: Math.round(Math.min(maxSize / srcW, maxSize / srcH) * 100) / 100 } : void 0,
      // A transparent PNG looks WHITE in most viewers — say so explicitly.
      warning: cov.fully_transparent ? "This texture is FULLY TRANSPARENT \u2014 the image below is empty (transparent PNGs display as white/blank). Every face using it renders invisible." : void 0,
      __image: dataUrl
    };
  });
  register("import_texture", async (params) => {
    requireProject();
    if (!params.path) fail('Missing absolute "path" to an image file (png/jpeg/webp/tga).');
    requireForceTranslucent(params);
    Undo.initEdit({ textures: [], selected_texture: true });
    const texture = new Texture({ name: PathModule.basename(params.path) }).fromPath(params.path);
    if (params.force_translucent) texture.force_translucent = true;
    texture.add(false, true);
    Undo.finishEdit("MCP: Import texture", { textures: [texture], selected_texture: true, bitmap: true });
    await awaitTextureLoad(texture);
    Canvas.updateAllFaces(texture);
    return describeTexture(texture);
  });
  register("apply_texture", (params) => {
    requireProject();
    const texture = resolveTexture(params.texture);
    texture.select();
    if (Array.isArray(params.elements) && params.elements.length) {
      const nodes = params.elements.map((id) => resolveNode(id));
      const elements = [];
      const collect = (n) => {
        if (n.faces) elements.push(n);
        n.children?.forEach(collect);
      };
      nodes.forEach(collect);
      Undo.initEdit({ elements });
      for (const el of elements) {
        el.applyTexture(texture, params.faces ?? true);
      }
      Canvas.updateView({ elements, element_aspects: { faces: true, uv: true } });
      Undo.finishEdit("MCP: Apply texture", { elements });
      return { applied_to: elements.map((e) => e.name), texture: texture.name };
    }
    unselectAllElements();
    Project.elements.forEach((el) => el.markAsSelected?.());
    updateSelection();
    texture.apply(params.mode === "blank" ? "blank" : true);
    return { applied_to: "all elements", mode: params.mode || "all", texture: texture.name };
  });
  register("resize_texture", (params) => {
    requireProject();
    const texture = resolveTexture(params.texture);
    const width = clampInt(params.width, 1, 4096);
    const height = clampInt(params.height, 1, 4096);
    Undo.initEdit({ textures: [texture], bitmap: true });
    const stretch = params.stretch !== false;
    if (texture.layers_enabled) {
      const sx = width / texture.width, sy = height / texture.height;
      for (const layer of texture.layers) {
        if (layer.type === "layer_group" || !stretch) continue;
        const copy = document.createElement("canvas");
        copy.width = layer.width;
        copy.height = layer.height;
        copy.getContext("2d").drawImage(layer.canvas, 0, 0);
        layer.canvas.width = Math.max(1, Math.round(copy.width * sx));
        layer.canvas.height = Math.max(1, Math.round(copy.height * sy));
        layer.ctx.imageSmoothingEnabled = false;
        layer.ctx.drawImage(copy, 0, 0, layer.canvas.width, layer.canvas.height);
        layer.offset.replace([Math.round(layer.offset[0] * sx), Math.round(layer.offset[1] * sy)]);
      }
      texture.width = width;
      texture.height = height;
      commitBitmap(texture);
    } else {
      const old = document.createElement("canvas");
      old.width = texture.canvas.width;
      old.height = texture.canvas.height;
      old.getContext("2d").drawImage(texture.canvas, 0, 0);
      texture.edit((canvas, env) => {
        canvas.width = width;
        canvas.height = height;
        const ctx2 = env.ctx;
        ctx2.imageSmoothingEnabled = false;
        if (stretch) {
          ctx2.drawImage(old, 0, 0, width, height);
        } else {
          ctx2.drawImage(old, 0, 0);
        }
      }, { no_undo: true });
      texture.width = width;
      texture.height = height;
    }
    if (Format.per_texture_uv_size && params.update_uv_size) {
      texture.uv_width = width;
      texture.uv_height = height;
    }
    Undo.finishEdit("MCP: Resize texture");
    Canvas.updateAllUVs();
    return describeTexture(texture);
  });
  register("set_texture_resolution", (params) => {
    requireProject();
    if (!params.width || !params.height) fail('Pass "width" and "height" (the UV grid size, e.g. 64x64).');
    UVSizeUtil.adjustProjectResolution(clampInt(params.width, 1, 4096), clampInt(params.height, 1, 4096), params.modify_uv === true);
    return { texture_size: [Project.texture_width, Project.texture_height] };
  });

  // plugin/src/handlers/paintops.ts
  function stopColor(stop) {
    const tc = window.tinycolor(stop.color);
    return stop.opacity == null ? tc.toRgbString() : tc.setAlpha(stop.opacity).toRgbString();
  }
  function sampleStops(stops, t) {
    const sorted = [...stops].sort((a, b) => a.at - b.at);
    if (t <= sorted[0].at) return stopColor(sorted[0]);
    const last = sorted[sorted.length - 1];
    if (t >= last.at) return stopColor(last);
    for (let i = 1; i < sorted.length; i++) {
      if (t > sorted[i].at) continue;
      const a = sorted[i - 1], b = sorted[i];
      const f = b.at - a.at ? (t - a.at) / (b.at - a.at) : 0;
      const ca = window.tinycolor(stopColor(a)).toRgb();
      const cb = window.tinycolor(stopColor(b)).toRgb();
      const lerp = (x, y) => x + (y - x) * f;
      return `rgba(${Math.round(lerp(ca.r, cb.r))}, ${Math.round(lerp(ca.g, cb.g))}, ${Math.round(lerp(ca.b, cb.b))}, ${lerp(ca.a, cb.a)})`;
    }
    return stopColor(last);
  }
  function isOutline(op) {
    return op.filled === false || op.filled == null && op.thickness != null;
  }
  function drawPaintOp(ctx2, op, map, geo, env) {
    const { canvas, ox, oy, texW, texH, modelY } = env;
    const color = op.color || "#000000";
    ctx2.globalAlpha = op.opacity ?? 1;
    ctx2.fillStyle = color;
    ctx2.strokeStyle = color;
    const px = (pt) => map(pt);
    if (op.type === "pixel") {
      for (const p of op.pixels || []) {
        const [x, y] = px(p);
        ctx2.fillRect(x, y, 1, 1);
      }
    } else if (op.type === "line") {
      const [x0, y0] = px(op.from), [x1, y1] = px(op.to);
      const t = Math.max(1, Math.round(op.thickness ?? 1));
      const half = Math.floor((t - 1) / 2);
      let x = x0, y = y0;
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err2 = dx + dy;
      for (; ; ) {
        ctx2.fillRect(x - half, y - half, t, t);
        if (x === x1 && y === y1) break;
        const e2 = 2 * err2;
        if (e2 >= dy) {
          err2 += dy;
          x += sx;
        }
        if (e2 <= dx) {
          err2 += dx;
          y += sy;
        }
      }
    } else if (op.type === "rect") {
      const [x0, y0] = px(op.from), [x1, y1] = px(op.to);
      const x = Math.min(x0, x1), y = Math.min(y0, y1);
      const w = Math.abs(x1 - x0) + (op.target ? 0 : 1);
      const h = Math.abs(y1 - y0) + (op.target ? 0 : 1);
      if (isOutline(op)) {
        const t = Math.max(1, Math.round(op.thickness ?? 1));
        ctx2.fillRect(x, y, w, t);
        ctx2.fillRect(x, y + h - t, w, t);
        ctx2.fillRect(x, y, t, h);
        ctx2.fillRect(x + w - t, y, t, h);
      } else {
        ctx2.fillRect(x, y, w, h);
      }
    } else if (op.type === "ellipse") {
      const [cx, cy] = px(op.center);
      const sx = geo ? geo.rect[2] : 1, sy = geo ? geo.rect[3] : 1;
      const rx = Math.max(0.5, (op.radius?.[0] ?? op.radius ?? (geo ? 0.25 : 4)) * sx);
      const ry = Math.max(0.5, (op.radius?.[1] ?? op.radius ?? (geo ? 0.25 : 4)) * sy);
      for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const nx = (x + 0.5 - cx) / rx, ny = (y + 0.5 - cy) / ry;
          const d = nx * nx + ny * ny;
          if (isOutline(op)) {
            const nx2 = (x + 0.5 - cx) / (rx - 1 || 0.5), ny2 = (y + 0.5 - cy) / (ry - 1 || 0.5);
            if (d <= 1 && nx2 * nx2 + ny2 * ny2 > 1) ctx2.fillRect(x, y, 1, 1);
          } else if (d <= 1) {
            ctx2.fillRect(x, y, 1, 1);
          }
        }
      }
    } else if (op.type === "fill") {
      const [sx, sy] = px(op.at);
      floodFill(ctx2, canvas, sx - ox, sy - oy, color, op.opacity ?? 1, op.tolerance ?? 0);
    } else if (op.type === "gradient") {
      const stops = Array.isArray(op.stops) && op.stops.length ? op.stops : [{ at: 0, color: op.color || "#000000" }, { at: 1, color: op.color2 || "rgba(0,0,0,0)" }];
      const addStops = (grad2) => {
        for (const s of stops) grad2.addColorStop(Math.max(0, Math.min(1, s.at)), stopColor(s));
      };
      if (op.space === "world" && geo?.surf) {
        const [my0, my1] = op.range && op.range.length === 2 ? op.range : modelY;
        forEachTexel(geo.surf, (tx, ty, w) => {
          const t = my1 === my0 ? 0 : 1 - (w[1] - my0) / (my1 - my0);
          ctx2.fillStyle = sampleStops(stops, Math.max(0, Math.min(1, t)));
          ctx2.fillRect(tx, ty, 1, 1);
        }, "conservative");
        return;
      }
      if (op.space === "world" && geo) {
        const [fy0, fy1] = geo.worldY;
        const [my0, my1] = op.range && op.range.length === 2 ? op.range : modelY;
        const [rx, ry, rw, rh] = geo.rect;
        if (Math.abs(fy1 - fy0) < 1e-6) {
          const t = my1 === my0 ? 0 : 1 - (fy1 - my0) / (my1 - my0);
          ctx2.fillStyle = sampleStops(stops, Math.max(0, Math.min(1, t)));
        } else {
          const pxPerUnit2 = rh / (fy1 - fy0);
          const top = geo.vFlipped ? ry + rh : ry;
          const bottom = geo.vFlipped ? ry : ry + rh;
          const dir = geo.vFlipped ? -1 : 1;
          const pTop = top - dir * (my1 - fy1) * pxPerUnit2;
          const pBot = bottom + dir * (fy0 - my0) * pxPerUnit2;
          const grad2 = ctx2.createLinearGradient(rx, pTop, rx, pBot);
          addStops(grad2);
          ctx2.fillStyle = grad2;
        }
        ctx2.fillRect(rx, ry, rw, rh);
        return;
      }
      const [x0, y0] = px(op.from ?? [0, 0]), [x1, y1] = px(op.to ?? [0, 1]);
      const grad = ctx2.createLinearGradient(x0, y0, x1, y1);
      addStops(grad);
      ctx2.fillStyle = grad;
      const clip = op.clip ?? (op.target ? { from: [0, 0], to: [1, 1] } : null);
      if (clip) {
        const [cx0, cy0] = px(clip.from), [cx1, cy1] = px(clip.to);
        const pad = op.target ? 0 : 1;
        ctx2.fillRect(Math.min(cx0, cx1), Math.min(cy0, cy1), Math.abs(cx1 - cx0) + pad, Math.abs(cy1 - cy0) + pad);
      } else {
        ctx2.fillRect(0, 0, texW, texH);
      }
    } else if (op.type === "clear") {
      const [x0, y0] = px(op.from), [x1, y1] = px(op.to);
      ctx2.clearRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + 1, Math.abs(y1 - y0) + 1);
    } else if (op.type === "jagged_edge" || op.type === "noise" || op.type === "strands") {
      const from = op.from ?? [0, 0];
      const to = op.to ?? (op.target ? [1, 1] : [texW - 1, texH - 1]);
      const [ax0, ay0] = px(from), [ax1, ay1] = px(to);
      const x = Math.min(ax0, ax1), y = Math.min(ay0, ay1);
      const w = Math.abs(ax1 - ax0) + (op.target ? 0 : 1);
      const h = Math.abs(ay1 - ay0) + (op.target ? 0 : 1);
      const seed = op.seed ?? 1;
      if (op.type === "noise") {
        const density = Math.max(0, Math.min(1, op.density ?? 0.15));
        for (let yy = 0; yy < h; yy++) {
          for (let xx = 0; xx < w; xx++) {
            if (hash01(x + xx, y + yy, seed) >= density) continue;
            ctx2.fillStyle = op.color2 && hash01(x + xx, y + yy, seed + 7) < 0.5 ? op.color2 : color;
            ctx2.fillRect(x + xx, y + yy, 1, 1);
          }
        }
        ctx2.fillStyle = color;
      } else if (op.type === "strands") {
        const baseAlpha = op.opacity ?? 1;
        const dir = op.direction || "down";
        if (!["down", "up", "left", "right"].includes(dir)) fail(`strands "direction" must be down, up, left or right.`);
        const vertical = dir === "down" || dir === "up";
        const along2 = vertical ? w : h;
        const across = vertical ? h : w;
        if (w >= 1 && h >= 1 && along2 >= 1 && across >= 1) {
          const density = Math.max(0, Math.min(2, op.density ?? 0.15));
          const range = Array.isArray(op.length) ? op.length : [0.1, 0.3];
          const lmin = Math.max(0.01, Math.min(1, range[0] ?? 0.1));
          const lmax = Math.max(lmin, Math.min(1, range[1] ?? 0.3));
          const lightRatio = Math.max(0, Math.min(1, op.light_ratio ?? 0.35));
          const lightAlpha = op.opacity2 ?? 0.6;
          const count = Math.max(1, Math.round(w * h * density));
          for (let i = 0; i < count; i++) {
            const a = Math.min(along2 - 1, Math.floor(hash01(i, 1, seed) * along2));
            const len = Math.max(1, Math.min(across, Math.round(across * (lmin + hash01(i, 2, seed) * (lmax - lmin)))));
            const off = Math.floor(hash01(i, 3, seed) * Math.max(1, across - len + 1));
            const light = hash01(i, 4, seed) < lightRatio;
            ctx2.fillStyle = light ? op.color2 || "#ffffff" : color;
            ctx2.globalAlpha = baseAlpha * (light ? lightAlpha : 1);
            if (dir === "down") ctx2.fillRect(x + a, y + off, 1, len);
            else if (dir === "up") ctx2.fillRect(x + a, y + across - off - len, 1, len);
            else if (dir === "right") ctx2.fillRect(x + off, y + a, len, 1);
            else ctx2.fillRect(x + across - off - len, y + a, len, 1);
          }
          const root = Math.max(0, Math.min(1, op.root ?? 0));
          if (root > 0) {
            ctx2.globalAlpha = baseAlpha;
            ctx2.fillStyle = op.root_color || color;
            const t = Math.max(1, Math.round(across * root));
            if (dir === "down") ctx2.fillRect(x, y + h - t, w, t);
            else if (dir === "up") ctx2.fillRect(x, y, w, t);
            else if (dir === "right") ctx2.fillRect(x + w - t, y, t, h);
            else ctx2.fillRect(x, y, t, h);
          }
        }
        ctx2.globalAlpha = op.opacity ?? 1;
        ctx2.fillStyle = color;
      } else {
        const edge = op.edge || "top";
        if (!["top", "bottom", "left", "right"].includes(edge)) fail(`jagged_edge "edge" must be top, bottom, left or right.`);
        const vertical = edge === "left" || edge === "right";
        const span = vertical ? h : w;
        const maxDepth = Math.max(1, Math.round(op.depth ?? Math.max(2, (vertical ? w : h) * 0.4)));
        const minDepth = Math.max(0, Math.round(op.min_depth ?? 0));
        const toothW = Math.max(1, Math.round(op.tooth_width ?? 2));
        const erase = (op.mode ?? "erase") === "erase";
        for (let i = 0; i < span; i++) {
          const k = Math.floor(i / toothW);
          const peak = minDepth + hash01(k, 3, seed) * (maxDepth - minDepth);
          const p = toothW === 1 ? 0.5 : i % toothW / (toothW - 1 || 1);
          const tri = 1 - Math.abs(2 * p - 1);
          const d = Math.round(minDepth + (peak - minDepth) * (1 - tri) + (1 - tri));
          if (d <= 0) continue;
          let rx, ry, rw, rh;
          if (edge === "top") {
            rx = x + i;
            ry = y;
            rw = 1;
            rh = Math.min(d, h);
          } else if (edge === "bottom") {
            rx = x + i;
            ry = y + h - Math.min(d, h);
            rw = 1;
            rh = Math.min(d, h);
          } else if (edge === "left") {
            rx = x;
            ry = y + i;
            rw = Math.min(d, w);
            rh = 1;
          } else {
            rx = x + w - Math.min(d, w);
            ry = y + i;
            rw = Math.min(d, w);
            rh = 1;
          }
          if (erase) ctx2.clearRect(rx, ry, rw, rh);
          else ctx2.fillRect(rx, ry, rw, rh);
        }
      }
    }
  }
  function floodFill(ctx2, canvas, sx, sy, color, opacity, tolerance) {
    const w = canvas.width, h = canvas.height;
    if (sx < 0 || sy < 0 || sx >= w || sy >= h) return;
    const img = ctx2.getImageData(0, 0, w, h);
    const data = img.data;
    const scratch = document.createElement("canvas");
    scratch.width = scratch.height = 1;
    const sctx = scratch.getContext("2d");
    sctx.fillStyle = color;
    sctx.globalAlpha = opacity;
    sctx.fillRect(0, 0, 1, 1);
    const [fr, fg, fb, fa] = sctx.getImageData(0, 0, 1, 1).data;
    const idx = (x, y) => (y * w + x) * 4;
    const si = idx(sx, sy);
    const target = [data[si], data[si + 1], data[si + 2], data[si + 3]];
    if (target[0] === fr && target[1] === fg && target[2] === fb && target[3] === fa) return;
    const tol = tolerance * 2.55 * 4;
    const matches = (i) => Math.abs(data[i] - target[0]) + Math.abs(data[i + 1] - target[1]) + Math.abs(data[i + 2] - target[2]) + Math.abs(data[i + 3] - target[3]) <= tol;
    const stack = [[sx, sy]];
    const visited = new Uint8Array(w * h);
    while (stack.length) {
      const [x, y] = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const vi = y * w + x;
      if (visited[vi]) continue;
      visited[vi] = 1;
      const i = idx(x, y);
      if (!matches(i)) continue;
      data[i] = fr;
      data[i + 1] = fg;
      data[i + 2] = fb;
      data[i + 3] = fa;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    ctx2.putImageData(img, 0, 0);
  }

  // plugin/src/handlers/paint.ts
  register("paint_texture", (params) => {
    requireProject();
    if (!Array.isArray(params.ops) || !params.ops.length) {
      fail('Pass an "ops" array. Op types: pixel {pixels:[[x,y],...]}, line {from:[x,y], to:[x,y], thickness?}, rect {from, to, filled?}, ellipse {center:[x,y], radius:[rx,ry], filled?}, fill {at:[x,y], tolerance?}, gradient {stops:[{at,color,opacity}] or color/color2, space?:"world"}, clear {from, to}, jagged_edge, noise, strands. Each op takes color (hex/rgba string) and opacity (0-1). Target faces with "target": {element, face} or {element, faces:"all"} (element may be a group).');
    }
    const explicitTexture = params.texture ? resolveTexture(params.texture) : null;
    const modelY = (() => {
      let lo = Infinity, hi = -Infinity;
      for (const el of Project.elements) {
        if (!el.from || !el.to) continue;
        lo = Math.min(lo, el.from[1], el.to[1]);
        hi = Math.max(hi, el.from[1], el.to[1]);
      }
      for (const f of surfaceFaces(Mesh.all)) {
        for (const p of f.world) {
          lo = Math.min(lo, p[1]);
          hi = Math.max(hi, p[1]);
        }
      }
      return Number.isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
    })();
    const expandedOps = [];
    params.ops.forEach((op, i) => {
      const t = op && op.target;
      if (!t || t.face && !t.faces) {
        expandedOps.push(op);
        return;
      }
      if (!t.faces) fail(`ops[${i}]: "target" needs "face" (one key) or "faces" ("all" or a list of keys).`);
      if (t.faces !== "all" && (!Array.isArray(t.faces) || !t.faces.length)) fail(`ops[${i}]: "target.faces" must be "all" or a non-empty array of face keys.`);
      const els = collectSurfaceElements(t.element, `ops[${i}]`);
      let matched = 0;
      for (const el of els) {
        for (const k of targetFaceKeys(el, t.faces)) {
          const face = el.faces[k];
          if (!face) continue;
          if (face.texture === null || face.enabled === false) continue;
          matched++;
          expandedOps.push({ ...op, target: { element: el.uuid, face: k } });
        }
      }
      if (!matched && t.faces !== "all") {
        fail(`ops[${i}]: no face matched ${JSON.stringify(t.faces)}. Cube faces: ${FACE_KEYS.join(", ")}; mesh faces: their keys (get_element) or a direction name, which picks the faces pointing that way.`);
      }
    });
    if (!expandedOps.length) fail("No paintable faces matched the given ops.");
    const OP_TYPES = ["pixel", "line", "rect", "ellipse", "fill", "gradient", "clear", "jagged_edge", "noise", "strands"];
    const prepared = expandedOps.map((op, i) => {
      const label = `ops[${i}] (${op.type})`;
      if (!OP_TYPES.includes(op.type)) {
        fail(`Unknown paint op type "${op.type}" at ops[${i}]. Valid: ${OP_TYPES.join(", ")}.`);
      }
      if (["line", "rect", "clear"].includes(op.type) && (!op.from || !op.to)) fail(`${label} needs "from" and "to".`);
      if (op.type === "ellipse" && !op.center) fail(`${label} needs "center".`);
      if (op.type === "fill" && !op.at) fail(`${label} needs "at".`);
      if (op.type === "pixel" && !Array.isArray(op.pixels)) fail(`${label} needs "pixels": [[x,y],...].`);
      if (["gradient", "strands", "jagged_edge"].includes(op.type) && !op.target && (!op.from || !op.to)) {
        fail(`${label} needs "from"/"to" (pixel coords) or a "target" ({element, face} or {element, faces}).`);
      }
      if (op.type === "gradient" && op.stops !== void 0) {
        if (!Array.isArray(op.stops) || !op.stops.length) fail(`${label}: "stops" must be a non-empty array of {at, color, opacity?}.`);
        for (const s of op.stops) {
          if (typeof s?.at !== "number") fail(`${label}: every entry in "stops" needs a numeric "at" (0-1).`);
          if (!s.color) fail(`${label}: every entry in "stops" needs a "color".`);
        }
      }
      if (op.space !== void 0 && !["face", "world"].includes(op.space)) {
        fail(`${label}: "space" must be "face" (default) or "world".`);
      }
      if (op.space === "world" && op.type !== "gradient") {
        fail(`${label}: space "world" is only supported by the gradient op \u2014 it maps stops onto the model's Y extent.`);
      }
      if (op.space === "world" && !op.target) {
        fail(`${label}: space "world" needs a face "target" \u2014 it derives the sweep from that face's world position.`);
      }
      if (op.type === "jagged_edge" && op.edge && !["top", "bottom", "left", "right"].includes(op.edge)) {
        fail(`${label}: "edge" must be top, bottom, left or right.`);
      }
      let tex = explicitTexture;
      let map;
      let geo = null;
      if (op.target) {
        const node = resolveNode(op.target.element);
        if (node instanceof Mesh) {
          let key2 = op.target.face;
          if (!node.faces[key2]) {
            const keys = FACE_KEYS.includes(key2) ? targetFaceKeys(node, [key2]) : [];
            if (keys.length !== 1) fail(`Mesh "${node.name}" has ${keys.length ? `${keys.length} faces pointing ${key2}` : `no face "${key2}"`} \u2014 use "faces" (plural) to paint several, or a face key from get_element.`);
            key2 = keys[0];
          }
          const surf = surfaceFaces([node], { faces: [key2], texture: explicitTexture || void 0 })[0] || surfaceFaces([node], { faces: [key2] })[0];
          if (!surf) fail(`Mesh face "${node.name}.${key2}" has no texture assigned. Assign one (apply_texture) or pass "texture".`);
          if (explicitTexture && surf.tex !== explicitTexture) {
            fail(`Face "${node.name}.${key2}" is mapped to texture "${surf.tex.name}", not "${explicitTexture.name}" \u2014 omit "texture" or pass the face's own texture.`);
          }
          tex = surf.tex;
          const mask = faceMask(surf, "conservative");
          if (!mask.count) fail(`Mesh face "${node.name}.${key2}" covers no texel centre (its UV polygon is degenerate or under 1 px). Run unwrap_mesh (or generate_texture_template) first.`);
          const pxs = surf.px.map((p) => p[0]), pys = surf.px.map((p) => p[1]);
          const bx = Math.floor(Math.min(...pxs)), by = Math.floor(Math.min(...pys));
          const bw = Math.max(1, Math.ceil(Math.max(...pxs)) - bx), bh = Math.max(1, Math.ceil(Math.max(...pys)) - by);
          map = (pt) => [Math.round(bx + pt[0] * bw), Math.round(by + pt[1] * bh)];
          const ys = surf.world.map((p) => p[1]);
          geo = {
            rect: [bx, by, bw, bh],
            worldY: [Math.min(...ys), Math.max(...ys)],
            vFlipped: false,
            rotated: false,
            mask,
            surf
          };
          return { op, tex, map, geo };
        }
        if (!(node instanceof Cube)) fail(`paint ops "target" supports cube and mesh faces; "${node.name}" is a ${node.type}.`);
        const face = node.faces[op.target.face];
        if (!face) fail(`Cube "${node.name}" has no face "${op.target.face}". Valid: north, south, east, west, up, down.`);
        const faceTex = face.getTexture?.() || null;
        if (faceTex && explicitTexture && faceTex !== explicitTexture) {
          fail(`Face "${node.name}.${op.target.face}" is mapped to texture "${faceTex.name}", not "${explicitTexture.name}" \u2014 omit "texture" or pass the face's own texture.`);
        }
        tex = faceTex || explicitTexture;
        if (!tex) fail(`Face "${node.name}.${op.target.face}" has no texture assigned. Assign one (apply_texture) or pass "texture".`);
        const fx = tex.width / tex.getUVWidth();
        const fy = tex.height / tex.getUVHeight();
        const x1 = Math.min(face.uv[0], face.uv[2]) * fx;
        const y1 = Math.min(face.uv[1], face.uv[3]) * fy;
        const w = Math.abs(face.uv[2] - face.uv[0]) * fx;
        const h = Math.abs(face.uv[3] - face.uv[1]) * fy;
        map = (pt) => [Math.round(x1 + pt[0] * w), Math.round(y1 + pt[1] * h)];
        const key = op.target.face;
        const lo = Math.min(node.from[1], node.to[1]);
        const hi = Math.max(node.from[1], node.to[1]);
        const worldY = key === "up" ? [hi, hi] : key === "down" ? [lo, lo] : [lo, hi];
        geo = {
          rect: [Math.round(x1), Math.round(y1), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))],
          worldY,
          // Blockbench flips v on some box-unwrap faces; a world sweep has to know.
          vFlipped: face.uv[1] > face.uv[3],
          rotated: !!face.rotation
        };
      } else {
        tex = tex || resolveTexture(void 0);
        map = (pt) => [Math.round(pt[0]), Math.round(pt[1])];
      }
      return { op, tex, map, geo };
    });
    const byTexture = /* @__PURE__ */ new Map();
    for (const p of prepared) {
      if (!byTexture.has(p.tex)) byTexture.set(p.tex, []);
      byTexture.get(p.tex).push(p);
    }
    let opCount = 0;
    const paintOps = (target, tex, list) => {
      const { canvas } = target;
      const ctx2 = target.ctx;
      const [ox, oy] = target.offset;
      const texW = tex.width, texH = tex.height;
      ctx2.save();
      try {
        ctx2.imageSmoothingEnabled = false;
        ctx2.translate(-ox, -oy);
        for (const { op, map, geo } of list) {
          const m = geo?.mask;
          const before = m ? ctx2.getImageData(m.x - ox, m.y - oy, m.w, m.h) : null;
          drawPaintOp(ctx2, op, map, geo, { canvas, ox, oy, texW, texH, modelY });
          if (m && before) {
            const after = ctx2.getImageData(m.x - ox, m.y - oy, m.w, m.h);
            for (let i = 0; i < m.bits.length; i++) {
              if (m.bits[i]) continue;
              const j = i * 4;
              after.data[j] = before.data[j];
              after.data[j + 1] = before.data[j + 1];
              after.data[j + 2] = before.data[j + 2];
              after.data[j + 3] = before.data[j + 3];
            }
            ctx2.putImageData(after, m.x - ox, m.y - oy);
          }
          opCount++;
        }
      } finally {
        ctx2.restore();
      }
    };
    const textures = [...byTexture.keys()];
    const layersUsed = [];
    const layersCreated = [];
    Undo.initEdit({ textures, bitmap: true });
    try {
      for (const [tex, list] of byTexture) {
        const target = paintTarget(tex, params.layer);
        if (target.layer) layersUsed.push(`${tex.name} \u2192 ${target.layer.name}`);
        if (target.created) layersCreated.push(`${tex.name} \u2192 ${target.layer.name}`);
        paintOps(target, tex, list);
        commitBitmap(tex);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Paint texture", { textures, bitmap: true });
    UVEditor.vue?.updateTextureCanvas?.();
    return {
      painted: true,
      ops_applied: opCount,
      ops_requested: params.ops.length,
      expanded: opCount !== params.ops.length ? `${params.ops.length} op(s) expanded to ${opCount} face op(s)` : void 0,
      textures: textures.map((t) => t.name),
      layer: layersUsed.length ? layersUsed : void 0,
      layers_created: layersCreated.length ? layersCreated : void 0
    };
  });
  register("paint_faces", (params) => {
    requireProject();
    if (!Array.isArray(params.targets) || !params.targets.length) {
      fail('Pass "targets": [{element (cube or group), faces?: ["north",...] | "all", color, opacity?}].');
    }
    const fallbackTex = params.texture ? resolveTexture(params.texture) : null;
    const jobs = /* @__PURE__ */ new Map();
    const skipped = [];
    const painted = [];
    for (const target of params.targets) {
      if (!target.color) fail('Each target needs a "color" (CSS string).');
      const els = collectSurfaceElements(target.element, "paint_faces");
      for (const cube of els) {
        const wanted = !target.faces || target.faces === "all" ? "all" : target.faces;
        if (cube instanceof Cube && wanted !== "all") {
          for (const k of wanted) if (!cube.faces[k]) fail(`Cube "${cube.name}" has no face "${k}". Valid: north, south, east, west, up, down.`);
        }
        const keys = targetFaceKeys(cube, wanted);
        for (const fkey of keys) {
          const face = cube.faces[fkey];
          if (!face) continue;
          if (face.texture === null || face.enabled === false) continue;
          const surf = cube instanceof Mesh ? surfaceFaces([cube], { faces: [fkey], texture: fallbackTex || void 0 })[0] : void 0;
          const tex = surf?.tex || face.getTexture?.() || fallbackTex;
          if (!tex) {
            skipped.push(`${cube.name}.${fkey} (no texture \u2014 pass "texture" as fallback)`);
            continue;
          }
          if (!jobs.has(tex)) jobs.set(tex, []);
          jobs.get(tex).push({ face, surf, color: target.color, opacity: target.opacity ?? 1, label: `${cube.name}.${fkey}` });
        }
      }
    }
    if (!jobs.size) fail(`No paintable faces found.${skipped.length ? ` Skipped: ${skipped.join(", ")}` : ""}`);
    const textures = [...jobs.keys()];
    const layersCreated = [];
    Undo.initEdit({ textures, bitmap: true });
    try {
      for (const [tex, list] of jobs) {
        const target = paintTarget(tex, params.layer);
        if (target.created) layersCreated.push(`${tex.name} \u2192 ${target.layer.name}`);
        const ctx2 = target.ctx;
        ctx2.save();
        ctx2.imageSmoothingEnabled = false;
        ctx2.translate(-target.offset[0], -target.offset[1]);
        const fx = tex.width / tex.getUVWidth();
        const fy = tex.height / tex.getUVHeight();
        for (const job of list) {
          if (job.surf) {
            const surf = job.surf;
            forEachTexel(surf, (x2, y2) => {
              ctx2.globalAlpha = 1;
              if (job.opacity >= 1) ctx2.clearRect(x2, y2, 1, 1);
              ctx2.globalAlpha = job.opacity;
              ctx2.fillStyle = job.color;
              ctx2.fillRect(x2, y2, 1, 1);
            }, "conservative");
            painted.push(job.label);
            continue;
          }
          const x = Math.round(Math.min(job.face.uv[0], job.face.uv[2]) * fx);
          const y = Math.round(Math.min(job.face.uv[1], job.face.uv[3]) * fy);
          const w = Math.max(1, Math.round(Math.abs(job.face.uv[2] - job.face.uv[0]) * fx));
          const h = Math.max(1, Math.round(Math.abs(job.face.uv[3] - job.face.uv[1]) * fy));
          ctx2.globalAlpha = 1;
          if (job.opacity >= 1) ctx2.clearRect(x, y, w, h);
          ctx2.globalAlpha = job.opacity;
          ctx2.fillStyle = job.color;
          ctx2.fillRect(x, y, w, h);
          painted.push(job.label);
        }
        ctx2.restore();
        commitBitmap(tex);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Paint faces", { textures, bitmap: true });
    UVEditor.vue?.updateTextureCanvas?.();
    return {
      painted: painted.length,
      faces: painted.slice(0, 80),
      skipped: skipped.length ? skipped : void 0,
      layers_created: layersCreated.length ? layersCreated : void 0,
      note: "Faces sharing UV rects (texture reuse) are painted together \u2014 check with get_texture."
    };
  });

  // plugin/src/handlers/uv.ts
  register("set_cube_uv", (params) => {
    requireProject();
    if (!Array.isArray(params.cubes) || !params.cubes.length) {
      fail('Pass a "cubes" array: [{id, box_uv?, uv_offset?, mirror_uv?, faces?: {north: {uv: [x1,y1,x2,y2], rotation?, texture?}, ...}}]');
    }
    const cubes = params.cubes.map((def) => {
      const node = resolveNode(def.id);
      if (!(node instanceof Cube)) fail(`"${def.id}" is a ${node.type}, not a cube.`);
      return node;
    });
    Undo.initEdit({ elements: cubes, uv_only: true });
    params.cubes.forEach((def, i) => {
      const cube = cubes[i];
      if (def.box_uv != null && def.box_uv !== cube.box_uv) cube.setUVMode(def.box_uv);
      if (def.uv_offset) {
        cube.uv_offset[0] = def.uv_offset[0];
        cube.uv_offset[1] = def.uv_offset[1];
      }
      if (def.mirror_uv != null) cube.mirror_uv = def.mirror_uv;
      if (def.faces) {
        if (cube.box_uv) fail(`Cube "${cube.name}" uses box UV \u2014 per-face UVs are auto-derived. Set box_uv: false first (in the same call) to use per-face UVs.`);
        for (const fkey in def.faces) {
          const face = cube.faces[fkey];
          if (!face) fail(`Invalid face "${fkey}". Valid: north, south, east, west, up, down.`);
          const fd = def.faces[fkey];
          if (fd.uv) face.uv = fd.uv.slice();
          if (fd.rotation != null) {
            if (![0, 90, 180, 270].includes(fd.rotation)) fail("Face UV rotation must be 0, 90, 180 or 270.");
            face.rotation = fd.rotation;
          }
          if (fd.texture !== void 0) {
            face.extend({ texture: fd.texture === null || fd.texture === false ? fd.texture : resolveTexture(fd.texture).uuid });
          }
        }
      }
    });
    Canvas.updateView({ elements: cubes, element_aspects: { uv: true, faces: true } });
    Undo.finishEdit("MCP: Edit cube UV", { elements: cubes, uv_only: true });
    return { updated: cubes.map((c) => c.name) };
  });
  register("set_mesh_uv", (params) => {
    requireProject();
    const mesh = resolveNode(params.mesh);
    if (!(mesh instanceof Mesh)) fail(`"${params.mesh}" is not a mesh.`);
    if (!params.faces || typeof params.faces !== "object") {
      fail('Pass "faces": {face_key: {vertex_key: [u, v], ...}, ...}. Get face/vertex keys from get_element.');
    }
    Undo.initEdit({ elements: [mesh], uv_only: true });
    for (const fkey in params.faces) {
      const face = mesh.faces[fkey];
      if (!face) fail(`Mesh has no face "${fkey}". Use get_element to list face keys.`);
      const uvs = params.faces[fkey];
      for (const vkey in uvs) {
        if (!face.vertices.includes(vkey)) fail(`Face "${fkey}" has no vertex "${vkey}" (vertices: ${face.vertices.join(", ")}).`);
        face.uv[vkey] = [uvs[vkey][0], uvs[vkey][1]];
      }
    }
    mesh.preview_controller.updateUV(mesh);
    Undo.finishEdit("MCP: Edit mesh UV", { elements: [mesh], uv_only: true });
    return { updated: mesh.name, faces: Object.keys(params.faces).length };
  });
  register("auto_uv", (params) => {
    requireProject();
    const nodes = Array.isArray(params.elements) && params.elements.length ? params.elements.map((id) => resolveNode(id)) : Project.elements;
    const elements = [];
    const collect = (n) => {
      if (n.faces) elements.push(n);
      n.children?.forEach(collect);
    };
    nodes.forEach(collect);
    if (!elements.length) fail("No elements with faces found to auto-UV.");
    Undo.initEdit({ elements, uv_only: true });
    const cubes = elements.filter((e) => e instanceof Cube && !e.box_uv);
    const meshes = elements.filter((e) => e instanceof Mesh);
    cubes.forEach((cube) => cube.mapAutoUV());
    if (meshes.length) {
      unselectAllElements();
      meshes.forEach((m) => m.markAsSelected());
      updateSelection();
      for (const mesh of meshes) {
        try {
          UVEditor.setAutoSize(null, true, Object.keys(mesh.faces));
        } catch {
        }
      }
    }
    Canvas.updateAllUVs();
    Undo.finishEdit("MCP: Auto UV", { elements, uv_only: true });
    return { updated: elements.map((e) => e.name), note: elements.some((e) => e.box_uv) ? "Box-UV cubes were skipped (their UVs derive from uv_offset)." : void 0 };
  });
  function faceDims(el, key) {
    const sx = Math.abs(el.to[0] - el.from[0]);
    const sy = Math.abs(el.to[1] - el.from[1]);
    const sz = Math.abs(el.to[2] - el.from[2]);
    if (key === "north" || key === "south") return [sx, sy];
    if (key === "east" || key === "west") return [sz, sy];
    return [sx, sz];
  }
  register("inspect_uv", (params) => {
    requireProject();
    const only = params.texture ? resolveTexture(params.texture) : null;
    const maxSamples = clampInt(params.max_samples ?? 6, 1, 40);
    const scanPixels = params.scan_pixels !== false;
    const bitmaps = /* @__PURE__ */ new Map();
    const bitmapOf = (tex) => {
      if (bitmaps.has(tex)) return bitmaps.get(tex);
      let entry = null;
      try {
        const cv = tex.canvas;
        if (cv && cv.width && cv.height) {
          entry = { data: cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height };
        }
      } catch {
        entry = null;
      }
      bitmaps.set(tex, entry);
      return entry;
    };
    const cubes = Project.elements.filter((el) => el instanceof Cube);
    const meshCount = Project.elements.filter((el) => el instanceof Mesh).length;
    const rotation = {};
    const mirroredU = {};
    const mirroredV = {};
    const rotatedSamples = [];
    const swapped = [];
    const stretched = [];
    const noTexture = [];
    const holed = [];
    const rectGroups = /* @__PURE__ */ new Map();
    const perTexture = /* @__PURE__ */ new Map();
    let faces = 0, boxUv = 0;
    for (const cube of cubes) {
      if (cube.box_uv) boxUv++;
      for (const key of FACE_KEYS) {
        const face = cube.faces?.[key];
        if (!face || !face.uv) continue;
        faces++;
        const label = `${cube.name}.${key}`;
        const rot = String(face.rotation || 0);
        rotation[rot] = (rotation[rot] || 0) + 1;
        if (face.rotation) {
          if (rotatedSamples.length < maxSamples) rotatedSamples.push(`${label}=${face.rotation}deg`);
        }
        if (face.uv[0] > face.uv[2]) mirroredU[key] = (mirroredU[key] || 0) + 1;
        if (face.uv[1] > face.uv[3]) mirroredV[key] = (mirroredV[key] || 0) + 1;
        const tex = face.getTexture?.() || null;
        if (!tex) {
          if (noTexture.length < maxSamples) noTexture.push(label);
          continue;
        }
        if (only && tex !== only) continue;
        const uw = Math.abs(face.uv[2] - face.uv[0]);
        const uh = Math.abs(face.uv[3] - face.uv[1]);
        const [fw, fh] = faceDims(cube, key);
        const aspectUv = uh ? uw / uh : 0;
        const aspectFace = fh ? fw / fh : 0;
        if (aspectFace > 0 && aspectUv > 0) {
          const direct = Math.abs(aspectUv - aspectFace) / aspectFace;
          const swap = Math.abs(aspectUv - 1 / aspectFace) / (1 / aspectFace);
          if (direct > 0.08 && swap <= 0.08) {
            if (swapped.length < maxSamples) swapped.push(`${label} uv=${+uw.toFixed(2)}x${+uh.toFixed(2)} face=${fw}x${fh}`);
          } else if (direct > 0.08) {
            if (stretched.length < maxSamples) stretched.push(`${label} uv=${+uw.toFixed(2)}x${+uh.toFixed(2)} face=${fw}x${fh}`);
          }
        }
        const rectKey = `${tex.uuid}|${[Math.min(face.uv[0], face.uv[2]), Math.min(face.uv[1], face.uv[3]), uw, uh].map((v) => Math.round(v * 100) / 100).join(",")}`;
        if (!rectGroups.has(rectKey)) rectGroups.set(rectKey, []);
        rectGroups.get(rectKey).push(label);
        const agg = perTexture.get(tex) || { faces: 0, maxU: 0, maxV: 0, painted: 0 };
        agg.faces++;
        agg.maxU = Math.max(agg.maxU, face.uv[0], face.uv[2]);
        agg.maxV = Math.max(agg.maxV, face.uv[1], face.uv[3]);
        perTexture.set(tex, agg);
        if (!scanPixels) continue;
        const bmp = bitmapOf(tex);
        if (!bmp) continue;
        const fx = tex.width / tex.getUVWidth(), fy = tex.height / tex.getUVHeight();
        const x0 = Math.max(0, Math.round(Math.min(face.uv[0], face.uv[2]) * fx));
        const y0 = Math.max(0, Math.round(Math.min(face.uv[1], face.uv[3]) * fy));
        const w = Math.min(bmp.w - x0, Math.max(1, Math.round(uw * fx)));
        const h = Math.min(bmp.h - y0, Math.max(1, Math.round(uh * fy)));
        let clear = 0, n = 0;
        for (let yy = 0; yy < h; yy++) {
          for (let xx = 0; xx < w; xx++) {
            n++;
            if (bmp.data[((y0 + yy) * bmp.w + (x0 + xx)) * 4 + 3] === 0) clear++;
          }
        }
        if (clear > 0 && holed.length < maxSamples * 3) holed.push({ face: label, transparent_px: clear, pct: Math.round(100 * clear / (n || 1)) });
      }
    }
    const meshDegenerate = [];
    const meshHoled = [];
    let meshFaces2 = 0, meshOverlapPx = 0;
    const overlapSamples = [];
    const owners = /* @__PURE__ */ new Map();
    for (const mesh of Project.elements.filter((el) => el instanceof Mesh)) {
      for (const key of Object.keys(mesh.faces)) {
        const face = mesh.faces[key];
        if (face.vertices.length < 3) continue;
        meshFaces2++;
        if (!face.getTexture?.()) {
          if (noTexture.length < maxSamples) noTexture.push(`${mesh.name}.${key}`);
        }
      }
      for (const f of surfaceFaces([mesh], only ? { texture: only } : {})) {
        const label = `${mesh.name}.${f.key}`;
        const m = faceMask(f);
        if (!m.count || Math.abs(pixelArea(f.px)) < 0.5) {
          if (meshDegenerate.length < maxSamples) meshDegenerate.push(label);
          continue;
        }
        const own = owners.get(f.tex) || /* @__PURE__ */ new Map();
        owners.set(f.tex, own);
        const bmp = scanPixels ? bitmapOf(f.tex) : null;
        const inner = faceMask(f, "strict");
        let clear = 0;
        for (let i = 0; i < m.bits.length; i++) {
          if (!m.bits[i]) continue;
          const x = m.x + i % m.w, y = m.y + Math.floor(i / m.w);
          const id = y * f.tex.width + x;
          const ii = (y - inner.y) * inner.w + (x - inner.x);
          const interior = x >= inner.x && y >= inner.y && x < inner.x + inner.w && y < inner.y + inner.h && inner.bits[ii];
          const prev = own.get(id);
          if (!interior) {
            if (!prev) own.set(id, "~" + label);
          } else if (prev && prev !== label && !prev.startsWith("~")) {
            meshOverlapPx++;
            if (overlapSamples.length < maxSamples && !overlapSamples.some((o) => o.startsWith(label))) overlapSamples.push(`${label} \u2194 ${prev}`);
          } else own.set(id, label);
          if (bmp && bmp.data[(y * bmp.w + x) * 4 + 3] === 0) clear++;
        }
        if (clear && meshHoled.length < maxSamples * 3) meshHoled.push({ face: label, transparent_px: clear, pct: Math.round(100 * clear / m.count) });
      }
    }
    meshHoled.sort((a, b) => b.pct - a.pct);
    const density = [];
    for (const f of surfaceFaces(Project.elements.filter(isSurfaceElement), only ? { texture: only } : {})) {
      const wa = worldArea(f.world), pa = Math.abs(pixelArea(f.px));
      if (wa > 1e-4 && pa > 0.25) density.push({ label: `${f.el.name}.${f.key}`, d: Math.sqrt(pa / wa) });
    }
    density.sort((a, b) => a.d - b.d);
    const median = density.length ? density[Math.floor(density.length / 2)].d : 0;
    const low = density.filter((x) => x.d < median / 1.5);
    const high = density.filter((x) => x.d > median * 1.5);
    const shared = [...rectGroups.entries()].filter(([, v]) => v.length > 1);
    const sharedFaces = shared.reduce((sum, [, v]) => sum + v.length, 0);
    holed.sort((a, b) => b.pct - a.pct);
    const textures = [...perTexture.entries()].map(([tex, agg]) => {
      const usedArea = agg.maxU * agg.maxV;
      const uvArea = tex.getUVWidth() * tex.getUVHeight();
      return {
        name: tex.name,
        bitmap: [tex.width, tex.height],
        uv_size: [tex.getUVWidth(), tex.getUVHeight()],
        pixels_per_uv_unit: [+(tex.width / tex.getUVWidth()).toFixed(3), +(tex.height / tex.getUVHeight()).toFixed(3)],
        faces: agg.faces,
        used_uv_extent: [+agg.maxU.toFixed(2), +agg.maxV.toFixed(2)],
        uv_area_used_pct: uvArea ? Math.round(100 * usedArea / uvArea) : null
      };
    });
    const findings = [];
    if (noTexture.length) {
      findings.push({ level: "error", type: "face_without_texture", message: `${noTexture.length}+ face(s) have no texture assigned (e.g. ${noTexture.slice(0, 3).join(", ")}). They render untextured \u2014 assign one with apply_texture.` });
    }
    if (holed.length) {
      findings.push({ level: "error", type: "transparent_inside_face", message: `${holed.length}+ face(s) contain fully transparent pixels inside their UV rect (worst: ${holed[0].face} ${holed[0].pct}%). Those areas render see-through.` });
    }
    if (shared.length) {
      findings.push({ level: "warn", type: "shared_uv_rect", message: `${shared.length} UV rect(s) are shared by ${sharedFaces} faces \u2014 painting one repaints all of them. Run generate_texture_template to give every face its own space.` });
    }
    if (rotatedSamples.length) {
      findings.push({ level: "warn", type: "rotated_uv", message: `Face UV rotation is in use (${rotatedSamples.slice(0, 3).join(", ")}). Normalized paint coordinates land rotated on those faces.` });
    }
    if (swapped.length) {
      findings.push({ level: "warn", type: "uv_axes_swapped", message: `${swapped.length}+ face rect(s) have their axes swapped relative to the face (e.g. ${swapped[0]}) \u2014 the texture appears turned 90\xB0 there.` });
    }
    if (stretched.length) {
      findings.push({ level: "warn", type: "uv_stretched", message: `${stretched.length}+ face rect(s) do not match the face aspect (e.g. ${stretched[0]}) \u2014 pixels are stretched.` });
    }
    if (meshDegenerate.length) {
      findings.push({ level: "error", type: "mesh_uv_degenerate", message: `${meshDegenerate.length}+ mesh face(s) have a zero-size UV polygon (e.g. ${meshDegenerate.slice(0, 3).join(", ")}) \u2014 they cannot be painted. Run unwrap_mesh.` });
    }
    if (meshOverlapPx) {
      findings.push({ level: "warn", type: "mesh_uv_overlap", message: `${meshOverlapPx} texel(s) are shared by more than one mesh face (e.g. ${overlapSamples.slice(0, 3).join(", ")}) \u2014 painting one paints both. Run unwrap_mesh unless the overlap is a deliberate mirror.` });
    }
    if (meshHoled.length) {
      findings.push({ level: "error", type: "transparent_inside_mesh_face", message: `${meshHoled.length}+ mesh face(s) contain transparent texels (worst: ${meshHoled[0].face} ${meshHoled[0].pct}%).` });
    }
    if (density.length > 1 && (low.length || high.length)) {
      findings.push({ level: "info", type: "texel_density_mismatch", message: `Texel density median ${median.toFixed(1)} px/unit; ${low.length} face(s) are >1.5x lower (e.g. ${low.slice(0, 3).map((x) => `${x.label}=${x.d.toFixed(1)}`).join(", ")}), ${high.length} higher (e.g. ${high.slice(-3).map((x) => `${x.label}=${x.d.toFixed(1)}`).join(", ")}). Fine if deliberate (a detailed face/torso); otherwise re-run unwrap_mesh.` });
    }
    for (const t of textures) {
      if (t.uv_area_used_pct !== null && t.uv_area_used_pct < 40) {
        findings.push({ level: "info", type: "atlas_underused", message: `"${t.name}": UVs only reach ${t.used_uv_extent.join("x")} of ${t.uv_size.join("x")} (~${t.uv_area_used_pct}% used). A lower pixel_density would waste less space.` });
      }
      if (t.pixels_per_uv_unit[0] !== 1) {
        findings.push({ level: "info", type: "uv_scale", message: `"${t.name}": bitmap is ${t.bitmap.join("x")} over a ${t.uv_size.join("x")} UV grid \u2014 ${t.pixels_per_uv_unit[0]} bitmap pixels per UV unit. Absolute paint coordinates are in BITMAP pixels.` });
      }
    }
    return {
      project_uv_size: [Project.texture_width, Project.texture_height],
      cubes: cubes.length,
      faces,
      box_uv_cubes: boxUv,
      meshes: meshCount || void 0,
      mesh_faces: meshCount ? meshFaces2 : void 0,
      texel_density: density.length ? { min: +density[0].d.toFixed(2), median: +median.toFixed(2), max: +density[density.length - 1].d.toFixed(2), unit: "texture px per model unit" } : void 0,
      mesh_uv_degenerate: meshDegenerate.length ? meshDegenerate : void 0,
      mesh_uv_overlap: meshOverlapPx ? { texels: meshOverlapPx, samples: overlapSamples } : void 0,
      transparent_inside_mesh_faces: meshHoled.length ? meshHoled.slice(0, maxSamples) : void 0,
      textures,
      rotation_counts: rotation,
      mirrored_u_by_face: mirroredU,
      mirrored_v_by_face: mirroredV,
      shared_uv_rects: shared.length ? { groups: shared.length, faces: sharedFaces, samples: shared.slice(0, maxSamples).map(([k, v]) => ({ rect: k.split("|")[1], count: v.length, faces: v.slice(0, 6) })) } : void 0,
      faces_without_texture: noTexture.length ? noTexture : void 0,
      axes_swapped: swapped.length ? swapped : void 0,
      stretched: stretched.length ? stretched : void 0,
      rotated: rotatedSamples.length ? rotatedSamples : void 0,
      transparent_inside_faces: holed.length ? holed.slice(0, maxSamples) : void 0,
      findings,
      note: findings.length ? void 0 : "No UV mapping problems found \u2014 every face has its own opaque, correctly-proportioned UV space."
    };
  });

  // plugin/src/handlers/unwrap.ts
  function densityStats(faces) {
    const per = [];
    for (const f of faces) {
      const wa = worldArea(f.world), pa = Math.abs(pixelArea(f.px));
      if (wa > 1e-4 && pa > 0.25) per.push({ label: `${f.el.name}.${f.key}`, d: Math.sqrt(pa / wa) });
    }
    if (!per.length) return null;
    per.sort((a, b) => a.d - b.d);
    return { min: +per[0].d.toFixed(2), median: +per[Math.floor(per.length / 2)].d.toFixed(2), max: +per[per.length - 1].d.toFixed(2) };
  }
  register("unwrap_mesh", async (params) => {
    requireProject();
    const ids = Array.isArray(params.elements) && params.elements.length ? params.elements : ["*"];
    const elements = [...new Set(ids.flatMap((id) => collectSurfaceElements(id, "unwrap_mesh")))];
    const pixelDensity = pixelDensityParam(params.pixel_density);
    const seamLog = [];
    if (Array.isArray(params.seams) && params.seams.length) {
      const meshes = [];
      const jobs = params.seams.map((s, i) => {
        const mesh = collectSurfaceElements(s.mesh, `seams[${i}]`).find((e) => e instanceof Mesh);
        if (!mesh) fail(`seams[${i}]: "${s.mesh}" is not a mesh.`);
        const mode = s.mode ?? "divide";
        if (!["divide", "join", "auto"].includes(mode)) fail(`seams[${i}]: mode must be divide, join or auto.`);
        if (!Array.isArray(s.edges) || !s.edges.length) fail(`seams[${i}]: pass "edges": [[vertexA, vertexB], ...] (vertex keys from get_element).`);
        for (const e of s.edges) {
          if (!Array.isArray(e) || e.length !== 2 || !mesh.vertices[e[0]] || !mesh.vertices[e[1]]) fail(`seams[${i}]: edge ${JSON.stringify(e)} needs two vertex keys of "${mesh.name}".`);
        }
        if (!meshes.includes(mesh)) meshes.push(mesh);
        return { mesh, mode, edges: s.edges };
      });
      Undo.initEdit({ elements: meshes });
      for (const j of jobs) {
        for (const e of j.edges) j.mesh.setSeam(e, j.mode === "auto" ? null : j.mode);
        seamLog.push(`${j.mesh.name}: ${j.edges.length} edge(s) \u2192 ${j.mode}`);
      }
      Undo.finishEdit("MCP: Set UV seams", { elements: meshes });
    }
    const keepPaint = params.keep_paint !== false;
    const snapshots = [];
    if (keepPaint) {
      const bitmaps = /* @__PURE__ */ new Map();
      for (const f of surfaceFaces(elements)) {
        let bmp = bitmaps.get(f.tex);
        if (!bmp) {
          const cv = f.tex.canvas;
          bmp = { data: cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height };
          bitmaps.set(f.tex, bmp);
        }
        snapshots.push({ el: f.el, key: f.key, px: f.px.map((p) => [p[0], p[1]]), ...bmp });
      }
    }
    const restores = [];
    const scaled = [];
    if (params.density_scale && typeof params.density_scale === "object") {
      for (const [id, raw] of Object.entries(params.density_scale)) {
        const f = Number(raw);
        if (!(f > 0) || f > 16) fail(`density_scale["${id}"] must be a number between 0 and 16 (2 = twice the texels per unit).`);
        for (const el of collectSurfaceElements(id, `density_scale["${id}"]`)) {
          if (!elements.includes(el)) continue;
          if (el instanceof Mesh) {
            const orig = {};
            for (const k in el.vertices) {
              orig[k] = el.vertices[k].slice();
              el.vertices[k] = el.vertices[k].map((c) => c * f);
            }
            restores.push(() => {
              for (const k in orig) el.vertices[k] = orig[k];
            });
          } else {
            const from = el.from.slice(), to = el.to.slice();
            const c = from.map((v, i) => (v + to[i]) / 2);
            el.from.replace(from.map((v, i) => c[i] + (v - c[i]) * f));
            el.to.replace(to.map((v, i) => c[i] + (v - c[i]) * f));
            restores.push(() => {
              el.from.replace(from);
              el.to.replace(to);
            });
          }
          scaled.push(`${el.name}\xD7${f}`);
        }
      }
    }
    unselectAllElements();
    elements.forEach((el) => el.markAsSelected?.());
    updateSelection();
    let texture;
    try {
      texture = await runTextureTemplate({
        name: params.name || `${Project.name || "model"}_unwrap`,
        pixelDensity,
        rearrange_uv: true,
        color: params.color,
        power: params.power_of_two !== false,
        padding: params.padding !== false,
        combine_polys: params.combine !== false,
        max_edge_angle: params.seam_angle ?? 36,
        max_island_angle: params.island_angle ?? 45
      });
    } finally {
      for (const r of restores) r();
      if (restores.length) Canvas.updateView({ elements, element_aspects: { geometry: true, uv: true } });
    }
    Canvas.updateAllUVs();
    Canvas.updateAllFaces();
    let transferred = 0;
    if (keepPaint && snapshots.length) {
      Undo.initEdit({ textures: [texture], bitmap: true });
      const target = paintTarget(texture);
      const img = target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height);
      const [ox, oy] = target.offset;
      for (const snap of snapshots) {
        const nf = surfaceFaces([snap.el], { faces: [snap.key] })[0];
        if (!nf || nf.tex !== texture || nf.px.length !== snap.px.length) continue;
        forEachTexel(nf, (x, y, _w, tri, l1, l2, l3) => {
          const a = snap.px[0], b = snap.px[tri], c = snap.px[tri + 1];
          const sx = Math.floor(a[0] * l1 + b[0] * l2 + c[0] * l3);
          const sy = Math.floor(a[1] * l1 + b[1] * l2 + c[1] * l3);
          let si = -1;
          for (let r = 0; r <= 2 && si < 0; r++) {
            for (let dy = -r; dy <= r && si < 0; dy++) {
              for (let dx = -r; dx <= r; dx++) {
                const qx = sx + dx, qy = sy + dy;
                if (qx < 0 || qy < 0 || qx >= snap.w || qy >= snap.h) continue;
                const qi = (qy * snap.w + qx) * 4;
                if (snap.data[qi + 3] > 0) {
                  si = qi;
                  break;
                }
              }
            }
          }
          if (si < 0) return;
          const tx = x - ox, ty = y - oy;
          if (tx < 0 || ty < 0 || tx >= img.width || ty >= img.height) return;
          const di = (ty * img.width + tx) * 4;
          img.data[di] = snap.data[si];
          img.data[di + 1] = snap.data[si + 1];
          img.data[di + 2] = snap.data[si + 2];
          img.data[di + 3] = snap.data[si + 3];
          transferred++;
        }, "conservative");
      }
      target.ctx.putImageData(img, 0, 0);
      commitBitmap(texture);
      Undo.finishEdit("MCP: Transfer paint to unwrapped UVs", { textures: [texture], bitmap: true });
    }
    const faces = surfaceFaces(elements, { texture });
    return {
      texture: describeTexture(texture),
      elements: elements.length,
      faces: faces.length,
      seams: seamLog.length ? seamLog : void 0,
      density_scaled: scaled.length ? scaled : void 0,
      texel_density: densityStats(faces),
      transferred_texels: keepPaint ? transferred : void 0,
      note: 'Faces now point at the new texture. Check islands with get_texture / uv action "inspect"; paint with paint_texture targets or bake_texture.'
    };
  });

  // plugin/src/handlers/meshedit.ts
  var DIRS = {
    up: [0, 1, 0],
    down: [0, -1, 0],
    north: [0, 0, -1],
    south: [0, 0, 1],
    east: [1, 0, 0],
    west: [-1, 0, 0]
  };
  function requireMesh(id) {
    const node = resolveNode(id);
    if (!(node instanceof Mesh)) fail(`"${id}" is a ${node.type}, not a mesh. edit_mesh works on meshes \u2014 build one with add_mesh_primitive / add_loft, or convert a cube with run_action "convert_to_mesh".`);
    return node;
  }
  function worldNormal(mesh, fkey) {
    const v = new THREE.Vector3();
    mesh.mesh.updateMatrixWorld(true);
    const pts = mesh.faces[fkey].getSortedVertices().map((k) => {
      v.fromArray(mesh.vertices[k]);
      mesh.mesh.localToWorld(v);
      return [v.x, v.y, v.z];
    });
    return polygonNormal(pts);
  }
  function faceEdges(face) {
    const vs = face.getSortedVertices();
    return vs.map((k, i) => [k, vs[(i + 1) % vs.length]]);
  }
  function resolveSelection(mesh, spec, previous, label) {
    if (spec === "previous") {
      if (!previous) fail(`${label}: "previous" needs an earlier step in the same call.`);
      return { faces: previous.faces.filter((k) => mesh.faces[k]), vertices: previous.vertices.filter((k) => mesh.vertices[k]), edges: previous.edges };
    }
    if (spec == null || spec === "all") {
      return { faces: Object.keys(mesh.faces), vertices: Object.keys(mesh.vertices), edges: [] };
    }
    const faces = /* @__PURE__ */ new Set();
    const vertices = /* @__PURE__ */ new Set();
    const edges = [];
    if (Array.isArray(spec.faces)) {
      for (const k of spec.faces) {
        if (mesh.faces[k]) {
          faces.add(k);
          continue;
        }
        if (DIRS[k]) {
          spec.facing = spec.facing ? [].concat(spec.facing, k) : k;
          continue;
        }
        fail(`${label}: mesh "${mesh.name}" has no face "${k}". Use face keys from get_element, a direction name, or "facing".`);
      }
    } else if (spec.faces === "all") Object.keys(mesh.faces).forEach((k) => faces.add(k));
    if (spec.facing != null) {
      const list = Array.isArray(spec.facing) && typeof spec.facing[0] !== "number" ? spec.facing : [spec.facing];
      const within = Math.cos((spec.within ?? 30) * Math.PI / 180);
      for (const f of list) {
        const dir = typeof f === "string" ? DIRS[f] : norm3(f);
        if (!dir) fail(`${label}: "facing" must be up/down/north/south/east/west or an [x,y,z] vector.`);
        for (const k of Object.keys(mesh.faces)) if (dot3(worldNormal(mesh, k), dir) >= within) faces.add(k);
      }
    }
    if (Array.isArray(spec.vertices)) {
      for (const k of spec.vertices) {
        if (!mesh.vertices[k]) fail(`${label}: mesh "${mesh.name}" has no vertex "${k}".`);
        vertices.add(k);
      }
    }
    if (Array.isArray(spec.edges)) {
      for (const e of spec.edges) {
        if (!Array.isArray(e) || e.length !== 2 || !mesh.vertices[e[0]] || !mesh.vertices[e[1]]) fail(`${label}: edge ${JSON.stringify(e)} needs two vertex keys.`);
        edges.push([e[0], e[1]]);
        vertices.add(e[0]);
        vertices.add(e[1]);
      }
    }
    if (spec.where) {
      const ax = ["x", "y", "z"].indexOf(spec.where.axis ?? "y");
      if (ax < 0) fail(`${label}: where.axis must be x, y or z.`);
      const lo = spec.where.min ?? -Infinity, hi = spec.where.max ?? Infinity;
      const world = spec.where.space === "world";
      const v = new THREE.Vector3();
      const coord = (k) => {
        if (!world) return mesh.vertices[k][ax];
        v.fromArray(mesh.vertices[k]);
        mesh.mesh.localToWorld(v);
        return v.toArray()[ax];
      };
      const inside = new Set(Object.keys(mesh.vertices).filter((k) => {
        const c = coord(k);
        return c >= lo && c <= hi;
      }));
      inside.forEach((k) => vertices.add(k));
      for (const k of Object.keys(mesh.faces)) if (mesh.faces[k].vertices.every((vk) => inside.has(vk))) faces.add(k);
    }
    for (const k of faces) for (const vk of mesh.faces[k].vertices) vertices.add(vk);
    if (!faces.size && !vertices.size) fail(`${label}: the selection matched nothing on "${mesh.name}".`);
    return { faces: [...faces], vertices: [...vertices], edges };
  }
  function applySelection(mesh, sel, mode) {
    if (!Modes.edit) Modes.options.edit.select();
    unselectAllElements();
    mesh.markAsSelected?.();
    updateSelection();
    try {
      BarItems.selection_mode.set(mode);
    } catch {
    }
    const edges = sel.edges.length ? sel.edges : mode === "edge" ? sel.faces.flatMap((k) => faceEdges(mesh.faces[k])) : [];
    Project.mesh_selection[mesh.uuid] = { vertices: sel.vertices.slice(), edges: edges.map((e) => e.slice()), faces: sel.faces.slice() };
    updateSelection();
  }
  function currentSelection(mesh) {
    const s = Project.mesh_selection[mesh.uuid] || { vertices: [], edges: [], faces: [] };
    return { faces: [...s.faces || []], vertices: [...s.vertices || []], edges: [...s.edges || []] };
  }
  function runAction(id, values, sequence) {
    const item = BarItems[id];
    if (!item) fail(`This Blockbench version has no "${id}" action.`);
    let captured = null;
    const original = Undo.amendEdit;
    Undo.amendEdit = (form, cb) => {
      captured = { form, cb };
    };
    try {
      item.click();
    } finally {
      Undo.amendEdit = original;
    }
    const steps = sequence || (values ? [values] : []);
    if (!captured || !steps.length) return;
    const c = captured;
    const defaults = {};
    for (const k in c.form) defaults[k] = c.form[k].value ?? (c.form[k].options ? Object.keys(c.form[k].options)[0] : void 0);
    let result = { ...defaults };
    for (const step of steps) {
      result = { ...result, ...step };
      Undo.undo(null, true);
      c.cb(result, { setValues(v) {
        Object.assign(result, v);
      }, getResult: () => result });
    }
  }
  function edgeKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }
  function subdivide(mesh, faceKeys, smooth) {
    const mids = /* @__PURE__ */ new Map();
    const created = [];
    const newVerts = /* @__PURE__ */ new Set();
    const mid = (a, b) => {
      const k = edgeKey(a, b);
      let m = mids.get(k);
      if (!m) {
        const pa = mesh.vertices[a], pb = mesh.vertices[b];
        m = mesh.addVertices([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2])[0];
        mids.set(k, m);
        newVerts.add(m);
      }
      return m;
    };
    for (const fk of faceKeys) {
      const face = mesh.faces[fk];
      if (!face) continue;
      const vs = face.getSortedVertices();
      if (vs.length < 3) continue;
      const uv = (k) => face.uv[k] || [0, 0];
      const avgUv = (...ks) => [ks.reduce((s, k) => s + uv(k)[0], 0) / ks.length, ks.reduce((s, k) => s + uv(k)[1], 0) / ks.length];
      const tex = face.texture;
      const n = vs.length;
      const m = vs.map((k, i) => mid(k, vs[(i + 1) % n]));
      const mUv = vs.map((k, i) => avgUv(k, vs[(i + 1) % n]));
      const parts = [];
      if (n === 4) {
        const c = mesh.addVertices(vs.reduce((acc, k) => acc.map((s, j) => s + mesh.vertices[k][j] / 4), [0, 0, 0]))[0];
        newVerts.add(c);
        const cUv = avgUv(...vs);
        for (let i = 0; i < 4; i++) {
          parts.push({ v: [vs[i], m[i], c, m[(i + 3) % 4]], uv: [uv(vs[i]), mUv[i], cUv, mUv[(i + 3) % 4]] });
        }
      } else {
        for (let i = 0; i < 3; i++) parts.push({ v: [vs[i], m[i], m[(i + 2) % 3]], uv: [uv(vs[i]), mUv[i], mUv[(i + 2) % 3]] });
        parts.push({ v: [m[0], m[1], m[2]], uv: [mUv[0], mUv[1], mUv[2]] });
      }
      delete mesh.faces[fk];
      for (const p of parts) {
        const uvMap = {};
        p.v.forEach((k, i) => {
          uvMap[k] = p.uv[i].slice();
        });
        created.push(...mesh.addFaces(new MeshFace(mesh, { vertices: p.v, uv: uvMap, texture: tex })));
      }
    }
    if (smooth > 0) relax(mesh, [.../* @__PURE__ */ new Set([...newVerts, ...created.flatMap((k) => mesh.faces[k].vertices)])], smooth, 1);
    return { faces: created, vertices: [...newVerts], edges: [] };
  }
  function relax(mesh, vkeys, factor, iterations) {
    const nb = /* @__PURE__ */ new Map();
    for (const fk in mesh.faces) {
      const vs = mesh.faces[fk].getSortedVertices();
      vs.forEach((k, i) => {
        const a = vs[(i + 1) % vs.length], b = vs[(i + vs.length - 1) % vs.length];
        if (!nb.has(k)) nb.set(k, /* @__PURE__ */ new Set());
        nb.get(k).add(a);
        nb.get(k).add(b);
      });
    }
    for (let it = 0; it < iterations; it++) {
      const next = {};
      for (const k of vkeys) {
        const ns = [...nb.get(k) || []];
        if (!ns.length) continue;
        const avg = [0, 1, 2].map((j) => ns.reduce((s, n) => s + mesh.vertices[n][j], 0) / ns.length);
        next[k] = mesh.vertices[k].map((c, j) => c + (avg[j] - c) * factor);
      }
      for (const k in next) mesh.vertices[k] = next[k];
    }
  }
  function bevel(mesh, offset, angle) {
    const faces = mesh.faces;
    const fkeys = Object.keys(faces).filter((k) => faces[k].vertices.length >= 3);
    const P = (k) => mesh.vertices[k];
    const normal = {};
    for (const k of fkeys) normal[k] = polygonNormal(faces[k].getSortedVertices().map(P));
    const edgeFaces = /* @__PURE__ */ new Map();
    for (const k of fkeys) for (const [a, b] of faceEdges(faces[k])) {
      const e = edgeKey(a, b);
      if (!edgeFaces.has(e)) edgeFaces.set(e, []);
      edgeFaces.get(e).push(k);
    }
    for (const [e, fs] of edgeFaces) if (fs.length !== 2) fail(`bevel needs a closed mesh (every edge shared by exactly 2 faces); edge ${e.replace("|", "\u2013")} has ${fs.length}. Use it on closed boxy parts (gun bodies, boots, a hat crown).`);
    const cosLimit = Math.cos(angle * Math.PI / 180);
    const sharp = /* @__PURE__ */ new Set();
    for (const [e, [f, g]] of edgeFaces) if (dot3(normal[f], normal[g]) < cosLimit) sharp.add(e);
    if (!sharp.size) fail(`No edge of "${mesh.name}" is sharper than ${angle}\xB0 \u2014 nothing to bevel.`);
    const sub32 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const pointKey = /* @__PURE__ */ new Map();
    const faceVert = /* @__PURE__ */ new Map();
    const created = [];
    for (const fk of fkeys) {
      const vs = faces[fk].getSortedVertices();
      vs.forEach((v, i) => {
        const p = vs[(i + vs.length - 1) % vs.length], n = vs[(i + 1) % vs.length];
        let pos = P(v).slice();
        if (sharp.has(edgeKey(p, v))) {
          const d = norm3(sub32(P(n), P(v)));
          pos = [pos[0] + d[0] * offset, pos[1] + d[1] * offset, pos[2] + d[2] * offset];
        }
        if (sharp.has(edgeKey(v, n))) {
          const d = norm3(sub32(P(p), P(v)));
          pos = [pos[0] + d[0] * offset, pos[1] + d[1] * offset, pos[2] + d[2] * offset];
        }
        const key = `${v}@${pos.map((c) => c.toFixed(4)).join(",")}`;
        let nk = pointKey.get(key);
        if (!nk) {
          nk = mesh.addVertices(pos)[0];
          pointKey.set(key, nk);
        }
        faceVert.set(`${fk}|${v}`, nk);
      });
    }
    const addFace = (vs, hint, tex) => {
      const uniq = vs.filter((k, i) => vs.indexOf(k) === i);
      if (uniq.length < 3) return;
      const n = polygonNormal(uniq.map(P));
      const ordered = dot3(n, hint) < 0 ? uniq.reverse() : uniq;
      created.push(...mesh.addFaces(new MeshFace(mesh, { vertices: ordered, texture: tex })));
    };
    for (const fk of fkeys) {
      const face = faces[fk];
      const vs = face.getSortedVertices();
      const uv = {};
      const nv = vs.map((v) => {
        const k = faceVert.get(`${fk}|${v}`);
        uv[k] = (face.uv[v] || [0, 0]).slice();
        return k;
      });
      face.vertices = nv;
      face.uv = uv;
    }
    for (const e of sharp) {
      const [f, g] = edgeFaces.get(e);
      const [a, b] = e.split("|");
      const hint = norm3([normal[f][0] + normal[g][0], normal[f][1] + normal[g][1], normal[f][2] + normal[g][2]]);
      addFace([faceVert.get(`${f}|${a}`), faceVert.get(`${f}|${b}`), faceVert.get(`${g}|${b}`), faceVert.get(`${g}|${a}`)], hint, faces[f].texture);
    }
    const incident = /* @__PURE__ */ new Map();
    for (const key of faceVert.keys()) {
      const [fk, v] = key.split("|");
      if (!incident.has(v)) incident.set(v, []);
      incident.get(v).push(fk);
    }
    for (const [v, fs] of incident) {
      const pts = [...new Set(fs.map((fk) => faceVert.get(`${fk}|${v}`)))];
      if (pts.length < 3) continue;
      const vn = norm3(fs.reduce((s, fk) => [s[0] + normal[fk][0], s[1] + normal[fk][1], s[2] + normal[fk][2]], [0, 0, 0]));
      const c = pts.reduce((s, k) => [s[0] + P(k)[0] / pts.length, s[1] + P(k)[1] / pts.length, s[2] + P(k)[2] / pts.length], [0, 0, 0]);
      const ref = norm3(sub32(P(pts[0]), c));
      const ref2 = cross3(vn, ref);
      pts.sort((a, b) => {
        const da = sub32(P(a), c), db = sub32(P(b), c);
        return Math.atan2(dot3(da, ref2), dot3(da, ref)) - Math.atan2(dot3(db, ref2), dot3(db, ref));
      });
      const tex = faces[fs[0]].texture;
      if (pts.length <= 4) addFace(pts, vn, tex);
      else {
        const ck = mesh.addVertices(c)[0];
        for (let i = 0; i < pts.length; i++) addFace([pts[i], pts[(i + 1) % pts.length], ck], vn, tex);
      }
    }
    const used = /* @__PURE__ */ new Set();
    for (const fk in faces) for (const v of faces[fk].vertices) used.add(v);
    for (const v of Object.keys(mesh.vertices)) if (!used.has(v)) delete mesh.vertices[v];
    return { faces: created, vertices: [], edges: [] };
  }
  function deleteParts(mesh, sel, mode) {
    let n = 0;
    if (mode === "vertices") {
      const vs = new Set(sel.vertices);
      for (const fk of Object.keys(mesh.faces)) if (mesh.faces[fk].vertices.some((v) => vs.has(v))) {
        delete mesh.faces[fk];
        n++;
      }
      for (const v of vs) delete mesh.vertices[v];
    } else {
      for (const fk of sel.faces) if (mesh.faces[fk]) {
        delete mesh.faces[fk];
        n++;
      }
      const used = /* @__PURE__ */ new Set();
      for (const fk in mesh.faces) for (const v of mesh.faces[fk].vertices) used.add(v);
      for (const v of Object.keys(mesh.vertices)) if (!used.has(v)) delete mesh.vertices[v];
    }
    return n;
  }
  var NATIVE = {
    extrude: { action: "extrude_mesh_selection", mode: "face" },
    inset: { action: "inset_mesh_selection", mode: "face" },
    solidify: { action: "solidify_mesh_selection", mode: "face" },
    loop_cut: { action: "loop_cut", mode: "face" },
    dissolve_edges: { action: "dissolve_edges", mode: "edge" },
    create_face: { action: "create_face", mode: "vertex" },
    invert_faces: { action: "invert_face", mode: "face" },
    split: { action: "split_mesh", mode: "face" },
    merge_vertices: { action: "merge_vertices", mode: "vertex" }
  };
  var CUSTOM = ["subdivide", "bevel", "delete", "merge_meshes"];
  register("edit_mesh", (params) => {
    requireProject();
    if (!Format.meshes) fail(`The current format "${Format.id}" has no meshes. Use the "free" format.`);
    const steps = Array.isArray(params.steps) && params.steps.length ? params.steps : params.op ? [params] : [];
    if (!steps.length) fail('Pass "steps": [{op, select?, ...}] (or a single {op, ...}). Ops: ' + [...Object.keys(NATIVE), ...CUSTOM].join(", ") + ".");
    let mesh = requireMesh(params.mesh);
    const log = [];
    let previous = null;
    steps.forEach((step, i) => {
      const label = `steps[${i}] (${step.op})`;
      if (!NATIVE[step.op] && !CUSTOM.includes(step.op)) fail(`${label}: unknown op. Valid: ${[...Object.keys(NATIVE), ...CUSTOM].join(", ")}.`);
      const beforeV = new Set(Object.keys(mesh.vertices));
      const beforeF = new Set(Object.keys(mesh.faces));
      let result = null;
      const entry = { op: step.op };
      if (step.op === "merge_meshes") {
        const others = (step.meshes || []).map((id) => requireMesh(id));
        if (!others.length) fail(`${label}: pass "meshes": [names] to merge into "${mesh.name}".`);
        if (!Modes.edit) Modes.options.edit.select();
        unselectAllElements();
        [mesh, ...others].forEach((m) => m.markAsSelected());
        updateSelection();
        BarItems.merge_meshes.click();
        mesh = Mesh.selected[0] || mesh;
        entry.merged = others.length;
      } else if (NATIVE[step.op]) {
        const { action, mode } = NATIVE[step.op];
        const sel = resolveSelection(mesh, step.select, previous, label);
        applySelection(mesh, sel, step.op === "merge_vertices" ? "vertex" : step.select?.edges ? "edge" : mode);
        if (step.op === "extrude") {
          runAction(action, { extend: step.distance ?? 1, direction_mode: step.direction ?? "outwards", even_extend: !!step.even });
        } else if (step.op === "inset") {
          runAction(action, { offset: Math.max(0, Math.min(100, step.amount ?? 50)) });
        } else if (step.op === "solidify") {
          runAction(action, { thickness: step.thickness ?? 1 });
        } else if (step.op === "loop_cut") {
          const vals = { cuts: Math.max(1, Math.min(16, Math.round(step.cuts ?? 1))), spacing: step.spacing ?? "proportional", unit: "percent", offset: step.position != null ? step.position * 100 : 50 };
          const direction = Math.round(step.direction ?? 0);
          runAction(action, null, direction ? [{ direction }, { ...vals, direction }] : [vals]);
        } else if (step.op === "merge_vertices") {
          const byDistance = step.distance != null;
          const id = `merge_${byDistance ? "by_distance" : "all"}${step.center ? "_in_center" : ""}`;
          const child = BarItems.merge_vertices.children?.find((c) => c.id === id);
          if (!child) fail(`${label}: this Blockbench version has no "${id}" merge.`);
          const setting = settings.vertex_merge_distance;
          const old = setting?.value;
          if (byDistance && setting) setting.value = step.distance;
          try {
            child.click();
          } finally {
            if (byDistance && setting) setting.value = old;
          }
        } else {
          runAction(action, null);
        }
        if (step.op === "split") mesh = Mesh.selected.find((m) => m !== mesh) || mesh;
        result = currentSelection(mesh);
      } else {
        const sel = resolveSelection(mesh, step.select, previous, label);
        Undo.initEdit({ elements: [mesh], selection: true });
        try {
          if (step.op === "subdivide") {
            let r = { faces: sel.faces, vertices: [], edges: [] };
            for (let k = 0; k < Math.max(1, Math.min(3, step.levels ?? 1)); k++) r = subdivide(mesh, r.faces, Math.max(0, Math.min(1, step.smooth ?? 0)));
            result = r;
          } else if (step.op === "bevel") {
            result = bevel(mesh, Math.max(0.01, step.amount ?? 0.5), step.angle ?? 30);
          } else {
            entry.deleted_faces = deleteParts(mesh, sel, step.what === "vertices" ? "vertices" : "faces");
            result = { faces: [], vertices: [], edges: [] };
          }
        } catch (err2) {
          Undo.cancelEdit(true);
          throw err2;
        }
        refreshElements([mesh]);
        Undo.finishEdit(`MCP: Mesh ${step.op}`, { elements: [mesh], selection: true });
      }
      const newV = Object.keys(mesh.vertices).filter((k) => !beforeV.has(k));
      const newF = Object.keys(mesh.faces).filter((k) => !beforeF.has(k));
      entry.mesh = mesh.name;
      entry.new_vertices = newV.length;
      entry.new_faces = newF.length;
      entry.faces_total = Object.keys(mesh.faces).length;
      previous = result && (result.faces.length || result.vertices.length) ? result : { faces: newF, vertices: newV, edges: [] };
      entry.selected_after = { faces: previous.faces.slice(0, 40), vertices: previous.vertices.length };
      log.push(entry);
    });
    refreshElements([mesh]);
    return {
      mesh: mesh.name,
      uuid: mesh.uuid,
      vertices: Object.keys(mesh.vertices).length,
      faces: Object.keys(mesh.faces).length,
      steps: log,
      note: "UVs of new faces are only roughly projected \u2014 run unwrap_mesh once the shape is final."
    };
  });

  // plugin/src/handlers/meshgen.ts
  var sub2 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  var add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  var mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  register("add_loft", (params) => {
    requireProject();
    if (!Format.meshes) fail(`The current format "${Format.id}" has no meshes. Use the "free" format.`);
    const rings = params.rings;
    if (!Array.isArray(rings) || rings.length < 2) fail('Pass "rings": at least 2 cross-sections [{at: [x,y,z], size: [width, depth] or a number, twist?: deg}, ...] along the limb, in order.');
    const profile = params.profile ?? "box";
    let shape2d;
    if (Array.isArray(profile)) {
      if (profile.length < 3) fail(`A custom "profile" needs at least 3 [x, y] points (in -0.5..0.5, scaled by each ring's size).`);
      shape2d = profile.map((p) => [Number(p[0]), Number(p[1])]);
    } else if (profile === "box") {
      shape2d = [[0.5, 0.5], [-0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]];
    } else if (profile === "round") {
      const n = Math.max(3, Math.min(32, Math.round(params.sides ?? 8)));
      shape2d = Array.from({ length: n }, (_, k) => {
        const a = (k + 0.5) / n * Math.PI * 2;
        return [Math.cos(a) / 2, Math.sin(a) / 2];
      });
    } else fail('"profile" must be "box", "round" or an array of [x, y] points.');
    const centers = rings.map((r, i) => {
      if (!Array.isArray(r.at) || r.at.length !== 3) fail(`rings[${i}] needs "at": [x, y, z].`);
      return r.at.map(Number);
    });
    for (let i = 1; i < centers.length; i++) {
      if (Math.hypot(...sub2(centers[i], centers[i - 1])) < 1e-6) fail(`rings[${i}] sits on the same point as rings[${i - 1}].`);
    }
    const tangents = centers.map((c, i) => norm3(sub2(centers[Math.min(i + 1, centers.length - 1)], centers[Math.max(i - 1, 0)])));
    const hint = params.side ? norm3(params.side) : Math.abs(tangents[0][0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    let side = norm3(sub2(hint, mul(tangents[0], dot3(hint, tangents[0]))));
    const frames = [];
    tangents.forEach((t, i) => {
      if (i > 0) side = norm3(sub2(side, mul(t, dot3(side, t))));
      frames.push({ s: side, d: cross3(t, side) });
    });
    const vertices = {};
    let vi = 0;
    const V = (p) => {
      const k = `l${vi++}`;
      vertices[k] = p;
      return k;
    };
    const ringKeys = rings.map((r, i) => {
      const size = Array.isArray(r.size) ? r.size.map(Number) : [Number(r.size ?? 2), Number(r.size ?? 2)];
      if (!(size[0] >= 0 && size[1] >= 0)) fail(`rings[${i}].size must be non-negative.`);
      const tw = (r.twist ?? 0) * Math.PI / 180;
      const off = Array.isArray(r.offset) ? r.offset.map(Number) : [0, 0];
      const { s, d } = frames[i];
      const c = add(centers[i], add(mul(s, off[0]), mul(d, off[1])));
      if (size[0] < 1e-6 && size[1] < 1e-6) {
        const k = V(c);
        return shape2d.map(() => k);
      }
      return shape2d.map(([px, py]) => {
        const x = px * size[0], y = py * size[1];
        const rx = x * Math.cos(tw) - y * Math.sin(tw), ry = x * Math.sin(tw) + y * Math.cos(tw);
        return V(add(c, add(mul(s, rx), mul(d, ry))));
      });
    });
    const faces = [];
    const push = (vs, outward) => {
      const uniq = vs.filter((k, i) => vs.indexOf(k) === i);
      if (uniq.length < 3) return;
      const n = polygonNormal(uniq.map((k) => vertices[k]));
      faces.push({ vertices: dot3(n, outward) < 0 ? uniq.reverse() : uniq });
    };
    const m = shape2d.length;
    for (let i = 0; i + 1 < ringKeys.length; i++) {
      const a = ringKeys[i], b = ringKeys[i + 1];
      const mid = mul(add(centers[i], centers[i + 1]), 0.5);
      for (let k = 0; k < m; k++) {
        const quad = [a[k], a[(k + 1) % m], b[(k + 1) % m], b[k]];
        const fc = quad.reduce((acc, key) => add(acc, mul(vertices[key], 1 / 4)), [0, 0, 0]);
        push(quad, sub2(fc, mid));
      }
    }
    const caps = params.caps ?? "both";
    const cap = (ring, outward) => {
      if (new Set(ring).size < 3) return;
      if (ring.length <= 4) {
        push(ring, outward);
        return;
      }
      const c = V(ring.reduce((acc, k) => add(acc, mul(vertices[k], 1 / ring.length)), [0, 0, 0]));
      for (let k = 0; k < ring.length; k++) push([ring[k], ring[(k + 1) % ring.length], c], outward);
    };
    if (caps === "both" || caps === "start") cap(ringKeys[0], mul(tangents[0], -1));
    if (caps === "both" || caps === "end") cap(ringKeys[ringKeys.length - 1], tangents[tangents.length - 1]);
    const handler = getHandler("add_meshes");
    return handler({
      meshes: [{
        name: params.name || "loft",
        parent: params.parent,
        position: params.position,
        rotation: params.rotation,
        texture: params.texture,
        vertices,
        faces
      }]
    });
  });

  // plugin/src/mesh/deformers.ts
  var DEFORMERS = ["taper", "bend", "twist", "scale", "rotate", "move", "smooth", "jitter"];
  var AX = { x: 0, y: 1, z: 2 };
  var sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  var add2 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  var clamp01 = (t) => Math.max(0, Math.min(1, t));
  function rotateAround(v, k, ang) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const kv = cross3(k, v), kd = dot3(k, v);
    return [v[0] * c + kv[0] * s + k[0] * kd * (1 - c), v[1] * c + kv[1] * s + k[1] * kd * (1 - c), v[2] * c + kv[2] * s + k[2] * kd * (1 - c)];
  }
  function deformFrame(op, points, label) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of points) for (let j = 0; j < 3; j++) {
      lo[j] = Math.min(lo[j], p[j]);
      hi[j] = Math.max(hi[j], p[j]);
    }
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const axis = AX[op.axis ?? "y"];
    if (axis === void 0) fail(`${label}: axis must be x, y or z.`);
    return {
      lo,
      hi,
      axis,
      pivot: Array.isArray(op.pivot) ? op.pivot.map(Number) : center,
      others: [0, 1, 2].filter((j) => j !== axis),
      span: hi[axis] - lo[axis],
      reverse: op.from === "max"
    };
  }
  function along(f, p) {
    if (f.span < 1e-9) return 0;
    return (f.reverse ? f.hi[f.axis] - p[f.axis] : p[f.axis] - f.lo[f.axis]) / f.span;
  }
  function deformPoint(op, p, f, index, label) {
    const { pivot, axis, others } = f;
    switch (op.type) {
      case "move": {
        const o = (op.offset || [0, 0, 0]).map(Number);
        return add2(p, o);
      }
      case "scale": {
        const s = typeof op.factor === "number" ? [op.factor, op.factor, op.factor] : (op.factor || [1, 1, 1]).map(Number);
        return [0, 1, 2].map((j) => pivot[j] + (p[j] - pivot[j]) * s[j]);
      }
      case "rotate": {
        const r = (op.angles || [0, 0, 0]).map((d) => d * Math.PI / 180);
        const v = new THREE.Vector3(p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]).applyEuler(new THREE.Euler(r[0], r[1], r[2], "ZYX"));
        return [v.x + pivot[0], v.y + pivot[1], v.z + pivot[2]];
      }
      case "taper": {
        const end = op.factor ?? 0.5;
        const endV = Array.isArray(end) ? end.map(Number) : [end, end];
        const start = op.start ?? 1;
        const startV = Array.isArray(start) ? start.map(Number) : [start, start];
        const t = clamp01(along(f, p));
        const out = p.slice();
        others.forEach((j, n) => {
          const s = startV[n] + (endV[n] - startV[n]) * t;
          out[j] = pivot[j] + (p[j] - pivot[j]) * s;
        });
        return out;
      }
      case "twist": {
        const total = (op.angle ?? 45) * Math.PI / 180;
        const k3 = [0, 0, 0];
        k3[axis] = 1;
        const rel = sub3(p, pivot);
        rel[axis] = 0;
        const out = add2(rotateAround(rel, k3, total * clamp01(along(f, p))), pivot);
        out[axis] = p[axis];
        return out;
      }
      case "bend": {
        const theta = (op.angle ?? 45) * Math.PI / 180;
        const tw = op.toward ?? (axis === 1 ? "z" : "y");
        const sign = String(tw).startsWith("-") ? -1 : 1;
        const b = AX[String(tw).replace(/^[-+]/, "")];
        if (b === void 0 || b === axis) fail(`${label}: "toward" must be another axis (x, y, z, optionally "-z" etc.).`);
        if (Math.abs(theta) < 1e-6 || f.span < 1e-9) return p;
        const R = f.span / theta;
        const base = f.reverse ? f.hi[axis] : f.lo[axis];
        const dir = f.reverse ? -1 : 1;
        const u = (p[axis] - base) * dir;
        if (u <= 0) return p;
        const w = (p[b] - pivot[b]) * sign;
        const arc = Math.min(u, f.span), rest = u - arc;
        const phi = arc / R;
        const out = p.slice();
        out[axis] = base + dir * ((R - w) * Math.sin(phi) + rest * Math.cos(phi));
        out[b] = pivot[b] + sign * (R - (R - w) * Math.cos(phi) + rest * Math.sin(phi));
        return out;
      }
      case "jitter": {
        const amt = op.amount ?? 0.3, seed = op.seed ?? 1;
        return [0, 1, 2].map((j) => p[j] + (hash01(index, j, seed) * 2 - 1) * amt);
      }
      default:
        fail(`${label}: unknown type. Valid: ${DEFORMERS.join(", ")}.`);
    }
  }

  // plugin/src/mesh/falloff.ts
  var FALLOFF_CURVES = ["linear", "smooth", "sharp", "root", "constant"];
  function curveWeight(curve, t) {
    switch (curve) {
      case "smooth":
        return t * t * (3 - 2 * t);
      case "sharp":
        return t * t;
      case "root":
        return Math.sqrt(t);
      case "constant":
        return 1;
      default:
        return t;
    }
  }
  var dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function linearDistances(vertices, selected, radius) {
    const out = /* @__PURE__ */ new Map();
    const sel = [...selected].map((k) => vertices[k]);
    for (const k in vertices) {
      if (selected.has(k)) continue;
      let d = Infinity;
      for (const p of sel) d = Math.min(d, dist(vertices[k], p));
      if (d <= radius) out.set(k, d);
    }
    return out;
  }
  function connectedDistances(vertices, edges, selected, radius) {
    const best = /* @__PURE__ */ new Map();
    const heap = [];
    const push = (d, k) => {
      heap.push([d, k]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = i - 1 >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (; ; ) {
          const l = i * 2 + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (const k of selected) {
      best.set(k, 0);
      push(0, k);
    }
    while (heap.length) {
      const [d, k] = pop();
      if (d > (best.get(k) ?? Infinity)) continue;
      for (const n of edges.get(k) || []) {
        const nd = d + dist(vertices[k], vertices[n]);
        if (nd > radius || nd >= (best.get(n) ?? Infinity)) continue;
        best.set(n, nd);
        push(nd, n);
      }
    }
    for (const k of selected) best.delete(k);
    return best;
  }
  function falloffWeights(vertices, edges, selected, spec) {
    const radius = Math.max(0, spec.radius);
    const sel = new Set(selected);
    if (radius <= 0 || !sel.size) return /* @__PURE__ */ new Map();
    const distances = spec.distance === "connected" ? connectedDistances(vertices, edges, sel, radius) : linearDistances(vertices, sel, radius);
    const curve = spec.curve ?? "smooth";
    const out = /* @__PURE__ */ new Map();
    for (const [k, d] of distances) {
      const w = curveWeight(curve, 1 - d / radius);
      if (w > 1e-4) out.set(k, w);
    }
    return out;
  }

  // plugin/src/mesh/topology.ts
  function vertexNeighbours(mesh) {
    const nb = /* @__PURE__ */ new Map();
    const link = (a, b) => {
      if (!nb.has(a)) nb.set(a, /* @__PURE__ */ new Set());
      nb.get(a).add(b);
    };
    for (const fkey in mesh.faces) {
      const vs = mesh.faces[fkey].getSortedVertices();
      vs.forEach((k, i) => {
        const n = vs[(i + 1) % vs.length];
        link(k, n);
        link(n, k);
      });
    }
    return nb;
  }

  // plugin/src/handlers/meshdeform.ts
  function falloffSpec(raw) {
    if (raw == null) return null;
    const radius = Number(raw.radius);
    if (!(radius > 0)) fail("falloff.radius must be a positive distance in model units.");
    if (raw.curve && !FALLOFF_CURVES.includes(raw.curve)) fail(`falloff.curve must be one of ${FALLOFF_CURVES.join(", ")}.`);
    if (raw.distance && !["linear", "connected"].includes(raw.distance)) fail('falloff.distance must be "linear" or "connected".');
    return { radius, curve: raw.curve, distance: raw.distance };
  }
  register("transform_mesh", (params) => {
    requireProject();
    const ids = Array.isArray(params.meshes) ? params.meshes : [params.mesh];
    if (!ids.length || ids[0] == null) fail('Pass "mesh" (or "meshes": [...]).');
    const meshes = ids.map((id) => {
      const n = resolveNode(id);
      if (!(n instanceof Mesh)) fail(`"${id}" is a ${n.type}, not a mesh.`);
      return n;
    });
    const ops = Array.isArray(params.ops) ? params.ops : [];
    if (!ops.length) fail('Pass "ops": [{type: taper|bend|twist|scale|rotate|move|smooth|jitter, ...}].');
    const falloff = falloffSpec(params.falloff);
    Undo.initEdit({ elements: meshes });
    const report = [];
    try {
      for (const mesh of meshes) {
        const sel = resolveSelection(mesh, params.select, null, "select");
        const keys = sel.vertices.length ? sel.vertices : Object.keys(mesh.vertices);
        const soft = falloff ? falloffWeights(mesh.vertices, vertexNeighbours(mesh), keys, falloff) : /* @__PURE__ */ new Map();
        const softKeys = [...soft.keys()];
        const get = (k) => mesh.vertices[k];
        ops.forEach((op, i) => {
          const label = `ops[${i}] (${op.type})`;
          if (op.type === "smooth") {
            relax(mesh, keys, Math.max(0, Math.min(1, op.factor ?? 0.5)), Math.max(1, Math.min(20, Math.round(op.iterations ?? 1))));
            return;
          }
          const frame = deformFrame(op, keys.map(get), label);
          const moved = /* @__PURE__ */ new Map();
          keys.forEach((k, n) => moved.set(k, deformPoint(op, get(k), frame, n, label)));
          softKeys.forEach((k, n) => {
            const p = get(k), q = deformPoint(op, p, frame, keys.length + n, label), w = soft.get(k);
            moved.set(k, [p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w, p[2] + (q[2] - p[2]) * w]);
          });
          for (const [k, p] of moved) mesh.vertices[k] = p;
        });
        const entry = { mesh: mesh.name, vertices_moved: keys.length };
        if (falloff) {
          entry.falloff_vertices = softKeys.length;
          if (keys.length === Object.keys(mesh.vertices).length) entry.note = 'The selection is the whole mesh, so the falloff has nothing to act on. Pass "select".';
          if (ops.some((o) => o.type === "smooth")) entry.smooth_note = '"smooth" relaxes only the selected vertices; the falloff does not apply to it.';
        }
        report.push(entry);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    refreshElements(meshes, { geometry: true, uv: true, faces: true });
    Undo.finishEdit("MCP: Transform mesh", { elements: meshes });
    return { transformed: report, ops: ops.map((o) => o.type), falloff: falloff ?? void 0 };
  });

  // plugin/src/blocksmooth.ts
  var API_VERSION = 1;
  function blockSmooth() {
    const api = window.BlockSmooth;
    if (!api) {
      fail("The BlockSmooth plugin is not loaded in Blockbench. Install blocksmooth.js (File > Plugins > Load Plugin from File, or the plugin store) \u2014 it provides subdivision surfaces, edge creases and smooth-by-angle shading \u2014 then retry.");
    }
    if (api.api_version !== API_VERSION) {
      fail(`BlockSmooth API version ${api.api_version} is not supported by this Blockbench MCP (expects ${API_VERSION}). Update both to their latest releases.`);
    }
    return api;
  }
  function callBlockSmooth(fn) {
    const api = blockSmooth();
    try {
      return fn(api);
    } catch (err2) {
      fail(`BlockSmooth: ${err2.message}`);
    }
  }
  function drawnObject(el) {
    const api = window.BlockSmooth;
    if (api && typeof api.getDisplayObject === "function" && el instanceof Mesh) {
      try {
        return api.getDisplayObject(el) ?? el.mesh;
      } catch {
        return el.mesh;
      }
    }
    return el.mesh;
  }

  // plugin/src/handlers/smooth.ts
  function resolveMesh(id) {
    requireProject();
    const node = resolveNode(id);
    if (!(node instanceof Mesh)) {
      fail(`"${node.name}" is a ${node.type}, not a mesh. Smoothing works on meshes \u2014 convert a cube with run_action "convert_to_mesh" or build one with add_mesh_primitive / add_loft.`);
    }
    return node;
  }
  function meshesOf(params) {
    const ids = Array.isArray(params.meshes) ? params.meshes : params.mesh ? [params.mesh] : [];
    if (!ids.length) fail('Pass "mesh" (name/uuid) or "meshes" (several).');
    return [...new Set(ids.map(resolveMesh))];
  }
  function withUndo(meshes, label, fn) {
    Undo.initEdit({ elements: meshes });
    let result;
    try {
      result = fn();
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit(label);
    return result;
  }
  var describe = (mesh) => callBlockSmooth((api) => api.describe(mesh));
  function modifierPatch(params) {
    const patch = {};
    for (const key of ["levels", "export_levels", "angle", "viewport", "export"]) {
      if (params[key] !== void 0) patch[key] = params[key];
    }
    return patch;
  }
  function edgeSpec(params) {
    const given = ["edges", "angle", "selected"].filter((k) => params[k] !== void 0 && params[k] !== false);
    if (given.length !== 1) {
      fail('Pick the edges with exactly one of: "edges" [[vertexA, vertexB], ...] (vertex keys from get_element), "angle" (every edge whose faces meet at more than this many degrees) or "selected": true (the edit-mode selection).');
    }
    if (params.edges !== void 0) return params.edges;
    if (params.angle !== void 0) return { angle: Number(params.angle) };
    return "selected";
  }
  register("smooth_describe", (params) => {
    if (params.mesh || params.meshes) return { meshes: meshesOf(params).map(describe) };
    requireProject();
    return { meshes: Mesh.all.map(describe) };
  });
  register("smooth_add", (params) => {
    const meshes = meshesOf(params);
    const patch = modifierPatch(params);
    const added = withUndo(meshes, "Add BlockSmooth modifier", () => meshes.map((mesh) => callBlockSmooth((api) => api.addModifier(mesh, params.type, patch, { undo: false, smoothShading: params.smooth_shading !== false }))));
    return { added, meshes: meshes.map(describe) };
  });
  register("smooth_update", (params) => {
    const mesh = resolveMesh(params.mesh);
    if (params.modifier === void 0) fail('Pass "modifier": its id or index from smooth_mesh "describe".');
    const updated = callBlockSmooth((api) => api.updateModifier(mesh, params.modifier, modifierPatch(params)));
    return { updated, mesh: describe(mesh) };
  });
  register("smooth_remove", (params) => {
    const mesh = resolveMesh(params.mesh);
    if (params.modifier === void 0) fail('Pass "modifier": its id or index from smooth_mesh "describe".');
    callBlockSmooth((api) => api.removeModifier(mesh, params.modifier));
    return { mesh: describe(mesh) };
  });
  register("smooth_move", (params) => {
    const mesh = resolveMesh(params.mesh);
    if (params.modifier === void 0 || params.to === void 0) fail('Pass "modifier" (id or index) and "to" (new index, 0 = first).');
    callBlockSmooth((api) => api.moveModifier(mesh, params.modifier, Number(params.to)));
    return { mesh: describe(mesh) };
  });
  register("smooth_crease", (params) => {
    const mesh = resolveMesh(params.mesh);
    const value = params.value === void 0 ? 1 : Number(params.value);
    const spec = edgeSpec(params);
    const edges = callBlockSmooth((api) => api.setCrease(mesh, spec, value));
    return { edges, crease: Math.max(0, Math.min(1, value)), mesh: describe(mesh) };
  });
  register("smooth_sharp", (params) => {
    const mesh = resolveMesh(params.mesh);
    const sharp = params.sharp !== false;
    const spec = edgeSpec(params);
    const edges = callBlockSmooth((api) => api.setSharp(mesh, spec, sharp));
    return { edges, sharp, mesh: describe(mesh) };
  });
  register("smooth_apply", (params) => {
    const meshes = meshesOf(params);
    const results = meshes.map((mesh) => ({ mesh: mesh.name, ...callBlockSmooth((api) => api.apply(mesh)) }));
    const nothing = results.filter((r) => !r.applied).map((r) => r.mesh);
    return {
      results,
      note: nothing.length ? `Nothing to apply on ${nothing.join(", ")}: no subdivision modifier is shown in the viewport.` : void 0
    };
  });
  register("mesh_shading", (params) => {
    if (params.shading !== "flat" && params.shading !== "smooth") fail('"shading" must be "flat" or "smooth".');
    const meshes = meshesOf(params);
    withUndo(meshes, "Mesh shading", () => {
      for (const mesh of meshes) mesh.shading = params.shading;
    });
    Canvas.updateView({ elements: meshes, element_aspects: { geometry: true } });
    return { meshes: meshes.map((m) => m.name), shading: params.shading };
  });

  // plugin/src/raycast.ts
  var TriangleBVH = class _TriangleBVH {
    tris;
    // 9 numbers per triangle
    order;
    root;
    constructor(faces) {
      const list = [];
      for (const f of faces) {
        for (let i = 1; i + 1 < f.world.length; i++) list.push(...f.world[0], ...f.world[i], ...f.world[i + 1]);
      }
      this.tris = new Float64Array(list);
      const n = list.length / 9;
      this.order = Array.from({ length: n }, (_, i) => i);
      this.root = this.build(0, n, 0);
    }
    get size() {
      return this.tris.length / 9;
    }
    centroid(t, axis) {
      const o = t * 9 + axis;
      return (this.tris[o] + this.tris[o + 3] + this.tris[o + 6]) / 3;
    }
    build(start, count, depth) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = start; i < start + count; i++) {
        const o = this.order[i] * 9;
        for (let v = 0; v < 9; v += 3) for (let a = 0; a < 3; a++) {
          const c = this.tris[o + v + a];
          if (c < min[a]) min[a] = c;
          if (c > max[a]) max[a] = c;
        }
      }
      const node = { min, max, start, count };
      if (count <= 4 || depth > 32) return node;
      const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      const axis = ext[0] > ext[1] ? ext[0] > ext[2] ? 0 : 2 : ext[1] > ext[2] ? 1 : 2;
      const slice = this.order.slice(start, start + count).sort((a, b) => this.centroid(a, axis) - this.centroid(b, axis));
      for (let i = 0; i < count; i++) this.order[start + i] = slice[i];
      const half = count >> 1;
      node.left = this.build(start, half, depth + 1);
      node.right = this.build(start + half, count - half, depth + 1);
      node.count = 0;
      return node;
    }
    static hitsBox(n, o, inv, maxT) {
      let t0 = 0, t1 = maxT;
      for (let a = 0; a < 3; a++) {
        let tn = (n.min[a] - o[a]) * inv[a], tf = (n.max[a] - o[a]) * inv[a];
        if (tn > tf) {
          const t = tn;
          tn = tf;
          tf = t;
        }
        if (tn > t0) t0 = tn;
        if (tf < t1) t1 = tf;
        if (t0 > t1) return false;
      }
      return true;
    }
    /** Möller–Trumbore, both sides; returns t or -1. */
    hitTri(t, o, d) {
      const k = t * 9, T = this.tris;
      const e1x = T[k + 3] - T[k], e1y = T[k + 4] - T[k + 1], e1z = T[k + 5] - T[k + 2];
      const e2x = T[k + 6] - T[k], e2y = T[k + 7] - T[k + 1], e2z = T[k + 8] - T[k + 2];
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) return -1;
      const inv = 1 / det;
      const sx = o[0] - T[k], sy = o[1] - T[k + 1], sz = o[2] - T[k + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) return -1;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
      if (v < 0 || u + v > 1) return -1;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      return tt > 1e-6 ? tt : -1;
    }
    /** Does a ray from o along unit d hit anything closer than maxT? */
    occluded(o, d, maxT) {
      const inv = [1 / (d[0] || 1e-12), 1 / (d[1] || 1e-12), 1 / (d[2] || 1e-12)];
      const stack = [this.root];
      while (stack.length) {
        const n = stack.pop();
        if (!_TriangleBVH.hitsBox(n, o, inv, maxT)) continue;
        if (n.left) {
          stack.push(n.left, n.right);
          continue;
        }
        for (let i = n.start; i < n.start + n.count; i++) {
          const t = this.hitTri(this.order[i], o, d);
          if (t > 0 && t < maxT) return true;
        }
      }
      return false;
    }
  };

  // plugin/src/pixelart/color.ts
  function srgbToLinear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function linearToSrgb(c) {
    const v = c <= 31308e-7 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  function rgbToOklab(r, g, b) {
    const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
  }
  function oklabToLinear(L, a, b) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
  }
  function inGamut(lin) {
    return lin.every((v) => v >= -5e-4 && v <= 1.0005);
  }
  function oklabToRgb(L, a, b) {
    let lin = oklabToLinear(L, a, b);
    if (!inGamut(lin)) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2;
        if (inGamut(oklabToLinear(L, a * mid, b * mid))) lo = mid;
        else hi = mid;
      }
      lin = oklabToLinear(L, a * lo, b * lo);
    }
    return [linearToSrgb(Math.max(0, Math.min(1, lin[0]))), linearToSrgb(Math.max(0, Math.min(1, lin[1]))), linearToSrgb(Math.max(0, Math.min(1, lin[2])))];
  }
  function labToLch(lab) {
    const C = Math.hypot(lab[1], lab[2]);
    let h = Math.atan2(lab[2], lab[1]) * 180 / Math.PI;
    if (h < 0) h += 360;
    return [lab[0], C, h];
  }
  function lchToLab(lch) {
    const rad = lch[2] * Math.PI / 180;
    return [lch[0], lch[1] * Math.cos(rad), lch[1] * Math.sin(rad)];
  }
  function labDistanceSq(a, b) {
    const dl = a[0] - b[0], da = a[1] - b[1], db = a[2] - b[2];
    return dl * dl + da * da + db * db;
  }
  function parseHex(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(hex).trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function toHex(rgb) {
    return "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  }
  function rgbKey(r, g, b) {
    return r << 16 | g << 8 | b;
  }
  function keyToRgb(key) {
    return [key >> 16 & 255, key >> 8 & 255, key & 255];
  }
  var DEFAULT_RAMP = {
    step: 0.13,
    hue_shift: 15,
    shadow_hue: 270,
    highlight_hue: 90,
    shadow_chroma: 0.02,
    highlight_chroma: 0.03
  };
  function rampOptions(partial) {
    return { ...DEFAULT_RAMP, ...partial || {} };
  }
  function hueToward(a, b, maxDeg) {
    let d = (b - a + 540) % 360 - 180;
    if (d > maxDeg) d = maxDeg;
    if (d < -maxDeg) d = -maxDeg;
    return a + d;
  }
  function shadeColor(rgb, level, opts) {
    if (level === 0) return rgb;
    const lab = rgbToOklab(rgb[0], rgb[1], rgb[2]);
    let [L, C, h] = labToLch(lab);
    const steps = Math.abs(level);
    const chromatic = C > 0.015;
    for (let i = 0; i < steps; i++) {
      const falloff = 1 - 0.2 * i;
      if (level < 0) {
        L -= opts.step * falloff;
        if (chromatic) {
          h = hueToward(h, opts.shadow_hue, opts.hue_shift);
          C = Math.min(C + opts.shadow_chroma * falloff, Math.max(C, 0.14));
        }
      } else {
        L += opts.step * 0.9 * falloff;
        if (chromatic) {
          h = hueToward(h, opts.highlight_hue, opts.hue_shift);
          C = Math.max(0, C * 0.9 - opts.highlight_chroma * 0.5);
        }
      }
    }
    L = Math.max(0.03, Math.min(0.99, L));
    const out = lchToLab([L, C, h]);
    return oklabToRgb(out[0], out[1], out[2]);
  }
  function scaleLightness(rgb, factor) {
    const lab = rgbToOklab(rgb[0], rgb[1], rgb[2]);
    const L = Math.max(0.02, Math.min(0.99, lab[0] * factor));
    return oklabToRgb(L, lab[1], lab[2]);
  }
  var PALETTES = {
    pico8: {
      name: "PICO-8 (16)",
      colors: ["#000000", "#1d2b53", "#7e2553", "#008751", "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8", "#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#83769c", "#ff77a8", "#ffccaa"]
    },
    sweetie16: {
      name: "Sweetie 16",
      colors: ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070", "#38b764", "#257179", "#29366f", "#3b5dc9", "#41a6f6", "#73eff7", "#f4f4f4", "#94b0c2", "#566c86", "#333c57"]
    },
    endesga32: {
      name: "Endesga 32",
      colors: ["#be4a2f", "#d77643", "#ead4aa", "#e4a672", "#b86f50", "#733e39", "#3e2731", "#a22633", "#e43b44", "#f77622", "#feae34", "#fee761", "#63c74d", "#3e8948", "#265c42", "#193c3e", "#124e89", "#0099db", "#2ce8f5", "#ffffff", "#c0cbdc", "#8b9bb4", "#5a6988", "#3a4466", "#262b44", "#181425", "#ff0044", "#68386c", "#b55088", "#f6757a", "#e8b796", "#c28569"]
    },
    db32: {
      name: "DawnBringer 32",
      colors: ["#000000", "#222034", "#45283c", "#663931", "#8f563b", "#df7126", "#d9a066", "#eec39a", "#fbf236", "#99e550", "#6abe30", "#37946e", "#4b692f", "#524b24", "#323c39", "#3f3f74", "#306082", "#5b6ee1", "#639bff", "#5fcde4", "#cbdbfc", "#ffffff", "#9badb7", "#847e87", "#696a6a", "#595652", "#76428a", "#ac3232", "#d95763", "#d77bba", "#8f974a", "#8a6f30"]
    },
    aap64: {
      name: "AAP-64",
      colors: ["#060608", "#141013", "#3b1725", "#73172d", "#b4202a", "#df3e23", "#fa6a0a", "#f9a31b", "#ffd541", "#fffc40", "#d6f264", "#9cdb43", "#59c135", "#14a02e", "#1a7a3e", "#24523b", "#122020", "#143464", "#285cc4", "#249fde", "#20d6c7", "#a6fcdb", "#ffffff", "#fef3c0", "#fad6b8", "#f5a097", "#e86a73", "#bc4a9b", "#793a80", "#403353", "#242234", "#221c1a", "#322b28", "#71413b", "#bb7547", "#dba463", "#f4d29c", "#dae0ea", "#b3b9d1", "#8b93af", "#6d758d", "#4a5462", "#333941", "#422433", "#5b3138", "#8e5252", "#ba756a", "#e9b5a3", "#e3e6ff", "#b9bffb", "#849be4", "#588dbe", "#477d85", "#23674e", "#328464", "#5daf8d", "#92dcba", "#cdf7e2", "#e4d2aa", "#c7b08b", "#a08662", "#796755", "#5a4e44", "#423934"]
    },
    resurrect64: {
      name: "Resurrect 64",
      colors: ["#2e222f", "#3e3546", "#625565", "#966c6c", "#ab947a", "#694f62", "#7f708a", "#9babb2", "#c7dcd0", "#ffffff", "#6e2727", "#b33831", "#ea4f36", "#f57d4a", "#ae2334", "#e83b3b", "#fb6b1d", "#f79617", "#f9c22b", "#7a3045", "#9e4539", "#cd683d", "#e6904e", "#fbb954", "#4c3e24", "#676633", "#a2a947", "#d5e04b", "#fbff86", "#165a4c", "#239063", "#1ebc73", "#91db69", "#cddf6c", "#313638", "#374e4a", "#547e64", "#92a984", "#b2ba90", "#0b5e65", "#0b8a8f", "#0eaf9b", "#30e1b9", "#8ff8e2", "#323353", "#484a77", "#4d65b4", "#4d9be6", "#8fd3ff", "#45293f", "#6b3e75", "#905ea9", "#a884f3", "#eaaded", "#753c54", "#a24b6f", "#cf657f", "#ed8099", "#831c5d", "#c32454", "#f04f78", "#f68181", "#fca790", "#fdcbb0"]
    },
    apollo: {
      name: "Apollo (46)",
      colors: ["#172038", "#253a5e", "#3c5e8b", "#4f8fba", "#73bed3", "#a4dddb", "#19332d", "#25562e", "#468232", "#75a743", "#a8ca58", "#d0da91", "#4d2b32", "#7a4841", "#ad7757", "#c09473", "#d7b594", "#e7d5b3", "#341c27", "#602c2c", "#884b2b", "#be772b", "#de9e41", "#e8c170", "#241527", "#411d31", "#752438", "#a53030", "#cf573c", "#da863e", "#1e1d39", "#402751", "#7a367b", "#a23e8c", "#c65197", "#df84a5", "#090a14", "#10141f", "#151d28", "#202e37", "#394a50", "#577277", "#819796", "#a8b5b2", "#c7cfcc", "#ebede9"]
    }
  };
  function paletteNames() {
    return Object.keys(PALETTES);
  }
  var PaletteMatcher = class {
    rgb;
    lab;
    cache = /* @__PURE__ */ new Map();
    constructor(colors) {
      const seen = /* @__PURE__ */ new Set();
      this.rgb = [];
      for (const c of colors) {
        const k = rgbKey(c[0], c[1], c[2]);
        if (seen.has(k)) continue;
        seen.add(k);
        this.rgb.push([c[0], c[1], c[2]]);
      }
      this.lab = this.rgb.map((c) => rgbToOklab(c[0], c[1], c[2]));
    }
    get size() {
      return this.rgb.length;
    }
    /** Index of the perceptually nearest palette entry. */
    nearestIndex(r, g, b) {
      const key = rgbKey(r, g, b);
      const hit = this.cache.get(key);
      if (hit !== void 0) return hit;
      const lab = rgbToOklab(r, g, b);
      let best = 0, bestD = Infinity;
      for (let i = 0; i < this.lab.length; i++) {
        const d = labDistanceSq(lab, this.lab[i]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      this.cache.set(key, best);
      return best;
    }
    nearest(r, g, b) {
      return this.rgb[this.nearestIndex(r, g, b)];
    }
  };
  function quantizeColors(histogram, maxColors) {
    const entries = [...histogram.entries()].map(([key, count]) => {
      const rgb = keyToRgb(key);
      return { rgb, lab: rgbToOklab(rgb[0], rgb[1], rgb[2]), count };
    });
    if (entries.length <= maxColors) return entries.map((e) => e.rgb);
    const boxes = [{ items: entries }];
    const range = (items, axis) => {
      let lo = Infinity, hi = -Infinity;
      for (const it of items) {
        if (it.lab[axis] < lo) lo = it.lab[axis];
        if (it.lab[axis] > hi) hi = it.lab[axis];
      }
      return hi - lo;
    };
    while (boxes.length < maxColors) {
      let bi = -1, bestSpread = -1;
      boxes.forEach((box2, i) => {
        if (box2.items.length < 2) return;
        const spread = Math.max(range(box2.items, 0), range(box2.items, 1), range(box2.items, 2)) * Math.sqrt(box2.items.reduce((s, it) => s + it.count, 0));
        if (spread > bestSpread) {
          bestSpread = spread;
          bi = i;
        }
      });
      if (bi < 0) break;
      const box = boxes[bi];
      const axis = [0, 1, 2].reduce((a, b) => range(box.items, a) >= range(box.items, b) ? a : b);
      box.items.sort((p, q) => p.lab[axis] - q.lab[axis]);
      const total = box.items.reduce((s, it) => s + it.count, 0);
      let acc = 0, cut = 0;
      for (let i = 0; i < box.items.length - 1; i++) {
        acc += box.items[i].count;
        if (acc >= total / 2) {
          cut = i + 1;
          break;
        }
      }
      if (cut === 0) cut = Math.floor(box.items.length / 2);
      boxes.splice(bi, 1, { items: box.items.slice(0, cut) }, { items: box.items.slice(cut) });
    }
    let centers = boxes.map((box) => centroid(box.items));
    for (let iter = 0; iter < 6; iter++) {
      const sums = centers.map(() => ({ l: 0, a: 0, b: 0, n: 0 }));
      for (const it of entries) {
        let best = 0, bestD = Infinity;
        for (let i = 0; i < centers.length; i++) {
          const d = labDistanceSq(it.lab, centers[i]);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        const s = sums[best];
        s.l += it.lab[0] * it.count;
        s.a += it.lab[1] * it.count;
        s.b += it.lab[2] * it.count;
        s.n += it.count;
      }
      centers = sums.map((s, i) => s.n ? [s.l / s.n, s.a / s.n, s.b / s.n] : centers[i]);
    }
    const out = [];
    const used = /* @__PURE__ */ new Set();
    for (const c of centers) {
      let best = entries[0], bestD = Infinity;
      for (const it of entries) {
        const d = labDistanceSq(it.lab, c);
        if (d < bestD) {
          bestD = d;
          best = it;
        }
      }
      const k = rgbKey(best.rgb[0], best.rgb[1], best.rgb[2]);
      if (!used.has(k)) {
        used.add(k);
        out.push(best.rgb);
      }
    }
    return out;
  }
  function centroid(items) {
    let l = 0, a = 0, b = 0, n = 0;
    for (const it of items) {
      l += it.lab[0] * it.count;
      a += it.lab[1] * it.count;
      b += it.lab[2] * it.count;
      n += it.count;
    }
    return n ? [l / n, a / n, b / n] : [0, 0, 0];
  }
  var BAYER2 = [[0, 2], [3, 1]];
  var BAYER4 = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
  var BAYER8 = [
    [0, 32, 8, 40, 2, 34, 10, 42],
    [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44, 4, 36, 14, 46, 6, 38],
    [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41],
    [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47, 7, 39, 13, 45, 5, 37],
    [63, 31, 55, 23, 61, 29, 53, 21]
  ];
  function bayerThreshold(kind, x, y) {
    const m = kind === "bayer2" ? BAYER2 : kind === "bayer4" ? BAYER4 : BAYER8;
    const n = m.length;
    return (m[y % n][x % n] + 0.5) / (n * n) - 0.5;
  }

  // plugin/src/handlers/bake.ts
  var faceId = (f) => `${f.el.uuid}/${f.key}`;
  function classifyEdges(faces, minAngle) {
    const key = (el, p, q) => {
      const s = (v) => v.map((c) => c.toFixed(3)).join(",");
      const [x, y] = [s(p), s(q)].sort();
      return `${el.uuid}|${x}|${y}`;
    };
    const map = /* @__PURE__ */ new Map();
    for (const f of faces) {
      for (let i = 0; i < f.world.length; i++) {
        const k = key(f.el, f.world[i], f.world[(i + 1) % f.world.length]);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push({ face: f, i });
      }
    }
    const centroid2 = (f) => {
      const c = [0, 0, 0];
      for (const p of f.world) {
        c[0] += p[0] / f.world.length;
        c[1] += p[1] / f.world.length;
        c[2] += p[2] / f.world.length;
      }
      return c;
    };
    const cos = Math.cos(minAngle * Math.PI / 180);
    const out = /* @__PURE__ */ new Map();
    for (const f of faces) {
      const list = [];
      const c1 = centroid2(f);
      for (let i = 0; i < f.world.length; i++) {
        const j = (i + 1) % f.world.length;
        const others = (map.get(key(f.el, f.world[i], f.world[j])) || []).filter((o) => o.face !== f);
        let kind = "boundary";
        if (others.length) {
          const g = others[0].face;
          if (dot3(f.normal, g.normal) > cos) kind = null;
          else {
            const c2 = centroid2(g);
            kind = dot3(f.normal, [c2[0] - c1[0], c2[1] - c1[1], c2[2] - c1[2]]) < 0 ? "convex" : "concave";
          }
        }
        if (kind) list.push({ a: f.px[i], b: f.px[j], kind });
      }
      out.set(faceId(f), list);
    }
    return out;
  }
  function hemisphere(n, count, rot) {
    const t = norm3(Math.abs(n[0]) < 0.9 ? cross3(n, [1, 0, 0]) : cross3(n, [0, 1, 0]));
    const b = cross3(n, t);
    const out = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let k = 0; k < count; k++) {
      const u = (k + 0.5) / count;
      const r = Math.sqrt(u), phi = k * golden + rot * Math.PI * 2;
      const x = r * Math.cos(phi), y = r * Math.sin(phi), z = Math.sqrt(1 - u);
      out.push([t[0] * x + b[0] * y + n[0] * z, t[1] * x + b[1] * y + n[1] * z, t[2] * x + b[2] * y + n[2] * z]);
    }
    return out;
  }
  var PASS_TYPES = ["light", "ao", "edges", "gradient", "noise"];
  register("bake_texture", (params) => {
    requireProject();
    const passes = Array.isArray(params.passes) && params.passes.length ? params.passes : [
      { type: "light" },
      { type: "ao" },
      { type: "edges" }
    ];
    passes.forEach((p, i) => {
      if (!PASS_TYPES.includes(p?.type)) fail(`passes[${i}]: type must be one of ${PASS_TYPES.join(", ")}.`);
    });
    const ids = Array.isArray(params.elements) && params.elements.length ? params.elements : ["*"];
    const elements = [...new Set(ids.flatMap((id) => collectSurfaceElements(id, "bake_texture")))];
    const onlyTex = params.texture ? resolveTexture(params.texture) : null;
    const faces = surfaceFaces(elements, onlyTex ? { texture: onlyTex } : {});
    if (!faces.length) fail("No textured faces to bake. Assign a texture (unwrap_mesh / generate_texture_template) first.");
    const ramp = rampOptions(params.ramp);
    const maxShadow = Math.max(1, Math.min(5, params.max_shadow ?? 3));
    const maxLight = Math.max(0, Math.min(4, params.max_highlight ?? 2));
    const dither = params.dither && params.dither !== "none" ? params.dither : null;
    if (dither && !["bayer2", "bayer4", "bayer8"].includes(dither)) fail("dither must be none, bayer2, bayer4 or bayer8.");
    const onlyPainted = params.only_painted !== false;
    const aoPass = passes.find((p) => p.type === "ao");
    const edgePass = passes.find((p) => p.type === "edges");
    const bvh = aoPass ? new TriangleBVH(surfaceFaces(Project.elements.filter((e) => isSurfaceElement(e) && e.visibility !== false))) : null;
    const edges = edgePass ? classifyEdges(surfaceFaces(Project.elements.filter(isSurfaceElement)).filter((f) => elements.includes(f.el)), edgePass.angle ?? 25) : null;
    const yRange = modelYRange();
    let rays = 0;
    const byTex = /* @__PURE__ */ new Map();
    for (const f of faces) {
      if (!byTex.has(f.tex)) byTex.set(f.tex, []);
      byTex.get(f.tex).push(f);
    }
    const textures = [...byTex.keys()];
    const histogram = {};
    const cache = /* @__PURE__ */ new Map();
    let baked = 0;
    const start = Date.now();
    Undo.initEdit({ textures, bitmap: true });
    try {
      for (const [tex, list] of byTex) {
        const target = paintTarget(tex, params.layer);
        let src;
        const srcLayer = params.source ? findLayer(tex, params.source) : params.layer && tex.layers_enabled ? tex.layers.find((l) => l !== target.layer && l.type !== "layer_group") : null;
        if (params.source && !srcLayer) fail(`Texture "${tex.name}" has no layer "${params.source}".`);
        if (srcLayer) {
          src = { data: srcLayer.ctx.getImageData(0, 0, srcLayer.canvas.width, srcLayer.canvas.height).data, w: srcLayer.canvas.width, h: srcLayer.canvas.height, ox: srcLayer.offset[0], oy: srcLayer.offset[1] };
        } else {
          const cv = tex.canvas;
          src = { data: cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height, ox: 0, oy: 0 };
        }
        const out = target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height);
        const [tox, toy] = target.offset;
        for (const face of list) {
          const n = face.normal;
          const faceEdges2 = edges?.get(faceId(face)) || [];
          forEachTexel(face, (x, y, w) => {
            const sx = x - src.ox, sy = y - src.oy;
            if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) return;
            const si = (sy * src.w + sx) * 4;
            const alpha = src.data[si + 3];
            if (onlyPainted && alpha === 0) return;
            let level = 0;
            for (const p of passes) {
              if (p.type === "light") {
                const L = norm3(p.direction || [0.5, 1, -0.7]);
                const wrap = p.wrap ?? 0.3;
                const lam = Math.max(0, Math.min(1, (dot3(n, L) + wrap) / (1 + wrap)));
                const mid = p.midpoint ?? 0.5;
                const full = Math.max(mid + 0.05, p.full ?? 0.85);
                level += lam >= mid ? (p.highlight ?? 1) * Math.min(1, (lam - mid) / (full - mid)) : -(p.shadow ?? 1.5) * (mid - lam) / mid;
              } else if (p.type === "ao" && bvh) {
                const samples = Math.max(4, Math.min(64, Math.round(p.samples ?? 24)));
                const dist2 = p.distance ?? 6;
                const o = [w[0] + n[0] * 0.02, w[1] + n[1] * 0.02, w[2] + n[2] * 0.02];
                let hit = 0;
                for (const d of hemisphere(n, samples, hash01(x, y, 17))) {
                  rays++;
                  if (bvh.occluded(o, d, dist2)) hit++;
                }
                level -= (p.strength ?? 1.5) * Math.min(1, 2 * hit / samples);
              } else if (p.type === "edges") {
                const width = p.width ?? 1;
                let convex = Infinity, concave = Infinity, boundary = Infinity;
                const c = [x + 0.5, y + 0.5];
                for (const e of faceEdges2) {
                  const d = segDist(c, e.a, e.b);
                  if (e.kind === "convex") convex = Math.min(convex, d);
                  else if (e.kind === "concave") concave = Math.min(concave, d);
                  else boundary = Math.min(boundary, d);
                }
                if (convex < width) level += p.highlight ?? 1;
                else if (boundary < width) level += p.boundary ?? 1;
                if (concave < width) level -= p.cavity ?? 1;
              } else if (p.type === "gradient") {
                const [y0, y1] = Array.isArray(p.range) && p.range.length === 2 ? p.range : yRange;
                const t = y1 === y0 ? 0 : Math.max(0, Math.min(1, (w[1] - y0) / (y1 - y0)));
                level += (p.bottom ?? -1) + ((p.top ?? 0) - (p.bottom ?? -1)) * t;
              } else if (p.type === "noise") {
                const cell = Math.max(1, Math.round(p.scale ?? 1));
                level += (hash01(Math.floor(x / cell), Math.floor(y / cell), p.seed ?? 3) * 2 - 1) * (p.amount ?? 0.3);
              }
            }
            if (dither) level += bayerThreshold(dither, x, y);
            const step = Math.max(-maxShadow, Math.min(maxLight, Math.round(level)));
            histogram[step] = (histogram[step] || 0) + 1;
            const base = [src.data[si], src.data[si + 1], src.data[si + 2]];
            const ck = `${base[0]},${base[1]},${base[2]},${step}`;
            let rgb = cache.get(ck);
            if (!rgb) {
              rgb = shadeColor(base, step, ramp);
              cache.set(ck, rgb);
            }
            const tx = x - tox, ty = y - toy;
            if (tx < 0 || ty < 0 || tx >= out.width || ty >= out.height) return;
            const di = (ty * out.width + tx) * 4;
            out.data[di] = rgb[0];
            out.data[di + 1] = rgb[1];
            out.data[di + 2] = rgb[2];
            out.data[di + 3] = alpha || 255;
            baked++;
          }, "conservative");
        }
        target.ctx.putImageData(out, 0, 0);
        commitBitmap(tex);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Bake texture", { textures, bitmap: true });
    UVEditor.vue?.updateTextureCanvas?.();
    return {
      baked_texels: baked,
      textures: textures.map((t) => t.name),
      layer: params.layer || void 0,
      passes: passes.map((p) => p.type),
      shade_steps: histogram,
      ao_rays: rays || void 0,
      occluder_triangles: bvh?.size,
      ms: Date.now() - start,
      note: params.layer ? void 0 : 'Baked into the base image \u2014 re-baking now would shade already-shaded colours. Bake into a "layer" (e.g. "shading") to keep the flat colours re-bakeable.'
    };
  });

  // plugin/src/texturing/seamblend.ts
  var cellKey = (x, y, z) => `${x},${y},${z}`;
  function blendSeams(s, o) {
    const changed = /* @__PURE__ */ new Map();
    const faces = /* @__PURE__ */ new Set();
    if (!s.count) return { changed, faces };
    let cell = 0;
    for (let i = 0; i < s.count; i++) cell = Math.max(cell, s.texel[i] * o.width);
    cell = Math.max(cell, 1e-4);
    const grid = /* @__PURE__ */ new Map();
    const cellOf = (i) => [Math.floor(s.pos[i * 3] / cell), Math.floor(s.pos[i * 3 + 1] / cell), Math.floor(s.pos[i * 3 + 2] / cell)];
    for (let i = 0; i < s.count; i++) {
      if (o.onlyPainted && s.rgba[i * 4 + 3] === 0) continue;
      const [x, y, z] = cellOf(i);
      const key = cellKey(x, y, z);
      let list = grid.get(key);
      if (!list) grid.set(key, list = []);
      list.push(i);
    }
    const cosLimit = Math.cos(o.maxAngle * Math.PI / 180);
    for (let i = 0; i < s.count; i++) {
      if (s.edge[i] >= o.width) continue;
      if (o.onlyPainted && s.rgba[i * 4 + 3] === 0) continue;
      const radius = s.texel[i] * o.width;
      const [cx, cy, cz] = cellOf(i);
      let wSum = 0, r = 0, g = 0, b = 0, a = 0;
      let across = false;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const list = grid.get(cellKey(cx + dx, cy + dy, cz + dz));
        if (!list) continue;
        for (const j of list) {
          const sameFace = s.face[j] === s.face[i];
          if (!sameFace) {
            if (o.between === "elements" && s.element[j] === s.element[i]) continue;
            const cos = s.normal[i * 3] * s.normal[j * 3] + s.normal[i * 3 + 1] * s.normal[j * 3 + 1] + s.normal[i * 3 + 2] * s.normal[j * 3 + 2];
            if (cos < cosLimit) continue;
          }
          const d = Math.hypot(s.pos[j * 3] - s.pos[i * 3], s.pos[j * 3 + 1] - s.pos[i * 3 + 1], s.pos[j * 3 + 2] - s.pos[i * 3 + 2]);
          if (d > radius) continue;
          if (!sameFace) across = true;
          const w = 1 - d / radius + 1e-3;
          wSum += w;
          r += s.rgba[j * 4] * w;
          g += s.rgba[j * 4 + 1] * w;
          b += s.rgba[j * 4 + 2] * w;
          a += s.rgba[j * 4 + 3] * w;
        }
      }
      if (!across || wSum <= 0) continue;
      const t = 1 - s.edge[i] / o.width;
      const mix = o.strength * t * t * (3 - 2 * t);
      const own = [s.rgba[i * 4], s.rgba[i * 4 + 1], s.rgba[i * 4 + 2], s.rgba[i * 4 + 3]];
      const avg = [r / wSum, g / wSum, b / wSum, a / wSum];
      const out = own.map((c, k) => Math.round(c + (avg[k] - c) * mix));
      if (out.some((c, k) => c !== own[k])) {
        changed.set(i, out);
        faces.add(s.face[i]);
      }
    }
    return { changed, faces };
  }

  // plugin/src/handlers/seams.ts
  function collectSamples(faces, sources) {
    const pos = [], normal = [], rgba = [];
    const face = [], element = [], edge = [], texel = [];
    const where = [];
    const elementIds = /* @__PURE__ */ new Map();
    const seen = /* @__PURE__ */ new Set();
    faces.forEach((f, fi) => {
      const uvArea = Math.abs(pixelArea(f.px));
      if (uvArea < 0.5) return;
      const texelSize = Math.sqrt(worldArea(f.world) / uvArea);
      if (!elementIds.has(f.el)) elementIds.set(f.el, elementIds.size);
      const src = sources.get(f.tex);
      const border = f.px.map((p, i) => [p, f.px[(i + 1) % f.px.length]]);
      forEachTexel(f, (x, y, w) => {
        const id = `${f.tex.uuid}:${x},${y}`;
        if (seen.has(id)) return;
        seen.add(id);
        const c = [x + 0.5, y + 0.5];
        let d = Infinity;
        for (const [a, b] of border) d = Math.min(d, segDist(c, a, b));
        const k = (y * src.width + x) * 4;
        pos.push(w[0], w[1], w[2]);
        normal.push(f.normal[0], f.normal[1], f.normal[2]);
        rgba.push(src.data[k], src.data[k + 1], src.data[k + 2], src.data[k + 3]);
        face.push(fi);
        element.push(elementIds.get(f.el));
        edge.push(Math.max(0, d - 0.5));
        texel.push(texelSize);
        where.push({ tex: f.tex, x, y });
      });
    });
    return {
      samples: {
        count: where.length,
        pos: Float32Array.from(pos),
        normal: Float32Array.from(normal),
        rgba: Uint8ClampedArray.from(rgba),
        face: Int32Array.from(face),
        element: Int32Array.from(element),
        edge: Float32Array.from(edge),
        texel: Float32Array.from(texel)
      },
      where
    };
  }
  register("blend_seams", (params) => {
    requireProject();
    const ids = Array.isArray(params.elements) && params.elements.length ? params.elements : ["*"];
    const elements = [...new Set(ids.flatMap((id) => collectSurfaceElements(id, "blend_seams")))];
    const onlyTex = params.texture ? resolveTexture(params.texture) : null;
    const faces = surfaceFaces(elements, onlyTex ? { texture: onlyTex } : {});
    if (!faces.length) fail("No textured faces to blend. Assign a texture (generate_texture_template / unwrap_mesh) first.");
    const between = params.between ?? "faces";
    if (!["faces", "elements"].includes(between)) fail('between must be "faces" or "elements".');
    const width = Math.max(0.5, Math.min(16, Number(params.width ?? 2)));
    const strength = Math.max(0, Math.min(1, Number(params.strength ?? 0.75)));
    const textures = [...new Set(faces.map((f) => f.tex))];
    const sources = /* @__PURE__ */ new Map();
    for (const tex of textures) sources.set(tex, tex.canvas.getContext("2d").getImageData(0, 0, tex.canvas.width, tex.canvas.height));
    const { samples, where } = collectSamples(faces, sources);
    const result = blendSeams(samples, {
      width,
      strength,
      between,
      maxAngle: Math.max(0, Math.min(180, Number(params.max_angle ?? 100))),
      onlyPainted: params.only_painted !== false
    });
    const perTexture = {};
    Undo.initEdit({ textures, bitmap: true });
    try {
      const writes = /* @__PURE__ */ new Map();
      for (const [i, rgba] of result.changed) {
        const { tex, x, y } = where[i];
        let entry = writes.get(tex);
        if (!entry) {
          const target = paintTarget(tex, params.layer);
          entry = { target, img: target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height) };
          writes.set(tex, entry);
        }
        const tx = x - entry.target.offset[0], ty = y - entry.target.offset[1];
        if (tx < 0 || ty < 0 || tx >= entry.img.width || ty >= entry.img.height) continue;
        entry.img.data.set(rgba, (ty * entry.img.width + tx) * 4);
        perTexture[tex.name] = (perTexture[tex.name] || 0) + 1;
      }
      for (const [tex, { target, img }] of writes) {
        target.ctx.putImageData(img, 0, 0);
        commitBitmap(tex);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Blend seams", { textures, bitmap: true });
    return {
      texels_blended: result.changed.size,
      per_texture: perTexture,
      faces_touched: result.faces.size,
      faces_checked: faces.length,
      settings: { width, strength, between, layer: params.layer },
      note: result.changed.size ? 'Check with capture_screenshot. Run it again for a softer transition, or undo and raise "width".' : 'Nothing changed: no face edge has a differently coloured neighbour within reach. Raise "width" or "max_angle", or check that the faces actually touch.'
    };
  });

  // plugin/src/texturing/pbrmap.ts
  var PBR_CHANNELS = ["height", "normal", "metalness", "emissive", "roughness"];
  var PBR_METHODS = ["value", "brightness", "saturation", "hue", "red", "green", "blue", "empty"];
  var MER_INDEX = { metalness: 0, emissive: 1, roughness: 2 };
  var textureChannelOf = (c) => c === "height" || c === "normal" ? c : "mer";
  var PBR_PRESETS = {
    height_from_brightness: { channel: "height", method: "brightness", description: "Bright = raised, dark = recessed. Stone, bark, bricks." },
    normal_from_brightness: { channel: "normal", method: "brightness", description: "Bumps from brightness. Mortar lines and cracks become grooves." },
    normal_soft: { channel: "normal", method: "brightness", strength: 0.5, description: "Gentler bumps for cloth, skin and painted wood." },
    roughness_matte: { channel: "roughness", method: "brightness", invert: true, out_range: [150, 255], description: "Mostly rough; darker cavities are the roughest. Stone, dirt, fabric." },
    roughness_glossy: { channel: "roughness", method: "brightness", invert: true, out_range: [0, 110], description: "Mostly smooth, slightly rougher in dark areas. Plastic, polished wood, ceramics." },
    metal_from_grey: { channel: "metalness", method: "saturation", invert: true, in_range: [0, 60], description: "Grey, unsaturated pixels become metal; coloured pixels stay non-metal. Armour trim, tools." },
    emissive_brightest: { channel: "emissive", method: "brightness", in_range: [200, 255], description: "Only the brightest pixels glow. Eyes, lamps, runes." }
  };
  function presetSettings(preset = {}) {
    return {
      method: preset.method ?? "brightness",
      in_range: preset.in_range ?? [0, 255],
      out_range: preset.out_range ?? [0, 255],
      invert: !!preset.invert,
      strength: preset.strength ?? 1
    };
  }
  function pixelInput(method, r, g, b, a) {
    switch (method) {
      case "empty":
        return 0;
      case "value":
        return (r + g + b) / 3 * (a / 255);
      case "brightness":
        return (r * 299 + g * 587 + b * 114) / 1e3;
      case "red":
        return r * (a / 255);
      case "green":
        return g * (a / 255);
      case "blue":
        return b * (a / 255);
      case "saturation":
      case "hue": {
        const R = r / 255, G = g / 255, B = b / 255;
        const max = Math.max(R, G, B), min = Math.min(R, G, B);
        if (max === min) return 0;
        const d = max - min;
        if (method === "saturation") {
          const avg = (max + min) / 2;
          return (avg > 0.5 ? d / (2 - max - min) : d / (max + min)) * a;
        }
        let h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
        return h / 6 * a;
      }
    }
  }
  function pbrValues(src, s) {
    const out = new Float32Array(src.width * src.height);
    const [i0, i1] = s.in_range, [o0, o1] = s.out_range;
    for (let p = 0; p < out.length; p++) {
      const k = p * 4;
      const input = pixelInput(s.method, src.data[k], src.data[k + 1], src.data[k + 2], src.data[k + 3]);
      let t = i1 === i0 ? input >= i1 ? 1 : 0 : (input - i0) / (i1 - i0);
      if (s.invert) t = 1 - t;
      out[p] = Math.max(0, Math.min(255, o0 + (o1 - o0) * t));
    }
    return out;
  }
  function encodeMap(channel, values, width, height, rgba, strength = 1) {
    const at = (x, y) => values[y * width + x];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const v = at(x, y);
        if (channel === "height") {
          rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
        } else {
          const left = x > 0 ? at(x - 1, y) : v, right = x < width - 1 ? at(x + 1, y) : v;
          const top = y > 0 ? at(x, y - 1) : v, bottom = y < height - 1 ? at(x, y + 1) : v;
          rgba[i] = 127 - (right - left) * strength;
          rgba[i + 1] = 127 - (top - bottom) * strength;
          rgba[i + 2] = 255;
        }
        rgba[i + 3] = 255;
      }
    }
  }
  function encodeMerChannel(channel, values, rgba) {
    const offset = MER_INDEX[channel];
    if (offset === void 0) throw new Error(`${channel} is not a MER channel`);
    for (let p = 0; p < values.length; p++) {
      rgba[p * 4 + offset] = values[p];
      rgba[p * 4 + 3] = 255;
    }
  }

  // plugin/src/handlers/pbr.ts
  function userPresets() {
    try {
      return StateMemory.get?.("generate_pbr_map_presets") || StateMemory.generate_pbr_map_presets || [];
    } catch {
      return [];
    }
  }
  function listPresets() {
    return {
      built_in: Object.entries(PBR_PRESETS).map(([name, p]) => ({ name, ...p })),
      saved_in_blockbench: userPresets().map((p) => ({ name: p.name, channel: p.channel, method: p.method, in_range: p.in_range, out_range: p.out_range, invert: p.invert }))
    };
  }
  function resolveMap(def, i) {
    const label = `maps[${i}]`;
    let base = {};
    if (def.preset) {
      base = PBR_PRESETS[def.preset] ?? userPresets().find((p) => String(p.name).toLowerCase() === String(def.preset).toLowerCase());
      if (!base) fail(`${label}: unknown preset "${def.preset}". Built-in: ${Object.keys(PBR_PRESETS).join(", ")}. Pass "list_presets": true for the user's saved ones.`);
    }
    const channel = def.channel ?? base.channel;
    if (!PBR_CHANNELS.includes(channel)) fail(`${label}: channel must be one of ${PBR_CHANNELS.join(", ")}.`);
    const merged = { ...base, ...Object.fromEntries(Object.entries(def).filter(([, v]) => v !== void 0)) };
    if (merged.method && !PBR_METHODS.includes(merged.method)) fail(`${label}: method must be one of ${PBR_METHODS.join(", ")}.`);
    for (const key of ["in_range", "out_range"]) {
      const r = merged[key];
      if (r !== void 0 && (!Array.isArray(r) || r.length !== 2 || r.some((n) => typeof n !== "number"))) fail(`${label}: ${key} must be [min, max] in 0-255.`);
    }
    return { channel, settings: presetSettings(merged), preset: def.preset };
  }
  function ensureMaterial(tex, newGroups) {
    const existing = tex.getGroup?.();
    if (existing?.is_material) return { group: existing };
    if (existing) {
      existing.is_material = true;
      return { group: existing, note: `Texture group "${existing.name}" was turned into a material.` };
    }
    const group = new TextureGroup({ is_material: true, name: `${tex.name.replace(/\.\w+$/, "")} material` });
    if (group.material_config) group.material_config.saved = false;
    group.add(false);
    tex.group = group.uuid;
    newGroups.push(group);
    return { group, note: `Created material "${group.name}" for "${tex.name}".` };
  }
  function blankCanvas(w, h, fill = "#000000") {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx2 = canvas.getContext("2d");
    ctx2.fillStyle = fill;
    ctx2.fillRect(0, 0, w, h);
    return { canvas, ctx: ctx2 };
  }
  register("generate_pbr_map", async (params) => {
    if (params.list_presets) return listPresets();
    requireProject();
    if (!Format.pbr) fail(`Format "${Format.id}" has no PBR materials. Use "free", "bedrock" or "java_block".`);
    if (typeof TextureGroup === "undefined") fail(`Materials need Blockbench 5.0 or newer (this is ${Blockbench.version}).`);
    const source = resolveTexture(params.texture);
    if ((source.pbr_channel ?? "color") !== "color") fail(`"${source.name}" is a ${source.pbr_channel} map. Pass the colour texture as "texture".`);
    const defs = Array.isArray(params.maps) && params.maps.length ? params.maps : [{}];
    const maps = defs.map(resolveMap);
    const w = source.width, h = source.height;
    const pixels = source.canvas.getContext("2d").getImageData(0, 0, w, h);
    const newGroups = [];
    const touched = [];
    const created = [];
    const report = [];
    const before = source.getGroup?.();
    const groupTextures = before ? before.getTextures() : [];
    Undo.initEdit({ texture_groups: before ? [before] : [], textures: [source, ...groupTextures], bitmap: true });
    let material;
    try {
      material = ensureMaterial(source, newGroups);
      const inGroup = () => Texture.all.filter((t) => t.group === material.group.uuid);
      const base = source.name.replace(/\.\w+$/, "");
      for (const { channel, settings: settings2, preset } of maps) {
        const values = pbrValues(pixels, settings2);
        const texChannel = textureChannelOf(channel);
        let target = inGroup().find((t) => t.pbr_channel === texChannel && t !== source);
        if (target && (target.width !== w || target.height !== h)) {
          fail(`"${target.name}" (${texChannel}) is ${target.width}x${target.height} but "${source.name}" is ${w}x${h}. Resize one of them first (resize_texture).`);
        }
        if (!target) {
          const { canvas } = blankCanvas(w, h, texChannel === "mer" ? "#0000ff" : "#000000");
          target = new Texture({ name: `${base}_${texChannel}.png`, pbr_channel: texChannel, group: material.group.uuid }).fromDataURL(canvas.toDataURL());
          target.add(false);
          await new Promise((resolve) => {
            const start = Date.now();
            const poll = () => target.width > 0 || Date.now() - start > 2e3 ? resolve() : setTimeout(poll, 20);
            poll();
          });
          created.push(target);
        }
        const dest = paintTarget(target);
        const img = dest.ctx.getImageData(0, 0, w, h);
        if (texChannel === "mer") encodeMerChannel(channel, values, img.data);
        else encodeMap(channel, values, w, h, img.data, settings2.strength);
        dest.ctx.putImageData(img, 0, 0);
        commitBitmap(target);
        touched.push(target);
        report.push({ channel, texture: target.name, created: created.includes(target), preset, settings: settings2 });
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Generate PBR map", {
      texture_groups: [...before ? [before] : [], ...newGroups],
      textures: [source, ...groupTextures, ...created],
      bitmap: true
    });
    setTimeout(() => material.group.updateMaterial?.(), 50);
    return {
      material: material.group.name,
      note: material.note,
      generated: report,
      textures: [...new Set(touched)].map(describeTexture),
      preview: 'capture_screenshot {view_mode: "material"} renders the model with these maps.'
    };
  });

  // plugin/src/handlers/palette.ts
  function parseColor(c, label) {
    const rgb = parseHex(String(c));
    if (!rgb) fail(`${label}: "${c}" is not a hex colour like "#7a3a32".`);
    return rgb;
  }
  function buildRamp(base, down, up, opts) {
    const ramp = [];
    for (let l = -down; l <= up; l++) ramp.push(shadeColor(base, l, opts));
    return ramp;
  }
  function swatch(rows, cell = 16) {
    const w = Math.max(...rows.map((r) => r.length)) * cell, h = rows.length * cell;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx2 = canvas.getContext("2d");
    rows.forEach((row, y) => row.forEach((c, x) => {
      ctx2.fillStyle = toHex(c);
      ctx2.fillRect(x * cell, y * cell, cell, cell);
    }));
    return canvas.toDataURL("image/png");
  }
  function histogramOf(data) {
    const h = /* @__PURE__ */ new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const k = rgbKey(data[i], data[i + 1], data[i + 2]);
      h.set(k, (h.get(k) || 0) + 1);
    }
    return h;
  }
  register("palette", (params) => {
    requireProject();
    const action = params.action;
    const ramp = rampOptions(params.ramp);
    if (action === "ramp") {
      const bases = Array.isArray(params.colors) ? params.colors : params.color ? [params.color] : [];
      if (!bases.length) fail('Pass "colors": ["#hex", ...] \u2014 one ramp is built per base colour.');
      const down = clampInt(params.shadows ?? 2, 0, 5), up = clampInt(params.highlights ?? 2, 0, 4);
      const rows = bases.map((c, i) => buildRamp(parseColor(c, `colors[${i}]`), down, up, ramp));
      return {
        ramps: bases.map((c, i) => ({ base: c, colors: rows[i].map(toHex), base_index: down })),
        all: [...new Set(rows.flat().map(toHex))],
        note: 'Each ramp runs darkest \u2192 lightest; base_index is the base colour. Use the hexes in paint_faces / paint_texture, or lock a texture to them with action "quantize".',
        __image: swatch(rows)
      };
    }
    const texture = resolveTexture(params.texture);
    const target = paintTarget(texture, params.layer);
    const img = target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height);
    if (action === "extract") {
      const hist = histogramOf(img.data);
      const sorted = [...hist.entries()].sort((a, b) => b[1] - a[1]);
      const max = clampInt(params.max_colors ?? 32, 1, 256);
      const reduced = sorted.length > max ? quantizeColors(hist, max) : sorted.map(([k]) => [k >> 16 & 255, k >> 8 & 255, k & 255]);
      return {
        unique_colors: hist.size,
        top: sorted.slice(0, 24).map(([k, n]) => ({ color: toHex([k >> 16 & 255, k >> 8 & 255, k & 255]), pixels: n })),
        palette: reduced.map(toHex),
        __image: swatch([reduced])
      };
    }
    if (action === "quantize") {
      let colors;
      const p = params.palette ?? "auto";
      if (Array.isArray(p)) colors = p.map((c, i) => parseColor(c, `palette[${i}]`));
      else if (p === "auto") colors = quantizeColors(histogramOf(img.data), clampInt(params.max_colors ?? 24, 2, 256));
      else if (p === "ramps") {
        const bases = params.colors || [];
        if (!bases.length) fail('palette "ramps" needs "colors": base colours to build ramps from.');
        colors = bases.flatMap((c, i) => buildRamp(parseColor(c, `colors[${i}]`), clampInt(params.shadows ?? 3, 0, 5), clampInt(params.highlights ?? 2, 0, 4), ramp));
      } else if (PALETTES[p]) colors = PALETTES[p].colors.map((c) => parseHex(c));
      else fail(`Unknown palette "${p}". Use an array of hex colours, "auto", "ramps", or one of: ${paletteNames().join(", ")}.`);
      const matcher = new PaletteMatcher(colors);
      const dither = params.dither && params.dither !== "none" ? params.dither : null;
      const strength = params.dither_strength ?? 0.5;
      const before = histogramOf(img.data).size;
      Undo.initEdit({ textures: [texture], bitmap: true });
      try {
        const d = img.data, W = img.width;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          let r = d[i], g = d[i + 1], b = d[i + 2];
          if (dither) {
            const px = i / 4 % W, py = Math.floor(i / 4 / W);
            const t = bayerThreshold(dither, px, py) * strength * 48;
            r = Math.max(0, Math.min(255, r + t));
            g = Math.max(0, Math.min(255, g + t));
            b = Math.max(0, Math.min(255, b + t));
          }
          const c = matcher.nearest(r, g, b);
          d[i] = c[0];
          d[i + 1] = c[1];
          d[i + 2] = c[2];
          if (params.binary_alpha !== false) d[i + 3] = d[i + 3] >= 128 ? 255 : 0;
        }
        target.ctx.putImageData(img, 0, 0);
        commitBitmap(texture);
      } catch (err2) {
        Undo.cancelEdit(true);
        throw err2;
      }
      Undo.finishEdit("MCP: Quantize texture", { textures: [texture], bitmap: true });
      UVEditor.vue?.updateTextureCanvas?.();
      return {
        texture: texture.name,
        layer: target.layer?.name,
        colors_before: before,
        colors_after: histogramOf(img.data).size,
        palette_size: matcher.size,
        palette: matcher.rgb.map(toHex),
        __image: swatch([matcher.rgb])
      };
    }
    fail('"action" must be ramp, extract or quantize.');
  });

  // plugin/src/pixelart/camera.ts
  var VIEW_PRESETS = {
    side: { yaw: 90, pitch: 0, description: "Platformer side view \u2014 the model faces RIGHT" },
    right: { yaw: 90, pitch: 0, description: "Same as side" },
    left: { yaw: 270, pitch: 0, description: "Side view, the model faces LEFT" },
    front: { yaw: 0, pitch: 0, description: "Straight-on front (north face)" },
    back: { yaw: 180, pitch: 0, description: "Straight-on back" },
    top: { yaw: 180, pitch: 90, description: "Straight down, north at the top of the image" },
    bottom: { yaw: 0, pitch: -90, description: "Straight up from below" },
    three_quarter: { yaw: 0, pitch: 30, description: 'RPG "3/4 top-down": front view tilted 30\xB0 (walls tall, floor squashed 2:1)' },
    rpg: { yaw: 0, pitch: 30, description: "Alias of three_quarter" },
    top_down: { yaw: 0, pitch: 60, description: "Steeper top-down (60\xB0) \u2014 more roof, less face" },
    isometric: { yaw: 315, pitch: 30, description: "Pixel isometric (2:1 dimetric): 30\xB0 elevation, camera north-west" },
    isometric_right: { yaw: 315, pitch: 30, description: "Pixel isometric from the north-west (Blockbench naming)" },
    isometric_left: { yaw: 45, pitch: 30, description: "Pixel isometric from the north-east" },
    true_isometric: { yaw: 315, pitch: 35.264, description: "True isometric (35.264\xB0) \u2014 not pixel-grid friendly" },
    true_isometric_left: { yaw: 45, pitch: 35.264, description: "True isometric from the north-east" },
    side_three_quarter: { yaw: 90, pitch: 30, description: "Side view tilted 30\xB0 (Zelda-like side sprites)" }
  };
  function viewPresetNames() {
    return Object.keys(VIEW_PRESETS);
  }
  function resolveView(view, yaw, pitch) {
    let base = { yaw: 90, pitch: 0 };
    let name = "side";
    if (view) {
      const preset = VIEW_PRESETS[String(view).toLowerCase()];
      if (!preset) fail(`Unknown view "${view}". Valid views: ${viewPresetNames().join(", ")} \u2014 or pass "yaw" and "pitch" (degrees).`);
      base = { yaw: preset.yaw, pitch: preset.pitch };
      name = String(view).toLowerCase();
    }
    const y = typeof yaw === "number" ? yaw : base.yaw;
    const p = typeof pitch === "number" ? pitch : base.pitch;
    if (!isFinite(y) || !isFinite(p) || p < -90 || p > 90) fail(`Invalid camera angles yaw=${yaw} pitch=${pitch}. Pitch must be within -90..90.`);
    if (typeof yaw === "number" || typeof pitch === "number") name = `yaw${Math.round((y % 360 + 360) % 360)}_pitch${Math.round(p)}`;
    return { yaw: (y % 360 + 360) % 360, pitch: p, name };
  }
  var SCREEN_NAMES_8 = ["down", "down_right", "right", "up_right", "up", "up_left", "left", "down_left"];
  var COMPASS_NAMES_16 = ["S", "SSE", "SE", "ESE", "E", "ENE", "NE", "NNE", "N", "NNW", "NW", "WNW", "W", "WSW", "SW", "SSW"];
  function directionNames(yaw) {
    const y = (yaw % 360 + 360) % 360;
    const i16 = Math.round(y / 22.5) % 16;
    const compass = COMPASS_NAMES_16[i16];
    const i8 = Math.round(y / 45) % 8;
    const exact8 = Math.abs(y - i8 * 45) < 0.01;
    const name = exact8 ? SCREEN_NAMES_8[i8] : `yaw_${Math.round(y)}`;
    return { name, compass };
  }
  function buildDirections(count, baseYaw, pitch, mirror) {
    const n = Math.max(1, Math.round(count));
    if (![1, 2, 4, 8, 16].includes(n) && n > 16) fail(`"directions" must be between 1 and 16 (typically 4 or 8), got ${count}.`);
    const dirs = [];
    for (let i = 0; i < n; i++) {
      const yaw = ((baseYaw + i * 360 / n) % 360 + 360) % 360;
      const names = directionNames(yaw);
      dirs.push({ index: i, yaw, pitch, name: names.name, compass: names.compass });
    }
    if (mirror && n >= 4) {
      for (const d of dirs) {
        const rel = ((d.yaw - baseYaw) % 360 + 360) % 360;
        if (rel > 180.001) {
          const partnerYaw = ((baseYaw - rel) % 360 + 360) % 360;
          const partner = dirs.find((o) => Math.abs(((o.yaw - partnerYaw) % 360 + 360) % 360) < 0.01);
          if (partner) d.mirrored_from = partner.index;
        }
      }
    }
    return dirs;
  }
  var deg = (d) => d * Math.PI / 180;
  var cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  var norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  var dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function viewBasis(yaw, pitch) {
    const cy = Math.cos(deg(yaw)), sy = Math.sin(deg(yaw));
    const cp = Math.cos(deg(pitch)), sp = Math.sin(deg(pitch));
    const dir = norm([sy * cp, sp, -cy * cp]);
    const forward = [-dir[0], -dir[1], -dir[2]];
    const upHint = Math.abs(sp) > 0.9999 ? [-sy, 0, cy] : [0, 1, 0];
    const right = norm(cross(forward, upHint));
    const up = norm(cross(right, forward));
    return { dir, forward, right, up };
  }
  var NON_RENDERED_TYPES = /* @__PURE__ */ new Set(["locator", "null_object", "bounding_box", "armature", "armature_bone"]);
  function renderableElements() {
    const out = [];
    for (const el of Project.elements) {
      if (el.visibility === false) continue;
      if (NON_RENDERED_TYPES.has(el.type)) continue;
      if (!el.mesh || !el.mesh.geometry) continue;
      out.push(el);
    }
    return out;
  }
  function projectBounds(basis, elements, extraObjects = []) {
    const scene = Canvas.scene || window.scene;
    scene.updateMatrixWorld(true);
    const b = { umin: Infinity, umax: -Infinity, vmin: Infinity, vmax: -Infinity, dmin: Infinity, dmax: -Infinity, origin: { u: 0, v: 0, d: 0 }, any: false };
    const corner = new THREE.Vector3();
    const addPoint = (p) => {
      const v = [p.x, p.y, p.z];
      const u = dot(v, basis.right), w = dot(v, basis.up), d = dot(v, basis.forward);
      if (u < b.umin) b.umin = u;
      if (u > b.umax) b.umax = u;
      if (w < b.vmin) b.vmin = w;
      if (w > b.vmax) b.vmax = w;
      if (d < b.dmin) b.dmin = d;
      if (d > b.dmax) b.dmax = d;
      b.any = true;
    };
    const addObject = (obj) => {
      obj.traverse?.((child) => {
        if (!child.isMesh || !child.geometry || child.visible === false) return;
        const geo = child.geometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        const bb = geo.boundingBox;
        if (!bb || bb.isEmpty()) return;
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z);
          corner.applyMatrix4(child.matrixWorld);
          addPoint(corner);
        }
      });
    };
    for (const el of elements) addObject(el.mesh);
    for (const obj of extraObjects) addObject(obj);
    if (!b.any) {
      b.umin = -8;
      b.umax = 8;
      b.vmin = 0;
      b.vmax = 16;
      b.dmin = -8;
      b.dmax = 8;
    }
    return b;
  }
  function snapScale(raw, mode, density) {
    if (!isFinite(raw) || raw <= 0) return 1;
    if (mode === "none") return raw;
    let step = mode === "integer" ? 1 : mode === "half" ? 0.5 : 1 / Math.max(1, density);
    if (raw >= step) return Math.floor(raw / step + 1e-9) * step;
    while (step > raw && step > 1 / 64) step /= 2;
    return step;
  }
  function fitFrame(bounds, opts) {
    const { width, height, padding } = opts;
    const availW = Math.max(1, width - 2 * padding);
    const availH = Math.max(1, height - 2 * padding);
    const o = bounds.origin;
    const originInside = o.u >= bounds.umin - 1e-6 && o.u <= bounds.umax + 1e-6;
    const anchor = opts.anchor === "auto" ? originInside ? "origin" : "bounds" : opts.anchor;
    const extLeft = o.u - bounds.umin, extRight = bounds.umax - o.u;
    const extW = anchor === "origin" ? 2 * Math.max(extLeft, extRight) : bounds.umax - bounds.umin;
    const extH = bounds.vmax - bounds.vmin;
    let ppu = opts.pixels_per_unit;
    if (!ppu) {
      const raw = Math.min(availW / Math.max(extW, 1e-6), availH / Math.max(extH, 1e-6));
      ppu = snapScale(raw, opts.scale_snap, opts.texel_density);
    }
    const needW = Math.ceil(extW * ppu) + 2 * padding;
    const needH = Math.ceil(extH * ppu) + 2 * padding;
    const clipped = needW > width + 1e-6 || needH > height + 1e-6;
    let cv = anchor === "center" ? (bounds.vmin + bounds.vmax) / 2 : bounds.vmin + (height - padding - height / 2) / ppu;
    let cu;
    if (anchor === "origin") {
      cu = o.u;
    } else {
      cu = (bounds.umin + bounds.umax) / 2;
    }
    let px = (o.u - cu) * ppu + width / 2;
    let py = height / 2 - (o.v - cv) * ppu;
    const sx = Math.round(px) - px, sy = Math.round(py) - py;
    cu -= sx / ppu;
    cv += sy / ppu;
    px = Math.round(px);
    py = Math.round(py);
    return {
      width,
      height,
      pixels_per_unit: ppu,
      cu,
      cv,
      pivot: [px, py],
      anchor,
      clipped,
      required_size: [needW, needH]
    };
  }
  function buildOrthoCamera(basis, frame, bounds) {
    const ppu = frame.pixels_per_unit;
    const halfW = frame.width / (2 * ppu), halfH = frame.height / (2 * ppu);
    const depthSpan = Math.max(bounds.dmax - bounds.dmin, 1);
    const dist2 = depthSpan + 64;
    const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.5, dist2 + depthSpan + 128);
    const target = new THREE.Vector3(
      basis.right[0] * frame.cu + basis.up[0] * frame.cv + basis.forward[0] * bounds.dmin,
      basis.right[1] * frame.cu + basis.up[1] * frame.cv + basis.forward[1] * bounds.dmin,
      basis.right[2] * frame.cu + basis.up[2] * frame.cv + basis.forward[2] * bounds.dmin
    );
    cam.position.set(target.x + basis.dir[0] * dist2, target.y + basis.dir[1] * dist2, target.z + basis.dir[2] * dist2);
    cam.up.set(basis.up[0], basis.up[1], basis.up[2]);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    return cam;
  }
  function textureTexelDensity() {
    const values = [];
    for (const tex of Texture.all) {
      try {
        const uvW = tex.getUVWidth?.() || Project.texture_width || tex.width;
        if (tex.width > 0 && uvW > 0) values.push(tex.width / uvW);
      } catch {
      }
    }
    if (!values.length) return 1;
    values.sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return Math.max(1, Math.round(median * 1e3) / 1e3);
  }

  // plugin/src/pixelart/render.ts
  var ctx = null;
  function getContext(w, h) {
    if (ctx && ctx.renderer.getContext()?.isContextLost?.()) {
      try {
        ctx.rt.dispose();
        ctx.renderer.dispose();
      } catch {
      }
      ctx = null;
    }
    if (!ctx) {
      const canvas = document.createElement("canvas");
      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: false,
        // pixel art: no MSAA, we supersample ourselves
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance"
      });
      renderer.setPixelRatio(1);
      renderer.autoClear = true;
      renderer.sortObjects = true;
      const rt = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: true,
        stencilBuffer: false
      });
      ctx = { renderer, canvas, rt, w, h };
    }
    if (ctx.w !== w || ctx.h !== h) {
      ctx.renderer.setSize(w, h, false);
      ctx.rt.setSize(w, h);
      ctx.w = w;
      ctx.h = h;
    }
    return ctx;
  }
  var GEO_VERT = `
varying vec3 vNormal; varying vec2 vUv; varying float vDepth;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
  var GEO_FRAG = `
precision highp float;
uniform sampler2D map; uniform float hasMap; uniform float depthNear; uniform float depthFar;
varying vec3 vNormal; varying vec2 vUv; varying float vDepth;
void main() {
  if (hasMap > 0.5) {
    vec4 c = texture2D(map, vUv);
    if (c.a < 0.01) discard;
  }
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float d = clamp((vDepth - depthNear) / max(depthFar - depthNear, 1e-4), 0.0, 1.0);
  float scaled = d * 255.0;
  float hi = floor(scaled) / 255.0;
  float lo = fract(scaled);
  gl_FragColor = vec4(n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, hi, lo);
}`;
  var geoMaterials = /* @__PURE__ */ new WeakMap();
  function mapOf(material) {
    return material?.uniforms?.map?.value ?? material?.uniforms?.t0?.value ?? material?.map ?? null;
  }
  var ID_FRAG = `
precision highp float;
uniform sampler2D map; uniform float hasMap; uniform vec3 idColor;
varying vec2 vUv;
void main() {
  if (hasMap > 0.5) {
    vec4 c = texture2D(map, vUv);
    if (c.a < 0.01) discard;
  }
  gl_FragColor = vec4(idColor, 1.0);
}`;
  var ID_VERT = `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
  var idMaterials = /* @__PURE__ */ new WeakMap();
  function idMaterialFor(original, id) {
    if (!original) return original;
    let mat = idMaterials.get(original);
    const map = mapOf(original);
    if (!mat) {
      mat = new THREE.ShaderMaterial({
        uniforms: { map: { value: map }, hasMap: { value: map ? 1 : 0 }, idColor: { value: new THREE.Vector3() } },
        vertexShader: ID_VERT,
        fragmentShader: ID_FRAG,
        side: original.side ?? THREE.FrontSide,
        transparent: false,
        blending: THREE.NoBlending,
        depthTest: true,
        depthWrite: true
      });
      idMaterials.set(original, mat);
    }
    if (mat.uniforms.map.value !== map) {
      mat.uniforms.map.value = map;
      mat.uniforms.hasMap.value = map ? 1 : 0;
    }
    mat.side = original.side ?? THREE.FrontSide;
    mat.visible = original.visible !== false;
    return mat;
  }
  function partKeyOf(el) {
    const parent = el.parent;
    return parent && parent !== "root" && parent.uuid ? parent.uuid : el.uuid;
  }
  function geoMaterialFor(original, depthNear, depthFar) {
    if (!original) return original;
    let mat = geoMaterials.get(original);
    const map = mapOf(original);
    if (!mat) {
      mat = new THREE.ShaderMaterial({
        uniforms: {
          map: { value: map },
          hasMap: { value: map ? 1 : 0 },
          depthNear: { value: depthNear },
          depthFar: { value: depthFar }
        },
        vertexShader: GEO_VERT,
        fragmentShader: GEO_FRAG,
        side: original.side ?? THREE.FrontSide,
        transparent: false,
        blending: THREE.NoBlending,
        depthTest: true,
        depthWrite: true
      });
      geoMaterials.set(original, mat);
    }
    if (mat.uniforms.map.value !== map) {
      mat.uniforms.map.value = map;
      mat.uniforms.hasMap.value = map ? 1 : 0;
    }
    mat.uniforms.depthNear.value = depthNear;
    mat.uniforms.depthFar.value = depthFar;
    mat.side = original.side ?? THREE.FrontSide;
    mat.visible = original.visible !== false;
    return mat;
  }
  var unlitMaterials = /* @__PURE__ */ new WeakMap();
  function unlitMaterialFor(original) {
    if (!original || original.isShaderMaterial) return original;
    let mat = unlitMaterials.get(original);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        map: original.map ?? null,
        color: original.color ? original.color.clone() : 16777215,
        side: original.side ?? THREE.FrontSide,
        alphaTest: original.alphaTest ?? 0.01,
        transparent: original.transparent ?? false
      });
      unlitMaterials.set(original, mat);
    }
    if (mat.map !== (original.map ?? null)) {
      mat.map = original.map ?? null;
      mat.needsUpdate = true;
    }
    if (original.color) mat.color.copy(original.color);
    mat.side = original.side ?? THREE.FrontSide;
    mat.visible = original.visible !== false;
    return mat;
  }
  function shadedMaterials() {
    const out = [];
    const push = (m) => {
      if (m && m.uniforms && !out.includes(m)) out.push(m);
    };
    for (const tex of Texture.all) {
      try {
        push(tex.getOwnMaterial?.());
      } catch {
      }
      try {
        push(tex.getMaterial?.());
      } catch {
      }
    }
    (Canvas.emptyMaterials || []).forEach(push);
    (Canvas.coloredSolidMaterials || []).forEach(push);
    push(Canvas.monochromaticSolidMaterial);
    push(Canvas.layered_material);
    return out;
  }
  function withShading(shade, fn) {
    const mats = shadedMaterials();
    const saved = mats.map((m) => ({
      m,
      shade: m.uniforms.SHADE?.value,
      light: m.uniforms.LIGHTCOLOR?.value?.clone?.(),
      brightness: m.uniforms.BRIGHTNESS?.value
    }));
    for (const m of mats) {
      if (m.uniforms.SHADE) m.uniforms.SHADE.value = shade;
      if (m.uniforms.LIGHTCOLOR?.value?.setRGB) m.uniforms.LIGHTCOLOR.value.setRGB(1, 1, 1);
      if (m.uniforms.BRIGHTNESS) m.uniforms.BRIGHTNESS.value = 1;
    }
    try {
      fn();
    } finally {
      for (const s of saved) {
        if (s.m.uniforms.SHADE && s.shade !== void 0) s.m.uniforms.SHADE.value = s.shade;
        if (s.light && s.m.uniforms.LIGHTCOLOR?.value?.copy) s.m.uniforms.LIGHTCOLOR.value.copy(s.light);
        if (s.m.uniforms.BRIGHTNESS && s.brightness !== void 0) s.m.uniforms.BRIGHTNESS.value = s.brightness;
      }
    }
  }
  var NON_RENDERED_TYPES2 = /* @__PURE__ */ new Set(["locator", "null_object", "bounding_box", "armature", "armature_bone"]);
  function withCleanScene(includeReferenceModels, fn) {
    const restore = [];
    for (const el of Project.elements) {
      if (NON_RENDERED_TYPES2.has(el.type) && el.mesh && el.mesh.visible !== false) {
        const mesh = el.mesh;
        mesh.visible = false;
        restore.push(() => {
          mesh.visible = true;
        });
      }
    }
    if (!includeReferenceModels && typeof PreviewModel !== "undefined") {
      try {
        for (const model of PreviewModel.getActiveModels()) {
          const obj = model.model_3d;
          if (obj && obj.visible !== false) {
            obj.visible = false;
            restore.push(() => {
              obj.visible = true;
            });
          }
        }
      } catch {
      }
    }
    let highlighted = false;
    try {
      for (const el of Project.elements) {
        if (el.selected && el.preview_controller?.updateHighlight) {
          el.preview_controller.updateHighlight(el, void 0, true);
          highlighted = true;
        }
      }
    } catch {
    }
    try {
      Canvas.withoutGizmos(fn);
    } finally {
      restore.forEach((r) => r());
      if (highlighted) {
        try {
          Canvas.updateCubeHighlights();
        } catch {
        }
      }
    }
  }
  function readTarget(c, out) {
    c.renderer.readRenderTargetPixels(c.rt, 0, 0, c.w, c.h, out);
  }
  function renderInto(c, scene, camera, out) {
    c.renderer.setRenderTarget(c.rt);
    c.renderer.setClearColor(0, 0);
    c.renderer.clear(true, true, false);
    c.renderer.render(scene, camera);
    readTarget(c, out);
    c.renderer.setRenderTarget(null);
  }
  function renderPixelFrame(basis, frame, bounds, opts) {
    const S = Math.max(1, Math.min(8, Math.round(opts.supersample)));
    const W = frame.width, H = frame.height;
    const sw = W * S, sh = H * S;
    const c = getContext(sw, sh);
    const scene = Canvas.scene || window.scene;
    scene.updateMatrixWorld(true);
    const camera = buildOrthoCamera(basis, frame, bounds);
    const albedo = new Uint8Array(sw * sh * 4);
    const lit = new Uint8Array(sw * sh * 4);
    const geo = new Uint8Array(sw * sh * 4);
    const ids = new Uint8Array(sw * sh * 4);
    const depthNear = bounds.dmin - 2;
    const depthFar = bounds.dmax + 2;
    withCleanScene(opts.include_reference_models, () => {
      const swapped = [];
      const swapWith = (mesh, replace) => {
        if (!mesh || !mesh.isMesh || !mesh.material) return;
        const original = mesh.material;
        swapped.push({ mesh, material: original });
        mesh.material = Array.isArray(original) ? original.map(replace) : replace(original);
      };
      const restore = () => {
        for (const s of swapped) s.mesh.material = s.material;
        swapped.length = 0;
      };
      const extraMeshes = [];
      for (const obj of opts.extra_objects || []) obj.traverse?.((child) => {
        if (child.isMesh && child.visible !== false) extraMeshes.push(child);
      });
      try {
        for (const mesh of extraMeshes) swapWith(mesh, unlitMaterialFor);
        withShading(false, () => renderInto(c, scene, camera, albedo));
      } finally {
        restore();
      }
      withShading(true, () => renderInto(c, scene, camera, lit));
      const elements = renderableElements();
      try {
        for (const el of elements) swapWith(drawnObject(el), (m) => geoMaterialFor(m, depthNear, depthFar));
        for (const mesh of extraMeshes) swapWith(mesh, (m) => geoMaterialFor(m, depthNear, depthFar));
        renderInto(c, scene, camera, geo);
      } finally {
        restore();
      }
      const partIndex = /* @__PURE__ */ new Map();
      const idOf = (key) => {
        let id = partIndex.get(key);
        if (!id) {
          id = partIndex.size + 1;
          partIndex.set(key, id);
        }
        return id;
      };
      const hooked = [];
      const hook = (mesh, id) => {
        hooked.push({ mesh, before: mesh.onBeforeRender });
        const v = new THREE.Vector3((id >> 16 & 255) / 255, (id >> 8 & 255) / 255, (id & 255) / 255);
        mesh.onBeforeRender = (_r, _s, _c, _g, material) => {
          if (!material?.uniforms?.idColor) return;
          material.uniforms.idColor.value.copy(v);
          material.uniformsNeedUpdate = true;
        };
      };
      try {
        for (const el of elements) {
          const id = idOf(partKeyOf(el));
          const drawn = drawnObject(el);
          swapWith(drawn, (m) => idMaterialFor(m, id));
          hook(drawn, id);
        }
        let extraId = 1e6;
        for (const mesh of extraMeshes) {
          const id = extraId++;
          swapWith(mesh, (m) => idMaterialFor(m, id));
          hook(mesh, id);
        }
        renderInto(c, scene, camera, ids);
      } finally {
        restore();
        for (const h of hooked) h.mesh.onBeforeRender = h.before;
      }
    });
    return downsample(albedo, lit, geo, ids, sw, sh, S, W, H, opts, depthNear, depthFar);
  }
  function sampleOrder(S) {
    const list = [];
    const c = (S - 1) / 2;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) list.push([x, y]);
    list.sort((a, b) => (a[0] - c) ** 2 + (a[1] - c) ** 2 - ((b[0] - c) ** 2 + (b[1] - c) ** 2));
    return list;
  }
  function downsample(albedo, lit, geo, ids, sw, sh, S, W, H, opts, depthNear, depthFar) {
    const out = {
      width: W,
      height: H,
      alpha: new Uint8Array(W * H),
      albedo: new Uint8ClampedArray(W * H * 3),
      lit: new Uint8ClampedArray(W * H * 3),
      normal: new Float32Array(W * H * 3),
      depth: new Float32Array(W * H),
      coverage: new Float32Array(W * H),
      part: new Uint32Array(W * H)
    };
    const order = sampleOrder(S);
    const total = S * S;
    const threshold = Math.max(0.01, Math.min(1, opts.alpha_threshold));
    const counts = /* @__PURE__ */ new Map();
    const rgb = [0, 0, 0];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        counts.clear();
        let covered = 0;
        let chosen = -1;
        for (let k = 0; k < order.length; k++) {
          const sx = x * S + order[k][0];
          const sy = y * S + order[k][1];
          const row = sh - 1 - sy;
          const i = (row * sw + sx) * 4;
          const a2 = albedo[i + 3];
          if (a2 < 128) continue;
          covered++;
          if (opts.sampling === "center") {
            if (chosen < 0) chosen = i;
            continue;
          }
          let r = albedo[i], g = albedo[i + 1], b = albedo[i + 2];
          if (a2 < 255) {
            r = Math.min(255, Math.round(r * 255 / a2));
            g = Math.min(255, Math.round(g * 255 / a2));
            b = Math.min(255, Math.round(b * 255 / a2));
          }
          const key = r << 16 | g << 8 | b;
          const entry = counts.get(key);
          if (entry) entry.n++;
          else counts.set(key, { n: 1, k, i });
        }
        if (opts.sampling !== "center") {
          let best = null;
          for (const entry of counts.values()) {
            if (!best || entry.n > best.n || entry.n === best.n && entry.k < best.k) best = entry;
          }
          if (best) chosen = best.i;
        }
        const p = y * W + x;
        out.coverage[p] = covered / total;
        if (covered / total + 1e-9 < threshold || chosen < 0) {
          out.alpha[p] = 0;
          continue;
        }
        out.alpha[p] = 255;
        const a = albedo[chosen + 3];
        rgb[0] = albedo[chosen];
        rgb[1] = albedo[chosen + 1];
        rgb[2] = albedo[chosen + 2];
        if (a < 255 && a > 0) {
          for (let j = 0; j < 3; j++) rgb[j] = Math.min(255, Math.round(rgb[j] * 255 / a));
        }
        out.albedo[p * 3] = rgb[0];
        out.albedo[p * 3 + 1] = rgb[1];
        out.albedo[p * 3 + 2] = rgb[2];
        const la = lit[chosen + 3];
        let lr = lit[chosen], lg = lit[chosen + 1], lb = lit[chosen + 2];
        if (la < 255 && la > 0) {
          lr = Math.min(255, Math.round(lr * 255 / la));
          lg = Math.min(255, Math.round(lg * 255 / la));
          lb = Math.min(255, Math.round(lb * 255 / la));
        }
        out.lit[p * 3] = lr;
        out.lit[p * 3 + 1] = lg;
        out.lit[p * 3 + 2] = lb;
        const nx = geo[chosen] / 255 * 2 - 1;
        const ny = geo[chosen + 1] / 255 * 2 - 1;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        out.normal[p * 3] = nx;
        out.normal[p * 3 + 1] = ny;
        out.normal[p * 3 + 2] = nz;
        const d01 = (geo[chosen + 2] + geo[chosen + 3] / 255) / 255;
        out.depth[p] = depthNear + d01 * (depthFar - depthNear);
        out.part[p] = ids[chosen + 3] ? ids[chosen] << 16 | ids[chosen + 1] << 8 | ids[chosen + 2] : 0;
      }
    }
    return out;
  }

  // plugin/src/handlers/reference.ts
  async function loadImage(params) {
    let src;
    if (params.image_data) src = String(params.image_data).startsWith("data:") ? params.image_data : `data:image/png;base64,${params.image_data}`;
    else if (params.image) src = "file:///" + encodeURI(String(params.image).replace(/\\/g, "/")).replace(/#/g, "%23");
    else fail('Pass "image": an absolute path to the reference picture (png/jpg/webp), or "image_data".');
    const img = await new Promise((resolve, reject) => {
      const el = new window.Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not load the reference image "${params.image ?? "image_data"}". Check the path (absolute, png/jpg/webp).`));
      el.src = src;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx2 = canvas.getContext("2d");
    ctx2.drawImage(img, 0, 0);
    return { data: ctx2.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
  }
  function referenceMask(img, params) {
    const { data, width: W, height: H } = img;
    const mask = new Uint8Array(W * H);
    let hasAlpha = false;
    for (let i = 3; i < data.length; i += 4 * 7) if (data[i] < 250) {
      hasAlpha = true;
      break;
    }
    let bg = [255, 255, 255];
    let bgLabel = "transparent";
    if (!hasAlpha) {
      if (params.background) {
        const c = window.tinycolor(params.background).toRgb();
        bg = [c.r, c.g, c.b];
      } else {
        const corners = [0, W - 1, (H - 1) * W, H * W - 1].map((p) => [data[p * 4], data[p * 4 + 1], data[p * 4 + 2]]);
        bg = [0, 1, 2].map((j) => Math.round(corners.reduce((s, c) => s + c[j], 0) / 4));
      }
      bgLabel = `rgb(${bg.join(",")})`;
    }
    const tol = (params.tolerance ?? 40) * 3;
    const box = { x0: W, y0: H, x1: -1, y1: -1 };
    let area = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const fg = hasAlpha ? data[i + 3] >= 128 : Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) > tol;
      if (!fg) continue;
      mask[y * W + x] = 1;
      area++;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
    }
    if (!area) fail('The reference image has no foreground \u2014 it looks like plain background. Pass "background" (its colour) and/or a lower "tolerance".');
    return { mask, box, area, background: bgLabel };
  }
  function renderModel(params, size) {
    const v = resolveView(params.view ?? "front", params.yaw, params.pitch);
    const basis = viewBasis(v.yaw, v.pitch);
    const elements = renderableElements();
    if (!elements.length) fail("The model has no visible cubes or meshes to compare.");
    const bounds = projectBounds(basis, elements);
    const frame = fitFrame(bounds, { width: size, height: size, padding: 4, scale_snap: "none", texel_density: 1, anchor: "center" });
    const buf = renderPixelFrame(basis, frame, bounds, { supersample: 2, alpha_threshold: 0.5, sampling: "center", include_reference_models: false });
    const box = { x0: size, y0: size, x1: -1, y1: -1 };
    let area = 0;
    for (let y = 0; y < buf.height; y++) for (let x = 0; x < buf.width; x++) {
      if (!buf.alpha[y * buf.width + x]) continue;
      area++;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
    }
    if (!area) fail("The model rendered empty from this angle.");
    return { buf, basis, frame, box, area, yaw: v.yaw, pitch: v.pitch, name: v.name };
  }
  function fitMapper(model, ref) {
    const s = (ref.y1 - ref.y0 + 1) / (model.y1 - model.y0 + 1);
    const mcx = (model.x0 + model.x1 + 1) / 2, rcx = (ref.x0 + ref.x1 + 1) / 2;
    return { s, map: (x, y) => [rcx + (x - mcx) * s, ref.y0 + (y - model.y0) * s] };
  }
  register("compare_reference", async (params) => {
    requireProject();
    const img = await loadImage(params);
    const ref = referenceMask(img, params);
    const size = clampInt(params.resolution ?? 384, 64, 1024);
    const model = renderModel(params, size);
    const { s, map } = fitMapper(model.box, ref.box);
    const margin = Math.round((ref.box.y1 - ref.box.y0) * 0.1);
    const cx0 = Math.max(0, ref.box.x0 - margin), cy0 = Math.max(0, ref.box.y0 - margin);
    const cx1 = Math.min(img.width - 1, ref.box.x1 + margin), cy1 = Math.min(img.height - 1, ref.box.y1 + margin);
    const CW = cx1 - cx0 + 1, CH = cy1 - cy0 + 1;
    const mm = new Uint8Array(CW * CH);
    const mcx = (model.box.x0 + model.box.x1 + 1) / 2, rcx = (ref.box.x0 + ref.box.x1 + 1) / 2;
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const mx = Math.floor(mcx + (cx0 + x + 0.5 - rcx) / s);
      const my = Math.floor(model.box.y0 + (cy0 + y + 0.5 - ref.box.y0) / s);
      if (mx < 0 || my < 0 || mx >= model.buf.width || my >= model.buf.height) continue;
      if (model.buf.alpha[my * model.buf.width + mx]) mm[y * CW + x] = 1;
    }
    let inter = 0, union = 0;
    const bands = clampInt(params.bands ?? 8, 2, 24);
    const bandStats = Array.from({ length: bands }, () => ({ m: 0, r: 0, rows: 0, mMin: Infinity, mMax: -Infinity, rMin: Infinity, rMax: -Infinity }));
    const rH = ref.box.y1 - ref.box.y0 + 1;
    const out = new Uint8ClampedArray(CW * CH * 4);
    for (let y = 0; y < CH; y++) {
      const ry = cy0 + y;
      const band = ry >= ref.box.y0 && ry <= ref.box.y1 ? Math.min(bands - 1, Math.floor((ry - ref.box.y0) / rH * bands)) : -1;
      for (let x = 0; x < CW; x++) {
        const a = mm[y * CW + x], b = ref.mask[ry * img.width + cx0 + x];
        if (a && b) inter++;
        if (a || b) union++;
        if (band >= 0) {
          const st = bandStats[band];
          if (a) {
            st.m++;
            st.mMin = Math.min(st.mMin, x);
            st.mMax = Math.max(st.mMax, x);
          }
          if (b) {
            st.r++;
            st.rMin = Math.min(st.rMin, x);
            st.rMax = Math.max(st.rMax, x);
          }
        }
        const o = (y * CW + x) * 4;
        const col = a && b ? [150, 150, 150] : a ? [230, 60, 50] : b ? [60, 120, 230] : [255, 255, 255];
        out[o] = col[0];
        out[o + 1] = col[1];
        out[o + 2] = col[2];
        out[o + 3] = 255;
      }
      if (band >= 0) bandStats[band].rows++;
    }
    const iou = union ? inter / union : 0;
    const bandReport = bandStats.map((st, i) => {
      const from = Math.round(i / bands * 100), to = Math.round((i + 1) / bands * 100);
      const mw = st.rows ? st.m / st.rows : 0, rw = st.rows ? st.r / st.rows : 0;
      const mc2 = isFinite(st.mMin) ? (st.mMin + st.mMax) / 2 : null, rc = isFinite(st.rMin) ? (st.rMin + st.rMax) / 2 : null;
      return {
        band: `${from}-${to}% from top`,
        model_width_px: +mw.toFixed(1),
        reference_width_px: +rw.toFixed(1),
        width_diff_pct: rw ? Math.round((mw - rw) / rw * 100) : null,
        center_shift_px: mc2 != null && rc != null ? Math.round(mc2 - rc) : null
      };
    });
    const unitsPerRefPx = 1 / (model.frame.pixels_per_unit * s);
    const advice = [];
    for (const b of bandReport) {
      if (b.width_diff_pct == null || Math.abs(b.width_diff_pct) < (params.threshold ?? 12)) continue;
      const du = (b.model_width_px - b.reference_width_px) * unitsPerRefPx;
      advice.push(`${b.band}: model is ${Math.abs(b.width_diff_pct)}% ${b.width_diff_pct > 0 ? "WIDER" : "NARROWER"} (~${Math.abs(du).toFixed(1)} units total width) than the reference.`);
    }
    for (const b of bandReport) {
      if (b.center_shift_px != null && Math.abs(b.center_shift_px * unitsPerRefPx) > 1.5) {
        advice.push(`${b.band}: model mass sits ${(Math.abs(b.center_shift_px) * unitsPerRefPx).toFixed(1)} units ${b.center_shift_px > 0 ? "right" : "left"} of the reference (image space).`);
      }
    }
    const mAspect = (model.box.x1 - model.box.x0 + 1) / (model.box.y1 - model.box.y0 + 1);
    const rAspect = (ref.box.x1 - ref.box.x0 + 1) / rH;
    const panel = document.createElement("canvas");
    panel.width = CW * 3 + 8;
    panel.height = CH;
    const pctx = panel.getContext("2d");
    pctx.fillStyle = "#ffffff";
    pctx.fillRect(0, 0, panel.width, panel.height);
    const refCanvas = document.createElement("canvas");
    refCanvas.width = img.width;
    refCanvas.height = img.height;
    refCanvas.getContext("2d").putImageData(new window.ImageData(img.data, img.width, img.height), 0, 0);
    pctx.drawImage(refCanvas, cx0, cy0, CW, CH, 0, 0, CW, CH);
    const mc = document.createElement("canvas");
    mc.width = model.buf.width;
    mc.height = model.buf.height;
    const mctx = mc.getContext("2d");
    const mimg = mctx.createImageData(mc.width, mc.height);
    for (let i = 0; i < mc.width * mc.height; i++) {
      mimg.data[i * 4] = model.buf.lit[i * 3];
      mimg.data[i * 4 + 1] = model.buf.lit[i * 3 + 1];
      mimg.data[i * 4 + 2] = model.buf.lit[i * 3 + 2];
      mimg.data[i * 4 + 3] = model.buf.alpha[i] ? 255 : 0;
    }
    mctx.putImageData(mimg, 0, 0);
    pctx.imageSmoothingEnabled = false;
    const [dx, dy] = map(0, 0);
    pctx.drawImage(mc, 0, 0, mc.width, mc.height, CW + 4 + (dx - cx0), dy - cy0, mc.width * s, mc.height * s);
    const oc = document.createElement("canvas");
    oc.width = CW;
    oc.height = CH;
    oc.getContext("2d").putImageData(new window.ImageData(out, CW, CH), 0, 0);
    pctx.drawImage(oc, CW * 2 + 8, 0);
    let image = panel.toDataURL("image/png");
    if (panel.height > 640) {
      const k = 640 / panel.height;
      const small = document.createElement("canvas");
      small.width = Math.round(panel.width * k);
      small.height = 640;
      small.getContext("2d").drawImage(panel, 0, 0, small.width, small.height);
      image = small.toDataURL("image/png");
    }
    return {
      view: { name: model.name, yaw: model.yaw, pitch: model.pitch },
      iou: +iou.toFixed(3),
      aspect_ratio: { model: +mAspect.toFixed(3), reference: +rAspect.toFixed(3) },
      reference_background: ref.background,
      bands: bandReport,
      advice: advice.length ? advice : ["Silhouette widths are within the threshold in every band."],
      legend: "Image: reference | model (fitted to the reference height, centred) | overlay \u2014 grey both, RED model only (too much), BLUE reference only (missing).",
      note: "Fitting is by height, so the score measures PROPORTIONS, not absolute size. Match the reference's camera angle with view/yaw/pitch (front = facing the viewer). IoU above ~0.85 is a close silhouette.",
      __image: image
    };
  });
  register("project_reference", async (params) => {
    requireProject();
    const img = await loadImage(params);
    const ref = referenceMask(img, params);
    const size = clampInt(params.resolution ?? 512, 64, 1024);
    const model = renderModel(params, size);
    const { map } = fitMapper(model.box, ref.box);
    const { basis, frame, buf } = model;
    const ppu = frame.pixels_per_unit;
    const toPixel = (p) => {
      const u = dot(p, basis.right), v = dot(p, basis.up);
      return [(u - frame.cu) * ppu + frame.width / 2, frame.height / 2 - (v - frame.cv) * ppu];
    };
    const minFacing = params.min_facing ?? 0.15;
    const bvh = new TriangleBVH(surfaceFaces(Project.elements.filter((e) => isSurfaceElement(e) && e.visibility !== false)));
    const toCam = basis.dir;
    const ids = Array.isArray(params.elements) && params.elements.length ? params.elements : ["*"];
    const elements = [...new Set(ids.flatMap((id) => collectSurfaceElements(id, "project_reference")))];
    const faces = surfaceFaces(elements);
    if (!faces.length) fail("No textured faces to project onto. Unwrap first (unwrap_mesh).");
    const byTex = /* @__PURE__ */ new Map();
    for (const f of faces) {
      if (dot(f.normal, basis.dir) < minFacing) continue;
      if (!byTex.has(f.tex)) byTex.set(f.tex, []);
      byTex.get(f.tex).push(f);
    }
    if (!byTex.size) fail("No face points toward this camera. Pick the view the reference was drawn from (view/yaw/pitch).");
    const textures = [...byTex.keys()];
    let painted = 0, hidden = 0, outside = 0;
    const opacity = Math.max(0, Math.min(1, params.opacity ?? 1));
    Undo.initEdit({ textures, bitmap: true });
    try {
      for (const [tex, list] of byTex) {
        const target = paintTarget(tex, params.layer);
        const outImg = target.ctx.getImageData(0, 0, target.canvas.width, target.canvas.height);
        const [ox, oy] = target.offset;
        for (const face of list) {
          forEachTexel(face, (x, y, w) => {
            const [px, py] = toPixel(w);
            const ix = Math.floor(px), iy = Math.floor(py);
            if (ix < 0 || iy < 0 || ix >= buf.width || iy >= buf.height) {
              outside++;
              return;
            }
            const n = face.normal;
            if (bvh.occluded([w[0] + n[0] * 0.02, w[1] + n[1] * 0.02, w[2] + n[2] * 0.02], toCam, 1e4)) {
              hidden++;
              return;
            }
            const [rx, ry] = map(px, py);
            const rxi = Math.floor(rx), ryi = Math.floor(ry);
            if (rxi < 0 || ryi < 0 || rxi >= img.width || ryi >= img.height || !ref.mask[ryi * img.width + rxi]) {
              outside++;
              return;
            }
            const si = (ryi * img.width + rxi) * 4;
            const tx = x - ox, ty = y - oy;
            if (tx < 0 || ty < 0 || tx >= outImg.width || ty >= outImg.height) return;
            const di = (ty * outImg.width + tx) * 4;
            for (let c = 0; c < 3; c++) outImg.data[di + c] = Math.round(outImg.data[di + c] * (1 - opacity) + img.data[si + c] * opacity);
            outImg.data[di + 3] = 255;
            painted++;
          }, "conservative");
        }
        target.ctx.putImageData(outImg, 0, 0);
        commitBitmap(tex);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit("MCP: Project reference", { textures, bitmap: true });
    UVEditor.vue?.updateTextureCanvas?.();
    return {
      view: { name: model.name, yaw: model.yaw, pitch: model.pitch },
      painted_texels: painted,
      hidden_texels: hidden,
      outside_reference_texels: outside,
      textures: textures.map((t) => t.name),
      layer: params.layer || void 0,
      note: 'Only texels visible from this camera were painted; back and occluded sides keep their colours \u2014 project again from "back"/"side" views with matching reference pictures, or paint them by hand. The reference is fitted by silhouette height like compare_reference, so run that first and fix the proportions. Then clean up with palette {action:"quantize"} and bake_texture.'
    };
  });

  // plugin/src/pixelart/sheet.ts
  function nextPow2(v) {
    let p = 1;
    while (p < v) p *= 2;
    return p;
  }
  function blit(dst, dstW, dstH, src, w, h, dx, dy, extrude) {
    for (let y = -extrude; y < h + extrude; y++) {
      const sy = Math.max(0, Math.min(h - 1, y));
      const ty = dy + y;
      if (ty < 0 || ty >= dstH) continue;
      for (let x = -extrude; x < w + extrude; x++) {
        const sx = Math.max(0, Math.min(w - 1, x));
        const tx = dx + x;
        if (tx < 0 || tx >= dstW) continue;
        const s = (sy * w + sx) * 4, d = (ty * dstW + tx) * 4;
        dst[d] = src[s];
        dst[d + 1] = src[s + 1];
        dst[d + 2] = src[s + 2];
        dst[d + 3] = src[s + 3];
      }
    }
  }
  function packSheet(frames, opts, breakOnTag = true) {
    if (!frames.length) throw new Error("No frames to pack");
    const cw = Math.max(...frames.map((f) => f.width));
    const ch = Math.max(...frames.map((f) => f.height));
    const cells = [];
    let row = 0, col = 0, maxCol = 0;
    let lastTag = frames[0].tag;
    const columns = opts.columns && opts.columns > 0 ? Math.round(opts.columns) : Infinity;
    for (const frame of frames) {
      if (breakOnTag && frame.tag !== lastTag && col > 0 || col >= columns) {
        row++;
        col = 0;
      }
      lastTag = frame.tag;
      cells.push({ frame, x: 0, y: 0, w: frame.width, h: frame.height, row, col });
      maxCol = Math.max(maxCol, col + 1);
      col++;
    }
    const rows = row + 1;
    const stride = cw + 2 * opts.extrude + opts.padding;
    const strideY = ch + 2 * opts.extrude + opts.padding;
    let width = 2 * opts.margin + maxCol * stride - opts.padding;
    let height = 2 * opts.margin + rows * strideY - opts.padding;
    if (opts.pot) {
      width = nextPow2(width);
      height = nextPow2(height);
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    const hasNormal = frames.some((f) => f.normal_rgba);
    const normal = hasNormal ? new Uint8ClampedArray(width * height * 4) : void 0;
    for (const cell of cells) {
      cell.x = opts.margin + opts.extrude + cell.col * stride;
      cell.y = opts.margin + opts.extrude + cell.row * strideY;
      blit(rgba, width, height, cell.frame.rgba, cell.frame.width, cell.frame.height, cell.x, cell.y, opts.extrude);
      if (normal && cell.frame.normal_rgba) blit(normal, width, height, cell.frame.normal_rgba, cell.frame.width, cell.frame.height, cell.x, cell.y, opts.extrude);
    }
    return { width, height, rgba, normal_rgba: normal, cells, columns: maxCol, rows };
  }
  function rgbaToCanvas(rgba, width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx2 = canvas.getContext("2d");
    const img = ctx2.createImageData(width, height);
    img.data.set(rgba);
    ctx2.putImageData(img, 0, 0);
    return canvas;
  }
  function rgbaToPngDataUrl(rgba, width, height) {
    return rgbaToCanvas(rgba, width, height).toDataURL("image/png");
  }
  function upscaledPreview(rgba, width, height, scale, checker = true) {
    const s = Math.max(1, Math.round(scale));
    const src = rgbaToCanvas(rgba, width, height);
    const canvas = document.createElement("canvas");
    canvas.width = width * s;
    canvas.height = height * s;
    const ctx2 = canvas.getContext("2d");
    if (checker) {
      const cell = Math.max(4, s * 4);
      for (let y = 0; y < canvas.height; y += cell) {
        for (let x = 0; x < canvas.width; x += cell) {
          ctx2.fillStyle = (x / cell + y / cell) % 2 === 0 ? "#d8d8d8" : "#bfbfbf";
          ctx2.fillRect(x, y, cell, cell);
        }
      }
    }
    ctx2.imageSmoothingEnabled = false;
    ctx2.drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  }
  function previewScaleFor(width, height, target = 384) {
    return Math.max(1, Math.min(16, Math.floor(target / Math.max(width, height))));
  }
  function writePng(path, dataUrl) {
    Blockbench.writeFile(path, { savetype: "image", content: dataUrl });
  }
  function writeText(path, content) {
    Blockbench.writeFile(path, { content });
  }
  function asepriteJson(sheet, meta, format = "hash") {
    const frames = format === "array" ? [] : {};
    const tags = [];
    const slices = [];
    let tagStart = 0;
    let lastTag = "";
    sheet.cells.forEach((cell, i) => {
      const f = cell.frame;
      const entry = {
        frame: { x: cell.x, y: cell.y, w: cell.w, h: cell.h },
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: cell.w, h: cell.h },
        sourceSize: { w: cell.w, h: cell.h },
        duration: Math.max(1, Math.round(f.duration_ms))
      };
      if (format === "array") frames.push({ filename: f.key, ...entry });
      else frames[f.key] = entry;
      if (f.tag !== lastTag) {
        if (lastTag) tags.push({ name: lastTag, from: tagStart, to: i - 1, direction: "forward" });
        lastTag = f.tag;
        tagStart = i;
      }
    });
    if (lastTag) tags.push({ name: lastTag, from: tagStart, to: sheet.cells.length - 1, direction: "forward" });
    const pivotKeys = sheet.cells.map((cell, i) => ({
      frame: i,
      bounds: { x: 0, y: 0, w: cell.w, h: cell.h },
      pivot: { x: cell.frame.pivot[0], y: cell.frame.pivot[1] }
    }));
    slices.push({ name: "pivot", color: "#0000ffff", keys: pivotKeys });
    return {
      frames,
      meta: {
        app: "https://github.com/BlockBenchMCP",
        version: meta.app_version,
        image: meta.image,
        format: "RGBA8888",
        size: { w: sheet.width, h: sheet.height },
        scale: "1",
        frameTags: tags,
        layers: [{ name: "sprite", opacity: 255, blendMode: "normal" }],
        slices,
        pixelart: {
          pixels_per_unit: meta.pixels_per_unit,
          frame_size: { w: meta.frame_size[0], h: meta.frame_size[1] },
          columns: sheet.columns,
          rows: sheet.rows,
          view: meta.view,
          directions: meta.directions,
          animations: meta.animations,
          style: meta.style,
          frames: sheet.cells.map((cell) => ({
            key: cell.frame.key,
            tag: cell.frame.tag,
            direction: cell.frame.direction,
            compass: cell.frame.compass,
            time: cell.frame.time,
            pivot: { x: cell.frame.pivot[0], y: cell.frame.pivot[1] },
            pivot_normalized: { x: cell.frame.pivot[0] / cell.w, y: cell.frame.pivot[1] / cell.h }
          })),
          ...meta.extra || {}
        }
      }
    };
  }

  // plugin/src/handlers/record.ts
  var rec = null;
  var MAX_FRAMES = 600;
  function hashFrame(d) {
    let h = 2166136261;
    for (let i = 0; i < d.length; i += 7) h = Math.imul(h ^ d[i], 16777619);
    return h >>> 0;
  }
  function captureFrame(label) {
    if (!rec || !Project) return false;
    const elements = renderableElements();
    const W = rec.size, H = rec.size;
    const out = new Uint8ClampedArray(W * H * 4);
    if (rec.background) for (let i = 0; i < W * H; i++) {
      out[i * 4] = rec.background[0];
      out[i * 4 + 1] = rec.background[1];
      out[i * 4 + 2] = rec.background[2];
      out[i * 4 + 3] = 255;
    }
    if (elements.length) {
      const basis = viewBasis(rec.yaw, rec.pitch);
      const bounds = projectBounds(basis, elements);
      const frame = fitFrame(bounds, { width: W, height: H, padding: Math.round(H * 0.05), pixels_per_unit: rec.ppu, scale_snap: "none", texel_density: 1, anchor: "origin" });
      const buf = renderPixelFrame(basis, frame, bounds, { supersample: 2, alpha_threshold: 0.5, sampling: "center", include_reference_models: false });
      for (let i = 0; i < W * H; i++) {
        if (!buf.alpha[i]) continue;
        out[i * 4] = buf.lit[i * 3];
        out[i * 4 + 1] = buf.lit[i * 3 + 1];
        out[i * 4 + 2] = buf.lit[i * 3 + 2];
        out[i * 4 + 3] = 255;
      }
    }
    const h = hashFrame(out);
    if (h === rec.lastHash) return false;
    rec.lastHash = h;
    if (rec.frames.length >= MAX_FRAMES) rec.frames.splice(1, 1);
    rec.frames.push(out);
    rec.labels.push(label);
    return true;
  }
  function stopRecording() {
    if (!rec) return;
    Blockbench.removeListener?.("finish_edit", rec.listener);
    rec = null;
  }
  register("record_build", async (params) => {
    const action = params.action;
    if (action === "start") {
      requireProject();
      if (rec) fail('Already recording \u2014 call record_build {action: "stop"} first (or "status").');
      const v = resolveView(params.view ?? "three_quarter", params.yaw, params.pitch);
      const size = clampInt(params.size ?? 256, 64, 1024);
      const heightUnits = Math.max(4, params.height_units ?? 48);
      const bg = params.background ? window.tinycolor(params.background).toRgb() : null;
      rec = {
        yaw: v.yaw,
        pitch: v.pitch,
        size,
        ppu: size * 0.85 / heightUnits,
        frames: [],
        labels: [],
        lastHash: 0,
        timer: null,
        listener: null,
        background: bg ? [bg.r, bg.g, bg.b] : null
      };
      rec.listener = (data) => {
        if (!rec || rec.timer) return;
        const label = data?.message || "edit";
        rec.timer = true;
        queueMicrotask(() => {
          if (!rec) return;
          rec.timer = null;
          try {
            captureFrame(label);
          } catch {
          }
        });
      };
      Blockbench.on("finish_edit", rec.listener);
      captureFrame("start");
      return { recording: true, view: v.name, size, pixels_per_unit: +rec.ppu.toFixed(3), note: `Every edit now adds a frame (fixed camera, ${heightUnits} units fit the height). Build the model, then call record_build {action: "stop", path}.` };
    }
    if (action === "frame") {
      if (!rec) fail("Not recording.");
      return { captured: captureFrame(params.label || "manual"), frames: rec.frames.length };
    }
    if (action === "status") {
      return rec ? { recording: true, frames: rec.frames.length, last: rec.labels.slice(-5) } : { recording: false };
    }
    if (action === "stop" || action === "cancel") {
      if (!rec) fail("Not recording.");
      const r = rec;
      Blockbench.removeListener?.("finish_edit", r.listener);
      try {
        captureFrame("end");
      } catch {
      }
      rec = null;
      if (action === "cancel") return { cancelled: true, frames: r.frames.length };
      if (!r.frames.length) fail("No frames were captured.");
      const fps = Math.max(1, Math.min(30, params.fps ?? 6));
      const holdMs = Math.max(0, (params.hold_last ?? 2) * 1e3);
      const W = r.size, H = r.size;
      const files = [];
      const GIFEnc = window.GIFEnc;
      if (params.path) {
        if (!GIFEnc) fail("This Blockbench build does not expose its GIF encoder (GIFEnc).");
        const gif = GIFEnc.GIFEncoder();
        r.frames.forEach((data, i) => {
          const palette = GIFEnc.quantize(data, 256, { format: "rgba4444", oneBitAlpha: true, clearAlphaThreshold: 127 });
          const index = GIFEnc.applyPalette(data, palette, "rgba4444");
          const last = i === r.frames.length - 1;
          gif.writeFrame(index, W, H, { palette, delay: last ? 1e3 / fps + holdMs : 1e3 / fps, transparent: !r.background, transparentIndex: 0, dispose: 2 });
        });
        gif.finish();
        Blockbench.writeFile(params.path, { savetype: "binary", content: gif.bytes() });
        files.push(params.path);
      }
      const pick = Math.min(12, r.frames.length);
      const idx = Array.from({ length: pick }, (_, i) => Math.round(i * (r.frames.length - 1) / Math.max(1, pick - 1)));
      const cols = Math.min(6, pick), rows = Math.ceil(pick / cols);
      const sheet = new Uint8ClampedArray(cols * W * rows * H * 4);
      idx.forEach((fi, n) => {
        const ox = n % cols * W, oy = Math.floor(n / cols) * H;
        const f = r.frames[fi];
        for (let y = 0; y < H; y++) sheet.set(f.subarray(y * W * 4, (y + 1) * W * 4), ((oy + y) * cols * W + ox) * 4);
      });
      return {
        frames: r.frames.length,
        fps,
        files: files.length ? files : void 0,
        steps: r.labels.slice(0, 60),
        __image: upscaledPreview(sheet, cols * W, rows * H, 1)
      };
    }
    fail('"action" must be start, frame, status, stop or cancel.');
  });

  // plugin/src/viewmode.ts
  async function withViewMode(mode, fn) {
    if (!mode) return fn();
    const select = BarItems.view_mode;
    if (!select?.options?.[mode]) fail(`Unknown view_mode "${mode}". Valid here: ${Object.keys(select?.options || {}).join(", ")}.`);
    const previous = select.value;
    if (previous === mode) return fn();
    select.change(mode);
    try {
      return await fn();
    } finally {
      select.change(previous);
    }
  }

  // plugin/src/handlers/camera.ts
  var ANGLE_PRESETS = ["initial", "top", "bottom", "south", "north", "east", "west", "isometric_right", "isometric_left", "true_isometric_right", "true_isometric_left"];
  var ISO_Y = 0.832;
  var ANGLE_DIRECTIONS = {
    initial: { dir: [-1, 0.5, -1] },
    top: { dir: [0, 1, 0], ortho: true },
    bottom: { dir: [0, -1, 0], ortho: true },
    north: { dir: [0, 0, -1], ortho: true },
    south: { dir: [0, 0, 1], ortho: true },
    east: { dir: [1, 0, 0], ortho: true },
    west: { dir: [-1, 0, 0], ortho: true },
    isometric_right: { dir: [-1, ISO_Y, -1], ortho: true },
    isometric_left: { dir: [1, ISO_Y, -1], ortho: true },
    true_isometric_right: { dir: [-1, 1.016, -1], ortho: true },
    true_isometric_left: { dir: [1, 1.016, -1], ortho: true }
  };
  var offscreen = null;
  function getScene2() {
    return Canvas.scene || window.scene;
  }
  function getOffscreenRenderer(width, height) {
    if (offscreen && offscreen.renderer.getContext()?.isContextLost?.()) {
      try {
        offscreen.renderer.dispose();
      } catch {
      }
      offscreen = null;
    }
    if (!offscreen) {
      const canvas = document.createElement("canvas");
      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance"
      });
      renderer.setPixelRatio(1);
      offscreen = { renderer, canvas };
    }
    offscreen.renderer.setSize(width, height, false);
    return offscreen.renderer;
  }
  function modelBounds(includeReferenceModels = false) {
    getScene2().updateMatrixWorld(true);
    const box = new THREE.Box3();
    let any = false;
    for (const el of Project.elements) {
      if (el.visibility === false || !el.mesh || !el.mesh.geometry) continue;
      if (!(el instanceof Cube) && !(el instanceof Mesh)) continue;
      if (el instanceof Mesh && el.getArmature?.()) el.mesh.geometry.computeBoundingBox();
      box.expandByObject(el.mesh);
      any = true;
    }
    if (includeReferenceModels && typeof PreviewModel !== "undefined") {
      for (const model of PreviewModel.getActiveModels()) {
        if (model.internal || model.model_3d.visible === false) continue;
        box.expandByObject(model.model_3d);
        any = true;
      }
    }
    if (!any) {
      box.set(new THREE.Vector3(-8, 0, -8), new THREE.Vector3(8, 16, 8));
    }
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    return { center: sphere.center, radius: Math.max(sphere.radius, 1), box };
  }
  function presetDirection(angle) {
    try {
      const presets = typeof DefaultCameraPresets !== "undefined" ? DefaultCameraPresets : [];
      const preset = presets.find((p) => p.id === angle);
      if (preset && Array.isArray(preset.position)) {
        const pos = new THREE.Vector3().fromArray(preset.position);
        const tgt = new THREE.Vector3().fromArray(preset.target || [0, 0, 0]);
        const dir = pos.sub(tgt);
        if (dir.lengthSq() > 1e-6) {
          return { dir: dir.normalize(), ortho: preset.projection === "orthographic" };
        }
      }
    } catch {
    }
    const fallback = ANGLE_DIRECTIONS[angle];
    if (!fallback) {
      fail(`Unknown angle preset "${angle}". Valid: view (current viewport), ${ANGLE_PRESETS.join(", ")}. Or pass an explicit "camera" {position, target}.`);
    }
    return { dir: new THREE.Vector3().fromArray(fallback.dir).normalize(), ortho: !!fallback.ortho };
  }
  function buildCamera(options, aspect) {
    const FOV = 45;
    if (options.camera) {
      const c = options.camera;
      const target = new THREE.Vector3().fromArray(c.target ?? [0, 8, 0]);
      const pos = new THREE.Vector3().fromArray(c.position);
      if (c.projection === "orthographic") {
        const dist3 = Math.max(pos.distanceTo(target), 1);
        const halfH = dist3 * Math.tan((c.fov ?? FOV) / 2 * Math.PI / 180);
        const cam3 = new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, 0.1, dist3 * 20 + 512);
        cam3.position.copy(pos);
        cam3.lookAt(target);
        cam3.updateProjectionMatrix();
        return cam3;
      }
      const cam2 = new THREE.PerspectiveCamera(c.fov ?? FOV, aspect, 0.1, 3e4);
      cam2.position.copy(pos);
      cam2.lookAt(target);
      cam2.updateProjectionMatrix();
      return cam2;
    }
    const angle = options.angle ?? "isometric_right";
    if (angle === "view") {
      const src = Preview.selected?.camera;
      if (!src) fail('No viewport is available for angle "view". Use an angle preset or an explicit camera.');
      const cam2 = src.clone();
      if (cam2.isPerspectiveCamera) {
        cam2.aspect = aspect;
      } else {
        const halfH = (cam2.top - cam2.bottom) / 2;
        cam2.left = -halfH * aspect;
        cam2.right = halfH * aspect;
      }
      cam2.updateProjectionMatrix();
      return cam2;
    }
    const { dir, ortho } = presetDirection(angle);
    const { center, radius } = modelBounds(options.include_reference_models === true);
    const up = Math.abs(dir.y) > 0.99 ? new THREE.Vector3(0, 0, dir.y > 0 ? -1 : 1) : new THREE.Vector3(0, 1, 0);
    const margin = 1.15;
    if (ortho) {
      const halfH = radius * margin;
      const cam2 = new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, 0.1, radius * 24 + 512);
      cam2.position.copy(center.clone().add(dir.clone().multiplyScalar(radius * 4 + 24)));
      cam2.up.copy(up);
      cam2.lookAt(center);
      cam2.updateProjectionMatrix();
      return cam2;
    }
    const dist2 = radius * margin / Math.sin(FOV / 2 * Math.PI / 180);
    const cam = new THREE.PerspectiveCamera(FOV, aspect, 0.1, dist2 + radius * 12 + 512);
    cam.position.copy(center.clone().add(dir.clone().multiplyScalar(dist2)));
    cam.up.copy(up);
    cam.lookAt(center);
    cam.updateProjectionMatrix();
    return cam;
  }
  function renderCoverage(renderer, width, height) {
    try {
      const gl = renderer.getContext();
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let visible = 0, sampled = 0;
      const step = Math.max(1, Math.floor(width * height / 4e4));
      for (let i = 0; i < width * height; i += step) {
        sampled++;
        if (pixels[i * 4 + 3] > 8) visible++;
      }
      return sampled ? visible / sampled : void 0;
    } catch {
      return void 0;
    }
  }
  function renderOffscreen(options, width, height) {
    const camera = buildCamera(options, width / height);
    const renderer = getOffscreenRenderer(width, height);
    if (options.background) {
      renderer.setClearColor(new THREE.Color(options.background), 1);
    } else {
      renderer.setClearAlpha(0);
    }
    const scene = getScene2();
    scene.updateMatrixWorld(true);
    let dataUrl = "";
    let coverage;
    Canvas.withoutGizmos(() => {
      renderer.render(scene, camera);
      coverage = renderCoverage(renderer, width, height);
      dataUrl = offscreen.canvas.toDataURL("image/png");
    });
    if (!dataUrl || dataUrl.length < 256) throw new Error("Offscreen render produced an empty image");
    return { image: dataUrl, coverage };
  }
  function takeScreenshotLegacy(options, width, height) {
    if (options.camera) {
      const preview = Screencam.NoAAPreview;
      preview.resize(width, height);
      preview.setProjectionMode(options.camera.projection === "orthographic");
      preview.camera.position.set(...options.camera.position);
      const target = options.camera.target ?? [0, 8, 0];
      preview.controls.target.set(...target);
      if (options.camera.fov) preview.setFOV(options.camera.fov);
      return new Promise((resolve) => {
        Canvas.withoutGizmos(() => {
          preview.render();
          resolve(preview.canvas.toDataURL("image/png"));
        });
      });
    }
    const angle = options.angle ?? "isometric_right";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Screenshot timed out after 20s")), 2e4);
      try {
        Screencam.advancedScreenshot(Preview.selected, {
          angle_preset: angle,
          resolution: [width, height],
          anti_aliasing: "ssaa",
          shading: options.shading !== false,
          show_gizmos: false
        }, (dataUrl) => {
          clearTimeout(timer);
          resolve(dataUrl);
        });
      } catch (err2) {
        clearTimeout(timer);
        reject(err2);
      }
    });
  }
  async function takeScreenshot(options = {}) {
    return (await takeScreenshotDetailed(options)).image;
  }
  async function takeScreenshotDetailed(options = {}) {
    requireProject();
    const res = options.resolution;
    const [width, height] = Array.isArray(res) ? [clampInt(res[0], 64, 1600), clampInt(res[1], 64, 1600)] : [clampInt(res ?? 960, 64, 1600), clampInt(res ?? 960, 64, 1600)];
    const angle = options.angle ?? (options.camera ? void 0 : "isometric_right");
    if (angle && angle !== "view" && !ANGLE_PRESETS.includes(angle)) {
      fail(`Unknown angle preset "${angle}". Valid: view (current viewport), ${ANGLE_PRESETS.join(", ")}. Or pass an explicit "camera" {position, target}.`);
    }
    const prevShading = settings.shading?.value;
    const flipShading = typeof options.shading === "boolean" && settings.shading && options.shading !== prevShading;
    if (flipShading) settings.shading.set(options.shading);
    try {
      try {
        return renderOffscreen(options, width, height);
      } catch (err2) {
        console.warn("[MCP] offscreen render failed, falling back to Screencam:", err2?.message || err2);
        return { image: await takeScreenshotLegacy(options, width, height) };
      }
    } finally {
      if (flipShading) settings.shading.set(prevShading);
    }
  }
  function emptyRenderDiagnosis(coverage) {
    const notes = [];
    const blankTextures = Texture.all.filter((t) => textureCoverage(t).fully_transparent).map((t) => t.name);
    if (blankTextures.length) {
      notes.push(`${blankTextures.length === Texture.all.length && Texture.all.length === 1 ? "The model texture is" : "These textures are"} FULLY TRANSPARENT: ${blankTextures.join(", ")}. Faces using them draw nothing \u2014 the model looks invisible in Blockbench and blank in screenshots. Paint it (paint_faces / paint_texture / generate_texture_template) or recreate it with a fill_color.`);
    }
    if (Texture.all.length) {
      let untextured = 0;
      for (const cube of Cube.all) {
        for (const fkey in cube.faces) {
          const face = cube.faces[fkey];
          if (face.enabled === false || face.texture === null) continue;
          if (!face.getTexture?.()) {
            untextured++;
            break;
          }
        }
      }
      if (untextured) {
        notes.push(`${untextured} cube(s) have faces with no texture assigned \u2014 those render plain WHITE, which is invisible against a white background. Use apply_texture, or pass "background" to capture_screenshot to see them.`);
      }
    }
    if (coverage !== void 0 && coverage <= 2e-3) {
      const visibleElements = Project.elements.filter((e) => e.visibility !== false && (e instanceof Cube || e instanceof Mesh)).length;
      if (!visibleElements) notes.push("The project has no visible cubes or meshes.");
      else if (!notes.length) notes.push('The render is empty although the model has visible geometry \u2014 the camera may be framed off the model. Try angle "isometric_right" or an explicit camera.');
    }
    return notes.length ? notes.join(" ") : void 0;
  }
  register("capture_screenshot", async (params) => {
    const shot = await withViewMode(params?.view_mode, () => takeScreenshotDetailed(params || {}));
    const warning = emptyRenderDiagnosis(shot.coverage);
    return {
      angle: params?.camera ? "custom" : params?.angle ?? "isometric_right",
      view_mode: params?.view_mode,
      coverage: shot.coverage !== void 0 ? Math.round(shot.coverage * 1e3) / 1e3 : void 0,
      warning,
      __image: shot.image
    };
  });
  register("capture_multi_view", async (params) => {
    const views = Array.isArray(params?.views) && params.views.length ? params.views.slice(0, 6) : ["north", "east", "top", "isometric_right"];
    const resolution = clampInt(params?.resolution ?? 480, 128, 800);
    const images = [];
    let minCoverage;
    for (const angle of views) {
      const shot = await takeScreenshotDetailed({ angle, resolution, background: params?.background, include_reference_models: params?.include_reference_models });
      images.push(shot.image);
      if (shot.coverage !== void 0) minCoverage = minCoverage === void 0 ? shot.coverage : Math.min(minCoverage, shot.coverage);
    }
    return {
      views,
      note: 'Images are in the same order as "views".',
      warning: emptyRenderDiagnosis(minCoverage),
      __images: images
    };
  });

  // plugin/src/handlers/animation.ts
  function requireAnimationSupport() {
    requireProject();
    if (!Format.animation_mode) {
      fail(`The current format "${Format.id}" does not support animations. Use "bedrock" (entity) or "free" format. bedrock_block and java_block are static geometry formats.`);
    }
  }
  function resolveAnimatableNode(id) {
    const node = resolveNode(id);
    if (!node.constructor.animator) {
      fail(`"${node.name}" is a ${node.type} and cannot be animated directly. In Blockbench, GROUPS are the animatable bones \u2014 put cubes in a group and animate the group. Use add_groups + update_elements(parent) to structure the model.`);
    }
    return node;
  }
  function ensureAnimateMode() {
    if (Mode.selected?.id !== "animate" && Modes.options.animate?.condition?.() !== false) {
      try {
        Modes.options.animate.select();
      } catch {
      }
    }
  }
  function describeKeyframe(kf) {
    const out = {
      uuid: kf.uuid,
      time: kf.time,
      channel: kf.channel,
      interpolation: kf.interpolation,
      values: kf.data_points[0] && kf.transform ? [kf.data_points[0].x, kf.data_points[0].y, kf.data_points[0].z] : void 0
    };
    if (kf.data_points.length > 1 && kf.transform) {
      out.post_values = [kf.data_points[1].x, kf.data_points[1].y, kf.data_points[1].z];
    }
    if (!kf.transform && kf.data_points[0]) {
      const dp = kf.data_points[0];
      out.data = { effect: dp.effect, locator: dp.locator, script: dp.script, file: dp.file };
    }
    if (kf.interpolation === "bezier") {
      out.bezier = {
        left_time: kf.bezier_left_time.slice(),
        left_value: kf.bezier_left_value.slice(),
        right_time: kf.bezier_right_time.slice(),
        right_value: kf.bezier_right_value.slice()
      };
    }
    return out;
  }
  function describeAnimation(anim, deep = false) {
    const out = {
      uuid: anim.uuid,
      name: anim.name,
      loop: anim.loop,
      length: anim.length,
      snapping: anim.snapping,
      override: anim.override,
      selected: anim.selected
    };
    if (anim.anim_time_update) out.anim_time_update = anim.anim_time_update;
    if (anim.blend_weight) out.blend_weight = anim.blend_weight;
    const animators = {};
    for (const key in anim.animators) {
      const animator = anim.animators[key];
      if (!animator.keyframes.length) continue;
      const label = key === "effects" ? "effects" : animator.name || key;
      animators[label] = deep ? {
        uuid: key,
        type: animator.type,
        keyframes: [...animator.keyframes].sort((a, b) => a.time - b.time).map(describeKeyframe)
      } : { uuid: key, type: animator.type, keyframe_count: animator.keyframes.length };
    }
    out.animators = animators;
    return out;
  }
  register("create_animation", (params) => {
    requireAnimationSupport();
    if (!params.name) fail('Pass a "name" for the animation (e.g. "animation.robot.walk").');
    const anim = new Animation({
      name: params.name,
      loop: ["once", "loop", "hold"].includes(params.loop) ? params.loop : params.loop === true ? "loop" : "once",
      length: params.length ?? 0,
      snapping: clampInt(params.snapping ?? (isHytaleFormat() ? 60 : 24), 10, 500),
      override: params.override === true,
      anim_time_update: params.anim_time_update || "",
      blend_weight: params.blend_weight || "",
      start_delay: params.start_delay || "",
      loop_delay: params.loop_delay || ""
    });
    Undo.initEdit({ animations: [] });
    anim.add(false);
    Undo.finishEdit("MCP: Create animation", { animations: [anim] });
    ensureAnimateMode();
    anim.select();
    return describeAnimation(anim);
  });
  register("list_animations", () => {
    requireProject();
    return Animation.all.map((a) => describeAnimation(a, false));
  });
  register("get_animation", (params) => {
    requireProject();
    return describeAnimation(resolveAnimation(params.id), true);
  });
  register("update_animation", (params) => {
    requireProject();
    const anim = resolveAnimation(params.id);
    Undo.initEdit({ animations: [anim] });
    const data = {};
    for (const key of ["name", "loop", "length", "snapping", "override", "anim_time_update", "blend_weight", "start_delay", "loop_delay"]) {
      if (params[key] !== void 0) data[key] = params[key];
    }
    anim.extend(data);
    anim.createUniqueName();
    let trailing;
    if (data.length != null && anim.length !== data.length) {
      anim.setLength(data.length);
      if (anim.length !== data.length) {
        anim.length = data.length;
        if (Animation.selected === anim) {
          try {
            Timeline.vue._data.animation_length = anim.length;
            BarItems.slider_animation_length.update();
          } catch {
          }
        }
      }
      trailing = [];
      for (const key in anim.animators) {
        for (const kf of anim.animators[key].keyframes) {
          if (kf.time > data.length + 1e-6) {
            trailing.push(`${anim.animators[key].name || key}.${kf.channel}@${Math.round(kf.time * 1e5) / 1e5}s`);
          }
        }
      }
    }
    Undo.finishEdit("MCP: Update animation", { animations: [anim] });
    Animator.preview();
    const out = describeAnimation(anim);
    if (trailing?.length) {
      out.warning = `${trailing.length} keyframe(s) now sit PAST the animation length ${data.length}s and will not play: ${trailing.slice(0, 10).join(", ")}${trailing.length > 10 ? ", \u2026" : ""}. Move them with edit_keyframes (set_time / time_offset / time_scale, "snap": false for exact times) or delete them.`;
    }
    return out;
  });
  register("delete_animation", (params) => {
    requireProject();
    const anim = resolveAnimation(params.id);
    const name = anim.name;
    anim.remove(true, false);
    return { deleted: name };
  });
  function normalizeValues(values, channel) {
    const def = channel === "scale" ? 1 : 0;
    if (values == null) return { x: def, y: def, z: def };
    if (typeof values === "number" || typeof values === "string") return { x: values, y: values, z: values };
    if (Array.isArray(values)) {
      if (values.length !== 3) fail(`Keyframe "values" must have 3 entries [x, y, z], got ${JSON.stringify(values)}`);
      return { x: values[0], y: values[1], z: values[2] };
    }
    fail(`Invalid keyframe values: ${JSON.stringify(values)}. Use [x,y,z] (numbers or Molang strings) or a single number.`);
  }
  function placeTime(requested, anim, snap) {
    return snap ? Timeline.snapTime(requested, anim) : requested;
  }
  function contentLength(anim) {
    const saved = anim.length;
    anim.length = 0;
    try {
      return anim.getMaxLength();
    } finally {
      anim.length = saved;
    }
  }
  function snapReport(moved, anim) {
    if (!moved.length) return void 0;
    return {
      snapping_fps: anim.snapping,
      moved: moved.map((m) => `${m.bone}.${m.channel} ${m.requested}s \u2192 ${Math.round(m.time * 1e5) / 1e5}s`),
      hint: `Times were quantised to the animation's ${anim.snapping} fps grid. Pass "snap": false to write exact times, or set the animation's "snapping" so your times land on the grid (update_animation).`
    };
  }
  register("set_keyframes", (params) => {
    requireAnimationSupport();
    const anim = resolveAnimation(params.animation);
    if (!Array.isArray(params.bones) || !params.bones.length) {
      fail('Pass "bones": [{bone, channel: rotation|position|scale, keyframes: [{time, values, interpolation?, post_values?, bezier?}], replace?}]');
    }
    ensureAnimateMode();
    anim.select();
    Undo.initEdit({ animations: [anim] });
    const summary = [];
    const moved = [];
    try {
      for (const boneDef of params.bones) {
        const node = resolveAnimatableNode(boneDef.bone);
        const animator = anim.getBoneAnimator(node);
        if (!animator) fail(`Could not create an animator for "${boneDef.bone}".`);
        const channel = boneDef.channel;
        if (!animator.channels[channel]) {
          fail(`Invalid channel "${channel}" for ${node.type} "${node.name}". Valid channels: ${Object.keys(animator.channels).join(", ")}`);
        }
        const snap = (boneDef.snap ?? params.snap) !== false;
        if (boneDef.replace) {
          [...animator[channel]].forEach((kf) => kf.remove());
        }
        const created = [];
        for (const kfDef of boneDef.keyframes || []) {
          if (typeof kfDef.time !== "number") fail('Each keyframe needs a numeric "time" in seconds.');
          const first = normalizeValues(kfDef.values, channel);
          const dataPoints = [first];
          if (kfDef.post_values != null) dataPoints.push(normalizeValues(kfDef.post_values, channel));
          const time = placeTime(kfDef.time, anim, (kfDef.snap ?? snap) !== false);
          if (Math.abs(time - kfDef.time) > 1e-9) {
            moved.push({ bone: node.name, channel, requested: kfDef.time, time });
          }
          const kf = animator.addKeyframe({
            time,
            channel,
            interpolation: kfDef.interpolation || "linear",
            uniform: kfDef.uniform,
            data_points: dataPoints
          });
          if (kfDef.bezier) {
            if (kfDef.bezier.left_time) kf.bezier_left_time.replace(kfDef.bezier.left_time);
            if (kfDef.bezier.left_value) kf.bezier_left_value.replace(kfDef.bezier.left_value);
            if (kfDef.bezier.right_time) kf.bezier_right_time.replace(kfDef.bezier.right_time);
            if (kfDef.bezier.right_value) kf.bezier_right_value.replace(kfDef.bezier.right_value);
            if (kfDef.bezier.linked != null) kf.bezier_linked = kfDef.bezier.linked;
          }
          kf.replaceOthers([]);
          created.push(kf);
        }
        animator.addToTimeline();
        const entry = {
          bone: node.name,
          channel,
          keyframes: created.length,
          times: created.map((kf) => Math.round(kf.time * 1e5) / 1e5)
        };
        const rest = channel === "rotation" ? node.rotation : channel === "position" ? null : null;
        if (rest && rest.some((v) => Math.abs(v) > 1e-6)) {
          entry.rest_rotation = rest.slice();
          entry.rest_note = `Bone "${node.name}" has a non-zero REST rotation ${JSON.stringify(rest.slice())}. Animation values ADD to it, so these keyframes are offsets from that pose, not absolute world angles.`;
        }
        summary.push(entry);
      }
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    anim.setLength(Math.max(anim.length, anim.getMaxLength()));
    Undo.finishEdit("MCP: Set keyframes", { animations: [anim] });
    Animator.preview();
    return { animation: anim.name, length: anim.length, bones: summary, snapped: snapReport(moved, anim) };
  });
  register("edit_keyframes", (params) => {
    requireAnimationSupport();
    const anim = resolveAnimation(params.animation);
    const range = params.time_range || [-Infinity, Infinity];
    const side = params.relative_to_playhead;
    if (side && side !== "before" && side !== "after") fail('relative_to_playhead must be "before" or "after".');
    const playhead = Number(params.playhead ?? Timeline.time ?? 0);
    const onSide = (t) => !side || (side === "before" ? t < playhead - 1e-6 : t > playhead + 1e-6);
    const targets = [];
    for (const key in anim.animators) {
      const animator = anim.animators[key];
      if (params.bone) {
        if (key === "effects") continue;
        const boneName = animator.name || "";
        const wanted = String(params.bone).toLowerCase();
        if (key !== params.bone && boneName.toLowerCase() !== wanted) continue;
      }
      for (const kf of animator.keyframes) {
        if (params.channel && kf.channel !== params.channel) continue;
        if (kf.time < range[0] - 1e-6 || kf.time > range[1] + 1e-6) continue;
        if (!onSide(kf.time)) continue;
        targets.push(kf);
      }
    }
    if (!targets.length) {
      fail(`No keyframes matched (bone: ${params.bone ?? "any"}, channel: ${params.channel ?? "any"}, time_range: ${JSON.stringify(params.time_range) ?? "all"}${side ? `, ${side} playhead ${playhead}s` : ""}). Use get_animation to inspect keyframes.`);
    }
    Undo.initEdit({ animations: [anim] });
    const snap = params.snap !== false;
    let deleted = 0;
    const moved = [];
    const retime = (kf, requested) => {
      const time = placeTime(requested, anim, snap);
      if (Math.abs(time - requested) > 1e-9) {
        moved.push({ bone: kf.animator?.name || "?", channel: kf.channel, requested, time });
      }
      kf.time = time;
    };
    for (const kf of targets) {
      if (params.delete === true) {
        kf.remove();
        deleted++;
        continue;
      }
      if (params.set_time != null) retime(kf, params.set_time);
      if (params.time_offset != null) retime(kf, kf.time + params.time_offset);
      if (params.time_scale != null) retime(kf, kf.time * params.time_scale);
      if (params.set_interpolation) kf.interpolation = params.set_interpolation;
      if (params.set_values) {
        const vals = normalizeValues(params.set_values, kf.channel);
        kf.set("x", vals.x);
        kf.set("y", vals.y);
        kf.set("z", vals.z);
      }
      if (params.value_multiplier != null) {
        for (const axis of ["x", "y", "z"]) {
          const current = kf.calc(axis);
          kf.set(axis, Math.round(current * params.value_multiplier * 1e4) / 1e4);
        }
      }
    }
    if (params.resize_to_content === true) anim.setLength(contentLength(anim));
    else anim.setLength(Math.max(anim.length, anim.getMaxLength()));
    Undo.finishEdit("MCP: Edit keyframes", { animations: [anim] });
    Animator.preview();
    return {
      affected: targets.length,
      deleted: deleted || void 0,
      animation: anim.name,
      length: anim.length,
      content_length: Math.round(contentLength(anim) * 1e5) / 1e5,
      snapped: snapReport(moved, anim)
    };
  });
  register("add_effect_keyframes", (params) => {
    requireAnimationSupport();
    const anim = resolveAnimation(params.animation);
    if (!Array.isArray(params.effects) || !params.effects.length) {
      fail('Pass "effects": [{channel: particle|sound|timeline, time, effect?, locator?, file?, script?}]');
    }
    Undo.initEdit({ animations: [anim] });
    if (!anim.animators.effects) anim.animators.effects = new EffectAnimator(anim);
    const animator = anim.animators.effects;
    for (const def of params.effects) {
      if (!["particle", "sound", "timeline"].includes(def.channel)) fail(`Invalid effect channel "${def.channel}". Valid: particle, sound, timeline.`);
      const dp = {};
      if (def.effect) dp.effect = def.effect;
      if (def.locator) dp.locator = def.locator;
      if (def.file) dp.file = def.file;
      if (def.script) dp.script = def.script;
      animator.addKeyframe({
        channel: def.channel,
        time: Timeline.snapTime(def.time ?? 0, anim),
        data_points: [dp]
      });
    }
    animator.addToTimeline();
    anim.setLength(Math.max(anim.length, anim.getMaxLength()));
    Undo.finishEdit("MCP: Add effect keyframes", { animations: [anim] });
    return { animation: anim.name, added: params.effects.length };
  });
  function placeholderPanel() {
    const panels = window.Panels || Interface?.Panels;
    return panels?.variable_placeholders?.inside_vue ?? null;
  }
  function processPlaceholderText(text) {
    const lines = {};
    for (const line of text.split("\n")) {
      let [key, val] = line.split(/=\s*(.+)/);
      if (val === void 0) continue;
      key = key.replace(/[\s;]/g, "").replace(/^v\./, "variable.").replace(/^q\./, "query.").replace(/^t\./, "temp.").replace(/^c\./, "context.");
      lines[key] = val.trim();
    }
    Animator.global_variable_lines = lines;
  }
  function placeholderLine(def) {
    const variable = def.variable;
    if (!variable || !/^[\w.]+$/.test(variable)) fail(`Placeholder needs a "variable" like "variable.attack_time" or "query.is_sneaking", got ${JSON.stringify(variable)}.`);
    const type = def.type || "value";
    const id = def.name || variable.replace(/^(variable|query|temp|context|v|q|t|c)\./, "");
    if (type === "value") {
      if (def.value === void 0) fail(`Placeholder "${variable}" of type "value" needs a "value" (number or Molang).`);
      return `${variable} = ${def.value}`;
    }
    if (type === "slider") {
      const args = [`'${id}'`];
      if (def.step != null || def.range) args.push(String(def.step ?? 1));
      if (def.range) args.push(String(def.range[0]), String(def.range[1]));
      return `${variable} = slider(${args.join(", ")})`;
    }
    if (type === "toggle") return `${variable} = toggle('${id}')`;
    if (type === "impulse") return `${variable} = impulse('${id}'${def.duration != null ? `, ${def.duration}` : ""})`;
    fail(`Unknown placeholder type "${type}". Valid: value, slider, toggle, impulse.`);
  }
  register("variable_placeholders", (params) => {
    requireProject();
    const vue = placeholderPanel();
    let text = params.text !== void 0 ? String(params.text) : Project.variable_placeholders || "";
    const added = [];
    for (const def of params.add || []) {
      const line = placeholderLine(def);
      const re = new RegExp(`^\\s*${def.variable.replace(/\./g, "\\.")}\\s*=.*$`, "m");
      text = re.test(text) ? text.replace(re, line) : text.replace(/[\n\s]+$/, "") + (text.trim() ? "\n" : "") + line;
      added.push(line);
    }
    const changedText = text !== (Project.variable_placeholders || "");
    if (changedText) {
      Project.variable_placeholders = text;
      processPlaceholderText(text);
      if (vue) {
        vue.text = text;
        vue.updateButtons();
        Project.variable_placeholder_buttons?.replace?.(vue.buttons);
      }
    }
    const unknown = [];
    if (params.values && typeof params.values === "object") {
      if (!vue) fail("The Variable Placeholders panel is not available, so slider/toggle values cannot be set.");
      for (const id in params.values) {
        const button = vue.buttons.find((b) => b.id === id);
        if (!button) {
          unknown.push(id);
          continue;
        }
        const v = Number(params.values[id]);
        button.value = button.type === "toggle" ? v ? 1 : 0 : Math.max(button.min ?? -Infinity, Math.min(button.max ?? Infinity, v));
      }
      Project.variable_placeholder_buttons?.replace?.(vue.buttons);
      if (unknown.length) fail(`No slider/toggle/impulse named ${unknown.map((u) => `"${u}"`).join(", ")}. Defined: ${vue.buttons.map((b) => b.id).join(", ") || "none"}.`);
    }
    try {
      Animator.MolangParser.resetVariables?.();
    } catch {
    }
    if (Modes.animate) Animator.preview();
    Project.saved = false;
    return {
      text,
      added: added.length ? added : void 0,
      buttons: vue ? vue.buttons.map((b) => ({ id: b.id, type: b.type, variable: b.variable, value: b.value, min: b.min, max: b.max, step: b.step })) : void 0,
      note: "Placeholders only drive Blockbench's preview (and so preview_animation / render_animation); they are saved in the .bbmodel, not exported to the game."
    };
  });
  register("apply_animation_preset", (params) => {
    requireAnimationSupport();
    const presets = Animator.animation_presets;
    const preset = presets[params.preset];
    if (!preset) {
      fail(`Unknown preset "${params.preset}". Available presets: ${Object.keys(presets).join(", ")}`);
    }
    const anim = resolveAnimation(params.animation);
    const node = resolveAnimatableNode(params.bone);
    ensureAnimateMode();
    anim.select();
    const animator = anim.getBoneAnimator(node);
    animator.applyAnimationPreset(preset);
    anim.setLength(Math.max(anim.length, anim.getMaxLength()));
    Animator.preview();
    return { animation: anim.name, bone: node.name, preset: params.preset, length: anim.length };
  });
  register("preview_animation", async (params) => {
    requireAnimationSupport();
    const anim = resolveAnimation(params.animation);
    ensureAnimateMode();
    anim.select();
    const time = params.time ?? 0;
    Timeline.setTime(Math.max(0, time));
    Animator.preview();
    const result = { animation: anim.name, time, length: anim.length };
    if (params.screenshot !== false) {
      result.__image = await takeScreenshot({
        angle: params.angle,
        camera: params.camera,
        resolution: params.resolution
      });
    }
    return result;
  });
  register("render_animation", async (params) => {
    requireAnimationSupport();
    const anim = resolveAnimation(params.animation);
    ensureAnimateMode();
    anim.select();
    let times;
    if (Array.isArray(params.times) && params.times.length) {
      times = params.times.slice(0, 8);
    } else {
      const count = clampInt(params.frames ?? 4, 2, 8);
      const length = anim.length || anim.getMaxLength() || 1;
      times = Array.from({ length: count }, (_, i) => Math.round(i / (count - 1) * length * 1e3) / 1e3);
    }
    const resolution = clampInt(params.resolution ?? 480, 128, 800);
    const images = [];
    for (const t of times) {
      Timeline.setTime(Math.max(0, t));
      Animator.preview();
      images.push(await takeScreenshot({ angle: params.angle, camera: params.camera, resolution }));
    }
    return {
      animation: anim.name,
      times,
      note: "Frames are in chronological order.",
      __images: images
    };
  });

  // plugin/src/rig/armature.ts
  var hasArmatures = () => typeof Armature !== "undefined" && typeof ArmatureBone !== "undefined";
  function requireArmatureSupport(context) {
    requireProject();
    if (!hasArmatures()) fail(`${context}: armatures need Blockbench 5.0 or newer (this is ${Blockbench.version}).`);
    if (!Format.armature_rig) fail(`${context}: format "${Format.id}" has no armatures. Use the generic "free" format (create_project format "free").`);
  }
  var isArmatureBone = (n) => hasArmatures() && n instanceof ArmatureBone;
  var isArmature = (n) => hasArmatures() && n instanceof Armature;
  function resolveArmature(id) {
    const node = resolveNode(id);
    if (isArmature(node)) return node;
    if (isArmatureBone(node)) return node.getArmature();
    if (node instanceof Mesh && node.getArmature?.()) return node.getArmature();
    fail(`"${node.name}" is a ${node.type}, not an armature (or a bone/mesh inside one). Create one with add_armature.`);
  }
  function resolveBone(id, armature) {
    const node = resolveNode(id);
    if (!isArmatureBone(node)) fail(`"${node.name}" is a ${node.type}, not an armature bone. List bones with list_outline.`);
    if (armature && node.getArmature() !== armature) fail(`Bone "${node.name}" belongs to armature "${node.getArmature()?.name}", not "${armature.name}".`);
    return node;
  }
  function resolveSkinnedMesh(id) {
    const node = resolveNode(id);
    if (!(node instanceof Mesh)) fail(`"${node.name}" is a ${node.type}, not a mesh. Vertex weights only exist on meshes.`);
    if (!node.getArmature?.()) fail(`Mesh "${node.name}" is not inside an armature. Attach it first: add_armature {armature, meshes: ["${node.name}"]}.`);
    return node;
  }
  function skinnedMeshes(armature) {
    return Mesh.all.filter((m) => {
      const a = m.getArmature?.();
      return a && (!armature || a === armature);
    });
  }
  function refreshBoneMatrices(armature) {
    for (const bone of armature.getAllBones()) ArmatureBone.preview_controller.updateTransform(bone);
    armature.scene_object?.updateMatrixWorld(true);
  }
  function ensureRestPose() {
    if (!Modes.edit) Modes.options.edit.select();
    for (const armature of Armature.all) refreshBoneMatrices(armature);
  }
  function boneHead(bone) {
    return bone.getWorldCenter().toArray();
  }
  function boneTail(bone) {
    const local = new THREE.Vector3(0, bone.length ?? 8, 0);
    const child = bone.children?.find((c) => isArmatureBone(c));
    if (child) local.fromArray(child.origin);
    return bone.scene_object.localToWorld(local).toArray();
  }
  function toParentSpace(parent, point) {
    if (!isArmatureBone(parent)) return point.slice();
    parent.scene_object.updateMatrixWorld(true);
    return parent.scene_object.worldToLocal(new THREE.Vector3(...point)).toArray();
  }
  function aimRotation(parent, head, tail) {
    const a = new THREE.Vector3(...toParentSpace(parent, head));
    const b = new THREE.Vector3(...toParentSpace(parent, tail));
    const dir = b.sub(a);
    if (dir.lengthSq() < 1e-12) return [0, 0, 0];
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const e = new THREE.Euler().setFromQuaternion(q, Format.euler_order || "ZYX");
    const deg2 = (r) => Math.round(THREE.MathUtils.radToDeg(r) * 1e3) / 1e3;
    return [deg2(e.x), deg2(e.y), deg2(e.z)];
  }
  function describeBone(bone) {
    return {
      name: bone.name,
      uuid: bone.uuid,
      parent: isArmatureBone(bone.parent) ? bone.parent.name : null,
      head: boneHead(bone).map(round),
      tail: boneTail(bone).map(round),
      length: round(bone.length),
      connected: !!bone.connected
    };
  }
  var round = (n) => Math.round(n * 1e3) / 1e3;

  // plugin/src/handlers/rigging.ts
  var isChainBone = (n) => n instanceof Group || isArmatureBone(n);
  function requireIkSupport() {
    requireProject();
    if (typeof NullObject === "undefined" || !Format.animation_mode) {
      fail(`IK controllers are null objects, which only exist in animated formats. "${Format.id}" has no animation mode \u2014 use "bedrock" or "free".`);
    }
  }
  function restPivot(node) {
    if (node instanceof Group) return node.origin.slice();
    if (isArmatureBone(node)) return node.getWorldCenter().toArray();
    if (node.position) return node.position.slice();
    const p = node.getWorldCenter?.();
    if (p) return [p.x, p.y, p.z];
    fail(`Cannot determine the position of "${node.name}".`);
  }
  function chainOf(target, source, sourceIncluded) {
    const bones = [];
    let current = target;
    while (current && current !== source && current !== "root" && (current === target || isChainBone(current))) {
      bones.push(current);
      current = current.parent;
    }
    if (sourceIncluded && source && source !== "root") bones.push(source);
    return bones.reverse();
  }
  register("add_ik_controllers", (params) => {
    requireIkSupport();
    const defs = Array.isArray(params.controllers) ? params.controllers : [];
    if (!defs.length) fail('Pass "controllers": [{name, target, source?, position?, pole?, pole_position?, pole_offset?}].');
    const hasPoles = !!NullObject.properties?.ik_pole;
    const animations = [];
    const created = [];
    const report = [];
    Undo.initEdit({ outliner: true, elements: [], selection: true, animations: Animation.all.slice() });
    try {
      for (const def of defs) {
        if (!def.target) fail(`Controller "${def.name || "?"}" needs a "target" \u2014 the bone (or locator) at the END of the chain, e.g. the foot or hand.`);
        const target = resolveNode(def.target);
        if (isArmatureBone(target)) ensureRestPose();
        const parent = resolveParent(def.parent);
        let source = def.source ? resolveNode(def.source) : null;
        if (source && !isChainBone(source)) fail(`"source" must be a bone (group or armature bone); "${source.name}" is a ${source.type}.`);
        let defaultedSource = false;
        if (!source && isArmatureBone(target)) {
          source = target;
          while (isArmatureBone(source.parent)) source = source.parent;
          if (source === target) fail(`"${target.name}" is the top bone of its armature \u2014 there is no chain above it to bend. Target a bone further down (a foot or hand).`);
          defaultedSource = true;
        }
        const controller = new NullObject({
          name: def.name || `${target.name}_ik`,
          position: vec3(def.position) ?? restPivot(target)
        });
        if (parent !== "root") controller.addTo(parent);
        controller.init();
        controller.createUniqueName?.();
        created.push(controller);
        let poleId = def.pole;
        const chain = chainOf(target, source ?? (parent === "root" ? "root" : parent), !!source);
        if (def.pole_position || def.pole_offset) {
          if (!hasPoles) fail(`IK poles need Blockbench 5.2 or newer (this is ${Blockbench.version}).`);
          let at = vec3(def.pole_position);
          if (!at) {
            if (chain.length < 2) fail(`pole_offset needs a chain of at least 2 bones; "${target.name}" gives ${chain.length}. Pass "source" or "pole_position".`);
            const middle = chain[Math.floor((chain.length - 1) / 2)];
            const off = vec3(def.pole_offset);
            const mid = restPivot(middle);
            at = [mid[0] + off[0], mid[1] + off[1], mid[2] + off[2]];
          }
          const pole = new NullObject({ name: `${controller.name}_pole`, position: at });
          if (parent !== "root") pole.addTo(parent);
          pole.init();
          pole.createUniqueName?.();
          created.push(pole);
          poleId = pole.uuid;
        }
        applyIkFields(controller, {
          ik_target: target.uuid,
          ik_source: source ? source.uuid : void 0,
          ik_pole: poleId,
          lock_ik_target_rotation: def.lock_rotation
        });
        const wanted = def.animations === "all" ? Animation.all : (def.animations || []).map((id) => resolveAnimation(id));
        for (const anim of wanted) {
          const animator = anim.getBoneAnimator(controller);
          if (!animator.position.length) animator.addKeyframe({ channel: "position", time: 0, data_points: [{ x: 0, y: 0, z: 0 }] });
          animations.safePush(anim);
        }
        const entry = {
          controller: controller.name,
          uuid: controller.uuid,
          target: target.name,
          chain: chain.map((b) => b.name),
          position: controller.position.slice(),
          pole: poleId ? OutlinerNode.uuids[poleId]?.name ?? poleId : void 0,
          active_in: wanted.length ? wanted.map((a) => a.name) : void 0
        };
        if (defaultedSource) {
          entry.note = `No "source": the chain starts at "${source.name}", the top bone of armature "${target.getArmature().name}". Pass "source" (e.g. the thigh) to make it shorter.`;
        } else if (!source) {
          entry.warning = `No "source": the chain runs from ${parent === "root" ? "the TOP-LEVEL bone" : `"${parent.name}"`} down to "${target.name}" (${chain.length} bones), so every one of them bends. Pass "source" (e.g. the thigh or upper arm) to limit it.`;
        }
        if (chain.length < 2) entry.warning = `${entry.warning ? entry.warning + " " : ""}The chain has fewer than 2 bones \u2014 there is nothing to bend. Set "source" to a bone at least two levels above the target.`;
        report.push(entry);
      }
    } catch (err2) {
      cancelCreate(created);
      throw err2;
    }
    refreshElements(created);
    Undo.finishEdit("MCP: Add IK controllers", { outliner: true, elements: created, selection: true, animations: Animation.all.slice() });
    if (Modes.animate) Animator.preview();
    return {
      controllers: report,
      how_to_animate: `Keyframe the controller's POSITION (set_keyframes, channel "position", bone = controller name) \u2014 the chain follows. Values are offsets from where the controller was placed. Use bake_ik_animation before exporting to formats without IK (Bedrock, Java).`,
      note: 'Blockbench 5.2.1+ only applies a controller in animations where it has at least one keyframe ("animations" adds a neutral one).'
    };
  });
  register("bake_ik_animation", (params) => {
    requireIkSupport();
    const anim = resolveAnimation(params.animation);
    const controllers = NullObject.all.filter((n) => n.ik_target);
    if (!controllers.length) fail("There are no IK controllers (null objects with an ik_target) to bake. Create them with add_ik_controllers.");
    const action = BarItems.bake_ik_animation;
    if (!action) fail(`This Blockbench (${Blockbench.version}) has no "Bake IK" action.`);
    if (Mode.selected?.id !== "animate") Modes.options.animate.select();
    anim.select();
    const countRotation = () => {
      const out = {};
      for (const key in anim.animators) {
        const a = anim.animators[key];
        if (a.rotation?.length) out[a.name || key] = a.rotation.length;
      }
      return out;
    };
    const before = countRotation();
    action.click();
    const after = countRotation();
    const added = {};
    for (const bone in after) {
      const diff = after[bone] - (before[bone] || 0);
      if (diff > 0) added[bone] = diff;
    }
    if (params.detach_controllers) {
      Undo.initEdit({ elements: controllers });
      controllers.forEach((n) => {
        n.ik_target = "";
      });
      Undo.finishEdit("MCP: Detach IK controllers", { elements: controllers });
      Animator.preview();
    }
    return {
      animation: anim.name,
      rotation_keyframes_added: added,
      detached: params.detach_controllers ? controllers.map((n) => n.name) : void 0,
      note: Object.keys(added).length ? "IK is now baked into rotation keyframes on the chain bones (sampled at the animation's snapping fps)." : "No keyframes were added \u2014 the controllers may not move in this animation, or (5.2.1+) they have no keyframes in it."
    };
  });

  // plugin/src/rig/weightmath.ts
  function segmentDistance(p, a, b) {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2)) : 0;
    return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
  }
  function envelopeWeights(vertices, bones, blend, maxBones) {
    const out = /* @__PURE__ */ new Map();
    for (const [vkey, p] of vertices) {
      const dists = bones.map((b) => ({ id: b.id, d: segmentDistance(p, b.head, b.tail) })).sort((x, y) => x.d - y.d);
      if (!dists.length) continue;
      const nearest = dists[0].d;
      const raw = /* @__PURE__ */ new Map();
      for (const { id, d } of dists.slice(0, Math.max(1, maxBones))) {
        const excess = d - nearest;
        if (excess > blend) break;
        const t = blend > 0 ? 1 - excess / blend : 1;
        const w = id === dists[0].id ? 1 : t * t * (3 - 2 * t);
        if (w > 1e-4) raw.set(id, w);
      }
      out.set(vkey, normalizeRow(raw));
    }
    return out;
  }
  function misassignedVertices(vertices, table, bones, tolerance) {
    const out = [];
    for (const [vkey, p] of vertices) {
      const row = table.get(vkey);
      if (!row || !row.size) {
        out.push(vkey);
        continue;
      }
      let nearest = Infinity, assigned = 0, sum = 0;
      for (const b of bones) {
        const d = segmentDistance(p, b.head, b.tail);
        nearest = Math.min(nearest, d);
        const w = row.get(b.id) || 0;
        assigned += w * d;
        sum += w;
      }
      if (sum > 0 && assigned / sum - nearest > tolerance) out.push(vkey);
    }
    return out;
  }
  function normalizeRow(row) {
    let sum = 0;
    for (const w of row.values()) sum += w;
    if (sum <= 1e-9) return /* @__PURE__ */ new Map();
    const out = /* @__PURE__ */ new Map();
    for (const [id, w] of row) out.set(id, round4(w / sum));
    return out;
  }
  function normalizeTable(table) {
    const out = /* @__PURE__ */ new Map();
    for (const [vkey, row] of table) out.set(vkey, normalizeRow(row));
    return out;
  }
  function smoothTable(table, neighbours, vkeys, factor, iterations) {
    let current = table;
    for (let it = 0; it < iterations; it++) {
      const next = new Map(current);
      for (const vkey of vkeys) {
        const ns = [...neighbours.get(vkey) || []];
        if (!ns.length) continue;
        const avg = /* @__PURE__ */ new Map();
        for (const n of ns) for (const [id, w] of current.get(n) || []) avg.set(id, (avg.get(id) || 0) + w / ns.length);
        const own = current.get(vkey) || /* @__PURE__ */ new Map();
        const mixed = /* @__PURE__ */ new Map();
        for (const id of /* @__PURE__ */ new Set([...own.keys(), ...avg.keys()])) {
          const w = (own.get(id) || 0) * (1 - factor) + (avg.get(id) || 0) * factor;
          if (w > 1e-4) mixed.set(id, w);
        }
        next.set(vkey, normalizeRow(mixed));
      }
      current = next;
    }
    return current;
  }
  function tableStats(vkeys, table) {
    const stats = { vertices: vkeys.length, unweighted: [], not_normalized: [], max_influences: 0, per_bone: /* @__PURE__ */ new Map() };
    for (const vkey of vkeys) {
      const row = table.get(vkey);
      if (!row || !row.size) {
        stats.unweighted.push(vkey);
        continue;
      }
      let sum = 0;
      for (const [id, w] of row) {
        sum += w;
        const b = stats.per_bone.get(id) || { vertices: 0, sum: 0 };
        b.vertices++;
        b.sum += w;
        stats.per_bone.set(id, b);
      }
      stats.max_influences = Math.max(stats.max_influences, row.size);
      if (Math.abs(sum - 1) > 0.01) stats.not_normalized.push(vkey);
    }
    return stats;
  }
  var round4 = (n) => Math.round(n * 1e4) / 1e4;

  // plugin/src/rig/skin.ts
  function readWeights(mesh, bones) {
    const table = /* @__PURE__ */ new Map();
    for (const vkey in mesh.vertices) {
      const row = /* @__PURE__ */ new Map();
      for (const bone of bones) {
        const w = bone.getVertexWeight(mesh, vkey);
        if (w > 0) row.set(bone.uuid, w);
      }
      table.set(vkey, row);
    }
    return table;
  }
  function writeWeights(mesh, bones, table, vkeys) {
    for (const vkey of vkeys ?? table.keys()) {
      const row = table.get(vkey) || /* @__PURE__ */ new Map();
      for (const bone of bones) bone.setVertexWeight(mesh, vkey, row.get(bone.uuid) || 0);
    }
  }
  function worldVertices(mesh, vkeys) {
    mesh.preview_controller.updateTransform(mesh);
    mesh.mesh.updateMatrixWorld(true);
    const out = /* @__PURE__ */ new Map();
    const v = new THREE.Vector3();
    for (const vkey of vkeys ?? Object.keys(mesh.vertices)) {
      v.fromArray(mesh.vertices[vkey]);
      mesh.mesh.localToWorld(v);
      out.set(vkey, [v.x, v.y, v.z]);
    }
    return out;
  }
  function refreshSkin(meshes) {
    Canvas.updateView({ elements: meshes, element_aspects: { geometry: true } });
  }

  // plugin/src/handlers/weights.ts
  var SET_MODES = ["replace", "mix", "add", "subtract"];
  function meshesFrom(params) {
    const ids = Array.isArray(params.meshes) ? params.meshes : params.mesh ? [params.mesh] : [];
    if (ids.length) return ids.map(resolveSkinnedMesh);
    const all = skinnedMeshes();
    if (!all.length) fail("No mesh is attached to an armature. Use add_armature {meshes: [...]} first.");
    return all;
  }
  function selectVertices(mesh, params) {
    let keys = resolveSelection(mesh, params.select ?? "all", null, "select").vertices;
    if (params.near) {
      const bone = resolveBone(params.near.bone, mesh.getArmature());
      ensureRestPose();
      const radius = Number(params.near.distance ?? 2);
      const head = boneHead(bone), tail = boneTail(bone);
      const world = worldVertices(mesh, keys);
      keys = keys.filter((k) => segmentDistance(world.get(k), head, tail) <= radius);
      if (!keys.length) fail(`No selected vertex of "${mesh.name}" lies within ${radius} units of bone "${bone.name}".`);
    }
    return keys;
  }
  function editWeights(meshes, label, fn) {
    const bones = [...new Set(meshes.flatMap((m) => m.getArmature().getAllBones()))];
    if (!bones.length) fail("The armature has no bones yet. Add them with add_armature {armature, bones: [...]}.");
    Undo.initEdit({ elements: bones });
    try {
      for (const mesh of meshes) fn(mesh, mesh.getArmature().getAllBones());
    } catch (err2) {
      Undo.cancelEdit(true);
      throw err2;
    }
    Undo.finishEdit(label, { elements: bones });
    refreshSkin(meshes);
  }
  function summarize(mesh) {
    const bones = mesh.getArmature().getAllBones();
    const vkeys = Object.keys(mesh.vertices);
    const stats = tableStats(vkeys, readWeights(mesh, bones));
    const name = (id) => bones.find((b) => b.uuid === id)?.name ?? id;
    const perBone = {};
    for (const [id, s] of stats.per_bone) perBone[name(id)] = { vertices: s.vertices, average: Math.round(s.sum / s.vertices * 1e3) / 1e3 };
    const world = stats.unweighted.length ? worldVertices(mesh, stats.unweighted.slice(0, 10)) : null;
    return {
      mesh: mesh.name,
      armature: mesh.getArmature().name,
      vertices: stats.vertices,
      per_bone: perBone,
      max_influences: stats.max_influences,
      unweighted: stats.unweighted.length,
      unweighted_sample: world ? [...world].map(([k, p]) => ({ vertex: k, position: p.map((c) => Math.round(c * 100) / 100) })) : void 0,
      not_normalized: stats.not_normalized.length || void 0,
      warning: stats.unweighted.length ? `${stats.unweighted.length} vertices follow no bone \u2014 they stay behind when the rig moves. Run vertex_weights "auto" or "set" on them.` : void 0
    };
  }
  var segmentsOf = (bones) => bones.map((b) => ({ id: b.uuid, head: boneHead(b), tail: boneTail(b) }));
  function envelopeTable(mesh, bones, blend, maxBones, vkeys) {
    return envelopeWeights(worldVertices(mesh, vkeys), segmentsOf(bones), blend, maxBones);
  }
  function autoWeights(meshes, opts) {
    const method = opts.method ?? "blockbench";
    if (!["blockbench", "envelope"].includes(method)) fail('method must be "blockbench" or "envelope".');
    const blend = Math.max(0, Number(opts.blend ?? 2));
    const maxBones = Math.max(1, Math.min(4, Math.round(opts.max_bones ?? 2)));
    ensureRestPose();
    const repaired = {};
    if (method === "blockbench" && BarItems.calculate_vertex_weights) {
      editWeights(meshes, "MCP: Clear vertex weights", (mesh, bones) => writeWeights(mesh, bones, /* @__PURE__ */ new Map(), Object.keys(mesh.vertices)));
      unselectAllElements();
      meshes.forEach((m) => m.markAsSelected());
      updateSelection();
      BarItems.calculate_vertex_weights.click();
      const tolerance = Math.max(2, blend * 2);
      const gaps = meshes.map((m) => {
        const bones = m.getArmature().getAllBones();
        const missing = misassignedVertices(worldVertices(m), readWeights(m, bones), segmentsOf(bones), tolerance);
        return { mesh: m, missing };
      }).filter((g) => g.missing.length);
      if (gaps.length) {
        editWeights(gaps.map((g) => g.mesh), "MCP: Repair vertex weights", (mesh, bones) => {
          const gap = gaps.find((g) => g.mesh === mesh);
          writeWeights(mesh, bones, envelopeTable(mesh, bones, blend, maxBones, gap.missing));
          repaired[mesh.name] = gap.missing.length;
        });
      }
    } else {
      editWeights(meshes, "MCP: Envelope vertex weights", (mesh, bones) => {
        writeWeights(mesh, bones, envelopeTable(mesh, bones, blend, maxBones));
      });
    }
    return meshes.map((m) => ({ ...summarize(m), method, repaired_by_envelope: repaired[m.name] }));
  }
  register("weights_auto", (params) => {
    requireArmatureSupport("vertex_weights");
    return { meshes: autoWeights(meshesFrom(params), params) };
  });
  register("weights_set", (params) => {
    requireArmatureSupport("vertex_weights");
    if (!params.mesh) fail('Pass "mesh" and "bone".');
    const mesh = resolveSkinnedMesh(params.mesh);
    const bone = resolveBone(params.bone, mesh.getArmature());
    const mode = params.mode ?? "replace";
    if (!SET_MODES.includes(mode)) fail(`mode must be one of ${SET_MODES.join(", ")}.`);
    const weight = Math.max(0, Math.min(1, Number(params.weight ?? 1)));
    const keys = selectVertices(mesh, params);
    editWeights([mesh], "MCP: Set vertex weights", (m, bones) => {
      const table = readWeights(m, bones);
      for (const vkey of keys) {
        const row = new Map(table.get(vkey) || []);
        const current = row.get(bone.uuid) || 0;
        if (mode === "replace") {
          table.set(vkey, weight > 0 ? /* @__PURE__ */ new Map([[bone.uuid, weight]]) : /* @__PURE__ */ new Map());
          continue;
        }
        if (mode === "mix") {
          row.delete(bone.uuid);
          const rest = normalizeRow(row);
          const mixed = /* @__PURE__ */ new Map();
          for (const [id, w] of rest) mixed.set(id, w * (1 - weight));
          if (weight > 0) mixed.set(bone.uuid, weight);
          table.set(vkey, rest.size ? mixed : /* @__PURE__ */ new Map([[bone.uuid, 1]]));
          continue;
        }
        row.set(bone.uuid, Math.max(0, mode === "add" ? current + weight : current - weight));
        table.set(vkey, normalizeRow(row));
      }
      writeWeights(m, bones, table, keys);
    });
    return { set: { mesh: mesh.name, bone: bone.name, mode, weight, vertices: keys.length }, ...summarize(mesh) };
  });
  register("weights_smooth", (params) => {
    requireArmatureSupport("vertex_weights");
    const meshes = meshesFrom(params);
    const factor = Math.max(0, Math.min(1, Number(params.factor ?? 0.5)));
    const iterations = Math.max(1, Math.min(20, Math.round(params.iterations ?? 2)));
    editWeights(meshes, "MCP: Smooth vertex weights", (mesh, bones) => {
      const keys = selectVertices(mesh, params);
      const smoothed = smoothTable(readWeights(mesh, bones), vertexNeighbours(mesh), keys, factor, iterations);
      writeWeights(mesh, bones, smoothed, keys);
    });
    return { meshes: meshes.map(summarize), factor, iterations };
  });
  register("weights_normalize", (params) => {
    requireArmatureSupport("vertex_weights");
    const meshes = meshesFrom(params);
    editWeights(meshes, "MCP: Normalize vertex weights", (mesh, bones) => {
      writeWeights(mesh, bones, normalizeTable(readWeights(mesh, bones)));
    });
    return { meshes: meshes.map(summarize) };
  });
  register("weights_clear", (params) => {
    requireArmatureSupport("vertex_weights");
    const meshes = meshesFrom(params);
    editWeights(meshes, "MCP: Clear vertex weights", (mesh, bones) => {
      const only = params.bone ? resolveBone(params.bone, mesh.getArmature()) : null;
      const keys = selectVertices(mesh, params);
      const table = readWeights(mesh, bones);
      for (const vkey of keys) {
        if (only) table.get(vkey)?.delete(only.uuid);
        else table.set(vkey, /* @__PURE__ */ new Map());
      }
      writeWeights(mesh, bones, table, keys);
    });
    return { meshes: meshes.map(summarize) };
  });
  register("weights_inspect", (params) => {
    requireArmatureSupport("vertex_weights");
    return { meshes: meshesFrom(params).map(summarize) };
  });

  // plugin/src/handlers/armature.ts
  function boneParent(def, armature, made) {
    if (!def.parent) return armature;
    const key = String(def.parent).toLowerCase();
    if (made.has(key)) return made.get(key);
    const node = resolveNode(def.parent);
    if (node === armature) return armature;
    if (!isArmatureBone(node) || node.getArmature() !== armature) {
      fail(`Bone "${def.name}": parent "${def.parent}" is not a bone of armature "${armature.name}".`);
    }
    return node;
  }
  function createBone(def, armature, made) {
    if (!def.name) fail('Every bone needs a "name".');
    if (made.has(String(def.name).toLowerCase())) fail(`Bone name "${def.name}" is used twice in this call.`);
    const parent = boneParent(def, armature, made);
    const head = vec3(def.head);
    if (!head) fail(`Bone "${def.name}" needs a "head" \u2014 its start point in model units.`);
    const tail = vec3(def.tail);
    const data = {
      name: def.name,
      origin: toParentSpace(parent, head),
      width: def.width,
      connected: def.connected,
      color: def.color
    };
    if (tail) {
      data.length = Math.hypot(tail[0] - head[0], tail[1] - head[1], tail[2] - head[2]);
      if (data.length < 1e-6) fail(`Bone "${def.name}": head and tail are the same point.`);
      data.rotation = aimRotation(parent, head, tail);
    } else {
      data.length = def.length ?? 8;
      data.rotation = vec3(def.rotation) ?? [0, 0, 0];
    }
    const bone = new ArmatureBone(data).addTo(parent).init();
    bone.isOpen = true;
    ArmatureBone.preview_controller.updateTransform(bone);
    made.set(String(def.name).toLowerCase(), bone);
    return bone;
  }
  register("add_armature", (params) => {
    requireArmatureSupport("add_armature");
    const boneDefs = Array.isArray(params.bones) ? params.bones : [];
    const meshIds = Array.isArray(params.meshes) ? params.meshes : [];
    if (!boneDefs.length && !meshIds.length) fail('Pass "bones": [{name, head, tail?, parent?}] and/or "meshes": [...] to attach.');
    ensureRestPose();
    const created = [];
    const bones = [];
    const meshes = [];
    const previousParents = [];
    Undo.initEdit({ outliner: true, elements: [], selection: true });
    let armature;
    try {
      if (params.armature) {
        armature = resolveArmature(params.armature);
      } else {
        armature = new Armature({ name: params.name || "armature" }).init();
        armature.isOpen = true;
        created.push(armature);
      }
      const made = /* @__PURE__ */ new Map();
      for (const def of boneDefs) {
        const bone = createBone(def, armature, made);
        created.push(bone);
        bones.push(bone);
      }
      for (const id of meshIds) {
        const mesh = resolveNode(id);
        if (!(mesh instanceof Mesh)) fail(`"${mesh.name}" is a ${mesh.type}; only meshes can be skinned. Convert cubes with run_action "convert_to_mesh" first.`);
        previousParents.push([mesh, mesh.parent]);
        mesh.addTo(armature);
        meshes.push(mesh);
      }
    } catch (err2) {
      for (const [mesh, parent] of previousParents) mesh.addTo(parent);
      cancelCreate(created);
      throw err2;
    }
    refreshBoneMatrices(armature);
    Canvas.updateView({ elements: [...created, ...meshes], element_aspects: { transform: true, geometry: true } });
    Undo.finishEdit("MCP: Add armature", { outliner: true, elements: [...created, ...meshes], selection: true });
    const out = {
      armature: armature.name,
      uuid: armature.uuid,
      bones: armature.getAllBones().map(describeBone),
      added_bones: bones.map((b) => b.name),
      attached_meshes: meshes.length ? meshes.map((m) => m.name) : void 0
    };
    const wantWeights = params.auto_weights ?? meshes.length > 0;
    if (wantWeights && meshes.length && armature.getAllBones().length) {
      out.weights = autoWeights(meshes, { method: params.weight_method, blend: params.blend, max_bones: params.max_bones });
    }
    out.next = 'Check the skin with capture_screenshot {view_mode: "weighted_bone_colors"}, fix joints with vertex_weights (set / smooth), then pose bones with set_keyframes (bone = bone name) or rig them with add_ik_controllers.';
    return out;
  });

  // plugin/src/handlers/refvideo.ts
  function describeVideo(ref) {
    const v = ref.video;
    if (!ref.is_video || !v) return void 0;
    const round2 = (n) => Math.round(n * 100) / 100;
    return {
      duration: Number.isFinite(v.duration) ? round2(v.duration) : null,
      time: round2(v.currentTime),
      playing: !v.paused,
      muted: v.muted,
      volume: round2(v.volume),
      sync_to_timeline: ref.sync_to_timeline !== false
    };
  }
  async function applyVideoControls(ref, controls) {
    if (!controls) return;
    if (!ref.is_video || !ref.video) fail(`"${ref.name}" is an image, not a video \u2014 "video" controls only apply to mp4/mov/wmv references.`);
    const v = ref.video;
    if (controls.muted !== void 0) v.muted = !!controls.muted;
    if (controls.volume !== void 0) v.volume = Math.max(0, Math.min(1, Number(controls.volume)));
    if (controls.time !== void 0) {
      const t = Math.max(0, Number(controls.time));
      v.currentTime = Number.isFinite(v.duration) ? Math.min(t, v.duration) : t;
    }
    if (controls.playing === true) {
      try {
        await v.play();
      } catch (err2) {
        fail(`"${ref.name}" could not start playing (${err2?.message || err2}). Retry with "muted": true.`);
      }
    } else if (controls.playing === false) {
      v.pause();
    }
  }

  // plugin/src/handlers/scene.ts
  function requirePreviewModels() {
    if (typeof PreviewModel === "undefined") fail(`Reference models are not available in this Blockbench (${Blockbench.version}).`);
  }
  function findPreviewModel(id) {
    const models = PreviewModel.models;
    if (models[id]) return models[id];
    const lower = String(id).toLowerCase();
    const found = Object.values(models).find((m) => String(m.name).toLowerCase() === lower || m.id.toLowerCase() === lower);
    if (!found) {
      const ids = Object.values(models).filter((m) => !m.internal).map((m) => m.id);
      fail(`No reference model "${id}". Available: ${ids.join(", ")}.`);
    }
    return found;
  }
  function describePreviewModel(model) {
    const custom = typeof StateMemory !== "undefined" && StateMemory.preview_model_customization?.[model.id] || null;
    const o = model.model_3d;
    const round2 = (v) => Math.round(v * 1e3) / 1e3;
    return {
      id: model.id,
      name: model.name || model.id,
      enabled: !!model.enabled,
      shown: !!model.enabled && o.visible !== false,
      position: o.position.toArray().map(round2),
      rotation: [o.rotation.x, o.rotation.y, o.rotation.z].map((r) => round2(r * 180 / Math.PI)),
      scale: o.scale.toArray().map(round2),
      customized: !!custom
    };
  }
  register("preview_models", (params) => {
    requireProject();
    requirePreviewModels();
    const defs = Array.isArray(params.models) ? params.models : [];
    const movable = !!StateMemory?.preview_model_customization;
    const changed = [];
    for (const def of defs) {
      const model = findPreviewModel(def.id);
      if (def.enabled === true && !model.enabled) {
        model.enable();
        changed.push(`enabled ${model.id}`);
      }
      if (def.enabled === false && model.enabled) {
        model.disable();
        changed.push(`disabled ${model.id}`);
      }
      const transform = def.position || def.rotation || def.scale;
      if (def.reset || transform) {
        if (!movable) fail(`Moving reference models needs Blockbench 5.2 or newer (this is ${Blockbench.version}).`);
        const store = StateMemory.preview_model_customization;
        if (def.reset) delete store[model.id];
        if (transform) {
          const entry = store[model.id] || (store[model.id] = {});
          if (def.position) entry.position = vec3(def.position).slice();
          if (def.rotation) entry.rotation = vec3(def.rotation).slice();
          if (def.scale != null) entry.scale = typeof def.scale === "number" ? [def.scale, def.scale, def.scale] : vec3(def.scale).slice();
        }
        StateMemory.save("preview_model_customization");
        changed.push(`${def.reset ? "reset" : "moved"} ${model.id}`);
      }
      model.update();
    }
    const list = Object.values(PreviewModel.models).filter((m) => !m.internal || m.enabled).map(describePreviewModel);
    return {
      models: list,
      changed: changed.length ? changed : void 0,
      note: "Enabled reference models render in capture_screenshot (pass include_reference_models: true to frame them). Positions are model units; their placement is remembered across restarts."
    };
  });
  var pxPerUnit = () => 128 / (Format?.block_size || 16);
  function allReferenceImages() {
    return ReferenceImage.all.filter((r) => r.scope !== "built_in");
  }
  function findReferenceImage(id) {
    const lower = String(id).toLowerCase();
    const all = allReferenceImages();
    const found = all.find((r) => r.uuid === id) || all.find((r) => String(r.name).toLowerCase() === lower);
    if (!found) fail(`No reference image "${id}". Existing: ${all.map((r) => r.name).join(", ") || "none"}.`);
    return found;
  }
  function describeReferenceImage(ref) {
    const out = {
      uuid: ref.uuid,
      name: ref.name,
      view_mode: ref.view_mode,
      layer: ref.layer,
      scope: ref.scope,
      visible: ref.visibility !== false,
      opacity: ref.opacity,
      loaded: !!ref.image_is_loaded,
      source: typeof ref.source === "string" && ref.source.startsWith("data:") ? "[embedded image]" : ref.source
    };
    if (ref.view_mode === "plane") {
      out.plane_position = ref.plane_position?.slice();
      out.plane_rotation = ref.plane_rotation?.slice();
      out.plane_size = ref.size.map((v) => Math.round(v / pxPerUnit() * 100) / 100);
    } else {
      out.position = ref.position.slice();
      out.size = ref.size.slice();
      if (ref.view_mode === "blueprint") out.attached_side = ref.attached_side;
    }
    out.video = describeVideo(ref);
    return out;
  }
  function applyReferenceImageProps(ref, def) {
    const data = {};
    for (const key of ["name", "opacity", "cull_backface", "clear_mode", "flip_x", "flip_y", "rotation", "attached_side", "sync_to_timeline"]) {
      if (def[key] !== void 0) data[key] = def[key];
    }
    if (def.visible !== void 0) data.visibility = def.visible;
    if (def.position) data.position = def.position.slice();
    if (def.size) data.size = def.size.slice();
    if (def.plane_position) data.plane_position = vec3(def.plane_position).slice();
    if (def.plane_rotation) data.plane_rotation = vec3(def.plane_rotation).slice();
    if (def.plane_size != null) {
      const s = def.plane_size;
      if (Array.isArray(s)) data.size = [s[0] * pxPerUnit(), s[1] * pxPerUnit()];
      else {
        ref.auto_aspect_ratio = true;
        const px = s * pxPerUnit();
        ref.size.replace([px, ref.aspect_ratio && ref.image_is_loaded ? px / ref.aspect_ratio : px]);
      }
    }
    ref.extend(data);
    if (def.view_mode) ref.view_mode = def.view_mode;
    if (def.layer && def.layer !== ref.layer) ref.changeLayer(def.layer);
    if (def.scope && def.scope !== ref.scope) ref.changeScope(def.scope);
  }
  async function waitForLoad(ref, ms = 2500) {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (ref.image_is_loaded) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return !!ref.image_is_loaded;
  }
  register("reference_images", async (params) => {
    requireProject();
    if (typeof ReferenceImage === "undefined") fail(`Reference images are not available in this Blockbench (${Blockbench.version}).`);
    const planesSupported = !!ReferenceImage.properties?.plane_position;
    const wantsPlane = (d) => d.view_mode === "plane" || d.plane_position || d.plane_rotation || d.plane_size != null;
    const log = [];
    const warnings = [];
    for (const def of params.add || []) {
      if (!def.path) fail('Each reference image to add needs an absolute "path" to an image (png/jpg/gif/bmp/tiff) or video (mp4/mov/wmv).');
      const ext = String(def.path).split(".").pop().toLowerCase();
      if (!ReferenceImage.supported_extensions.includes(ext)) fail(`Unsupported reference file ".${ext}". Supported: ${ReferenceImage.supported_extensions.join(", ")}.`);
      if (wantsPlane(def) && !planesSupported) fail(`3D plane reference images need Blockbench 5.2 or newer (this is ${Blockbench.version}).`);
      const view_mode = def.view_mode || (wantsPlane(def) ? "plane" : "flat_image");
      const ref = new ReferenceImage({
        source: def.path,
        // Blockbench tells videos from images by the NAME's extension, so a custom
        // name goes on afterwards (applyReferenceImageProps) or a video loads as an image.
        name: PathModule.basename(def.path),
        view_mode,
        layer: def.layer || "background"
      });
      if (def.scope === "global") ref.addAsGlobalReference(false);
      else ref.addAsReference(false);
      ref.view_mode = view_mode;
      applyReferenceImageProps(ref, { ...def, scope: void 0, layer: void 0 });
      ref.update();
      const loaded = await waitForLoad(ref);
      if (!loaded) warnings.push(`"${ref.name}" did not load \u2014 check the path: ${def.path}`);
      if (def.plane_size != null && !Array.isArray(def.plane_size)) ref.update();
      ref.save();
      await applyVideoControls(ref, def.video);
      log.push(`added "${ref.name}" (${ref.view_mode})`);
    }
    for (const def of params.update || []) {
      const ref = findReferenceImage(def.id);
      if (wantsPlane(def) && !planesSupported) fail(`3D plane reference images need Blockbench 5.2 or newer (this is ${Blockbench.version}).`);
      applyReferenceImageProps(ref, def);
      ref.update().save();
      await applyVideoControls(ref, def.video);
      log.push(`updated "${ref.name}"`);
    }
    for (const id of params.remove || []) {
      const ref = findReferenceImage(id);
      await ref.delete(true);
      log.push(`removed "${ref.name}"`);
    }
    if (log.length) {
      try {
        ReferenceImage.updateAll();
      } catch {
      }
    }
    return {
      reference_images: allReferenceImages().map(describeReferenceImage),
      applied: log.length ? log : void 0,
      warnings: warnings.length ? warnings : void 0,
      note: 'Reference images are drawn by the viewport for the USER \u2014 they do not appear in capture_screenshot renders. "plane" images live in the 3D scene: plane_position/plane_size are model units, plane_rotation degrees.'
    };
  });

  // plugin/src/socket.ts
  var PLUGIN_VERSION = "1.11.1-local.2";
  var ws = null;
  var reconnectTimer = null;
  var stopped = false;
  var queue = Promise.resolve();
  var stateListeners = [];
  function onConnectionStateChange(fn) {
    stateListeners.push(fn);
  }
  function emitState() {
    const s = connectionState();
    for (const fn of stateListeners) {
      try {
        fn(s);
      } catch {
      }
    }
  }
  function connectionState() {
    if (!ws) return "disconnected";
    return ["connecting", "connected", "closing", "disconnected"][ws.readyState] || "unknown";
  }
  function currentBridgeUrl() {
    return resolveBridgeWebSocketUrl(getPort());
  }
  function getPort() {
    try {
      return Settings.get("mcp_bridge_port") || 8188;
    } catch {
      return 8188;
    }
  }
  async function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || !msg.id || !msg.command) return;
    const send = (payload) => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    };
    const handler = getHandler(msg.command);
    if (!handler) {
      send({ id: msg.id, ok: false, error: `Unknown command "${msg.command}"` });
      return;
    }
    try {
      const result = await handler(msg.params || {});
      send({ id: msg.id, ok: true, result: result ?? { done: true } });
    } catch (err2) {
      const message = err2 instanceof CommandError ? err2.message : `Blockbench error in ${msg.command}: ${err2?.message || err2}`;
      console.error("[MCP]", err2);
      send({ id: msg.id, ok: false, error: message });
    }
  }
  function connect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    const url = currentBridgeUrl();
    try {
      ws = new WebSocket(url);
      emitState();
    } catch (err2) {
      scheduleReconnect();
      return;
    }
    ws.onopen = () => {
      console.log(`[MCP] Connected to MCP bridge at ${url}`);
      emitState();
      ws.send(JSON.stringify({
        event: "hello",
        blockbench_version: Blockbench.version,
        plugin_version: PLUGIN_VERSION,
        tools: listExternalTools()
      }));
    };
    ws.onmessage = (event) => {
      const data = String(event.data);
      queue = queue.then(() => handleMessage(data)).catch(() => {
      });
    };
    ws.onclose = () => {
      ws = null;
      emitState();
      scheduleReconnect();
    };
    ws.onerror = () => {
    };
  }
  onExternalToolsChange(() => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: "tools", tools: listExternalTools() }));
  });
  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 2500);
  }
  function restart() {
    if (ws) {
      ws.onclose = null;
      try {
        ws.close();
      } catch {
      }
      ws = null;
    }
    stopped = false;
    connect();
  }
  function shutdown() {
    stopped = true;
    clearTimeout(reconnectTimer);
    if (ws) {
      ws.onclose = null;
      try {
        ws.close();
      } catch {
      }
      ws = null;
    }
  }

  // plugin/src/pixelart/process.ts
  function bandLevel(lambert, levels) {
    const n = Math.max(1, Math.min(5, Math.round(levels)));
    if (n === 1) return 0;
    if (n === 2) return lambert < 0.2 ? -1 : 0;
    if (n === 3) return lambert < 0.2 ? -1 : lambert >= 0.7 ? 1 : 0;
    if (n === 4) return lambert < -0.3 ? -2 : lambert < 0.2 ? -1 : lambert >= 0.7 ? 1 : 0;
    return lambert < -0.3 ? -2 : lambert < 0.2 ? -1 : lambert >= 0.95 ? 2 : lambert >= 0.7 ? 1 : 0;
  }
  function lightInViewSpace(light, pitch) {
    const phi = pitch * Math.PI / 180;
    const c = Math.cos(phi), s = Math.sin(phi);
    const x = light[0];
    const y = light[1] * c - light[2] * s;
    const z = light[1] * s + light[2] * c;
    const len = Math.hypot(x, y, z) || 1;
    return [x / len, y / len, z / len];
  }
  function processFrame(buf, style, lightView, sourceColors) {
    const { width: W, height: H } = buf;
    const N = W * H;
    const alpha = new Uint8Array(buf.alpha);
    const color = new Uint8ClampedArray(N * 3);
    const levelOf = new Int8Array(N);
    const levelsUsed = /* @__PURE__ */ new Set();
    const rampCache = /* @__PURE__ */ new Map();
    const shade = (rgb, level) => {
      if (level === 0) return rgb;
      const key = `${rgbKey(rgb[0], rgb[1], rgb[2])}:${level}`;
      let out = rampCache.get(key);
      if (!out) {
        out = shadeColor(rgb, level, style.ramp);
        rampCache.set(key, out);
      }
      return out;
    };
    const outlineShade = (rgb, litSide) => {
      const key = `${rgbKey(rgb[0], rgb[1], rgb[2])}:o${litSide ? 1 : 0}`;
      let out = rampCache.get(key);
      if (!out) {
        out = scaleLightness(shade(rgb, -2), litSide ? 0.88 : 0.7);
        rampCache.set(key, out);
      }
      return out;
    };
    for (let p = 0; p < N; p++) {
      if (!alpha[p]) continue;
      const a = [buf.albedo[p * 3], buf.albedo[p * 3 + 1], buf.albedo[p * 3 + 2]];
      let out;
      if (style.shading === "flat") {
        out = a;
      } else if (style.shading === "blockbench") {
        out = [buf.lit[p * 3], buf.lit[p * 3 + 1], buf.lit[p * 3 + 2]];
      } else {
        const nx = buf.normal[p * 3], ny = buf.normal[p * 3 + 1], nz = buf.normal[p * 3 + 2];
        const lambert = nx * lightView[0] + ny * lightView[1] + nz * lightView[2];
        const level = bandLevel(lambert, style.shade_levels);
        levelOf[p] = level;
        levelsUsed.add(level);
        out = shade(a, level);
      }
      color[p * 3] = out[0];
      color[p * 3 + 1] = out[1];
      color[p * 3 + 2] = out[2];
    }
    const at = (x, y) => x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x;
    const opaque = (x, y) => {
      const i = at(x, y);
      return i >= 0 && alpha[i] > 0;
    };
    const getColor = (p) => [color[p * 3], color[p * 3 + 1], color[p * 3 + 2]];
    const setColor = (p, c) => {
      color[p * 3] = c[0];
      color[p * 3 + 1] = c[1];
      color[p * 3 + 2] = c[2];
    };
    let linePixels = 0;
    const isLine = new Uint8Array(N);
    const wantLines = style.inner_lines.depth || style.inner_lines.normal || style.inner_lines.parts;
    if (wantLines) {
      const thr = Math.max(1e-4, style.line_depth_threshold);
      const eps = Math.max(0.05, thr * 0.25);
      const lightDot = (p) => buf.normal[p * 3] * lightView[0] + buf.normal[p * 3 + 1] * lightView[1] + buf.normal[p * 3 + 2] * lightView[2];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = at(x, y);
          if (!alpha[p]) continue;
          let line = false;
          const d = buf.depth[p];
          for (const [ax, ay] of [[1, 0], [0, 1]]) {
            const pa = at(x - ax, y - ay), pb = at(x + ax, y + ay);
            if (style.inner_lines.parts) {
              for (const q of [pa, pb]) {
                if (q < 0 || !alpha[q] || !buf.part[q] || !buf.part[p] || buf.part[q] === buf.part[p]) continue;
                const dd = d - buf.depth[q];
                const farther = dd > eps;
                const flushShadowSide = Math.abs(dd) <= eps && q === pa;
                if (style.line_side === "near" ? dd < -eps || flushShadowSide : farther || flushShadowSide) {
                  line = true;
                  break;
                }
              }
              if (line) break;
            }
            if (pa < 0 || pb < 0 || !alpha[pa] || !alpha[pb]) continue;
            if (style.inner_lines.depth) {
              const dev = d - (buf.depth[pa] + buf.depth[pb]) / 2;
              if (style.line_side === "near" ? dev < -thr : dev > thr) {
                line = true;
                break;
              }
            }
            if (style.inner_lines.normal) {
              for (const q of [pa, pb]) {
                const cos = buf.normal[p * 3] * buf.normal[q * 3] + buf.normal[p * 3 + 1] * buf.normal[q * 3 + 1] + buf.normal[p * 3 + 2] * buf.normal[q * 3 + 2];
                if (cos < 0.5 && lightDot(p) < lightDot(q) - 0.05) {
                  line = true;
                  break;
                }
              }
              if (line) break;
            }
          }
          if (line) isLine[p] = 1;
        }
      }
      for (let p = 0; p < N; p++) {
        if (!isLine[p]) continue;
        linePixels++;
        if (style.line_color === "auto") setColor(p, shade(getColor(p), -1));
        else setColor(p, style.line_color);
      }
    }
    let outlinePixels = 0;
    const isOutline2 = new Uint8Array(N);
    if (style.outline !== "none") {
      const neighbours4 = [[0, 1], [1, 0], [-1, 0], [0, -1]];
      const neighbours8 = [...neighbours4, [1, 1], [-1, 1], [1, -1], [-1, -1]];
      const conn = style.outline_connectivity === 8 ? neighbours8 : neighbours4;
      const additions = [];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = at(x, y);
          if (style.outline === "outer") {
            if (alpha[p]) continue;
            let fill = -1, litSide = false;
            for (const [dx, dy] of conn) {
              const q = at(x + dx, y + dy);
              if (q >= 0 && alpha[q] && !isOutline2[q]) {
                const thisLit = dy > 0 || dy === 0 && dx > 0;
                if (fill < 0 || thisLit && !litSide) {
                  fill = q;
                  litSide = thisLit;
                }
              }
            }
            if (fill < 0) continue;
            const c = style.outline_color === "auto" ? outlineShade(getColor(fill), litSide) : style.outline_color;
            additions.push({ p, c });
          } else {
            if (!alpha[p]) continue;
            let edge = false, litSide = false;
            for (const [dx, dy] of conn) {
              const q = at(x + dx, y + dy);
              if (q < 0 || !alpha[q]) {
                edge = true;
                if (dy < 0 || dy === 0 && dx < 0) litSide = true;
              }
            }
            if (!edge) continue;
            const c = style.outline_color === "auto" ? outlineShade(getColor(p), litSide) : style.outline_color;
            additions.push({ p, c });
          }
        }
      }
      for (const add3 of additions) {
        alpha[add3.p] = 255;
        isOutline2[add3.p] = 1;
        setColor(add3.p, add3.c);
        outlinePixels++;
      }
    }
    let paletteSize;
    if (style.palette !== "none") {
      let matcher = null;
      let dither = style.dither;
      if (style.palette === "source") {
        const base = sourceColors && sourceColors.length ? sourceColors : uniqueColors(color, alpha, N);
        const candidates = [];
        const levels = style.shading === "toon" ? [-3, -2, -1, 0, 1, 2] : [-3, -2, -1, 0];
        for (const c of base) {
          for (const l of levels) candidates.push(shade(c, l));
          candidates.push(outlineShade(c, true), outlineShade(c, false));
        }
        if (style.shading === "blockbench") {
          for (const c of base) for (const f of [0.8, 0.6, 0.5]) candidates.push([Math.round(c[0] * f), Math.round(c[1] * f), Math.round(c[2] * f)]);
        }
        if (style.outline_color !== "auto") candidates.push(style.outline_color);
        if (style.line_color !== "auto") candidates.push(style.line_color);
        matcher = new PaletteMatcher(candidates);
        dither = "none";
      } else if (style.palette === "auto") {
        const hist = /* @__PURE__ */ new Map();
        for (let p = 0; p < N; p++) if (alpha[p]) {
          const k = rgbKey(color[p * 3], color[p * 3 + 1], color[p * 3 + 2]);
          hist.set(k, (hist.get(k) || 0) + 1);
        }
        matcher = new PaletteMatcher(quantizeColors(hist, Math.max(2, Math.round(style.max_colors))));
      } else if (Array.isArray(style.palette) && style.palette.length) {
        matcher = new PaletteMatcher(style.palette);
      }
      if (matcher) {
        paletteSize = matcher.size;
        const spread = dither === "none" ? 0 : paletteSpread(matcher.rgb) * Math.max(0, Math.min(1, style.dither_strength));
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const p = y * W + x;
            if (!alpha[p]) continue;
            let r = color[p * 3], g = color[p * 3 + 1], b = color[p * 3 + 2];
            if (spread > 0 && !isOutline2[p]) {
              const t = bayerThreshold(dither, x, y) * spread;
              r = clamp255(r + t);
              g = clamp255(g + t);
              b = clamp255(b + t);
            }
            setColor(p, matcher.nearest(r, g, b));
          }
        }
      }
    }
    if (style.cleanup !== "none") {
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = at(x, y);
          if (!alpha[p]) continue;
          let opaqueNeighbours = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && opaque(x + dx, y + dy)) opaqueNeighbours++;
          if (opaqueNeighbours === 0) {
            alpha[p] = 0;
            continue;
          }
          if (style.cleanup === "despeckle" && !isOutline2[p] && !isLine[p]) {
            const own = rgbKey(color[p * 3], color[p * 3 + 1], color[p * 3 + 2]);
            const votes = /* @__PURE__ */ new Map();
            let same = false;
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              const q = at(x + dx, y + dy);
              if (q < 0 || !alpha[q]) continue;
              const k = rgbKey(color[q * 3], color[q * 3 + 1], color[q * 3 + 2]);
              if (k === own) {
                same = true;
                break;
              }
              votes.set(k, (votes.get(k) || 0) + 1);
            }
            if (!same && votes.size) {
              let bestK = own, bestN = 0;
              for (const [k, n] of votes) if (n > bestN) {
                bestN = n;
                bestK = k;
              }
              setColor(p, keyToRgb(bestK));
            }
          }
        }
      }
    }
    if (style.pixel_perfect && outlinePixels) {
      const remove = [];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = at(x, y);
          if (!alpha[p] || !isOutline2[p]) continue;
          const h = [opaque(x - 1, y) ? -1 : 0, opaque(x + 1, y) ? 1 : 0].filter(Boolean);
          const v = [opaque(x, y - 1) ? -1 : 0, opaque(x, y + 1) ? 1 : 0].filter(Boolean);
          if (h.length !== 1 || v.length !== 1) continue;
          const dx = h[0], dy = v[0];
          if (opaque(x + dx, y + dy)) continue;
          let others = 0;
          for (const [ox, oy] of [[-dx, -dy], [-dx, dy], [dx, -dy]]) if (opaque(x + ox, y + oy)) others++;
          if (others) continue;
          remove.push(p);
        }
      }
      for (const p of remove) alpha[p] = 0;
    }
    const rgba = new Uint8ClampedArray(N * 4);
    let opaqueCount = 0;
    const colorsUsed = /* @__PURE__ */ new Set();
    for (let p = 0; p < N; p++) {
      if (alpha[p]) {
        rgba[p * 4] = color[p * 3];
        rgba[p * 4 + 1] = color[p * 3 + 1];
        rgba[p * 4 + 2] = color[p * 3 + 2];
        rgba[p * 4 + 3] = 255;
        opaqueCount++;
        colorsUsed.add(rgbKey(color[p * 3], color[p * 3 + 1], color[p * 3 + 2]));
      }
    }
    if (style.background) {
      for (let p = 0; p < N; p++) {
        if (!alpha[p]) {
          rgba[p * 4] = style.background[0];
          rgba[p * 4 + 1] = style.background[1];
          rgba[p * 4 + 2] = style.background[2];
          rgba[p * 4 + 3] = 255;
        }
      }
    } else if (style.alpha_bleed) {
      alphaBleed(rgba, W, H, 6);
    }
    const normalRgba = new Uint8ClampedArray(N * 4);
    for (let p = 0; p < N; p++) {
      if (!alpha[p]) continue;
      const hasGeo = buf.alpha[p] > 0;
      const nx = hasGeo ? buf.normal[p * 3] : 0, ny = hasGeo ? buf.normal[p * 3 + 1] : 0, nz = hasGeo ? buf.normal[p * 3 + 2] : 1;
      normalRgba[p * 4] = Math.round((nx * 0.5 + 0.5) * 255);
      normalRgba[p * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalRgba[p * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normalRgba[p * 4 + 3] = 255;
    }
    return {
      width: W,
      height: H,
      rgba,
      normal_rgba: normalRgba,
      stats: {
        opaque_pixels: opaqueCount,
        colors: colorsUsed.size,
        outline_pixels: outlinePixels,
        line_pixels: linePixels,
        shade_levels_used: [...levelsUsed].sort((a, b) => a - b),
        palette_size: paletteSize
      }
    };
  }
  function clamp255(v) {
    return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  }
  function uniqueColors(color, alpha, N) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (let p = 0; p < N; p++) {
      if (!alpha[p]) continue;
      const k = rgbKey(color[p * 3], color[p * 3 + 1], color[p * 3 + 2]);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(keyToRgb(k));
    }
    return out;
  }
  function paletteSpread(palette) {
    if (palette.length < 2) return 0;
    const gaps = [];
    for (let i = 0; i < palette.length; i++) {
      let best = Infinity;
      for (let j = 0; j < palette.length; j++) {
        if (i === j) continue;
        const d = Math.hypot(palette[i][0] - palette[j][0], palette[i][1] - palette[j][1], palette[i][2] - palette[j][2]);
        if (d < best) best = d;
      }
      gaps.push(best);
    }
    gaps.sort((a, b) => a - b);
    return Math.max(8, Math.min(96, gaps[Math.floor(gaps.length / 2)]));
  }
  function alphaBleed(rgba, W, H, passes) {
    const filled = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) filled[p] = rgba[p * 4 + 3] ? 1 : 0;
    for (let pass = 0; pass < passes; pass++) {
      const next = new Uint8Array(filled);
      let changed = false;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = y * W + x;
          if (filled[p]) continue;
          let r = 0, g = 0, b = 0, n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
              const q = yy * W + xx;
              if (!filled[q]) continue;
              r += rgba[q * 4];
              g += rgba[q * 4 + 1];
              b += rgba[q * 4 + 2];
              n++;
            }
          }
          if (!n) continue;
          rgba[p * 4] = Math.round(r / n);
          rgba[p * 4 + 1] = Math.round(g / n);
          rgba[p * 4 + 2] = Math.round(b / n);
          next[p] = 1;
          changed = true;
        }
      }
      filled.set(next);
      if (!changed) break;
    }
  }
  function collectTextureColors(maxColors = 4096) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    let truncated = false;
    for (const tex of Texture.all) {
      try {
        const canvas = tex.canvas;
        const w = canvas?.width, h = canvas?.height;
        if (!w || !h) continue;
        const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const k = rgbKey(data[i], data[i + 1], data[i + 2]);
          if (seen.has(k)) continue;
          if (out.length >= maxColors) {
            truncated = true;
            break;
          }
          seen.add(k);
          out.push([data[i], data[i + 1], data[i + 2]]);
        }
      } catch {
      }
      if (truncated) break;
    }
    return { colors: out, truncated };
  }
  function flipHorizontal(rgba, W, H) {
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = (y * W + x) * 4, d = (y * W + (W - 1 - x)) * 4;
        out[d] = rgba[s];
        out[d + 1] = rgba[s + 1];
        out[d + 2] = rgba[s + 2];
        out[d + 3] = rgba[s + 3];
      }
    }
    return out;
  }
  function flipNormalMap(rgba, W, H) {
    const out = flipHorizontal(rgba, W, H);
    for (let p = 0; p < W * H; p++) if (out[p * 4 + 3]) out[p * 4] = 255 - out[p * 4];
    return out;
  }

  // plugin/src/handlers/pixelart.ts
  var STYLE_PRESETS = {
    outlined: { shading: "toon", outline: "outer", inner_lines: "depth+parts" },
    clean: { shading: "toon", outline: "none", inner_lines: "none" },
    minecraft: { shading: "blockbench", outline: "none", inner_lines: "none" },
    flat: { shading: "flat", outline: "none", inner_lines: "none" }
  };
  var INNER_LINE_FLAGS = ["depth", "normal", "parts"];
  function parseInnerLines(value, fallback) {
    const text = String(value ?? fallback).toLowerCase().trim();
    const flags = { depth: false, normal: false, parts: false };
    if (text === "none" || text === "") return flags;
    if (text === "all") return { depth: true, normal: true, parts: true };
    for (const part of text.split(/[+,\s]+/)) {
      if (!INNER_LINE_FLAGS.includes(part)) {
        fail(`"inner_lines" must combine ${INNER_LINE_FLAGS.join(", ")} with "+" (e.g. "depth+parts"), or be "all"/"none" \u2014 got ${JSON.stringify(value)}.`);
      }
      flags[part] = true;
    }
    return flags;
  }
  function innerLinesLabel(flags) {
    const on = INNER_LINE_FLAGS.filter((f) => flags[f]);
    return on.length ? on.join("+") : "none";
  }
  function parseSize(size) {
    if (size == null) return [32, 32];
    if (typeof size === "number") return [clampInt(size, 8, 512), clampInt(size, 8, 512)];
    if (Array.isArray(size) && size.length === 2) return [clampInt(size[0], 8, 512), clampInt(size[1], 8, 512)];
    fail(`"size" must be a number (16, 32, 64, 128 \u2026) or [width, height], got ${JSON.stringify(size)}.`);
  }
  function parseColor2(value, what) {
    if (value == null) return void 0;
    const rgb = parseHex(String(value));
    if (!rgb) fail(`${what} must be a hex colour like "#1a1c2c", got ${JSON.stringify(value)}.`);
    return rgb;
  }
  function oneOf(value, valid, fallback, what) {
    if (value == null) return fallback;
    if (!valid.includes(value)) fail(`${what} must be one of ${valid.join(", ")}, got ${JSON.stringify(value)}.`);
    return value;
  }
  function parsePalette(value) {
    if (value == null) return "source";
    if (Array.isArray(value)) {
      const colors = value.map((v) => parseColor2(v, "palette entry")).filter(Boolean);
      if (!colors.length) fail('"palette" array is empty.');
      return colors;
    }
    const s = String(value).toLowerCase();
    if (s === "source" || s === "auto" || s === "none") return s;
    const named = PALETTES[s];
    if (!named) fail(`Unknown palette "${value}". Use "source" (the model's own texture colours + shade ramps, default), "auto" (median cut to max_colors), "none", a built-in name (${paletteNames().join(", ")}) or an array of hex colours.`);
    return named.colors.map((h) => parseHex(h));
  }
  function parseStyle(params, size, ppu) {
    const presetName = oneOf(params.style, ["outlined", "clean", "minecraft", "flat"], "outlined", '"style"');
    const preset = STYLE_PRESETS[presetName];
    const minSide = Math.min(size[0], size[1]);
    const shading = oneOf(params.shading, ["toon", "blockbench", "flat"], preset.shading, '"shading"');
    const defaultLevels = minSide <= 16 ? 2 : minSide <= 48 ? 3 : 4;
    const light = Array.isArray(params.light) && params.light.length === 3 ? [Number(params.light[0]), Number(params.light[1]), Number(params.light[2])] : [-0.35, 0.75, 0.45];
    if (light.some((v) => !isFinite(v)) || Math.hypot(light[0], light[1], light[2]) < 1e-6) fail('"light" must be a non-zero [x, y, z] direction (x = image right, y = up, z = toward the camera).');
    const outlineColor = params.outline_color == null || params.outline_color === "auto" ? "auto" : parseColor2(params.outline_color, '"outline_color"');
    const lineColor = params.line_color == null || params.line_color === "auto" ? "auto" : parseColor2(params.line_color, '"line_color"');
    const palette = parsePalette(params.palette);
    const defaultMaxColors = minSide <= 16 ? 12 : minSide <= 32 ? 24 : minSide <= 64 ? 40 : 64;
    const dither = oneOf(params.dither, ["none", "bayer2", "bayer4", "bayer8"], "none", '"dither"');
    return {
      shading,
      shade_levels: clampInt(params.shade_levels ?? defaultLevels, 1, 5),
      light,
      ramp: rampOptions(params.ramp),
      outline: oneOf(params.outline, ["none", "outer", "inner"], preset.outline, '"outline"'),
      outline_color: outlineColor,
      outline_connectivity: params.outline_connectivity === 8 ? 8 : 4,
      inner_lines: parseInnerLines(params.inner_lines, preset.inner_lines),
      line_depth_threshold: typeof params.line_depth_threshold === "number" ? Math.max(0.01, params.line_depth_threshold) : Math.max(1.5, 2.5 / ppu),
      line_side: oneOf(params.line_side, ["near", "far"], "near", '"line_side"'),
      line_color: lineColor,
      palette,
      max_colors: clampInt(params.max_colors ?? defaultMaxColors, 2, 256),
      dither,
      dither_strength: typeof params.dither_strength === "number" ? Math.max(0, Math.min(1, params.dither_strength)) : 0.5,
      cleanup: oneOf(params.cleanup, ["none", "specks", "despeckle"], "specks", '"cleanup"'),
      pixel_perfect: params.pixel_perfect !== false,
      alpha_bleed: params.alpha_bleed !== false,
      background: parseColor2(params.background, '"background"')
    };
  }
  function describeStyle(style) {
    return {
      shading: style.shading,
      shade_levels: style.shading === "toon" ? style.shade_levels : void 0,
      light: style.shading === "toon" ? style.light : void 0,
      outline: style.outline,
      outline_color: style.outline === "none" ? void 0 : style.outline_color === "auto" ? "auto (selective: darker, cooler shade of the neighbouring colour)" : toHex(style.outline_color),
      inner_lines: innerLinesLabel(style.inner_lines),
      line_depth_threshold: style.inner_lines.depth ? Math.round(style.line_depth_threshold * 100) / 100 : void 0,
      palette: Array.isArray(style.palette) ? `${style.palette.length} colours` : style.palette,
      max_colors: style.palette === "auto" ? style.max_colors : void 0,
      dither: style.dither === "none" ? void 0 : `${style.dither} @ ${style.dither_strength}`,
      cleanup: style.cleanup,
      pixel_perfect: style.pixel_perfect
    };
  }
  function supersampleFor(size, requested) {
    const longest = Math.max(size[0], size[1]);
    let s = typeof requested === "number" ? clampInt(requested, 1, 8) : longest <= 64 ? 4 : longest <= 128 ? 3 : 2;
    while (longest * s > 2048 && s > 1) s--;
    return s;
  }
  function ensureAnimateMode2() {
    if (Mode.selected?.id !== "animate" && Modes.options?.animate?.condition?.() !== false) {
      try {
        Modes.options.animate.select();
      } catch {
      }
    }
  }
  function planSamples(params) {
    const names = Array.isArray(params.animations) ? params.animations : params.animation ? [params.animation] : [];
    const fps = Math.max(1, Math.min(60, Number(params.fps) || 12));
    if (!names.length) {
      const time = typeof params.time === "number" ? params.time : void 0;
      let anim = null;
      if (time !== void 0 && Format.animation_mode) {
        anim = Animation.selected || null;
        if (!anim) fail('"time" needs an animation: pass "animation" (name/uuid) as well.');
      }
      const pose = oneOf(params.pose, ["rest", "current"], "rest", '"pose"');
      return { samples: [{ tag: anim ? anim.name : "static", time: time ?? 0, duration_ms: Math.round(1e3 / fps), animation: anim, rest: !anim && pose === "rest" }], animations: [], fps };
    }
    if (!Format.animation_mode) fail(`Format "${Format.id}" has no animations \u2014 drop "animation" to render the static model.`);
    const samples = [];
    const plans = [];
    for (const name of names) {
      const anim = resolveAnimation(name);
      const length = anim.length || anim.getMaxLength?.() || 0;
      let times;
      if (Array.isArray(params.times) && params.times.length) {
        if (names.length > 1) fail('"times" can only be used with a single animation.');
        times = params.times.map((t) => Math.max(0, Number(t) || 0));
      } else {
        let count;
        if (typeof params.frames === "number") {
          count = clampInt(params.frames, 1, 256);
          times = Array.from({ length: count }, (_, i) => count === 1 ? 0 : i / (anim.loop === "loop" ? count : Math.max(1, count - 1)) * length);
        } else {
          const loop = anim.loop === "loop";
          count = Math.max(1, Math.round(length * fps) + (loop ? 0 : 1));
          count = Math.min(count, 256);
          times = Array.from({ length: count }, (_, i) => i / fps);
        }
      }
      plans.push({ name: anim.name, fps, loop: anim.loop, length: Math.round(length * 1e3) / 1e3, frames: times.length });
      for (const t of times) samples.push({ tag: anim.name, time: Math.round(t * 1e5) / 1e5, duration_ms: Math.round(1e3 / fps), animation: anim });
    }
    return { samples, animations: plans, fps };
  }
  function applyPose(sample) {
    if (!sample.animation) {
      if (sample.rest && Modes.animate) {
        try {
          Animator.showDefaultPose();
        } catch {
        }
      }
      return;
    }
    ensureAnimateMode2();
    if (Animation.selected !== sample.animation) sample.animation.select();
    Timeline.setTime(Math.max(0, sample.time));
    Animator.preview();
  }
  function restoreViewportPose() {
    if (Modes.animate && Animation.selected) {
      try {
        Animator.preview();
      } catch {
      }
    }
  }
  function unionBounds(target, b) {
    target.umin = Math.min(target.umin, b.umin);
    target.umax = Math.max(target.umax, b.umax);
    target.vmin = Math.min(target.vmin, b.vmin);
    target.vmax = Math.max(target.vmax, b.vmax);
    target.dmin = Math.min(target.dmin, b.dmin);
    target.dmax = Math.max(target.dmax, b.dmax);
    target.any = target.any || b.any;
  }
  function referenceModelObjects(include) {
    if (!include || typeof PreviewModel === "undefined") return [];
    try {
      return PreviewModel.getActiveModels().filter((m) => !m.internal && m.model_3d).map((m) => m.model_3d);
    } catch {
      return [];
    }
  }
  function prepareJob(params, directions, samples) {
    requireProject();
    const elements = renderableElements();
    const extraObjects = referenceModelObjects(params.include_reference_models === true);
    if (!elements.length && !extraObjects.length) fail("The project has no visible cubes or meshes to render.");
    const size = parseSize(params.size);
    const padding = clampInt(params.padding ?? 1, 0, Math.floor(Math.min(size[0], size[1]) / 4));
    const warnings = [];
    const bases = directions.map((d) => viewBasis(d.yaw, d.pitch));
    const bounds = { umin: Infinity, umax: -Infinity, vmin: Infinity, vmax: -Infinity, dmin: Infinity, dmax: -Infinity, origin: { u: 0, v: 0, d: 0 }, any: false };
    for (const sample of samples) {
      applyPose(sample);
      for (const basis of bases) unionBounds(bounds, projectBounds(basis, elements, extraObjects));
    }
    const texel_density = textureTexelDensity();
    const frame = fitFrame(bounds, {
      width: size[0],
      height: size[1],
      padding,
      pixels_per_unit: typeof params.pixels_per_unit === "number" && params.pixels_per_unit > 0 ? params.pixels_per_unit : void 0,
      scale_snap: oneOf(params.scale_snap, ["texel", "integer", "half", "none"], "texel", '"scale_snap"'),
      texel_density,
      anchor: oneOf(params.anchor, ["auto", "origin", "bounds", "center"], "auto", '"anchor"')
    });
    if (frame.clipped) {
      warnings.push(`At ${frame.pixels_per_unit} px per unit the model needs a ${frame.required_size[0]}x${frame.required_size[1]} frame but the frame is ${size[0]}x${size[1]} \u2014 parts are cut off. Use a bigger "size", a smaller "pixels_per_unit", or drop "pixels_per_unit" to auto-fit.`);
    }
    const style = parseStyle(params, size, frame.pixels_per_unit);
    if (style.outline === "outer" && padding === 0) warnings.push('"outline": "outer" adds a 1 px border around the sprite but "padding" is 0, so the outline is clipped at the frame edge. Use padding \u2265 1.');
    const supersample = supersampleFor(size, params.supersample);
    const pass = {
      supersample,
      alpha_threshold: typeof params.alpha_threshold === "number" ? Math.max(0.05, Math.min(1, params.alpha_threshold)) : 0.5,
      sampling: oneOf(params.sampling, ["mode", "center"], "mode", '"sampling"'),
      include_reference_models: params.include_reference_models === true,
      extra_objects: extraObjects
    };
    let sourceColors = null;
    if (style.palette === "source") {
      const collected = collectTextureColors();
      sourceColors = collected.colors;
      if (collected.truncated) warnings.push('The textures hold more than 4096 distinct colours \u2014 they are not pixel art, so "palette": "source" only used the first 4096. Prefer "palette": "auto" with "max_colors".');
    }
    return { size, padding, directions, bases, samples, frame, bounds, style, pass, texel_density, sourceColors, warnings };
  }
  async function renderJob(job, onProgress) {
    const cells = [];
    const total = job.samples.length * job.directions.length;
    let done = 0;
    for (const sample of job.samples) {
      applyPose(sample);
      const byDirection = /* @__PURE__ */ new Map();
      for (let i = 0; i < job.directions.length; i++) {
        const dir = job.directions[i];
        let cell;
        if (dir.mirrored_from !== void 0 && byDirection.has(dir.mirrored_from)) {
          const src = byDirection.get(dir.mirrored_from);
          const W = src.processed.width, H = src.processed.height;
          cell = {
            direction: dir,
            sample,
            processed: {
              ...src.processed,
              rgba: flipHorizontal(src.processed.rgba, W, H),
              normal_rgba: flipNormalMap(src.processed.normal_rgba, W, H)
            },
            pivot: [W - src.pivot[0], src.pivot[1]],
            mirrored: true
          };
        } else {
          const buffers = renderPixelFrame(job.bases[i], job.frame, job.bounds, job.pass);
          const light = lightInViewSpace(job.style.light, dir.pitch);
          const processed = processFrame(buffers, job.style, light, job.sourceColors);
          cell = { direction: dir, sample, processed, pivot: [job.frame.pivot[0], job.frame.pivot[1]], mirrored: false };
        }
        byDirection.set(dir.index, cell);
        cells.push(cell);
        done++;
        onProgress?.(done, total);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    return cells;
  }
  function toSheetFrame(cell, multiDirection, keyPrefix) {
    const { processed, direction, sample } = cell;
    const tag = multiDirection ? `${sample.tag}_${direction.name}` : sample.tag;
    return {
      key: `${keyPrefix}${tag}_${String(sample.time).replace(".", "_")}`,
      rgba: processed.rgba,
      normal_rgba: processed.normal_rgba,
      width: processed.width,
      height: processed.height,
      duration_ms: sample.duration_ms,
      tag,
      direction: direction.name,
      compass: direction.compass,
      time: sample.time,
      pivot: cell.pivot
    };
  }
  function sanitizeName(name) {
    return String(name).replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "sprite";
  }
  function joinPath(dir, file) {
    return PathModule.join(dir, file);
  }
  function aggregateStats(cells) {
    const colors = /* @__PURE__ */ new Set();
    let outline = 0, lines = 0, opaque = 0;
    for (const c of cells) {
      const d = c.processed.rgba;
      for (let p = 0; p < d.length; p += 4) if (d[p + 3]) colors.add(d[p] << 16 | d[p + 1] << 8 | d[p + 2]);
      outline += c.processed.stats.outline_pixels;
      lines += c.processed.stats.line_pixels;
      opaque += c.processed.stats.opaque_pixels;
    }
    return { distinct_colors: colors.size, outline_pixels: outline, inner_line_pixels: lines, opaque_pixels: opaque };
  }
  function frameSummary(job) {
    return {
      frame_size: job.size,
      pixels_per_unit: Math.round(job.frame.pixels_per_unit * 1e4) / 1e4,
      texel_size_px: Math.round(job.frame.pixels_per_unit / job.texel_density * 1e4) / 1e4,
      texel_density: job.texel_density,
      supersample: job.pass.supersample,
      pivot: job.frame.pivot,
      pivot_note: "Model origin (0,0,0) in frame pixels from the top-left corner \u2014 use as the sprite anchor (feet).",
      anchor: job.frame.anchor,
      padding: job.padding,
      model_extent_units: {
        width: Math.round((job.bounds.umax - job.bounds.umin) * 100) / 100,
        height: Math.round((job.bounds.vmax - job.bounds.vmin) * 100) / 100
      }
    };
  }
  register("render_pixel_art", async (params) => {
    requireProject();
    const views = Array.isArray(params.views) && params.views.length ? params.views : [params.view ?? "side"];
    const directionCount = clampInt(params.directions ?? 1, 1, 16);
    let directions;
    let viewInfo;
    if (directionCount > 1) {
      if (views.length > 1) fail('Use either "views" (several presets) or "directions" (rotation set), not both.');
      viewInfo = resolveView(views[0], params.yaw, params.pitch);
      directions = buildDirections(directionCount, viewInfo.yaw, viewInfo.pitch, params.mirror_directions === true);
    } else {
      viewInfo = resolveView(views[0], params.yaw, params.pitch);
      directions = views.map((v, i) => {
        const r = resolveView(v, views.length === 1 ? params.yaw : void 0, views.length === 1 ? params.pitch : void 0);
        return { index: i, yaw: r.yaw, pitch: r.pitch, name: r.name, compass: "" };
      });
    }
    const { samples } = planSamples({ ...params, animations: void 0, animation: params.animation, times: void 0, frames: void 0 });
    const single = samples.slice(0, 1);
    let job;
    let cells;
    try {
      job = prepareJob(params, directions, single);
      cells = await renderJob(job);
    } finally {
      restoreViewportPose();
    }
    const frames = cells.map((c) => toSheetFrame(c, directionCount > 1, ""));
    const strip = packSheet(frames, { columns: Math.min(frames.length, 8), padding: 2, margin: 0, extrude: 0, pot: false }, false);
    const scale = typeof params.preview_scale === "number" ? clampInt(params.preview_scale, 1, 16) : previewScaleFor(strip.width, strip.height, 640);
    const files = [];
    if (params.directory) {
      const name = sanitizeName(params.name || `${Project.name || "model"}_pixelart`);
      for (const cell of cells) {
        const label = cell.direction.name;
        const file = joinPath(params.directory, `${name}_${sanitizeName(label)}.png`);
        writePng(file, rgbaToPngDataUrl(cell.processed.rgba, cell.processed.width, cell.processed.height));
        files.push(file);
        if (params.normal_map) {
          const nfile = joinPath(params.directory, `${name}_${sanitizeName(label)}_normal.png`);
          writePng(nfile, rgbaToPngDataUrl(cell.processed.normal_rgba, cell.processed.width, cell.processed.height));
          files.push(nfile);
        }
      }
    }
    return {
      views: cells.map((c) => ({
        name: c.direction.name,
        compass: directionCount > 1 ? c.direction.compass : void 0,
        yaw: Math.round(c.direction.yaw * 100) / 100,
        pitch: Math.round(c.direction.pitch * 100) / 100,
        mirrored: c.mirrored || void 0,
        colors: c.processed.stats.colors,
        opaque_pixels: c.processed.stats.opaque_pixels,
        outline_pixels: c.processed.stats.outline_pixels || void 0,
        inner_line_pixels: c.processed.stats.line_pixels || void 0
      })),
      ...frameSummary(job),
      style: describeStyle(job.style),
      pose: single[0].animation ? { animation: single[0].tag, time: single[0].time } : single[0].rest ? "rest" : "current viewport pose",
      files: files.length ? files : void 0,
      preview: `The image is a contact strip of the ${cells.length} frame(s) at ${scale}x nearest-neighbour zoom (real size ${job.size[0]}x${job.size[1]}). Pass "directory" to write the true-size PNGs.`,
      warnings: job.warnings.length ? job.warnings : void 0,
      __image: upscaledPreview(strip.rgba, strip.width, strip.height, scale)
    };
  });
  register("export_pixel_sprites", async (params) => {
    requireProject();
    const viewInfo = resolveView(params.view ?? "side", params.yaw, params.pitch);
    const directionCount = clampInt(params.directions ?? 1, 1, 16);
    const directions = buildDirections(directionCount, viewInfo.yaw, viewInfo.pitch, params.mirror_directions === true);
    const { samples, animations, fps } = planSamples(params);
    if (samples.length * directions.length > 2048) fail(`${samples.length} frames x ${directions.length} directions = ${samples.length * directions.length} renders \u2014 too many. Lower "fps"/"frames" or "directions".`);
    let job;
    let cells;
    try {
      job = prepareJob(params, directions, samples);
      cells = await renderJob(job);
    } finally {
      restoreViewportPose();
    }
    const output = params.output || {};
    const layout = {
      columns: typeof output.columns === "number" && output.columns > 0 ? Math.round(output.columns) : void 0,
      padding: clampInt(output.padding ?? 1, 0, 64),
      margin: clampInt(output.margin ?? 0, 0, 64),
      extrude: clampInt(output.extrude ?? 0, 0, 8),
      pot: output.pot === true
    };
    const frames = cells.map((c) => toSheetFrame(c, directions.length > 1, ""));
    const ordered = [];
    const tagsInOrder = [];
    for (const f of frames) if (!tagsInOrder.includes(f.tag)) tagsInOrder.push(f.tag);
    for (const tag of tagsInOrder) for (const f of frames) if (f.tag === tag) ordered.push(f);
    const sheet = packSheet(ordered, layout, !layout.columns);
    const name = sanitizeName(output.name || params.name || `${Project.name || "model"}_${animations.length ? animations.map((a) => a.name.replace(/^animation\./, "")).join("_") : "sprites"}`);
    const directory = output.directory || params.directory;
    const files = {};
    const writeSheet = output.sheet !== false;
    const writeFrames = output.frames === true;
    const writeJson = output.json !== "none" && output.json !== false;
    const writeNormal = output.normal_map === true;
    const meta = {
      image: `${name}.png`,
      app_version: PLUGIN_VERSION,
      pixels_per_unit: job.frame.pixels_per_unit,
      frame_size: job.size,
      view: viewInfo,
      directions: directions.map((d) => ({ index: d.index, name: d.name, compass: d.compass, yaw: Math.round(d.yaw * 100) / 100, mirrored_from: d.mirrored_from })),
      style: describeStyle(job.style),
      animations,
      extra: { fps, anchor: job.frame.anchor, texel_density: job.texel_density, pivot: { x: job.frame.pivot[0], y: job.frame.pivot[1] } }
    };
    const json = asepriteJson(sheet, meta, output.json === "array" ? "array" : "hash");
    if (directory) {
      if (writeSheet) {
        const file = joinPath(directory, `${name}.png`);
        writePng(file, rgbaToPngDataUrl(sheet.rgba, sheet.width, sheet.height));
        files.sheet = file;
      }
      if (writeNormal && sheet.normal_rgba) {
        const file = joinPath(directory, `${name}_normal.png`);
        writePng(file, rgbaToPngDataUrl(sheet.normal_rgba, sheet.width, sheet.height));
        files.normal_map = file;
      }
      if (writeJson) {
        const file = joinPath(directory, `${name}.json`);
        writeText(file, JSON.stringify(json, null, 2));
        files.json = file;
      }
      if (writeFrames) {
        let i = 0;
        let first = "";
        for (const cell of sheet.cells) {
          const f = cell.frame;
          const file = joinPath(directory, `${name}_${sanitizeName(f.tag)}_${String(i).padStart(3, "0")}.png`);
          writePng(file, rgbaToPngDataUrl(f.rgba, f.width, f.height));
          if (!first) first = file;
          i++;
        }
        files.frames_pattern = joinPath(directory, `${name}_<tag>_<index>.png`);
        files.first_frame = first;
        files.frame_count = String(i);
      }
      if (output.preview_file === true) {
        const file = joinPath(directory, `${name}_preview.png`);
        writePng(file, upscaledPreview(sheet.rgba, sheet.width, sheet.height, previewScaleFor(sheet.width, sheet.height, 1024), false));
        files.preview = file;
      }
    }
    const scale = typeof params.preview_scale === "number" ? clampInt(params.preview_scale, 1, 16) : previewScaleFor(sheet.width, sheet.height, 768);
    const stats = aggregateStats(cells);
    return {
      name,
      files: directory ? files : void 0,
      note: directory ? void 0 : 'No "output.directory" given \u2014 nothing was written. Pass an absolute folder (see get_status "paths") to save the sheet, JSON and frames.',
      sheet: { width: sheet.width, height: sheet.height, columns: sheet.columns, rows: sheet.rows, cells: sheet.cells.length, padding: layout.padding, margin: layout.margin, extrude: layout.extrude, layout: layout.columns ? `grid (${layout.columns} columns)` : "one row per animation/direction" },
      ...frameSummary(job),
      fps,
      animations: animations.length ? animations : "static (no animation)",
      directions: directions.map((d) => ({ name: d.name, compass: d.compass, yaw: Math.round(d.yaw * 100) / 100, mirrored_from: d.mirrored_from !== void 0 ? directions[d.mirrored_from].name : void 0 })),
      frame_tags: json.meta.frameTags,
      style: describeStyle(job.style),
      stats,
      warnings: job.warnings.length ? job.warnings : void 0,
      preview: `Sheet preview at ${scale}x nearest-neighbour zoom (real size ${sheet.width}x${sheet.height}).`,
      __image: upscaledPreview(sheet.rgba, sheet.width, sheet.height, scale)
    };
  });
  register("pixel_art_presets", () => {
    return {
      views: Object.fromEntries(Object.entries(VIEW_PRESETS).map(([k, v]) => [k, `${v.description} (yaw ${v.yaw}, pitch ${v.pitch})`])),
      styles: {
        outlined: "toon shading + selective outer outline + depth inner lines (default)",
        clean: "toon shading, no outline",
        minecraft: "Blockbench face shading (top 100% / sides 80%,60% / bottom 50%), no outline",
        flat: "texture colours only"
      },
      palettes: Object.fromEntries(Object.entries(PALETTES).map(([k, v]) => [k, `${v.name}: ${v.colors.length} colours`])),
      direction_names: { screen: ["down", "down_right", "right", "up_right", "up", "up_left", "left", "down_left"], compass: ["S", "SE", "E", "NE", "N", "NW", "W", "SW"] },
      defaults: {
        size: 32,
        padding: 1,
        scale_snap: "texel",
        anchor: "auto",
        supersample: "auto (4 for \u226464 px, 3 for \u2264128, 2 above)",
        alpha_threshold: 0.5,
        sampling: "mode",
        shade_levels: "2 for \u226416 px, 3 for \u226448 px, 4 above",
        light: [-0.35, 0.75, 0.45],
        palette: "source",
        dither: "none",
        cleanup: "specks",
        pixel_perfect: true,
        alpha_bleed: true,
        fps: 12
      },
      valid_views: viewPresetNames()
    };
  });

  // plugin/src/handlers/misc.ts
  var DISPLAY_SLOTS = ["thirdperson_righthand", "thirdperson_lefthand", "firstperson_righthand", "firstperson_lefthand", "ground", "gui", "head", "fixed"];
  function displaySlots() {
    return typeof DisplayMode !== "undefined" && Array.isArray(DisplayMode.slots) && DisplayMode.slots.length ? DisplayMode.slots : DISPLAY_SLOTS;
  }
  register("set_display_transforms", (params) => {
    requireProject();
    if (!Format.display_mode) {
      fail(`Format "${Format.id}" has no display transforms. They exist in java_block and bedrock_block formats (how the item looks in hand/gui/ground).`);
    }
    const slot = params.slot;
    if (!displaySlots().includes(slot)) fail(`Invalid slot "${slot}". Valid: ${displaySlots().join(", ")}`);
    Undo.initEdit({ display_slots: [slot] });
    if (!Project.display_settings[slot]) {
      Project.display_settings[slot] = new DisplaySlot(slot);
      const defaults = Format.id === "bedrock_block" && DisplayMode.bedrock_defaults?.[slot];
      if (defaults) Project.display_settings[slot].extend(defaults);
    }
    const data = {};
    if (params.rotation) data.rotation = params.rotation;
    if (params.translation) data.translation = params.translation;
    if (params.scale) data.scale = params.scale;
    if (params.mirror) data.mirror = params.mirror;
    Project.display_settings[slot].extend(data);
    Project.display_settings[slot].update?.();
    Undo.finishEdit("MCP: Edit display transforms", { display_slots: [slot] });
    return {
      slot,
      rotation: Project.display_settings[slot].rotation.slice(),
      translation: Project.display_settings[slot].translation.slice(),
      scale: Project.display_settings[slot].scale.slice()
    };
  });
  register("get_display_transforms", () => {
    requireProject();
    if (!Format.display_mode) fail(`Format "${Format.id}" has no display transforms.`);
    const out = {};
    for (const slot of displaySlots()) {
      const s = Project.display_settings[slot];
      if (s) out[slot] = { rotation: s.rotation.slice(), translation: s.translation.slice(), scale: s.scale.slice() };
    }
    return out;
  });
  register("run_action", (params) => {
    if (!params.id) fail('Pass the "id" of a Blockbench action (BarItems id), e.g. "add_cube", "screenshot_model".');
    const action = BarItems[params.id];
    if (!action) {
      const search = String(params.id).toLowerCase();
      const similar = Object.keys(BarItems).filter((k) => k.toLowerCase().includes(search)).slice(0, 12);
      fail(`Unknown action "${params.id}".${similar.length ? ` Did you mean: ${similar.join(", ")}` : ""}`);
    }
    if (typeof action.trigger === "function") action.trigger();
    else if (typeof action.click === "function") action.click();
    else fail(`Action "${params.id}" is not triggerable (type: ${action.constructor?.name}).`);
    if (params.confirm_dialog && Dialog.open) {
      if (params.dialog_values) {
        try {
          Dialog.open.setFormValues(params.dialog_values, true);
        } catch {
        }
      }
      Dialog.open.confirm();
    }
    return { triggered: params.id, dialog_open: !!Dialog.open };
  });
  var SAFE_NODE_MODULES = [
    "path",
    "crypto",
    "events",
    "zlib",
    "timers",
    "url",
    "string_decoder",
    "querystring",
    "constants",
    "buffer",
    "stream",
    "perf_hooks"
  ];
  var PROMPTING_NODE_MODULES = [
    "fs",
    "process",
    "child_process",
    "https",
    "net",
    "tls",
    "util",
    "os",
    "v8",
    "dialog",
    "clipboard",
    "shell"
  ];
  function scanRequires(code2) {
    const found = [];
    const re = /\b(?:require|requireNativeModule)\s*\(\s*(?:(['"`])([^'"`]*)\1)?/g;
    let m;
    while (m = re.exec(code2)) found.push({ module: m[2] ?? null });
    return found;
  }
  function guardNativeModules(code2, allow) {
    if (allow) return;
    for (const { module } of scanRequires(code2)) {
      const name = module == null ? null : module.replace(/^node:/, "");
      if (name != null && SAFE_NODE_MODULES.includes(name)) continue;
      const what = name == null ? "require() with a computed module name" : `require("${module}")`;
      const why = name != null && !PROMPTING_NODE_MODULES.includes(name) ? `Blockbench does not support that module at all \u2014 the call throws.` : `Blockbench asks for permission through a SYNCHRONOUS NATIVE MODAL (dialog.showMessageBoxSync). It freezes the entire app \u2014 including this bridge \u2014 until someone clicks a button, and the dialog is invisible while the Blockbench window is minimised. Recovering means alt-tabbing to Blockbench by hand; unsaved work is at risk.`;
      fail(
        `eval_code refused to run: ${what}. ${why}
You almost certainly do not need it:
  \u2022 filesystem paths (home, desktop, temp, appdata, user data) \u2192 the "paths" block of get_status / get_project_info, or the global SystemInfo
  \u2022 writing a file \u2192 Blockbench.writeFile(path, {content}) \u2014 or eval_code's own "result_file" param
  \u2022 reading a file \u2192 Blockbench.read([path], {readtype:"text"}, cb)
  \u2022 path joining \u2192 the PathModule global (no require needed)
Freely usable without a prompt: ${SAFE_NODE_MODULES.join(", ")}.
If you truly need a native module, bring the Blockbench window to the FOREGROUND first and re-send with "allow_native_modules": true, then answer the permission dialog.`
      );
    }
  }
  function runEval(code) {
    try {
      return eval(code);
    } catch (err) {
      const wrappable = err instanceof SyntaxError && /Illegal return statement|await is only valid/i.test(String(err.message));
      if (!wrappable) throw err;
      return eval("(async () => {\n" + code + "\n})()");
    }
  }
  register("eval_code", async (params) => {
    if (!params.code) fail('Pass "code" \u2014 JavaScript executed inside Blockbench with full API access (Project, Cube, Group, Animation, Texture, Undo, Canvas, Codecs, ...). The value of the last expression is serialized back; a top-level "return" works too. Returned promises are awaited. Return a "data:image/..." string (or {__image}/{__images}) to send an image back.');
    guardNativeModules(String(params.code), params.allow_native_modules === true);
    let result;
    const wrapUndo = params.undo !== false && !!Project;
    if (wrapUndo) Undo.initEdit({ outliner: true, elements: [...Project.elements], groups: [...Project.groups], textures: [...Texture.all], animations: [...Animation.all], selection: true, bitmap: true });
    try {
      result = runEval(params.code);
      if (result instanceof Promise) result = await result;
    } catch (err2) {
      if (wrapUndo) Undo.cancelEdit(false);
      fail(`eval error: ${err2?.message || err2}
${(err2?.stack || "").split("\n").slice(0, 4).join("\n")}`);
    }
    if (wrapUndo) {
      Undo.finishEdit("MCP: eval_code", {
        outliner: true,
        elements: [...Project.elements],
        groups: [...Project.groups],
        textures: [...Texture.all],
        animations: [...Animation.all],
        selection: true,
        bitmap: true
      });
    }
    const isImage = (v) => typeof v === "string" && v.startsWith("data:image/");
    if (isImage(result)) {
      return { result: "[image]", __image: result };
    }
    if (result && typeof result === "object" && (isImage(result.__image) || Array.isArray(result.__images) && result.__images.every(isImage))) {
      const { __image, __images, ...rest } = result;
      const out = { result: safeJson(rest) };
      if (isImage(__image)) out.__image = __image;
      if (Array.isArray(__images)) out.__images = __images;
      return out;
    }
    let text;
    try {
      text = JSON.stringify(result ?? null);
    } catch {
      text = JSON.stringify(String(result));
    }
    if (params.result_file) {
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
      }
      Blockbench.writeFile(params.result_file, { content: pretty });
      return {
        written_to: params.result_file,
        bytes: pretty.length,
        preview: pretty.slice(0, 1e3) + (pretty.length > 1e3 ? "\n... [see file]" : "")
      };
    }
    const maxLength = Math.max(200, Math.min(2e5, params.max_length ?? 3e4));
    if (text.length > maxLength) {
      return {
        truncated: true,
        full_length: text.length,
        result_preview: text.slice(0, maxLength),
        note: 'Result truncated. Pass "result_file" (absolute path) to write the full result to disk, or "max_length" to raise the limit.'
      };
    }
    try {
      return { result: JSON.parse(text) };
    } catch {
      return { result: text };
    }
  });
  function safeJson(value) {
    try {
      return JSON.parse(JSON.stringify(value ?? null));
    } catch {
      return String(value);
    }
  }
  register("undo", (params) => {
    requireProject();
    const steps = Math.max(1, Math.min(100, params?.steps ?? 1));
    for (let i = 0; i < steps; i++) Undo.undo();
    return { undone: steps };
  });
  register("redo", (params) => {
    requireProject();
    const steps = Math.max(1, Math.min(100, params?.steps ?? 1));
    for (let i = 0; i < steps; i++) Undo.redo();
    return { redone: steps };
  });
  register("get_status", () => {
    return {
      connected: true,
      blockbench_version: Blockbench.version,
      plugin_version: PLUGIN_VERSION,
      compat: getCompatReport(),
      project_open: !!Project,
      project: Project ? { uuid: Project.uuid, name: Project.name, format: Format.id, save_path: Project.save_path || null } : null,
      open_tabs: ModelProject.all.map((p) => ({ uuid: p.uuid, name: p.getDisplayName(), selected: p.selected })),
      paths: systemPaths(false),
      available_commands: listCommands().length,
      features: featureSupport(),
      timers: timerStatus()
    };
  });

  // assets/blockbench-mcp-small.svg
  var blockbench_mcp_small_default = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-labelledby="title">%0A  <title id="title">Blockbench MCP logo (small sizes)</title>%0A  <!-- Small-size cut: larger spark, tucked closer to the block. -->%0A  <g id="symbol">%0A    <path fill="%239C9CFF" d="M96.25 64.00 L170.73 107.00 L96.25 150.00 L21.77 107.00 Z"/>%0A    <path fill="%236464E0" d="M21.77 107.00 L96.25 150.00 L96.25 236.00 L21.77 193.00 Z"/>%0A    <path fill="%234343B5" d="M96.25 150.00 L170.73 107.00 L170.73 193.00 L96.25 236.00 Z"/>%0A    <path fill="%23F59B23" d="M188.25 14.00 Q193.45 54.80 234.25 60.00 Q193.45 65.20 188.25 106.00 Q183.05 65.20 142.25 60.00 Q183.05 54.80 188.25 14.00 Z"/>%0A  </g>%0A</svg>%0A';

  // plugin/src/index.ts
  installApiCompatShim();
  var deletables = [];
  function reg(item) {
    deletables.push(item);
    return item;
  }
  Plugin.register("blockbench_mcp", {
    title: "Blockbench MCP Bridge (Local Independent Edition)",
    author: "Renas Demirbas \xB7 BlockBenchLocal",
    description: "Independent version-resilient MCP bridge: lets AI assistants control Blockbench (Desktop & Self-Hosted 5.2.2 Web Studio) across modeling, texturing, UV, rigging, animation, rendering, pixel-art and export.",
    icon: blockbench_mcp_small_default,
    version: PLUGIN_VERSION,
    variant: "both",
    min_version: "5.0.0",
    tags: ["Interface", "MCP"],
    onload() {
      const compat = installApiCompatShim();
      if (!installUnthrottledTimers() && compat.runtime_mode === "desktop") {
        console.warn("[MCP] Node timers unavailable \u2014 long operations will be slow while the Blockbench window is hidden.");
      }
      reg(new Setting("mcp_bridge_port", {
        name: "MCP Bridge Port",
        description: "Port of the local MCP server the bridge connects to on Desktop (default 8188).",
        category: "general",
        type: "number",
        value: 8188,
        min: 1024,
        max: 65535,
        onChange() {
          restart();
        }
      }));
      const statusDialog = reg(new Dialog("mcp_bridge_status", {
        title: "MCP Bridge Status",
        singleButton: true,
        lines: ['<div id="mcp_bridge_status_content" style="min-width: 340px; padding: 8px 0;"></div>'],
        onOpen() {
          const el = this.object.querySelector("#mcp_bridge_status_content");
          const state = connectionState();
          const report = getCompatReport();
          el.innerHTML = `
          <p><b>Connection:</b> ${state === "connected" ? "\u{1F7E2} Connected to MCP server" : `\u{1F534} ${state} \u2014 start the MCP server or Studio Hub`}</p>
          <p><b>Bridge endpoint:</b> <code>${currentBridgeUrl()}</code></p>
          <p><b>Runtime mode:</b> ${report.runtime_mode} (Blockbench ${Blockbench.version})</p>
          <p><b>Active API shims:</b> ${report.shims_applied.length ? report.shims_applied.join(", ") : "none needed (native)"}</p>
          <p><b>Commands available:</b> ${listCommands().length}</p>`;
        }
      }));
      const action = reg(new Action("mcp_bridge_status_action", {
        name: "MCP Bridge Status",
        description: "Show the MCP bridge connection status",
        icon: "hub",
        category: "tools",
        click() {
          statusDialog.show();
        }
      }));
      MenuBar.addAction(action, "tools");
      try {
        const bar = document.getElementById("status_bar");
        if (bar) {
          const badge = document.createElement("div");
          badge.id = "mcp_status_bar_badge";
          badge.style.cssText = "display:inline-flex;align-items:center;gap:5px;padding:0 8px;cursor:pointer;font-size:12px;user-select:none;opacity:0.92;";
          badge.title = "Click for Blockbench MCP Bridge status";
          badge.onclick = () => statusDialog.show();
          const renderBadge = (st) => {
            const dot2 = st === "connected" ? "#3ddc84" : st === "connecting" ? "#f5b942" : "#ff6b6b";
            badge.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${dot2};display:inline-block;"></span><span>MCP: ${st}</span>`;
          };
          renderBadge(connectionState());
          onConnectionStateChange(renderBadge);
          bar.appendChild(badge);
          deletables.push({ delete: () => badge.remove() });
        }
      } catch {
      }
      window.BlockbenchMCP = {
        version: PLUGIN_VERSION,
        registerTool: registerExternalTool,
        getCompatReport,
        listCommands
      };
      window.dispatchEvent?.(new CustomEvent("blockbench_mcp_ready"));
      connect();
    },
    onunload() {
      delete window.BlockbenchMCP;
      shutdown();
      uninstallUnthrottledTimers();
      stopRecording();
      deletables.forEach((d) => d.delete?.());
      deletables.length = 0;
    }
  });
})();
