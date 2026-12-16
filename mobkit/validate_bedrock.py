#!/usr/bin/env python3
"""
Zero-dependency Offline Schema & Invariant Validator for Minecraft Bedrock
1.12.0 Geometry (.geo.json) and 1.8.0 Animations (.animation.json) (Guide Section 21.3).
"""
import json
import math
import re
import sys
from typing import Any, Dict, List, Tuple

VALID_FACES = {"north", "south", "east", "west", "up", "down"}


def is_finite_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))


def is_num_vec2(val: Any) -> bool:
    return isinstance(val, list) and len(val) == 2 and all(is_finite_num(x) for x in val)


def is_num_vec3(val: Any) -> bool:
    return isinstance(val, list) and len(val) == 3 and all(is_finite_num(x) for x in val)


def is_molang_or_num_vec3(val: Any) -> bool:
    return (
        isinstance(val, list)
        and len(val) == 3
        and all((isinstance(x, str) and bool(x.strip())) or is_finite_num(x) for x in val)
    )


def validate_geometry_doc(doc: Dict[str, Any]) -> List[str]:
    errs: List[str] = []
    if doc.get("format_version") not in ("1.12.0", "1.16.0", "1.21.0"):
        errs.append(f"Unsupported geometry format_version: {doc.get('format_version')}")
    geos = doc.get("minecraft:geometry")
    if not isinstance(geos, list) or not geos:
        return errs + ["'minecraft:geometry' must be a non-empty list"]

    for gi, geo in enumerate(geos):
        desc = geo.get("description", {})
        ident = desc.get("identifier", "")
        if not isinstance(ident, str) or not re.match(r"^geometry\.[a-z0-9_.-]+$", ident):
            errs.append(f"geometry[{gi}]: invalid identifier '{ident}'")
        tw = desc.get("texture_width")
        th = desc.get("texture_height")
        if not isinstance(tw, int) or tw <= 0 or not isinstance(th, int) or th <= 0:
            errs.append(f"geometry[{gi}]: texture_width/texture_height must be positive integers")

        bones = geo.get("bones", [])
        if not isinstance(bones, list) or not bones:
            errs.append(f"geometry[{gi}]: 'bones' must be a non-empty list")
            continue

        bone_names = set()
        parent_map: Dict[str, str] = {}
        for bi, bone in enumerate(bones):
            if not isinstance(bone, dict):
                errs.append(f"geometry[{gi}].bones[{bi}]: bone entry must be an object")
                continue
            bname = bone.get("name")
            if not bname or not isinstance(bname, str):
                errs.append(f"geometry[{gi}].bones[{bi}]: missing bone name")
                continue
            if bname in bone_names:
                errs.append(f"geometry[{gi}]: duplicate bone name '{bname}'")
            bone_names.add(bname)
            if isinstance(bone.get("parent"), str) and bone["parent"]:
                parent_map[bname] = bone["parent"]
            if not is_num_vec3(bone.get("pivot")):
                errs.append(f"bone '{bname}': 'pivot' must be [x, y, z]")
            if "rotation" in bone and not is_num_vec3(bone["rotation"]):
                errs.append(f"bone '{bname}': 'rotation' must be [x, y, z]")
            cubes = bone.get("cubes", [])
            if not isinstance(cubes, list):
                errs.append(f"bone '{bname}': 'cubes' must be a list")
                continue
            for ci, cube in enumerate(cubes):
                if not isinstance(cube, dict):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: cube must be an object")
                    continue
                origin = cube.get("origin")
                size = cube.get("size")
                if not is_num_vec3(origin):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: 'origin' must be finite [x, y, z]")
                if not is_num_vec3(size):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: 'size' must be finite [x, y, z]")
                elif any(float(s) <= 0.0 for s in size):
                    errs.append(
                        f"bone '{bname}'.cubes[{ci}]: degenerate cube size {size} (all dimensions must be > 0)"
                    )
                if "pivot" in cube and not is_num_vec3(cube["pivot"]):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: 'pivot' must be finite [x, y, z]")
                if "rotation" in cube and not is_num_vec3(cube["rotation"]):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: 'rotation' must be finite [x, y, z]")
                if "inflate" in cube and not is_finite_num(cube["inflate"]):
                    errs.append(f"bone '{bname}'.cubes[{ci}]: 'inflate' must be a finite number")

                uv = cube.get("uv")
                if isinstance(uv, list):
                    if not is_num_vec2(uv):
                        errs.append(f"bone '{bname}'.cubes[{ci}]: box uv must be finite [u, v]")
                elif isinstance(uv, dict):
                    if not uv:
                        errs.append(f"bone '{bname}'.cubes[{ci}]: per-face uv object is empty")
                    for fname, fval in uv.items():
                        if fname not in VALID_FACES:
                            errs.append(f"bone '{bname}'.cubes[{ci}]: unknown uv face '{fname}'")
                        elif not isinstance(fval, dict) or not is_num_vec2(fval.get("uv")):
                            errs.append(f"bone '{bname}'.cubes[{ci}].uv.{fname}: missing finite [u, v]")
                        elif "uv_size" in fval and not is_num_vec2(fval["uv_size"]):
                            errs.append(f"bone '{bname}'.cubes[{ci}].uv.{fname}: invalid uv_size")
                else:
                    errs.append(f"bone '{bname}'.cubes[{ci}]: uv must be [u, v] or per-face object")

        for bname, parent in parent_map.items():
            if parent not in bone_names:
                errs.append(f"bone '{bname}': parent '{parent}' does not exist in geometry")
                continue
            seen = {bname}
            cur = parent
            while cur in parent_map:
                if cur in seen:
                    errs.append(f"bone '{bname}': cyclic parent chain involving '{cur}'")
                    break
                seen.add(cur)
                cur = parent_map[cur]
            if cur == bname:
                errs.append(f"bone '{bname}': cyclic parent chain involving '{bname}'")
    return errs


def validate_animation_doc(doc: Dict[str, Any]) -> List[str]:
    errs: List[str] = []
    if doc.get("format_version") != "1.8.0":
        errs.append(f"Expected animation format_version '1.8.0', got {doc.get('format_version')}")
    anims = doc.get("animations")
    if not isinstance(anims, dict) or not anims:
        return errs + ["'animations' must be a non-empty object"]

    for aname, clip in anims.items():
        if not aname.startswith("animation."):
            errs.append(f"Animation '{aname}' should start with 'animation.'")
        length = clip.get("animation_length")
        if length is not None and (not isinstance(length, (int, float)) or length < 0):
            errs.append(f"Animation '{aname}': invalid animation_length {length}")
        for bname, channels in (clip.get("bones") or {}).items():
            for ch_name, ch_val in channels.items():
                if ch_name not in ("rotation", "position", "scale"):
                    errs.append(f"Animation '{aname}' bone '{bname}': unknown channel '{ch_name}'")
                    continue
                if is_molang_or_num_vec3(ch_val):
                    continue
                if isinstance(ch_val, dict):
                    for t_key, kf in ch_val.items():
                        try:
                            float(t_key)
                        except ValueError:
                            errs.append(f"Animation '{aname}' bone '{bname}.{ch_name}': non-numeric timestamp '{t_key}'")
                        if isinstance(kf, dict):
                            post = kf.get("post") or kf.get("pre")
                            if not is_molang_or_num_vec3(post):
                                errs.append(f"Animation '{aname}' bone '{bname}.{ch_name}[{t_key}]': invalid pre/post keyframe")
                        elif not is_molang_or_num_vec3(kf):
                            errs.append(f"Animation '{aname}' bone '{bname}.{ch_name}[{t_key}]': expected [x, y, z]")
                else:
                    errs.append(f"Animation '{aname}' bone '{bname}.{ch_name}': invalid value")
    return errs


def validate_file(path: str) -> Tuple[bool, List[str]]:
    with open(path, "r", encoding="utf-8") as fh:
        doc = json.load(fh)
    if "minecraft:geometry" in doc:
        errs = validate_geometry_doc(doc)
    elif "animations" in doc:
        errs = validate_animation_doc(doc)
    else:
        errs = ["Unrecognized Bedrock JSON document (neither geometry nor animation)"]
    return len(errs) == 0, errs


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: python3 mobkit/validate_bedrock.py <file.geo.json | file.animation.json> [...]", file=sys.stderr)
        sys.exit(1)
    all_ok = True
    for p in sys.argv[1:]:
        ok, errs = validate_file(p)
        print(f"{'PASS' if ok else 'FAIL'}  {p}")
        for e in errs:
            print(f"  - {e}")
        if not ok:
            all_ok = False
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
