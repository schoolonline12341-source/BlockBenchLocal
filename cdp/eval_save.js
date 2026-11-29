#!/usr/bin/env node
// Evaluate a JS expression returning a data URL / base64 / UTF-8 string and save directly to disk.
// Usage: node cdp/eval_save.js output/shot.png "Preview.selected.canvas.toDataURL('image/png')"
import fs from 'node:fs';
import path from 'node:path';
import { evalInBlockbench } from './cdp_lib.js';

const [outFile, ...exprParts] = process.argv.slice(2);
const expr = exprParts.join(' ');
if (!outFile || !expr) {
  console.error('Usage: node cdp/eval_save.js <output-path> "<js-expression>"');
  process.exit(1);
}

const val = await evalInBlockbench(expr);
if (val == null) {
  console.error('Expression returned null/undefined');
  process.exit(1);
}

fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
const str = String(val);
if (str.startsWith('data:')) {
  const b64 = str.split(',')[1] || '';
  fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
} else if (/\.(png|jpg|jpeg|webp|glb|zip|mcaddon)$/i.test(outFile)) {
  fs.writeFileSync(outFile, Buffer.from(str, 'base64'));
} else {
  fs.writeFileSync(outFile, str, 'utf8');
}
console.log(`Saved ${fs.statSync(outFile).size} bytes -> ${outFile}`);
