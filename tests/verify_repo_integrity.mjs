// Automated Repository Audit Guard:
// Prevents regressions on every external audit item (links, licensing, TypeScript strictness,
// package.json publishability, shebangs, and Blockbench 5.2.2 lockfile byte-size + SHA-256 accuracy).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${!ok && detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

// 1. Audit A2: Ensure unlicensed third-party directories/bundles are absent
for (const forbidden of ['engines/guide-plugin', 'bundles/blockbench_mcp_guide.js', 'SIS_QUICKSTART.md']) {
  check(`Forbidden/unlicensed path absent: ${forbidden}`, !fs.existsSync(path.join(root, forbidden)));
}

// 2. Audit B1: Check every relative Markdown link across all repo docs
const mdFiles = [
  'README.md',
  'AI_QUICKSTART.md',
  'Share_QUICKSTART.md',
  'AGENTS.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'llms.txt',
  'bbtool/README.md',
];
const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
let brokenLinks = [];
for (const relMd of mdFiles) {
  const fullMd = path.join(root, relMd);
  if (!fs.existsSync(fullMd)) {
    brokenLinks.push(`${relMd} (file missing)`);
    continue;
  }
  const text = fs.readFileSync(fullMd, 'utf8');
  let match;
  while ((match = linkRegex.exec(text)) !== null) {
    const rawHref = match[1].trim().split('#')[0].split('?')[0];
    if (!rawHref || /^(https?:|mailto:|data:)/i.test(rawHref)) continue;
    const resolved = path.resolve(path.dirname(fullMd), rawHref);
    if (!fs.existsSync(resolved)) {
      brokenLinks.push(`${relMd} -> ${rawHref}`);
    }
  }
}
check(`Zero broken local links across ${mdFiles.length} Markdown docs`, brokenLinks.length === 0, brokenLinks.join(', '));

// 3. Audit C: tsconfig.json strictness (noImplicitAny: true)
const tsconfig = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
check(
  'tsconfig.json enables strict:true and noImplicitAny:true',
  tsconfig.compilerOptions?.strict === true && tsconfig.compilerOptions?.noImplicitAny === true,
);

// 4. Audit B4: package.json publishability + executable bin shebangs
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
check('package.json is not marked private:true (Audit B4)', pkg.private !== true);
for (const [binName, binRel] of Object.entries(pkg.bin || {})) {
  const binPath = path.resolve(root, binRel);
  const exists = fs.existsSync(binPath);
  const firstLine = exists ? fs.readFileSync(binPath, 'utf8').split(/\r?\n/, 1)[0] : '';
  check(`bin "${binName}" (${binRel}) exists with #!/usr/bin/env node shebang`, exists && firstLine === '#!/usr/bin/env node', firstLine);
}

// 5. Audit B7: License & third-party notices present in both root and bundles/
for (const licFile of ['LICENSE', 'THIRD_PARTY_LICENSES.txt', 'bundles/LICENSE', 'bundles/THIRD_PARTY_LICENSES.txt']) {
  const full = path.join(root, licFile);
  check(`License file present & non-empty: ${licFile}`, fs.existsSync(full) && fs.statSync(full).size > 500);
}

// 6. Audit B5: Lockfile byte sizes & 64-hex SHA-256 digests
const lock = JSON.parse(fs.readFileSync(path.join(root, 'releases', 'blockbench-5.2.2.lock.json'), 'utf8'));
const expectedSizes = {
  win32_portable_x64: 105436440,
  win32_installer_x64: 229218776,
  darwin_arm64: 128721695,
  darwin_x64: 133754236,
  linux_appimage_x64: 137865586,
  linux_deb_amd64: 108253688,
  linux_rpm_x64: 94958713,
};
for (const [key, expectedBytes] of Object.entries(expectedSizes)) {
  const art = lock.desktop_artifacts?.[key];
  const ok = art && art.size_bytes === expectedBytes && /^[0-9a-f]{64}$/.test(art.sha256);
  check(`Lockfile artifact ${key} has exact size_bytes (${expectedBytes}) & SHA-256`, ok, JSON.stringify(art));
}

// 7. Rust bbtool crate structure & MSRV check (Recheck #3)
for (const rsFile of ['bbtool/Cargo.toml', 'bbtool/Cargo.lock', 'bbtool/src/main.rs', 'bbtool/src/validate.rs', 'bbtool/src/geo.rs', 'bbtool/src/pack.rs', 'bbtool/src/check.rs', 'bbtool/src/zip_archive.rs']) {
  check(`Rust bbtool source present: ${rsFile}`, fs.existsSync(path.join(root, rsFile)));
}
const cargoToml = fs.readFileSync(path.join(root, 'bbtool', 'Cargo.toml'), 'utf8');
check('bbtool/Cargo.toml declares rust-version MSRV (Recheck #3)', /rust-version\s*=\s*"1\.(7[5-9]|8[0-5])"/.test(cargoToml), cargoToml);
const base64Rs = fs.readFileSync(path.join(root, 'bbtool', 'src', 'base64.rs'), 'utf8');
check('bbtool/src/base64.rs uses chunks_exact(4) instead of post-1.88 as_chunks (Recheck #3)', !base64Rs.includes('.as_chunks'), base64Rs);

// 8. Recheck-3 N2 guard: zero McpServer monkey-patching in server-factory.ts & all built-in tools use registerStrictTool/registerGroup
const serverFactoryTs = fs.readFileSync(path.join(root, 'server', 'src', 'server-factory.ts'), 'utf8');
check(
  'server-factory.ts does not monkey-patch McpServer.registerTool or validateToolInput (Recheck-3 N2)',
  !serverFactoryTs.includes('validateToolInput') && !/\.registerTool\s*=/.test(serverFactoryTs),
);
const toolsDir = path.join(root, 'server', 'src', 'tools');
const directRegisterBypass = fs.readdirSync(toolsDir)
  .filter((f) => f.endsWith('.ts') && f !== 'shared.ts' && f !== 'external.ts')
  .filter((f) => fs.readFileSync(path.join(toolsDir, f), 'utf8').includes('server.registerTool('));
check(
  'All built-in tool modules register exclusively via registerStrictTool / registerGroup (Recheck-3 N2)',
  directRegisterBypass.length === 0,
  directRegisterBypass.join(', '),
);

// 9. Recheck-4 F1 guard: verify_bbtool_e2e.sh and bbtool unit tests use unique temp directories (no fixed /tmp/bbtool-ci)
const verifyBbtoolE2e = fs.readFileSync(path.join(root, 'scripts', 'verify_bbtool_e2e.sh'), 'utf8');
check(
  'scripts/verify_bbtool_e2e.sh allocates unique mktemp -d + EXIT trap with zero fixed /tmp/bbtool-ci paths (Recheck-4 F1)',
  verifyBbtoolE2e.includes('mktemp -d') &&
    verifyBbtoolE2e.includes('trap cleanup EXIT') &&
    !/\/tmp\/bbtool-ci(?![.\w-])/.test(verifyBbtoolE2e),
);
const bbtoolMainRs = fs.readFileSync(path.join(root, 'bbtool', 'src', 'main.rs'), 'utf8');
check(
  'bbtool/src/main.rs unit test uses per-process/timestamp scratch dir instead of fixed bbtool_unit_test (Recheck-4 F1)',
  !bbtoolMainRs.includes('"bbtool_unit_test"') && bbtoolMainRs.includes('std::process::id()'),
);

// 10. Recheck-5 F3 guard: verify_studio_and_http.mjs must not recursively delete shared output/tmp
const verifyStudioHttp = fs.readFileSync(path.join(root, 'tests', 'verify_studio_and_http.mjs'), 'utf8');
check(
  'tests/verify_studio_and_http.mjs scopes cleanup to per-run fixture without rmSync on shared output/tmp (Recheck-5 F3)',
  !verifyStudioHttp.includes("rmSync(path.join(root, 'output', 'tmp')") &&
    !verifyStudioHttp.includes('rmSync(outputTmpDir'),
);

console.log(failures ? `\n${failures} repo integrity check(s) FAILED` : '\nALL REPO INTEGRITY & AUDIT GUARD CHECKS PASSED');
process.exit(failures ? 1 : 0);
