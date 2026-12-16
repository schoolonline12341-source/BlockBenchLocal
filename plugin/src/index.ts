// Blockbench MCP bridge plugin. File name must stay `blockbench_mcp.js`
// (plugin id == file name). Import side-effects register all command handlers.
import { installApiCompatShim, getCompatReport } from './compat';
installApiCompatShim();
import { installUnthrottledTimers, uninstallUnthrottledTimers } from './timers';
import './handlers/project';
import './handlers/symmetry';
import './handlers/elements';
import './handlers/outline';
import './handlers/geometry';
import './handlers/textures';
import './handlers/paint';
import './handlers/layers';
import './handlers/uv';
import './handlers/unwrap';
import './handlers/meshedit';
import './handlers/meshgen';
import './handlers/meshdeform';
import './handlers/smooth';
import './handlers/bake';
import './handlers/seams';
import './handlers/pbr';
import './handlers/palette';
import './handlers/reference';
import './handlers/record';
import { stopRecording } from './handlers/record';
import './handlers/animation';
import './handlers/rigging';
import './handlers/armature';
import './handlers/weights';
import './handlers/camera';
import './handlers/scene';
import './handlers/io';
import './handlers/pixelart';
import './handlers/misc';
import { connect, shutdown, restart, connectionState, currentBridgeUrl, onConnectionStateChange, PLUGIN_VERSION } from './socket';
import { listCommands, registerExternalTool } from './registry';
// Bundled as a data URL (see scripts/build.mjs): the small-size cut reads best at the plugin list's 48 px.
import pluginIcon from '../../assets/blockbench-mcp-small.svg';

const deletables: any[] = [];
function reg<T>(item: T): T {
  deletables.push(item);
  return item;
}

Plugin.register('blockbench_mcp', {
  title: 'Blockbench MCP Bridge (Local Independent Edition)',
  author: 'Renas Demirbas · BlockBenchLocal',
  description: 'Independent version-resilient MCP bridge: lets AI assistants control Blockbench (Desktop & Self-Hosted 5.2.2 Web Studio) across modeling, texturing, UV, rigging, animation, rendering, pixel-art and export.',
  icon: pluginIcon,
  version: PLUGIN_VERSION,
  variant: 'both',
  min_version: '5.0.0',
  tags: ['Interface', 'MCP'],
  onload() {
    const compat = installApiCompatShim();
    // Before anything else: Chromium throttles timers to ~1/second in a hidden
    // window, which stalls every Blockbench operation that yields through
    // setTimeout (texture templates above all). See plugin/src/timers.ts.
    if (!installUnthrottledTimers() && compat.runtime_mode === 'desktop') {
      console.warn('[MCP] Node timers unavailable — long operations will be slow while the Blockbench window is hidden.');
    }

    reg(new Setting('mcp_bridge_port', {
      name: 'MCP Bridge Port',
      description: 'Port of the local MCP server the bridge connects to on Desktop (default 8188).',
      category: 'general',
      type: 'number',
      value: 8188,
      min: 1024,
      max: 65535,
      onChange() {
        restart();
      },
    }));

    const statusDialog = reg(new Dialog('mcp_bridge_status', {
      title: 'MCP Bridge Status',
      singleButton: true,
      lines: ['<div id="mcp_bridge_status_content" style="min-width: 340px; padding: 8px 0;"></div>'],
      onOpen() {
        const el = (this as any).object.querySelector('#mcp_bridge_status_content');
        const state = connectionState();
        const report = getCompatReport();
        el.innerHTML = `
          <p><b>Connection:</b> ${state === 'connected' ? '🟢 Connected to MCP server' : `🔴 ${state} — start the MCP server or Studio Hub`}</p>
          <p><b>Bridge endpoint:</b> <code>${currentBridgeUrl()}</code></p>
          <p><b>Runtime mode:</b> ${report.runtime_mode} (Blockbench ${Blockbench.version})</p>
          <p><b>Active API shims:</b> ${report.shims_applied.length ? report.shims_applied.join(', ') : 'none needed (native)'}</p>
          <p><b>Commands available:</b> ${listCommands().length}</p>`;
      },
    }));

    const action = reg(new Action('mcp_bridge_status_action', {
      name: 'MCP Bridge Status',
      description: 'Show the MCP bridge connection status',
      icon: 'hub',
      category: 'tools',
      click() {
        statusDialog.show();
      },
    }));
    MenuBar.addAction(action, 'tools');

    // Status-bar indicator so users immediately see live MCP connection health
    try {
      const bar = document.getElementById('status_bar');
      if (bar) {
        const badge = document.createElement('div');
        badge.id = 'mcp_status_bar_badge';
        badge.style.cssText = 'display:inline-flex;align-items:center;gap:5px;padding:0 8px;cursor:pointer;font-size:12px;user-select:none;opacity:0.92;';
        badge.title = 'Click for Blockbench MCP Bridge status';
        badge.onclick = () => statusDialog.show();
        const renderBadge = (st: string) => {
          const dot = st === 'connected' ? '#3ddc84' : st === 'connecting' ? '#f5b942' : '#ff6b6b';
          badge.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${dot};display:inline-block;"></span><span>MCP: ${st}</span>`;
        };
        renderBadge(connectionState());
        onConnectionStateChange(renderBadge);
        bar.appendChild(badge);
        deletables.push({ delete: () => badge.remove() });
      }
    } catch { /* non-DOM test harness */ }

    // Public API for other plugins & automated compatibility verification.
    (window as any).BlockbenchMCP = {
      version: PLUGIN_VERSION,
      registerTool: registerExternalTool,
      getCompatReport,
      listCommands,
    };
    window.dispatchEvent?.(new CustomEvent('blockbench_mcp_ready'));

    connect();
  },
  onunload() {
    delete (window as any).BlockbenchMCP;
    shutdown();
    uninstallUnthrottledTimers();
    stopRecording();
    deletables.forEach((d) => d.delete?.());
    deletables.length = 0;
  },
});
