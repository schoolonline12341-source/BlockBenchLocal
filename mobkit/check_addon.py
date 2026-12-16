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
import os
import struct
import sys
import uuid
import zipfile
import zlib
from typing import Dict, List, Optional, Tuple

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from validate_bedrock import validate_animation_doc, validate_geometry_doc  # noqa: E402


def inspect_png_colors(raw: bytes) -> Tuple[Optional[str], Optional[int], int, int]:
    """Return (error_or_none, distinct_visible_colors, width, height) for a PNG buffer."""
    if len(raw) < 29 or raw[:8] != b"\x89PNG\r\n\x1a\n":
        return ("invalid PNG signature or truncated header", None, 0, 0)
    pos = 8
    width = height = bit_depth = color_type = interlace = 0
    saw_ihdr = False
    idat_parts: List[bytes] = []
    plte: List[Tuple[int, int, int]] = []
    trns: List[int] = []

    while pos + 8 <= len(raw):
        length = struct.unpack(">I", raw[pos:pos + 4])[0]
        ctype = raw[pos + 4:pos + 8]
        data_start = pos + 8
        data_end = data_start + length
        if data_end + 4 > len(raw):
            return ("truncated PNG chunk", None, width, height)
        chunk_data = raw[data_start:data_end]
        pos = data_end + 4

        if ctype == b"IHDR":
            if length < 13:
                return ("malformed PNG IHDR chunk", None, 0, 0)
            width, height, bit_depth, color_type, _comp, _filt, interlace = struct.unpack(">IIBBBBB", chunk_data[:13])
            saw_ihdr = True
        elif ctype == b"PLTE":
            plte = [(chunk_data[i], chunk_data[i + 1], chunk_data[i + 2]) for i in range(0, len(chunk_data) - 2, 3)]
        elif ctype == b"tRNS":
            trns = list(chunk_data)
        elif ctype == b"IDAT":
            idat_parts.append(chunk_data)
        elif ctype == b"IEND":
            break

    if not saw_ihdr or width <= 0 or height <= 0:
        return ("missing or zero-sized PNG IHDR", None, width, height)
    if not idat_parts:
        return ("PNG contains no IDAT image data", None, width, height)

    try:
        inflated = zlib.decompress(b"".join(idat_parts))
    except zlib.error as exc:
        return (f"corrupt PNG IDAT stream: {exc}", None, width, height)

    # Unfilter 8-bit non-interlaced scanlines to count distinct visible RGBA colors
    if interlace != 0 or bit_depth != 8 or color_type not in (0, 2, 3, 4, 6):
        return (None, None, width, height)

    bpp = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    stride = width * bpp
    expected = height * (1 + stride)
    if len(inflated) < expected:
        return (f"truncated PNG scanlines ({len(inflated)} < {expected})", None, width, height)

    prev = bytearray(stride)
    cur = bytearray(stride)
    colors = set()
    offset = 0
    for _y in range(height):
        ftype = inflated[offset]
        offset += 1
        row = inflated[offset:offset + stride]
        offset += stride
        for i in range(stride):
            raw_b = row[i]
            left = cur[i - bpp] if i >= bpp else 0
            up = prev[i]
            up_left = prev[i - bpp] if i >= bpp else 0
            if ftype == 0:
                val = raw_b
            elif ftype == 1:
                val = (raw_b + left) & 0xFF
            elif ftype == 2:
                val = (raw_b + up) & 0xFF
            elif ftype == 3:
                val = (raw_b + ((left + up) >> 1)) & 0xFF
            elif ftype == 4:
                p = left + up - up_left
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - up_left)
                pr = left if (pa <= pb and pa <= pc) else (up if pb <= pc else up_left)
                val = (raw_b + pr) & 0xFF
            else:
                return (f"invalid PNG filter type {ftype}", None, width, height)
            cur[i] = val

        for x in range(width):
            px = x * bpp
            if color_type == 6:
                r, g, b, a = cur[px], cur[px + 1], cur[px + 2], cur[px + 3]
            elif color_type == 2:
                r, g, b, a = cur[px], cur[px + 1], cur[px + 2], 255
            elif color_type == 4:
                r = g = b = cur[px]
                a = cur[px + 1]
            elif color_type == 0:
                r = g = b = cur[px]
                a = 255
            else:
                idx = cur[px]
                r, g, b = plte[idx] if idx < len(plte) else (0, 0, 0)
                a = trns[idx] if idx < len(trns) else 255
            if a > 0 and len(colors) < 16:
                colors.add((r, g, b, a))
        prev[:] = cur

    return (None, len(colors), width, height)


def load_mcpack_entries(raw: bytes) -> Dict[str, bytes]:
    out: Dict[str, bytes] = {}
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
        for name in zf.namelist():
            if not name.endswith("/"):
                out[name] = zf.read(name)
    return out


def check_mcaddon_detailed(path: str) -> Tuple[bool, List[str], List[str]]:
    errors: List[str] = []
    warnings: List[str] = []
    with zipfile.ZipFile(path, "r") as outer:
        names = outer.namelist()
        rp_name = next((n for n in names if n.lower().endswith("_rp.mcpack")), None)
        bp_name = next((n for n in names if n.lower().endswith("_bp.mcpack")), None)
        if not rp_name or not bp_name:
            return False, [f"Expected *_RP.mcpack and *_BP.mcpack inside {path}, got {names}"], warnings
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

    # Collect & semantically validate geometries, animations, render controllers in RP
    geometries = set()
    animations = set()
    render_controllers = set()
    for name, raw in rp.items():
        if name.endswith(".geo.json"):
            doc = json.loads(raw.decode("utf-8"))
            for gerr in validate_geometry_doc(doc):
                errors.append(f"{name}: {gerr}")
            for g in doc.get("minecraft:geometry", []):
                gid = g.get("description", {}).get("identifier")
                if gid:
                    geometries.add(gid)
        elif name.endswith(".animation.json"):
            doc = json.loads(raw.decode("utf-8"))
            for aerr in validate_animation_doc(doc):
                errors.append(f"{name}: {aerr}")
            animations.update(doc.get("animations", {}).keys())
        elif name.endswith(".render_controllers.json"):
            doc = json.loads(raw.decode("utf-8"))
            render_controllers.update(doc.get("render_controllers", {}).keys())

    client_entities = [json.loads(v.decode("utf-8")) for k, v in rp.items() if k.startswith("entity/") and k.endswith(".json")]
    server_entities = [json.loads(v.decode("utf-8")) for k, v in bp.items() if k.startswith("entities/") and k.endswith(".json")]
    if not client_entities or not server_entities:
        errors.append("Missing client entity or server entity definition")
        return False, errors, warnings

    ce_desc = client_entities[0]["minecraft:client_entity"]["description"]
    se_desc = server_entities[0]["minecraft:entity"]["description"]

    if ce_desc["identifier"] != se_desc["identifier"]:
        errors.append(f"Entity identifier mismatch: RP={ce_desc['identifier']} vs BP={se_desc['identifier']}")

    for _, geo_id in ce_desc.get("geometry", {}).items():
        if geo_id not in geometries:
            errors.append(f"Referenced geometry {geo_id} missing from Resource Pack models")

    for _, tex_ref in ce_desc.get("textures", {}).items():
        png_key = tex_ref if tex_ref.endswith(".png") else f"{tex_ref}.png"
        if png_key not in rp:
            errors.append(f"Referenced texture {png_key} missing from Resource Pack")
        else:
            png_err, distinct_colors, w, h = inspect_png_colors(rp[png_key])
            if png_err:
                errors.append(f"Texture {png_key}: {png_err}")
            elif distinct_colors is not None and w * h >= 4 and distinct_colors <= 1:
                warnings.append(
                    f"texture {png_key} ({w}x{h}) has {distinct_colors} distinct visible color(s); "
                    f"did you mean to call paint_faces or paint_texture?"
                )

    for short, anim_id in ce_desc.get("animations", {}).items():
        if anim_id not in animations:
            errors.append(f"Animation '{short}' -> '{anim_id}' missing from Resource Pack animations")

    for rc in ce_desc.get("render_controllers", []):
        rc_id = rc if isinstance(rc, str) else next(iter(rc.keys()))
        if rc_id not in render_controllers:
            errors.append(f"Render controller '{rc_id}' missing from Resource Pack")

    return len(errors) == 0, errors, warnings


def check_mcaddon(path: str) -> Tuple[bool, List[str]]:
    ok, errors, _warnings = check_mcaddon_detailed(path)
    return ok, errors


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: python3 mobkit/check_addon.py <file.mcaddon> [...]", file=sys.stderr)
        sys.exit(1)

    all_ok = True
    for p in sys.argv[1:]:
        ok, errs, warns = check_mcaddon_detailed(p)
        print(f"{'PASS' if ok else 'FAIL'}  {p}")
        for w in warns:
            print(f"  [WARN] {w}")
        for e in errs:
            print(f"  - {e}")
        if not ok:
            all_ok = False
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
