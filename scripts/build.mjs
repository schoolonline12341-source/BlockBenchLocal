// Build all BlockBenchLocal standalone bundles into `bundles/` (committed & snapshot-safe)
// and mirror into `dist/` for backward compatibility with test scripts.
//
//   node scripts/build.mjs --release   (default via `npm run build`)
//     -> bundles/blockbench_mcp.js        (75-tool Blockbench Plugin + API Compat + Web/Desktop shim)
//     -> bundles/mcp-server.js            (standalone stdio MCP server + Pure-Headless AI Engine)
//     -> bundles/mcp-http-server.js       (standalone Blockbench 5.2.2 Studio + Streamable HTTP MCP + Bridge Hub)
//     -> bundles/THIRD_PARTY_LICENSES.txt (also mirrored to root THIRD_PARTY_LICENSES.txt)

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

function ensureExecutableShebang(filePath) {
  let text = fs.readFileSync(filePath, 'utf8');
  // Strip any duplicate shebangs inside the body so #!/usr/bin/env node is strictly line 1
  text = text.replace(/^#!\/usr\/bin\/env node\r?\n/gm, '');
  fs.writeFileSync(filePath, `#!/usr/bin/env node\n${text}`, { mode: 0o755 });
}

// 1. 75-tool Blockbench Plugin (Desktop + Frozen 5.2.2 Web Studio)
await esbuild.build({
  entryPoints: [path.join(root, 'plugin/src/index.ts')],
  bundle: true,
  format: 'iife',
  platform: 'node',
  external: ['electron'],
  legalComments: 'inline',
  loader: { '.svg': 'dataurl' },
  banner: { js: notice('Blockbench MCP Plugin (Desktop + Web Studio + API Compat Shim)') },
  outfile: path.join(bundlesDir, 'blockbench_mcp.js'),
  logLevel: 'info',
});

// 2. Standalone Stdio MCP Server (+ Pure-Headless AI Engine)
const stdioServer = await esbuild.build({
  entryPoints: [path.join(root, 'server/src/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  legalComments: 'inline',
  metafile: release,
  ...(release
    ? {
        banner: {
          js: `${notice('Standalone Stdio MCP Server + Pure-Headless Engine', ['Bundled third-party packages and their licenses: THIRD_PARTY_LICENSES.txt'])}\nimport { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);`,
        },
      }
    : { packages: 'external', banner: { js: notice('Stdio MCP Server (dev)') } }),
  outfile: path.join(bundlesDir, 'mcp-server.js'),
  logLevel: 'info',
});
ensureExecutableShebang(path.join(bundlesDir, 'mcp-server.js'));

// 3. Standalone All-in-One HTTP MCP + Frozen Blockbench 5.2.2 Studio Server
const httpServer = await esbuild.build({
  entryPoints: [path.join(root, 'server/src/http-studio.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  legalComments: 'inline',
  metafile: release,
  ...(release
    ? {
        banner: {
          js: `${notice('All-in-One Frozen Blockbench 5.2.2 Studio + Streamable HTTP MCP Server', ['Bundled third-party packages and their licenses: THIRD_PARTY_LICENSES.txt'])}\nimport { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);`,
        },
      }
    : { packages: 'external', banner: { js: notice('HTTP Studio Server (dev)') } }),
  outfile: path.join(bundlesDir, 'mcp-http-server.js'),
  logLevel: 'info',
});
ensureExecutableShebang(path.join(bundlesDir, 'mcp-http-server.js'));

if (release && stdioServer.metafile && httpServer.metafile) {
  const mergedMeta = {
    inputs: {
      ...stdioServer.metafile.inputs,
      ...httpServer.metafile.inputs,
    },
  };
  const bundleLicensePath = path.join(bundlesDir, 'THIRD_PARTY_LICENSES.txt');
  const listed = writeThirdPartyLicenses(
    mergedMeta,
    root,
    bundleLicensePath,
    `BlockBenchLocal ${pkg.version}`,
  );
  // Append vendored browser dependencies (Three.js r128 MIT & Blockbench v5.2.2 GPL-3.0)
  const extraNotices = [
    '',
    '==============================================================================',
    'Additional Vendored Browser & Viewer Dependencies in Repository',
    '==============================================================================',
    '- webapp/ : Official Blockbench v5.2.2 (commit c9ace42ef1b770bdadfe656729c7833b8feb37d2)',
    '  Copyright (C) JannisX11 & Blockbench Contributors — GPL-3.0-or-later (see webapp/LICENSE.MD)',
    '- viewer/vendor/three.min.js : Three.js r128',
    '  Copyright (C) 2010-2021 Three.js authors — MIT License (https://github.com/mrdoob/three.js)',
    '',
  ].join('\n');
  fs.appendFileSync(bundleLicensePath, extraNotices, 'utf8');
  fs.copyFileSync(bundleLicensePath, path.join(root, 'THIRD_PARTY_LICENSES.txt'));
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(bundlesDir, 'LICENSE'));
  console.log(`\nTHIRD_PARTY_LICENSES.txt: ${listed.length} npm packages + vendored browser notices`);
}

// Mirror every output into `dist/` so any legacy scripts referencing `dist/` work seamlessly
for (const name of fs.readdirSync(bundlesDir)) {
  fs.copyFileSync(path.join(bundlesDir, name), path.join(distDir, name));
}
console.log('Synced all bundles to bundles/ and dist/');
