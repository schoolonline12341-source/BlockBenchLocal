#!/usr/bin/env node
// Compile active Blockbench project to .bbmodel, .geo.json, .animation.json, and .gltf (Guide Section 17.2)
// Usage: node cdp/compile_all.js output/my_mob
import fs from 'node:fs';
import path from 'node:path';
import { evalInBlockbench } from './cdp_lib.js';

const prefix = process.argv[2] || 'output/exported_model';
fs.mkdirSync(path.dirname(path.resolve(prefix)), { recursive: true });

const bundle = await evalInBlockbench(`
  (async () => {
    if (!window.Project) throw new Error('No open project in Blockbench');
    const bbmodel = Codecs.project.compile();
    const geo = Codecs.bedrock ? Codecs.bedrock.compile() : null;
    const anim = Animation.all.length && AnimationCodec?.codecs?.bedrock
      ? JSON.stringify(AnimationCodec.codecs.bedrock.compileFile(Animation.all), null, 2)
      : null;
    let gltf = null;
    if (Codecs.gltf) {
      const c = await Codecs.gltf.compile({ encoding: 'ascii' });
      gltf = typeof c === 'string' ? c : JSON.stringify(c, null, 2);
    }
    const textures = Texture.all.map((t) => ({ name: t.name.replace(/\\.png$/i, '') + '.png', dataUrl: t.getDataURL() }));
    return { bbmodel, geo, anim, gltf, textures };
  })()
`);

fs.writeFileSync(`${prefix}.bbmodel`, bundle.bbmodel, 'utf8');
if (bundle.geo) fs.writeFileSync(`${prefix}.geo.json`, typeof bundle.geo === 'string' ? bundle.geo : JSON.stringify(bundle.geo, null, 2), 'utf8');
if (bundle.anim) fs.writeFileSync(`${prefix}.animation.json`, bundle.anim, 'utf8');
if (bundle.gltf) fs.writeFileSync(`${prefix}.gltf`, bundle.gltf, 'utf8');
for (const tex of bundle.textures || []) {
  const b64 = String(tex.dataUrl).split(',')[1] || '';
  fs.writeFileSync(path.join(path.dirname(prefix), tex.name), Buffer.from(b64, 'base64'));
}
console.log(`Exported project bundle with prefix: ${prefix}`);
