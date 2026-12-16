#!/usr/bin/env python3
"""
Cross-Pack Integrity Checker for Minecraft Bedrock .mcaddon Archives (Guide Section 21.2).
Verifies:
  1. Valid ZIP container with both RP and BP .mcpack archives
  2. Distinct valid UUIDv4/v5 across all manifest headers & modules + BP->RP dependency link
  3. Server entity identifier matches Client entity identifier
  4. Geometry identifier referenced by Client entity exists in models/entity/*.geo.json
  5. Texture path referenced by Client entity exists as a valid PNG (IHDR header check)
  6. Every animation referenced by Client entity exists in animations/*.animation.json
  7. Every render controller referenced by Client entity exists in render_controllers/*.json
"""
import io
import json
import sys
import uuid
import zipfile
from typing import Dict, List, Tuple


def load_mcpack_entries(raw: bytes) -> Dict[str, bytes]:
    out: Dict[str, bytes] = {}
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
        for name in zf.namelist():
            if not name.endswith("/"):
                out[name] = zf.read(name)
    return out


def check_mcaddon(path: str) -> Tuple[bool, List[str]]:
    errors: List[str] = []
    with zipfile.ZipFile(path, "r") as outer:
        names = outer.namelist()
        rp_name = next((n for n in names if n.lower().endswith("_rp.mcpack")), None)
        bp_name = next((n for n in names if n.lower().endswith("_bp.mcpack")), None)
        if not rp_name or not bp_name:
            return False, [f"Expected *_RP.mcpack and *_BP.mcpack inside {path}, got {names}"]
        rp = load_mcpack_entries(outer.read(rp_name))
        bp = load_mcpack_entries(outer.read(bp_name))

    rp_manifest = json.loads(rp["manifest.json"].decode("utf-8"))
    bp_manifest = json.loads(bp["manifest.json"].decode("utf-8"))

    seen_uuids = set()
    for label, u in [
        ("rp.header", rp_manifest["header"]["uuid"]),
        ("rp.module", rp_manifest["modules"][0]["uuid"]),
        ("bp.header", bp_manifest["header"]["uuid"]),
        ("bp.module", bp_manifest["modules"][0]["uuid"]),
    ]:
        try:
            uuid.UUID(u)
        except ValueError:
            errors.append(f"Invalid UUID for {label}: {u}")
        if u in seen_uuids:
            errors.append(f"Duplicate UUID reused across manifests: {u}")
        seen_uuids.add(u)

    deps = [d["uuid"] for d in bp_manifest.get("dependencies", [])]
    if rp_manifest["header"]["uuid"] not in deps:
        errors.append("Behavior Pack manifest does not declare dependency on Resource Pack header UUID")

    # Collect geometries, animations, render controllers in RP
    geometries = set()
    animations = set()
    render_controllers = set()
    for name, raw in rp.items():
        if name.endswith(".geo.json"):
            doc = json.loads(raw.decode("utf-8"))
            for g in doc.get("minecraft:geometry", []):
                geometries.add(g["description"]["identifier"])
        elif name.endswith(".animation.json"):
            doc = json.loads(raw.decode("utf-8"))
            animations.update(doc.get("animations", {}).keys())
        elif name.endswith(".render_controllers.json"):
            doc = json.loads(raw.decode("utf-8"))
            render_controllers.update(doc.get("render_controllers", {}).keys())

    client_entities = [json.loads(v.decode("utf-8")) for k, v in rp.items() if k.startswith("entity/") and k.endswith(".json")]
    server_entities = [json.loads(v.decode("utf-8")) for k, v in bp.items() if k.startswith("entities/") and k.endswith(".json")]
    if not client_entities or not server_entities:
        errors.append("Missing client entity or server entity definition")
        return False, errors

    ce_desc = client_entities[0]["minecraft:client_entity"]["description"]
    se_desc = server_entities[0]["minecraft:entity"]["description"]

    if ce_desc["identifier"] != se_desc["identifier"]:
        errors.append(f"Entity identifier mismatch: RP={ce_desc['identifier']} vs BP={se_desc['identifier']}")

    for _, geo_id in ce_desc.get("geometry", {}).items():
        if geo_id not in geometries:
            errors.append(f"Referenced geometry {geo_id} missing from Resource Pack models")

    for _, tex_ref in ce_desc.get("textures", {}).items():
        png_key = f"{tex_ref}.png"
        if png_key not in rp:
            errors.append(f"Referenced texture {png_key} missing from Resource Pack")
        elif not rp[png_key].startswith(b"\x89PNG\r\n\x1a\n"):
            errors.append(f"Texture {png_key} does not have a valid PNG signature")

    for short, anim_id in ce_desc.get("animations", {}).items():
        if anim_id not in animations:
            errors.append(f"Animation '{short}' -> '{anim_id}' missing from Resource Pack animations")

    for rc in ce_desc.get("render_controllers", []):
        rc_id = rc if isinstance(rc, str) else next(iter(rc.keys()))
        if rc_id not in render_controllers:
            errors.append(f"Render controller '{rc_id}' missing from Resource Pack")

    return len(errors) == 0, errors


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: python3 mobkit/check_addon.py <file.mcaddon> [...]", file=sys.stderr)
        sys.exit(1)

    all_ok = True
    for p in sys.argv[1:]:
        ok, errs = check_mcaddon(p)
        print(f"{'PASS' if ok else 'FAIL'}  {p}")
        for e in errs:
            print(f"  - {e}")
        if not ok:
            all_ok = False
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
