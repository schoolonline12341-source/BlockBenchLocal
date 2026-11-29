// BlockBenchLocal Frozen 5.2.2 Studio Bootstrapper
// Automatically installs & activates the local MCP Bridge plugin on startup
// and mounts a compact MCP Studio Hub menu in the Blockbench header.
(function () {
  const PLUGIN_URL = location.origin + '/plugin/blockbench_mcp.js';

  async function ensureMcpPluginLoaded() {
    let tries = 0;
    while (tries < 120) {
      if (window.Blockbench && window.Blockbench.setup_successful && window.Plugin && window.Plugins) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
      tries++;
    }
    if (!window.Blockbench || !window.Plugin) return;

    // Hide web download nag button so the frozen studio stays distraction-free
    const dl = document.getElementById('web_download_button');
    if (dl) dl.style.display = 'none';

    const existing = window.Plugins.registered?.blockbench_mcp
      || (Array.isArray(window.Plugins.all) && window.Plugins.all.find((p) => p.id === 'blockbench_mcp'));

    if (!existing || !window.BlockbenchMCP) {
      try {
        if (existing && typeof existing.unload === 'function') {
          try { existing.unload(); } catch {}
        }
        await new window.Plugin().loadFromURL(PLUGIN_URL, false);
        console.log('[Studio] Loaded pinned Blockbench MCP plugin from', PLUGIN_URL);
      } catch (err) {
        console.error('[Studio] Failed to auto-load MCP plugin:', err);
      }
    }

    mountStudioHubBar();
  }

  async function loadExampleModel(filename) {
    try {
      const res = await fetch('/examples/' + encodeURIComponent(filename));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const content = await res.text();
      window.loadModelFile({ path: '/workspace/examples/' + filename, name: filename, content });
      if (window.Blockbench?.showQuickMessage) {
        window.Blockbench.showQuickMessage('Loaded ' + filename, 2200);
      }
    } catch (err) {
      console.error('[Studio] Example load failed:', err);
      if (window.Blockbench?.showQuickMessage) {
        window.Blockbench.showQuickMessage('Could not load example: ' + err.message, 3000);
      }
    }
  }

  async function buildProceduralZombieDemo() {
    try {
      const res = await fetch('/__studio/demo/build-zombie', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Demo build failed');
      if (window.Blockbench?.showQuickMessage) {
        window.Blockbench.showQuickMessage('AI MCP built animated Zombie! Switch to Animate tab to play.', 3200);
      }
    } catch (err) {
      console.error('[Studio] Procedural build failed:', err);
      if (window.Blockbench?.showQuickMessage) {
        window.Blockbench.showQuickMessage('Demo error: ' + err.message, 3000);
      }
    }
  }

  function mountStudioHubBar() {
    if (document.getElementById('bb_local_hub_pill')) return;
    const header = document.querySelector('header');
    if (!header) return;

    const wrap = document.createElement('div');
    wrap.id = 'bb_local_hub_pill';
    wrap.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'margin-right:10px',
      'padding:2px 8px',
      'border-radius:6px',
      'background:rgba(30,36,48,0.92)',
      'border:1px solid rgba(99,179,237,0.35)',
      'font-size:12px',
      'color:#e2e8f0',
      'z-index:20',
      'flex-shrink:0',
    ].join(';');

    const btnStyle = 'background:#243044;color:#e2e8f0;border:1px solid #3b4d6b;border-radius:4px;padding:2px 7px;cursor:pointer;font-size:11.5px;line-height:18px;text-decoration:none;';

    wrap.innerHTML = `
      <span id="bb_hub_dot" style="width:8px;height:8px;border-radius:50%;background:#3ddc84;display:inline-block;"></span>
      <strong style="font-weight:600;color:#90cdf4;white-space:nowrap;">v5.2.2 Locked + MCP</strong>
      <select id="bb_demo_select" style="${btnStyle}" title="Load a pre-built animated model or run a live MCP build">
        <option value="">✨ Quick Demo Models…</option>
        <option value="forest_fox.bbmodel">🦊 Forest Fox (Animated)</option>
        <option value="dragon_whelp.bbmodel">🐉 Dragon Whelp (Animated)</option>
        <option value="dungeon_mimic.bbmodel">📦 Dungeon Mimic (Animated)</option>
        <option value="sentinel_drone.bbmodel">🤖 Sentinel Drone (Mesh)</option>
        <option value="__build_zombie__">🧟 Run Live MCP Zombie Builder</option>
      </select>
      <a href="/dashboard" target="_blank" rel="noopener" style="${btnStyle}" title="AI Setup & Copy-Paste Configs for Claude / Cursor / Sis">Setup &amp; AI Config</a>
      <a href="/viewer" target="_blank" rel="noopener" style="${btnStyle}" title="Open Standalone 3D Mob Viewer">3D Viewer</a>
      <a href="/files" target="_blank" rel="noopener" style="${btnStyle}" title="Download saved .bbmodel / .geo.json / .png / .mcaddon files">Files</a>
      <a href="/docs" target="_blank" rel="noopener" style="${btnStyle}" title="Full BlockBench MCP Documentation">Docs</a>
    `;

    header.appendChild(wrap);

    const sel = wrap.querySelector('#bb_demo_select');
    if (sel) {
      sel.addEventListener('change', (e) => {
        const val = e.target.value;
        e.target.value = '';
        if (!val) return;
        if (val === '__build_zombie__') buildProceduralZombieDemo();
        else loadExampleModel(val);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureMcpPluginLoaded);
  } else {
    ensureMcpPluginLoaded();
  }
})();
