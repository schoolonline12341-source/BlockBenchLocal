#!/usr/bin/env node
// Audit B6: Controlled Blockbench Pin Verifier & Upgrade Generator.
//
// Usage:
//   node scripts/check_blockbench_release.mjs                  # Verify current lockfile against GitHub API
//   node scripts/check_blockbench_release.mjs --check-latest   # Check if a newer Blockbench patch/security release exists
//   node scripts/check_blockbench_release.mjs --generate v5.2.4 # Generate releases/blockbench-5.2.4.lock.json with exact SHA-256 & size_bytes

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const defaultLock = path.join(root, 'releases', 'blockbench-5.2.2.lock.json');
const args = process.argv.slice(2);

async function fetchJson(url) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'BlockBenchLocal-ReleaseVerifier/1.0',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
    return await res.json();
  } catch {
    // Fallback to system curl (respects OS trust store / corporate proxies)
    const curlArgs = ['-fsSL', '-H', 'Accept: application/vnd.github+json', '-H', 'User-Agent: BlockBenchLocal-ReleaseVerifier/1.0'];
    if (process.env.GITHUB_TOKEN) curlArgs.push('-H', `Authorization: Bearer ${process.env.GITHUB_TOKEN}`);
    curlArgs.push(url);
    const out = execFileSync('curl', curlArgs, { encoding: 'utf8' });
    return JSON.parse(out);
  }
}

function mapAssetKey(name, ver) {
  if (name === `Blockbench_${ver}_portable.exe`) return 'win32_portable_x64';
  if (name === `Blockbench_${ver}.exe`) return 'win32_installer_x64';
  if (name === `Blockbench_arm64_${ver}.dmg`) return 'darwin_arm64';
  if (name === `Blockbench_x64_${ver}.dmg`) return 'darwin_x64';
  if (name === `Blockbench_${ver}.AppImage`) return 'linux_appimage_x64';
  if (name === `Blockbench_${ver}.deb`) return 'linux_deb_amd64';
  if (name === `Blockbench_${ver}.rpm`) return 'linux_rpm_x64';
  return null;
}

if (args.includes('--generate')) {
  const tagArg = args[args.indexOf('--generate') + 1];
  if (!tagArg) {
    console.error('Usage: node scripts/check_blockbench_release.mjs --generate v5.2.4');
    process.exit(2);
  }
  const tag = tagArg.startsWith('v') ? tagArg : `v${tagArg}`;
  const ver = tag.slice(1);
  const rel = await fetchJson(`https://api.github.com/repos/JannisX11/blockbench/releases/tags/${tag}`);
  const ref = await fetchJson(`https://api.github.com/repos/JannisX11/blockbench/git/ref/tags/${tag}`).catch(() => null);
  const desktop_artifacts = {};
  for (const asset of rel.assets || []) {
    const key = mapAssetKey(asset.name, ver);
    if (!key) continue;
    const sha256 = String(asset.digest || '').replace(/^sha256:/, '');
    desktop_artifacts[key] = {
      filename: asset.name,
      url: asset.browser_download_url,
      sha256,
      size_bytes: asset.size,
    };
  }
  const outPath = path.join(root, 'releases', `blockbench-${ver}.lock.json`);
  const doc = {
    pinned_version: ver,
    git_tag: tag,
    git_commit: ref?.object?.sha || rel.target_commitish,
    release_url: rel.html_url,
    web_studio_bundled_in_repo: 'webapp/',
    mcp_bundles_in_repo: {
      plugin_75_tools: 'bundles/blockbench_mcp.js',
      stdio_mcp_server: 'bundles/mcp-server.js',
      http_studio_mcp_server: 'bundles/mcp-http-server.js',
    },
    desktop_artifacts,
  };
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + '\n');
  console.log(`Generated verified lockfile: ${outPath} (${Object.keys(desktop_artifacts).length} artifacts)`);
  process.exit(0);
}

const lock = JSON.parse(fs.readFileSync(defaultLock, 'utf8'));
const rel = await fetchJson(`https://api.github.com/repos/JannisX11/blockbench/releases/tags/${lock.git_tag}`);
const byName = new Map((rel.assets || []).map((a) => [a.name, a]));

let mismatches = 0;
for (const [key, item] of Object.entries(lock.desktop_artifacts)) {
  const remote = byName.get(item.filename);
  if (!remote) {
    console.error(`FAIL [${key}]: ${item.filename} missing from GitHub release ${lock.git_tag}`);
    mismatches++;
    continue;
  }
  const remoteSha = String(remote.digest || '').replace(/^sha256:/, '');
  const shaOk = remoteSha === item.sha256;
  const sizeOk = remote.size === item.size_bytes;
  if (!shaOk || !sizeOk) {
    console.error(`FAIL [${key}]: shaOk=${shaOk} (got ${remoteSha}) sizeOk=${sizeOk} (expected ${item.size_bytes}, remote ${remote.size})`);
    mismatches++;
  } else {
    console.log(`OK   [${key}]: ${item.filename} (${item.size_bytes} bytes, sha256=${item.sha256.slice(0, 12)}…)`);
  }
}

if (args.includes('--check-latest')) {
  const latest = await fetchJson('https://api.github.com/repos/JannisX11/blockbench/releases/latest');
  console.log(`\nPinned version : ${lock.git_tag}`);
  console.log(`Upstream latest: ${latest.tag_name} (${latest.html_url})`);
  if (latest.tag_name !== lock.git_tag) {
    console.log(`To generate a lockfile for ${latest.tag_name}: node scripts/check_blockbench_release.mjs --generate ${latest.tag_name}`);
  }
}

process.exit(mismatches ? 1 : 0);
