#!/usr/bin/env python3
"""
Declarative Minecraft Mob Builder for BlockBenchLocal (Guide Section 19 + Offline & Dual-MCP Upgrade).

Supports two execution modes with ZERO third-party Python dependencies:
  1. Offline Direct Compiler (default):
       python3 mobkit/mob_builder.py mobkit/specs/zombie.json --out-dir output/mobs
     Produces <id>.geo.json (1.12.0), <id>.animation.json (1.8.0), <id>.png (box-UV), and <id>.bbmodel!
  2. Live MCP Mode (drives either the 75-tool Base MCP server OR 59-tool Guide MCP server):
       python3 mobkit/mob_builder.py mobkit/specs/zombie.json --mcp-url http://127.0.0.1:8080/mcp
"""
import argparse
import base64
import json
import math
import os
import struct
import sys
import uuid
import zlib
from typing import Any, Dict, List, Tuple

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from cdp.mcp_client import BlockBenchMcpClient  # noqa: E402


def hex_to_rgba(color: str) -> Tuple[int, int, int, int]:
    c = color.lstrip("#")
    if len(c) == 6:
        return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255
    if len(c) == 8:
        return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), int(c[6:8], 16)
    return 140, 140, 140, 255


def encode_png(width: int, height: int, pixels: bytearray) -> bytes:
    """Pure-stdlib RGBA PNG encoder."""
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)  # filter type 0 (None)
        row_start = y * stride
        raw.extend(pixels[row_start : row_start + stride])

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


def allocate_box_uvs(cubes: List[Dict[str, Any]], min_tex_size: int = 64) -> Tuple[int, int, Dict[str, Tuple[int, int]]]:
    """Shelf-pack non-overlapping Bedrock Box-UV footprints [2*(w+d), d+h] for each cube."""
    tex_w = max(min_tex_size, 64)
    while True:
        x_cursor, y_cursor, shelf_h = 0, 0, 0
        uv_map: Dict[str, Tuple[int, int]] = {}
        fits = True
        for cube in cubes:
            size = [max(1, int(round(cube["to"][i] - cube["from"][i]))) for i in range(3)]
            w, h, d = size
            foot_w = 2 * (d + w)
            foot_h = d + h
            if foot_w > tex_w:
                fits = False
                break
            if x_cursor + foot_w > tex_w:
                y_cursor += shelf_h
                x_cursor = 0
                shelf_h = 0
            uv_map[cube["name"]] = (x_cursor, y_cursor)
            x_cursor += foot_w
            shelf_h = max(shelf_h, foot_h)
        total_h = y_cursor + shelf_h
        tex_h = 1 << max(6, math.ceil(math.log2(max(1, total_h))))
        if fits and tex_h <= tex_w * 2:
            return tex_w, max(min_tex_size, tex_h), uv_map
        tex_w *= 2


def paint_box_uv_atlas(
    tex_w: int,
    tex_h: int,
    cubes: List[Dict[str, Any]],
    uv_map: Dict[str, Tuple[int, int]],
    default_color: str,
) -> bytes:
    pixels = bytearray(tex_w * tex_h * 4)

    def fill_rect(rx: int, ry: int, rw: int, rh: int, rgba: Tuple[int, int, int, int], shade: float = 1.0) -> None:
        r = max(0, min(255, int(rgba[0] * shade)))
        g = max(0, min(255, int(rgba[1] * shade)))
        b = max(0, min(255, int(rgba[2] * shade)))
        a = rgba[3]
        for py in range(max(0, ry), min(tex_h, ry + rh)):
            for px in range(max(0, rx), min(tex_w, rx + rw)):
                # Subtle deterministic pixel grain so mobs look crafted rather than flat
                grain = (((px * 73856093) ^ (py * 19349663)) & 7) - 3
                idx = (py * tex_w + px) * 4
                pixels[idx] = max(0, min(255, r + grain))
                pixels[idx + 1] = max(0, min(255, g + grain))
                pixels[idx + 2] = max(0, min(255, b + grain))
                pixels[idx + 3] = a

    for cube in cubes:
        u0, v0 = uv_map[cube["name"]]
        w, h, d = [max(1, int(round(cube["to"][i] - cube["from"][i]))) for i in range(3)]
        base_rgba = hex_to_rgba(cube.get("color", default_color))
        face_colors = cube.get("face_colors", {})
        # Standard Bedrock Box-UV regions:
        #   up:    (u0 + d,         v0,     w, d)
        #   down:  (u0 + d + w,     v0,     w, d)
        #   east:  (u0,             v0 + d, d, h)  (-X / right)
        #   north: (u0 + d,         v0 + d, w, h)  (-Z / front)
        #   west:  (u0 + d + w,     v0 + d, d, h)  (+X / left)
        #   south: (u0 + 2*d + w,   v0 + d, w, h)  (+Z / back)
        regions = [
            ("up", u0 + d, v0, w, d, 1.10),
            ("down", u0 + d + w, v0, w, d, 0.72),
            ("east", u0, v0 + d, d, h, 0.88),
            ("north", u0 + d, v0 + d, w, h, 1.00),
            ("west", u0 + d + w, v0 + d, d, h, 0.90),
            ("south", u0 + 2 * d + w, v0 + d, w, h, 0.82),
        ]
        for fname, rx, ry, rw, rh, shade in regions:
            c_rgba = hex_to_rgba(face_colors[fname]) if fname in face_colors else base_rgba
            fill_rect(rx, ry, rw, rh, c_rgba, 1.0 if fname in face_colors else shade)

        # Optional pixel overlays (eyes, mouths, markings) on the front ('north') face
        for detail in cube.get("north_pixels", []):
            dx, dy, dw, dh, col = detail["x"], detail["y"], detail.get("w", 1), detail.get("h", 1), detail["color"]
            fill_rect(u0 + d + dx, v0 + d + dy, dw, dh, hex_to_rgba(col), 1.0)

    return encode_png(tex_w, tex_h, pixels)


def compile_spec_offline(spec: Dict[str, Any], out_dir: str) -> Dict[str, str]:
    os.makedirs(out_dir, exist_ok=True)
    mob_id = spec["id"]
    identifier = spec.get("geometry_identifier", f"geometry.{mob_id}")
    bones_spec: List[Dict[str, Any]] = spec["bones"]
    cubes_spec: List[Dict[str, Any]] = spec["cubes"]
    anims_spec: Dict[str, Any] = spec.get("animations", {})
    default_color = spec.get("default_color", "#6b8e23")

    tex_w, tex_h, uv_map = allocate_box_uvs(cubes_spec, spec.get("texture_size", 64))
    png_bytes = paint_box_uv_atlas(tex_w, tex_h, cubes_spec, uv_map, default_color)
    png_b64 = base64.b64encode(png_bytes).decode("ascii")

    # 1. Bedrock 1.12.0 Geometry (.geo.json)
    bone_cubes: Dict[str, List[Dict[str, Any]]] = {b["name"]: [] for b in bones_spec}
    for cube in cubes_spec:
        origin = cube["from"]
        size = [round(cube["to"][i] - cube["from"][i], 4) for i in range(3)]
        entry: Dict[str, Any] = {
            "origin": origin,
            "size": size,
            "uv": list(uv_map[cube["name"]]),
        }
        if cube.get("rotation"):
            entry["rotation"] = cube["rotation"]
            entry["pivot"] = cube.get("origin", origin)
        if cube.get("inflate"):
            entry["inflate"] = cube["inflate"]
        if cube.get("mirror"):
            entry["mirror"] = True
        bone_cubes.setdefault(cube["parent"], []).append(entry)

    geo_bones = []
    for b in bones_spec:
        gb: Dict[str, Any] = {"name": b["name"], "pivot": b.get("origin", [0, 0, 0])}
        if b.get("parent") and b["parent"] != "root_world":
            gb["parent"] = b["parent"]
        if b.get("rotation"):
            gb["rotation"] = b["rotation"]
        if bone_cubes.get(b["name"]):
            gb["cubes"] = bone_cubes[b["name"]]
        geo_bones.append(gb)

    # Compute visible bounds
    max_y = max((c["to"][1] for c in cubes_spec), default=24)
    max_span = max(
        max((abs(c["from"][0]) for c in cubes_spec), default=8),
        max((abs(c["to"][0]) for c in cubes_spec), default=8),
        max((abs(c["from"][2]) for c in cubes_spec), default=8),
        max((abs(c["to"][2]) for c in cubes_spec), default=8),
    )
    geo_doc = {
        "format_version": "1.12.0",
        "minecraft:geometry": [
            {
                "description": {
                    "identifier": identifier,
                    "texture_width": tex_w,
                    "texture_height": tex_h,
                    "visible_bounds_width": round((max_span * 2) / 16.0 + 1.0, 2),
                    "visible_bounds_height": round(max_y / 16.0 + 1.0, 2),
                    "visible_bounds_offset": [0, round(max_y / 32.0, 2), 0],
                },
                "bones": geo_bones,
            }
        ],
    }

    # 2. Bedrock 1.8.0 Animations (.animation.json)
    anim_entries: Dict[str, Any] = {}
    for clip_key, clip in anims_spec.items():
        full_name = clip_key if clip_key.startswith("animation.") else f"animation.{mob_id}.{clip_key}"
        anim_entries[full_name] = {
            "loop": clip.get("loop", True),
            "animation_length": clip.get("length", 1.0),
            "bones": clip.get("bones", {}),
        }
    anim_doc = {"format_version": "1.8.0", "animations": anim_entries}

    # 3. Native Blockbench 5.2.2 Project (.bbmodel)
    tex_uuid = str(uuid.uuid4())
    cube_uuids: Dict[str, str] = {}
    bb_elements = []
    for cube in cubes_spec:
        cu = str(uuid.uuid4())
        cube_uuids[cube["name"]] = cu
        u0, v0 = uv_map[cube["name"]]
        w, h, d = [max(1, int(round(cube["to"][i] - cube["from"][i]))) for i in range(3)]
        bb_elements.append(
            {
                "name": cube["name"],
                "box_uv": True,
                "rescale": False,
                "locked": False,
                "render_order": "default",
                "allow_mirror_modeling": True,
                "from": cube["from"],
                "to": cube["to"],
                "autouv": 0,
                "color": 0,
                "origin": cube.get("origin", cube["from"]),
                "rotation": cube.get("rotation", [0, 0, 0]),
                "uv_offset": [u0, v0],
                "inflate": cube.get("inflate", 0),
                "mirror_uv": bool(cube.get("mirror", False)),
                "faces": {
                    "north": {"uv": [u0 + d, v0 + d, u0 + d + w, v0 + d + h], "texture": 0},
                    "east": {"uv": [u0, v0 + d, u0 + d, v0 + d + h], "texture": 0},
                    "south": {"uv": [u0 + 2 * d + w, v0 + d, u0 + 2 * d + 2 * w, v0 + d + h], "texture": 0},
                    "west": {"uv": [u0 + d + w, v0 + d, u0 + 2 * d + w, v0 + d + h], "texture": 0},
                    "up": {"uv": [u0 + d + w, v0 + d, u0 + d, v0], "texture": 0},
                    "down": {"uv": [u0 + d + 2 * w, v0, u0 + d + w, v0 + d], "texture": 0},
                },
                "type": "cube",
                "uuid": cu,
            }
        )

    bone_nodes: Dict[str, Dict[str, Any]] = {}
    for b in bones_spec:
        bu = str(uuid.uuid4())
        bone_nodes[b["name"]] = {
            "name": b["name"],
            "origin": b.get("origin", [0, 0, 0]),
            "rotation": b.get("rotation", [0, 0, 0]),
            "color": 0,
            "uuid": bu,
            "export": True,
            "mirror_uv": False,
            "isOpen": True,
            "locked": False,
            "visibility": True,
            "autouv": 0,
            "children": [cube_uuids[c["name"]] for c in cubes_spec if c["parent"] == b["name"]],
        }

    root_outliner = []
    for b in bones_spec:
        parent_name = b.get("parent")
        if parent_name and parent_name in bone_nodes:
            bone_nodes[parent_name]["children"].append(bone_nodes[b["name"]])
        else:
            root_outliner.append(bone_nodes[b["name"]])

    bb_animations = []
    for full_name, clip in anim_entries.items():
        animators: Dict[str, Any] = {}
        for bname, channels in clip.get("bones", {}).items():
            if bname not in bone_nodes:
                continue
            bu = bone_nodes[bname]["uuid"]
            kfs = []
            for ch_name in ("rotation", "position", "scale"):
                ch_data = channels.get(ch_name)
                if isinstance(ch_data, dict):
                    for t_str, vec in ch_data.items():
                        if isinstance(vec, list) and len(vec) == 3:
                            kfs.append(
                                {
                                    "channel": ch_name,
                                    "data_points": [{"x": str(vec[0]), "y": str(vec[1]), "z": str(vec[2])}],
                                    "uuid": str(uuid.uuid4()),
                                    "time": float(t_str),
                                    "color": -1,
                                    "interpolation": "linear",
                                }
                            )
            animators[bu] = {"name": bname, "type": "bone", "keyframes": kfs}
        bb_animations.append(
            {
                "uuid": str(uuid.uuid4()),
                "name": full_name,
                "loop": "loop" if clip.get("loop", True) is True else "once",
                "override": False,
                "length": clip.get("animation_length", 1.0),
                "snapping": 24,
                "selected": False,
                "animators": animators,
            }
        )

    bbmodel_doc = {
        "meta": {"format_version": "4.10", "model_format": "bedrock", "box_uv": True},
        "name": mob_id,
        "model_identifier": identifier,
        "visible_box": [1, 2, 0],
        " resolution": {"width": tex_w, "height": tex_h},
        "resolution": {"width": tex_w, "height": tex_h},
        "elements": bb_elements,
        "outliner": root_outliner,
        "textures": [
            {
                "path": f"{mob_id}.png",
                "name": f"{mob_id}.png",
                "folder": "",
                "namespace": "",
                "id": "0",
                "width": tex_w,
                "height": tex_h,
                "uv_width": tex_w,
                "uv_height": tex_h,
                "particle": False,
                "use_as_default": True,
                "layers_enabled": False,
                "render_mode": "default",
                "visible": True,
                "internal": True,
                "saved": True,
                "uuid": tex_uuid,
                "source": f"data:image/png;base64,{png_b64}",
            }
        ],
        "animations": bb_animations,
    }
    del bbmodel_doc[" resolution"]

    geo_path = os.path.join(out_dir, f"{mob_id}.geo.json")
    anim_path = os.path.join(out_dir, f"{mob_id}.animation.json")
    png_path = os.path.join(out_dir, f"{mob_id}.png")
    bb_path = os.path.join(out_dir, f"{mob_id}.bbmodel")

    with open(geo_path, "w", encoding="utf-8") as fh:
        json.dump(geo_doc, fh, indent=2)
    with open(anim_path, "w", encoding="utf-8") as fh:
        json.dump(anim_doc, fh, indent=2)
    with open(png_path, "wb") as fh:
        fh.write(png_bytes)
    with open(bb_path, "w", encoding="utf-8") as fh:
        json.dump(bbmodel_doc, fh, indent=2)

    return {
        "id": mob_id,
        "geo": geo_path,
        "animation": anim_path,
        "texture": png_path,
        "bbmodel": bb_path,
    }


def build_via_mcp(spec: Dict[str, Any], out_dir: str, mcp_url: str, token: str = "") -> Dict[str, str]:
    """Compile offline assets AND push the model live into Blockbench over Streamable HTTP MCP."""
    paths = compile_spec_offline(spec, out_dir)
    client = BlockBenchMcpClient(url=mcp_url, token=token)
    tools = {t["name"] for t in client.list_tools()}

    mob_id = spec["id"]
    identifier = spec.get("geometry_identifier", f"geometry.{mob_id}")
    with open(paths["texture"], "rb") as fh:
        png_b64 = base64.b64encode(fh.read()).decode("ascii")
    with open(paths["geo"], "r", encoding="utf-8") as fh:
        geo_doc = json.load(fh)
    tex_desc = geo_doc["minecraft:geometry"][0]["description"]
    tex_w, tex_h = tex_desc["texture_width"], tex_desc["texture_height"]
    _, _, uv_map = allocate_box_uvs(spec["cubes"], spec.get("texture_size", 64))

    if "add_groups" in tools and "add_cubes" in tools:
        # 75-tool Base MCP server
        client.call_tool(
            "create_project",
            {
                "name": mob_id,
                "format": "bedrock",
                "model_identifier": identifier,
                "texture_width": tex_w,
                "texture_height": tex_h,
            },
        )
        client.call_tool(
            "add_groups",
            {
                "groups": [
                    {
                        "name": b["name"],
                        "parent": b.get("parent") or "root",
                        "origin": b.get("origin", [0, 0, 0]),
                        **({"rotation": b["rotation"]} if b.get("rotation") else {}),
                    }
                    for b in spec["bones"]
                ]
            },
        )
        client.call_tool(
            "add_cubes",
            {
                "cubes": [
                    {
                        "name": c["name"],
                        "parent": c["parent"],
                        "from": c["from"],
                        "to": c["to"],
                        "origin": c.get("origin", c["from"]),
                        "uv_offset": list(uv_map[c["name"]]),
                        **({"rotation": c["rotation"]} if c.get("rotation") else {}),
                        **({"mirror": True} if c.get("mirror") else {}),
                    }
                    for c in spec["cubes"]
                ]
            },
        )
        client.call_tool(
            "create_texture",
            {
                "name": f"{mob_id}.png",
                "width": tex_w,
                "height": tex_h,
                "data": f"data:image/png;base64,{png_b64}",
                "apply_to_all": True,
            },
        )
        for clip_key, clip in spec.get("animations", {}).items():
            full_name = clip_key if clip_key.startswith("animation.") else f"animation.{mob_id}.{clip_key}"
            client.call_tool(
                "create_animation",
                {
                    "name": full_name,
                    "length": clip.get("length", 1.0),
                    "loop": "loop" if clip.get("loop", True) else "once",
                    "snapping": 24,
                },
            )
            kfs = []
            for bname, chs in clip.get("bones", {}).items():
                for ch_name in ("rotation", "position", "scale"):
                    for t_str, vec in (chs.get(ch_name) or {}).items():
                        if isinstance(vec, list) and len(vec) == 3:
                            kfs.append({"bone": bname, "channel": ch_name, "time": float(t_str), "values": vec})
            if kfs:
                client.call_tool("set_keyframes", {"animation": full_name, "keyframes": kfs, "snap": False})
    elif "place_cube" in tools and "add_group" in tools:
        # 59-tool Guide MCP server
        client.call_tool("create_project", {"name": mob_id, "format_id": "bedrock"})
        for b in spec["bones"]:
            args: Dict[str, Any] = {"name": b["name"], "origin": b.get("origin", [0, 0, 0])}
            if b.get("parent"):
                args["parent"] = b["parent"]
            if b.get("rotation"):
                args["rotation"] = b["rotation"]
            client.call_tool("add_group", args)
        client.call_tool(
            "place_cube",
            {
                "elements": [
                    {
                        "name": c["name"],
                        "group": c["parent"],
                        "from": c["from"],
                        "to": c["to"],
                        "origin": c.get("origin", c["from"]),
                    }
                    for c in spec["cubes"]
                ]
            },
        )

    return paths


def main() -> None:
    parser = argparse.ArgumentParser(description="Compile declarative mob JSON specs offline or via live Blockbench MCP")
    parser.add_argument("spec", help="Path to mob JSON spec (e.g. mobkit/specs/zombie.json)")
    parser.add_argument("--out-dir", default="output/mobs", help="Output folder for .geo.json, .png, .animation.json, .bbmodel")
    parser.add_argument("--mcp-url", default="", help="Optional live Streamable HTTP MCP URL (e.g. http://127.0.0.1:8080/mcp)")
    parser.add_argument("--token", default=os.environ.get("MCP_AUTH_TOKEN", ""), help="Optional MCP Bearer token")
    args = parser.parse_args()

    with open(args.spec, "r", encoding="utf-8") as fh:
        spec = json.load(fh)

    if args.mcp_url:
        paths = build_via_mcp(spec, args.out_dir, args.mcp_url, args.token)
    else:
        paths = compile_spec_offline(spec, args.out_dir)

    print(json.dumps({"ok": True, "mode": "mcp" if args.mcp_url else "offline", "artifacts": paths}, indent=2))


if __name__ == "__main__":
    main()
