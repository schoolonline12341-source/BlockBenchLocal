#!/usr/bin/env node
// Deterministic frame-by-frame animation renderer via CDP (BlockBench_MCP_Guide Section 17.1)
// Usage: node cdp/render_anim.js <animation_name> <frames_count> <out_dir>
import fs from 'node:fs';
import path from 'node:path';
import { evalInBlockbench } from './cdp_lib.js';

const [animName, framesRaw = '12', outDir = 'output/frames'] = process.argv.slice(2);
if (!animName) {
  console.error('Usage: node cdp/render_anim.js <animation_name> [frames=12] [out_dir=output/frames]');
  process.exit(1);
}
const frameCount = Math.max(1, Number(framesRaw) || 12);
fs.mkdirSync(outDir, { recursive: true });

const frames = await evalInBlockbench(`
  (async () => {
    const anim = Animation.all.find((a) => a.name === ${JSON.stringify(animName)}) || Animation.all[0];
    if (!anim) throw new Error('Animation not found');
    Modes.options.animate.select();
    anim.select();
    const len = anim.length || 1.0;
    const shots = [];
    for (let i = 0; i < ${frameCount}; i++) {
      const t = (len * i) / ${frameCount};
      Timeline.setTime(t);
      Animator.preview();
      Preview.selected.render();
      shots.push(Preview.selected.canvas.toDataURL('image/png'));
    }
    return shots;
  })()
`);

frames.forEach((dataUrl, i) => {
  const b64 = String(dataUrl).split(',')[1] || '';
  const file = path.join(outDir, `frame_${String(i).padStart(3, '0')}.png`);
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
});
console.log(`Rendered ${frames.length} PNG frames to ${outDir}`);
