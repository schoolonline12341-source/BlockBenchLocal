#!/usr/bin/env python3
"""
Packager for the Self-Contained Offline 3D Mob Viewer (BlockBench_MCP_Guide Section 20.2).
Embeds vendored Three.js + viewer/viewer.js + compiled mob assets into a single
zero-network HTML file (`docs/mob_viewer.html`) that works offline via file:// or HTTP!
"""
import argparse
import base64
import glob
import json
import os
from typing import Any, Dict, List


def collect_mobs(mobs_dir: str) -> List[Dict[str, Any]]:
    catalog: List[Dict[str, Any]] = []
    for geo_path in sorted(glob.glob(os.path.join(mobs_dir, "*.geo.json"))):
        mob_id = os.path.basename(geo_path).replace(".geo.json", "")
        png_path = os.path.join(mobs_dir, f"{mob_id}.png")
        anim_path = os.path.join(mobs_dir, f"{mob_id}.animation.json")
        if not os.path.exists(png_path):
            continue
        with open(geo_path, "r", encoding="utf-8") as fh:
            geo = json.load(fh)
        anim = {"format_version": "1.8.0", "animations": {}}
        if os.path.exists(anim_path):
            with open(anim_path, "r", encoding="utf-8") as fh:
                anim = json.load(fh)
        with open(png_path, "rb") as fh:
            b64 = base64.b64encode(fh.read()).decode("ascii")
        catalog.append(
            {
                "id": mob_id,
                "title": mob_id.replace("_", " ").title(),
                "geo": geo,
                "animation": anim,
                "textureDataUrl": f"data:image/png;base64,{b64}",
            }
        )
    return catalog


def build_viewer_html(mobs_dir: str, out_html: str) -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "vendor", "three.min.js"), "r", encoding="utf-8") as fh:
        three_js = fh.read()
    with open(os.path.join(here, "viewer.js"), "r", encoding="utf-8") as fh:
        viewer_js = fh.read()

    catalog = collect_mobs(mobs_dir)
    catalog_json = json.dumps(catalog)

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BlockBenchLocal · Offline 3D Mob Viewer</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; overflow: hidden; font-family: system-ui, -apple-system, sans-serif; background: #111622; color: #e2e8f0; }}
    #stage {{ position: fixed; inset: 0; }}
    .hud {{
      position: fixed; top: 14px; left: 14px; z-index: 10;
      background: rgba(18, 23, 35, 0.92); border: 1px solid #2d3c56;
      border-radius: 12px; padding: 14px 16px; width: 310px;
      box-shadow: 0 10px 28px rgba(0,0,0,0.45);
    }}
    .hud h1 {{ margin: 0 0 4px; font-size: 16px; color: #90cdf4; }}
    .hud .sub {{ font-size: 12px; color: #94a3b8; margin-bottom: 12px; }}
    .row {{ display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 9px; font-size: 13px; }}
    select, button, input[type="range"] {{
      background: #1e293b; color: #e2e8f0; border: 1px solid #3b4d6b;
      border-radius: 6px; padding: 5px 8px; font-size: 12.5px; cursor: pointer;
    }}
    select {{ flex: 1; }}
    .toggles {{ display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }}
    .nav-links {{ margin-top: 10px; padding-top: 9px; border-top: 1px solid #263349; display: flex; gap: 10px; font-size: 12px; }}
    .nav-links a {{ color: #4fd1c5; text-decoration: none; }}
  </style>
</head>
<body>
  <div id="stage"></div>
  <div class="hud">
    <h1>🎮 Offline 3D Mob Viewer</h1>
    <div class="sub">100% self-contained Three.js Bedrock model &amp; animation inspector (drag to orbit, scroll to zoom)</div>
    <div class="row">
      <label for="mobSelect">Mob:</label>
      <select id="mobSelect"></select>
    </div>
    <div class="row">
      <label for="animSelect">Animation:</label>
      <select id="animSelect"></select>
    </div>
    <div class="row">
      <label for="speedRange">Speed:</label>
      <input id="speedRange" type="range" min="0.1" max="2.5" step="0.1" value="1.0" />
      <span id="speedVal">1.0x</span>
    </div>
    <div class="toggles">
      <button id="playBtn">⏸ Pause</button>
      <button id="spinBtn">🔄 Turntable</button>
      <button id="wireBtn">🕸 Wireframe</button>
      <button id="gridBtn">📏 Grid</button>
    </div>
    <div class="nav-links">
      <a href="/">← Blockbench 5.2.2 Studio</a>
      <a href="/files">📁 Download .mcaddon</a>
      <a href="/docs">📖 Docs</a>
    </div>
  </div>
  <script>{three_js}</script>
  <script>{viewer_js}</script>
  <script>
    const CATALOG = {catalog_json};
    const stage = document.getElementById('stage');
    const api = window.initBlockBenchMobViewer(stage, CATALOG);
    const mobSel = document.getElementById('mobSelect');
    const animSel = document.getElementById('animSelect');

    function populateAnims(clips) {{
      animSel.innerHTML = '';
      if (!clips.length) {{
        const opt = document.createElement('option');
        opt.value = ''; opt.textContent = '(static pose)';
        animSel.appendChild(opt);
        return;
      }}
      for (const c of clips) {{
        const opt = document.createElement('option');
        opt.value = c; opt.textContent = c;
        animSel.appendChild(opt);
      }}
    }}

    for (const m of CATALOG) {{
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.title;
      mobSel.appendChild(opt);
    }}

    if (CATALOG.length) {{
      const defaultMob = CATALOG.find((m) => m.id === 'frost_golem') || CATALOG[0];
      mobSel.value = defaultMob.id;
      populateAnims(api.loadMobById(defaultMob.id));
    }}

    mobSel.addEventListener('change', () => populateAnims(api.loadMobById(mobSel.value)));
    animSel.addEventListener('change', () => api.setClip(animSel.value));

    const speedRange = document.getElementById('speedRange');
    const speedVal = document.getElementById('speedVal');
    speedRange.addEventListener('input', () => {{
      speedVal.textContent = Number(speedRange.value).toFixed(1) + 'x';
      api.setSpeed(speedRange.value);
    }});

    let playing = true, spin = false, wire = false, grid = true;
    document.getElementById('playBtn').onclick = (e) => {{
      playing = !playing; api.setPlaying(playing);
      e.target.textContent = playing ? '⏸ Pause' : '▶ Play';
    }};
    document.getElementById('spinBtn').onclick = () => {{ spin = !spin; api.setAutoSpin(spin); }};
    document.getElementById('wireBtn').onclick = () => {{ wire = !wire; api.setWireframe(wire); }};
    document.getElementById('gridBtn').onclick = () => {{ grid = !grid; api.setGrid(grid); }};
  </script>
</body>
</html>
"""
    os.makedirs(os.path.dirname(os.path.abspath(out_html)), exist_ok=True)
    with open(out_html, "w", encoding="utf-8") as fh:
        fh.write(html)
    print(f"Built standalone offline viewer ({len(catalog)} mobs, {os.path.getsize(out_html) // 1024} KB) -> {out_html}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build standalone offline 3D mob viewer HTML")
    parser.add_argument("--mobs-dir", default="output/mobs", help="Directory containing *.geo.json + *.png + *.animation.json")
    parser.add_argument("--out", default="docs/mob_viewer.html", help="Output standalone HTML path")
    args = parser.parse_args()
    build_viewer_html(args.mobs_dir, args.out)


if __name__ == "__main__":
    main()
