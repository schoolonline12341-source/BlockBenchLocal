#!/usr/bin/env node
// Multi-instance CDP bootstrapper: sets per-slot MCP port and activates plugin
import { evalInBlockbench } from '../cdp/cdp_lib.js';

const slot = Number(process.argv[2] || 0);
const cdpPort = 9222 + slot;
const bridgePort = 8188 + slot;
const guideHttpPort = 39741 + slot;

const res = await evalInBlockbench(`
  (() => {
    if (window.settings?.mcp_bridge_port) {
      window.settings.mcp_bridge_port.set(${bridgePort});
    }
    if (window.settings?.mcp_port) {
      window.settings.mcp_port.value = ${guideHttpPort};
    }
    return {
      slot: ${slot},
      blockbench: window.Blockbench?.version,
      bridgePort: ${bridgePort},
      guideHttpPort: ${guideHttpPort},
      pluginLoaded: !!(window.BlockbenchMCP || window.Plugins?.registered?.blockbench_mcp)
    };
  })()
`, { cdpPort });

console.log('[instance-bootstrap]', JSON.stringify(res));
