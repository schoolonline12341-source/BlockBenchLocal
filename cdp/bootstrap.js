#!/usr/bin/env node
// CDP Bootstrap: ensures Settings.add shim is installed in Blockbench 5.2.2,
// loads blockbench_mcp if not yet active, and activates MCP server/bridge.
import { evalInBlockbench } from './cdp_lib.js';

const status = await evalInBlockbench(`
  (async () => {
    if (window.Settings && typeof window.Settings.add !== 'function' && typeof window.Setting === 'function') {
      window.Settings.add = (id, opts) => new window.Setting(id, opts);
    }
    let plugin = window.Plugins?.registered?.blockbench_mcp
      || window.Plugins?.all?.find((p) => p.id === 'blockbench_mcp');
    if (plugin && !plugin.installed && typeof plugin.load === 'function') {
      await plugin.load();
    }
    // Guide plugin optional autostart action
    if (window.BarItems?.mcp_start_server && typeof window.BarItems.mcp_start_server.click === 'function') {
      try { window.BarItems.mcp_start_server.click(); } catch {}
    }
    return {
      ok: true,
      blockbench_version: window.Blockbench?.version,
      webgl: !!document.createElement('canvas').getContext('webgl'),
      mcp_plugin_loaded: !!(window.BlockbenchMCP || window.Plugins?.registered?.blockbench_mcp),
      mcp_bridge_version: window.BlockbenchMCP?.version || 'guide-0.6.2',
    };
  })()
`);

console.log(JSON.stringify(status, null, 2));
