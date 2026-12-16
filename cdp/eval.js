#!/usr/bin/env node
// Evaluate a JS expression inside Blockbench's renderer over CDP and print JSON output.
// Usage: node cdp/eval.js "Blockbench.version"
import { evalInBlockbench } from './cdp_lib.js';

const expr = process.argv.slice(2).join(' ');
if (!expr) {
  console.error('Usage: node cdp/eval.js "<javascript-expression>"');
  process.exit(1);
}

const out = await evalInBlockbench(expr);
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
