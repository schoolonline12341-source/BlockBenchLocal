// Build all BlockBenchLocal standalone bundles into `bundles/` (committed & snapshot-safe)
// and mirror into `dist/` for backward compatibility with upstream test scripts.
//
//   node scripts/build.mjs --release   (default via `npm run build`)
//     -> bundles/blockbench_mcp.js        (75-tool Base + API Compat + Web/Desktop plugin)
//     -> bundles/mcp-server.js            (standalone stdio MCP server, deps bundled)
//     -> bundles/mcp-http-server.js       (standalone Blockbench 5.2.2 Studio + Streamable HTTP MCP + Bridge Hub)
//     -> bundles/blockbench_mcp_guide.js  (59-tool Guide plugin with 5.2.2 Settings + rotation fixes)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { writeThirdPartyLicenses } from './third-party-licenses.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const release = process.argv.includes('--release') || !process.argv.includes('--dev');
const bundlesDir = path.join(root, 'bundles');
const distDir = path.join(root, 'dist');
fs.mkdirSync(bundlesDir, { recursive: true });
fs.mkdirSync(distDir, { recursive: true });

const notice = (what, extra = []) => [
  `/*! BlockBenchLocal ${pkg.version} — ${what}`,
  ' * Base MCP Copyright (C) 2026 Renas Demirbas (GPL-3.0-or-later)',
  ` * SPDX-License-Identifier: ${pkg.license}`,
  ...extra.map((l) => ` * ${l}`),
  ' */',
].join('\n');

// 1. Base 75-tool Blockbench Plugin (Desktop + Frozen 5.2.2 Web Studio)
await esbuild.build({
  entryPoints: [path.join(root, 'plugin/src/index.ts')],
  bundle: true,
  format: 'iife',
  platform: 'node',
  external: ['electron'],
  loader: { '.svg': 'dataurl' },
  banner: { js: notice('Blockbench MCP Plugin (Desktop + Web Studio + API Compat Shim)') },
  outfile: path.join(bundlesDir, 'blockbench_mcp.js'),
  logLevel: 'info',
});

// 2. Standalone Stdio MCP Server
const stdioServer = await esbuild.build({
  entryPoints: [path.join(root, 'server/src/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  metafile: release,
  ...(release
    ? {
        banner: {
          js: `${notice('Standalone Stdio MCP Server', ['Bundled third-party packages and their licenses: THIRD_PARTY_LICENSES.txt'])}\nimport { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);`,
        },
      }
    : { packages: 'external', banner: { js: notice('Stdio MCP Server (dev)') } }),
  outfile: path.join(bundlesDir, 'mcp-server.js'),
  logLevel: 'info',
});

// 3. Standalone All-in-One HTTP MCP + Frozen Blockbench 5.2.2 Studio Server
await esbuild.build({
  entryPoints: [path.join(root, 'server/src/http-studio.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  ...(release
    ? {
        banner: {
          js: `${notice('All-in-One Frozen Blockbench 5.2.2 Studio + Streamable HTTP MCP Server')}\nimport { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);`,
        },
      }
    : { packages: 'external', banner: { js: notice('HTTP Studio Server (dev)') } }),
  outfile: path.join(bundlesDir, 'mcp-http-server.js'),
  logLevel: 'info',
});

// 4. Patched 59-tool Guide Plugin (`SwagRee/BlockBenchMCP` v0.6.2 + rotation & 5.2.2 Settings fixes)
const guideEntry = path.join(root, 'engines/guide-plugin/packages/plugin/src/main.ts');
const guideShared = path.join(root, 'engines/guide-plugin/packages/shared/src/index.ts');
if (fs.existsSync(guideEntry)) {
  await esbuild.build({
    entryPoints: [guideEntry],
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    target: 'es2020',
    alias: {
      '@blockbench-mcp/shared': guideShared,
    },
    banner: {
      js: '/*! BlockBench MCP Guide Engine v0.6.2-patched (MIT) — includes fix-rotation-channel & fix-blockbench-522-settings */',
    },
    outfile: path.join(bundlesDir, 'blockbench_mcp_guide.js'),
    logLevel: 'info',
  });
}

if (release && stdioServer.metafile) {
  const listed = writeThirdPartyLicenses(
    stdioServer.metafile,
    root,
    path.join(bundlesDir, 'THIRD_PARTY_LICENSES.txt'),
    `BlockBenchLocal ${pkg.version}`,
  );
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(bundlesDir, 'LICENSE'));
  console.log(`\nTHIRD_PARTY_LICENSES.txt: ${listed.length} packages`);
}

// Mirror every output into `dist/` so any legacy scripts referencing `dist/` work seamlessly
for (const name of fs.readdirSync(bundlesDir)) {
  fs.copyFileSync(path.join(bundlesDir, name), path.join(distDir, name));
}
console.log('Synced all bundles to bundles/ and dist/');
