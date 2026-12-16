// Automated verification of Cross-Version Blockbench API Compatibility Shim (`plugin/src/compat.ts`)
// and compiled 75-tool plugin bundle (`bundles/blockbench_mcp.js`).
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const baseBundle = fs.readFileSync(path.join(root, 'bundles', 'blockbench_mcp.js'), 'utf8');

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${!ok && detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

function makeMockBlockbenchEnv({ version = '5.2.2', isApp = false, legacySettingsOnly = false } = {}) {
  const registeredSettings = new Map();
  const registeredPlugins = {};
  const writtenFiles = new Map();

  class BoneAnimator {
    constructor() {
      this.rotation = [{ channel: 'rotation', time: 0.5, data_points: [{ x: 15, y: 0, z: 0 }] }];
      this.position = [];
      this.scale = [];
    }
  }
  class Codec {
    afterSave(p) { this.lastSaved = p; }
    write(content, targetPath) {
      if (env.fs.existsSync(targetPath)) return;
      env.Blockbench.writeFile(targetPath, { content }, (p) => this.afterSave(p));
    }
  }

  const SettingCtor = legacySettingsOnly
    ? undefined
    : function Setting(id, opts) {
        registeredSettings.set(id, opts);
        env.settings[id] = { value: opts.value, set(v) { this.value = v; } };
        return { delete() { registeredSettings.delete(id); } };
      };

  const SettingsObj = {
    add: legacySettingsOnly
      ? (id, opts) => {
          registeredSettings.set(id, opts);
          env.settings[id] = { value: opts.value, set(v) { this.value = v; } };
          return { delete() {} };
        }
      : undefined,
    get: (id) => env.settings[id]?.value,
  };

  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      env.__lastWsUrl = url;
    }
    send() {}
    close() {}
  }
  MockWebSocket.OPEN = 1;

  const env = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    isApp,
    __BB_STUDIO_MODE__: !isApp,
    location: isApp
      ? { protocol: 'file:', host: '', hostname: '' }
      : { protocol: 'https:', host: '8080-demo.e2b.app', hostname: '8080-demo.e2b.app', origin: 'https://8080-demo.e2b.app' },
    fetch: async (url, opts) => {
      if (String(url).startsWith('/__studio/fs/write')) {
        const body = JSON.parse(opts.body);
        writtenFiles.set(body.path, body);
        return { ok: true, json: async () => ({ ok: true, path: body.path }), text: async () => 'ok' };
      }
      if (String(url).startsWith('/__studio/fs/read')) {
        const u = new URL(url, 'http://localhost');
        const p = u.searchParams.get('path');
        const hit = writtenFiles.get(p);
        if (!hit) return { ok: false, statusText: 'Not Found', text: async () => 'missing' };
        return { ok: true, json: async () => ({ ok: true, path: p, encoding: hit.encoding, content: hit.content }) };
      }
      return { ok: false, statusText: 'Unhandled', text: async () => '' };
    },
    WebSocket: MockWebSocket,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    dispatchEvent() {},
    addEventListener() {},
    removeEventListener() {},
    document: {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
      getElementById: () => null,
      createElement: () => ({ style: {}, appendChild() {}, getContext: () => ({}) }),
    },
    fs: isApp ? { existsSync: () => false } : null,
    PathModule: isApp ? path : null,
    SystemInfo: isApp ? { home_directory: '/home/test', platform: 'linux' } : null,
    settings: {},
    Settings: SettingsObj,
    Setting: SettingCtor,
    BoneAnimator,
    Codec,
    OutlinerElement: class {},
    OutlinerNode: { uuids: {} },
    Group: class {},
    Cube: class { static properties = {}; },
    Mesh: class {},
    Texture: { all: [], properties: { force_translucent: true } },
    Animation: { all: [] },
    ModelProject: { all: [] },
    Formats: { bedrock: { id: 'bedrock' }, free: { id: 'free', pbr: true, bounding_boxes: true } },
    Format: { id: 'bedrock', animation_mode: true },
    Project: null,
    BarItems: {},
    MenuBar: { addAction() {}, removeAction() {} },
    Dialog: function Dialog() { return { show() {}, delete() {} }; },
    Action: function Action(id, opts) { env.BarItems[id] = opts; return { delete() {} }; },
    Plugin: {
      register(id, opts) {
        registeredPlugins[id] = opts;
      },
    },
    Blockbench: {
      version,
      isWeb: !isApp,
      writeFile(p, opts, cb) { if (isApp) { writtenFiles.set(p, opts); cb?.(p); } },
      read() {},
      showQuickMessage() {},
      dispatchEvent() {},
      on() { return { delete() {} }; },
    },
    registeredSettings,
    registeredPlugins,
    writtenFiles,
  };
  env.window = env;
  env.globalThis = env;
  env.self = env;
  return env;
}

// 1. Test Frozen 5.2.2 Web Studio Runtime (!isApp, HTTPS preview host, null PathModule, null fs)
{
  const env = makeMockBlockbenchEnv({ version: '5.2.2', isApp: false, legacySettingsOnly: false });
  vm.runInNewContext(baseBundle, env);
  const plugin = env.registeredPlugins.blockbench_mcp;
  check('Base plugin registers on Web Studio with variant="both"', plugin?.variant === 'both', JSON.stringify(plugin?.variant));
  plugin.onload();

  // Audit C: Verify exact registered command count rather than mere truthiness
  const commands = env.window.BlockbenchMCP?.listCommands?.() || [];
  check(`Plugin registers >= 85 command handlers (${commands.length} commands)`, commands.length >= 85, `got ${commands.length}`);
  for (const required of ['create_project', 'add_groups', 'add_cubes', 'paint_faces', 'paint_texture', 'set_keyframes', 'validate_model', 'capture_screenshot']) {
    check(`Command handler registered: ${required}`, commands.includes(required));
  }

  check('Web Studio dials same-origin wss://<preview-host>/blockbench', env.__lastWsUrl === 'wss://8080-demo.e2b.app/blockbench', env.__lastWsUrl);
  check('PathModule polyfill installed on Web', typeof env.PathModule?.join === 'function' && env.PathModule.join('/a/b', '../c/file.png') === '/a/c/file.png');
  check('SystemInfo fallback installed on Web', env.SystemInfo?.platform === 'web-studio');

  const anim = new env.BoneAnimator();
  check('BoneAnimator.rotations -> rotation alias works', Array.isArray(anim.rotations) && anim.rotations.length === 1);

  const codec = new env.Codec();
  codec.write('{"hello":"world"}', '/workspace/output/test.geo.json');
  await new Promise((r) => setTimeout(r, 30));
  check('Codec.prototype.write routes through Studio virtual FS when native fs is null', env.writtenFiles.has('/workspace/output/test.geo.json'));

  let readResult = null;
  env.Blockbench.read(['/workspace/output/test.geo.json'], { readtype: 'text' }, (files) => { readResult = files[0]?.content; });
  await new Promise((r) => setTimeout(r, 30));
  check('Blockbench.read fetches virtual file back on Web Studio', readResult === '{"hello":"world"}', String(readResult));
}

// 2. Test Legacy Blockbench 5.0/5.1 Runtime (Settings.add exists, Setting constructor missing)
{
  const env = makeMockBlockbenchEnv({ version: '5.1.0', isApp: true, legacySettingsOnly: true });
  vm.runInNewContext(baseBundle, env);
  env.registeredPlugins.blockbench_mcp.onload();
  check('Legacy 5.1 runtime: new Setting() bridged to Settings.add()', env.registeredSettings.has('mcp_bridge_port'));
  check('Desktop runtime dials ws://127.0.0.1:8188/blockbench', env.__lastWsUrl === 'ws://127.0.0.1:8188/blockbench', env.__lastWsUrl);
}

// 3. Test Future Blockbench 6.x Runtime (Settings.add removed, new Setting present)
{
  const env = makeMockBlockbenchEnv({ version: '6.1.0-future', isApp: true, legacySettingsOnly: false });
  delete env.Settings.add;
  vm.runInNewContext(baseBundle, env);
  env.registeredPlugins.blockbench_mcp.onload();
  check('Future 6.x runtime: Settings.add polyfilled over new Setting()', typeof env.Settings.add === 'function');
  env.Settings.add('custom_future_setting', { value: 42 });
  check('Future 6.x runtime: Settings.add registers setting cleanly', env.registeredSettings.has('custom_future_setting'));
}

console.log(failures ? `\n${failures} compatibility check(s) FAILED` : '\nALL COMPATIBILITY SHIM CHECKS PASSED');
process.exit(failures ? 1 : 0);
