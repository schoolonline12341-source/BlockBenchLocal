#!/usr/bin/env node
// Round-trip geometry check: compiles active project to Bedrock .geo.json and verifies bone/cube counts.
import { evalInBlockbench } from './cdp_lib.js';

const report = await evalInBlockbench(`
  (() => {
    if (!window.Project) throw new Error('No open project');
    const raw = Codecs.bedrock.compile();
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const geo = parsed['minecraft:geometry']?.[0];
    const exportedBones = geo?.bones?.length || 0;
    const exportedCubes = (geo?.bones || []).reduce((n, b) => n + (b.cubes?.length || 0), 0);
    return {
      identifier: geo?.description?.identifier,
      project_groups: Group.all.length,
      exported_bones: exportedBones,
      project_cubes: Cube.all.length,
      exported_cubes: exportedCubes,
      lossless_cube_count: Cube.all.length === exportedCubes,
    };
  })()
`);

console.log(JSON.stringify(report, null, 2));
if (!report.lossless_cube_count) process.exit(1);
