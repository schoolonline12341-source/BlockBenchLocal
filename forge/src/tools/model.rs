//! Modeling tools — bones, cubes, mirroring, UV packing, SVG preview.
//! These reproduce what Blockbench does for Bedrock entities, headlessly.

use bbtool::bbmodel::{normalize_geo_identifier, BbBone, BbElement, BbModel};
use bbtool::json::Json;
use bbtool::pack::deterministic_uuid;

use crate::cdi::{Container, Ctx};
use crate::tools::*;
use crate::uvx;

pub fn register(c: &mut Container) {
    c.register(tool(
        "model_create",
        "Create a new Bedrock entity project in the session (replaces any active model). Sets up name, geometry identifier and texture resolution; bones/cubes/animations come next.",
        schema(
            &[
                ("name", p_str("Model name, e.g. frost_wolf")),
                ("identifier", p_str("Optional geometry identifier; normalized to geometry.<id>")),
                ("texture_width", p_int("Texture width in px (default 64)")),
                ("texture_height", p_int("Texture height in px (default 64)")),
                ("reset", p_bool("Replace an active model? (default true)")),
            ],
            &["name"],
        ),
        model_create,
    ));
    c.register(tool(
        "model_info",
        "Summarize the active model: identifier, counts, texture size, world bounds, session origin.",
        schema(&[], &[]),
        model_info,
    ));
    c.register(tool(
        "bone_add",
        "Add a bone (Blockbench group) to the rig. Groups ARE bones in Bedrock: cubes hang off bones and bones get keyframed. Set accurate joint pivots via origin.",
        schema(
            &[
                ("name", p_str("Unique bone name, e.g. left_arm")),
                ("parent", p_str("Parent bone name (omit for a top-level bone)")),
                ("origin", p_vec3("Joint pivot [x,y,z] in model units (1 unit = 1/16 block)")),
                ("rotation", p_vec3("Rest rotation in degrees [rx,ry,rz]")),
                ("mirror_uv", p_bool("Mirror UV flag (default false)")),
            ],
            &["name"],
        ),
        bone_add,
    ));
    c.register(tool(
        "bone_remove",
        "Remove a bone. Children bones and cubes are re-parented to the removed bone's parent (nothing is deleted but the bone itself).",
        schema(&[("name", p_str("Bone to remove"))], &["name"]),
        bone_remove,
    ));
    c.register(tool(
        "bone_list",
        "List all bones with pivot, rotation, parent and cube counts.",
        schema(&[], &[]),
        bone_list,
    ));
    c.register(tool(
        "cube_add",
        "Add a cube (element) to the model, optionally parented to a bone. Provide `from`+`to`, or `from`+`size`, or just `size` (auto-centered on the ground).",
        schema(
            &[
                ("name", p_str("Unique cube name")),
                ("parent", p_str("Owning bone name (recommended; ungrouped cubes export under the first bone)")),
                ("from", p_vec3("Minimum corner [x,y,z]")),
                ("to", p_vec3("Maximum corner [x,y,z]")),
                ("size", p_vec3("Size [w,h,d]; combined with `from` sets `to`, alone centers on ground")),
                ("origin", p_vec3("Rotation pivot (default: cube center)")),
                ("rotation", p_vec3("Rest rotation degrees [rx,ry,rz]")),
                ("inflate", p_num("Grow/shrink all faces by this many units")),
                ("mirror_uv", p_bool("Mirror UV flag")),
                ("uv_offset", p_vec3("Box-UV offset [u,v] (3rd number ignored) — or run uv_pack")),
            ],
            &["name"],
        ),
        cube_add,
    ));
    c.register(tool(
        "cube_update",
        "Update fields of an existing cube: position (`from`/`to`/`size`), `origin`, `rotation`, `inflate`, `parent` (bone name, or \"\" to ungroup). Only provided fields change.",
        schema(
            &[
                ("name", p_str("Cube to update")),
                ("from", p_vec3("New minimum corner")),
                ("to", p_vec3("New maximum corner")),
                ("size", p_vec3("New size [w,h,d] applied from `from` (or current min corner)")),
                ("origin", p_vec3("New rotation pivot")),
                ("rotation", p_vec3("New rotation degrees")),
                ("inflate", p_num("New inflate value")),
                ("parent", p_str("New parent bone name, or \"\" to ungroup")),
            ],
            &["name"],
        ),
        cube_update,
    ));
    c.register(tool(
        "cube_remove",
        "Delete a cube from the model.",
        schema(&[("name", p_str("Cube to delete"))], &["name"]),
        cube_remove,
    ));
    c.register(tool(
        "cube_list",
        "List all cubes with bounds, size, parent bone, UV mode and offsets.",
        schema(&[], &[]),
        cube_list,
    ));
    c.register(tool(
        "cube_mirror",
        "Mirror a cube across the YZ plane (x → -x) to build symmetric limbs. With no `name`, mirrors every cube that lacks a counterpart. Re-run uv_pack afterwards.",
        schema(
            &[
                ("name", p_str("Cube to mirror (omit to mirror all)")),
                ("suffix", p_str("Name suffix for the mirrored copy (default _mirror)")),
            ],
            &[],
        ),
        cube_mirror,
    ));
    c.register(tool(
        "uv_pack",
        "Shelf-pack box-UV layouts for every cube (Blockbench/Minecraft footprint2*(w+d) x (d+h), 1px gutters). Grows the texture to the next power of two when needed.",
        schema(
            &[
                ("mode", p_enum(&["box", "per_face"], "box = classic box UV (default); per_face = explicit per-face UVs over the same layout")),
                ("auto_grow", p_bool("Grow texture resolution to fit (default true)")),
            ],
            &[],
        ),
        uv_pack,
    ));
    c.register(tool(
        "render_svg",
        "Render the active model to an SVG image (headless, no GPU): isometric/front/side/top wireframe+shaded preview with bone pivots.",
        schema(
            &[
                ("view", p_enum(&["iso", "front", "side", "top"], "Camera (default iso)")),
                ("labels", p_bool("Label cubes and bones (default true)")),
                ("path", p_str("Optional file path (inside sandbox) to also save the SVG")),
            ],
            &[],
        ),
        render_svg_tool,
    ));
}

fn model_create(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?;
    let identifier = opt_str(args, "identifier");
    let tex_w = opt_u64(args, "texture_width").unwrap_or(64).max(1) as u32;
    let tex_h = opt_u64(args, "texture_height").unwrap_or(64).max(1) as u32;
    let reset = opt_bool(args, "reset").unwrap_or(true);

    let path = ctx.session_path();
    let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
    if !reset && sess.model.is_some() {
        return Err("a model is already active — pass reset=true to replace it".into());
    }

    let model = BbModel {
        name: name.to_string(),
        model_format: "bedrock".into(),
        model_identifier: normalize_geo_identifier(identifier.as_deref().unwrap_or(""), name),
        tex_width: tex_w,
        tex_height: tex_h,
        bones: Vec::new(),
        elements: Vec::new(),
        textures: Vec::new(),
        animations: Vec::new(),
        duplicate_uuids: Vec::new(),
        orphan_outliner_refs: Vec::new(),
    };
    sess.set(model, format!("model_create:{name}"));
    sess.persist(&path)?;
    let summary = sess.summary_json(&path);
    let mut out = Json::object();
    out.insert("created", Json::Bool(true));
    out.insert("session", summary);
    Ok(out)
}

fn model_info(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    // NOTE: fetch session metadata BEFORE with_model takes the session lock.
    let origin = ctx
        .session
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .origin
        .clone();
    with_model(ctx, |m| {
        let mut out = counts_json(m);
        if let Some((min, max)) = uvx::world_bounds(m) {
            let mut b = Json::object();
            b.insert(
                "min",
                Json::Array(min.iter().map(|v| Json::Number(*v)).collect()),
            );
            b.insert(
                "max",
                Json::Array(max.iter().map(|v| Json::Number(*v)).collect()),
            );
            out.insert("world_bounds", b);
            out.insert(
                "grounded_at_y0",
                Json::Bool((min[1] - 0.0).abs() < 1e-9),
            );
        }
        out.insert(
            "session_origin",
            origin.map(Json::String).unwrap_or(Json::Null),
        );
        Ok(out)
    })
}

fn bone_add(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    let parent = opt_str(args, "parent");
    let origin = opt_vec3(args, "origin")?.unwrap_or([0.0, 0.0, 0.0]);
    let rotation = opt_vec3(args, "rotation")?.unwrap_or([0.0, 0.0, 0.0]);
    let mirror_uv = opt_bool(args, "mirror_uv").unwrap_or(false);

    with_model_mut(ctx, |m| {
        if m.bones.iter().any(|b| b.name == name) {
            return Err(format!("bone {name:?} already exists"));
        }
        if let Some(p) = &parent {
            find_bone(m, p)?;
        }
        let uuid = deterministic_uuid(&format!("forge:bone:{}:{}", m.name, m.bones.len()), 0);
        m.bones.push(BbBone {
            uuid,
            name: name.clone(),
            parent,
            origin,
            rotation,
            mirror_uv,
            visibility: true,
        });
        let mut out = Json::object();
        out.insert("added", Json::String(name));
        out.insert("bones", Json::Number(m.bones.len() as f64));
        Ok(out)
    })
}

fn bone_remove(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    with_model_mut(ctx, |m| {
        let idx = m
            .bones
            .iter()
            .position(|b| b.name == name)
            .ok_or_else(|| format!("bone {name:?} not found"))?;
        let parent = m.bones[idx].parent.clone();
        m.bones.remove(idx);

        let mut reparented_bones = 0;
        for b in m.bones.iter_mut() {
            if b.parent.as_deref() == Some(name.as_str()) {
                b.parent = parent.clone();
                reparented_bones += 1;
            }
        }
        let mut reparented_cubes = 0;
        for e in m.elements.iter_mut() {
            if e.parent_bone.as_deref() == Some(name.as_str()) {
                e.parent_bone = parent.clone();
                reparented_cubes += 1;
            }
        }
        let mut out = Json::object();
        out.insert("removed", Json::String(name));
        out.insert("reparented_bones", Json::Number(reparented_bones as f64));
        out.insert("reparented_cubes", Json::Number(reparented_cubes as f64));
        out.insert("bones", Json::Number(m.bones.len() as f64));
        Ok(out)
    })
}

fn bone_list(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    with_model(ctx, |m| {
        let arr: Vec<Json> = m
            .bones
            .iter()
            .map(|b| {
                let cubes = m
                    .elements
                    .iter()
                    .filter(|e| e.parent_bone.as_deref() == Some(b.name.as_str()))
                    .count();
                let mut o = Json::object();
                o.insert("name", Json::String(b.name.clone()));
                o.insert("uuid", Json::String(b.uuid.clone()));
                o.insert(
                    "parent",
                    b.parent.clone().map(Json::String).unwrap_or(Json::Null),
                );
                o.insert(
                    "origin",
                    Json::Array(b.origin.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert(
                    "rotation",
                    Json::Array(b.rotation.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert("cubes", Json::Number(cubes as f64));
                o.insert("visible", Json::Bool(b.visibility));
                o
            })
            .collect();
        let mut out = Json::object();
        out.insert("count", Json::Number(arr.len() as f64));
        out.insert("bones", Json::Array(arr));
        Ok(out)
    })
}

fn cube_add(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    let parent = opt_str(args, "parent");
    let from = opt_vec3(args, "from")?;
    let to = opt_vec3(args, "to")?;
    let size = opt_vec3(args, "size")?;
    let origin = opt_vec3(args, "origin")?;
    let rotation = opt_vec3(args, "rotation")?.unwrap_or([0.0; 3]);
    let inflate = opt_f64(args, "inflate").unwrap_or(0.0);
    let mirror_uv = opt_bool(args, "mirror_uv").unwrap_or(false);
    let uv_offset = opt_vec3(args, "uv_offset")?;

    with_model_mut(ctx, |m| {
        if m.elements.iter().any(|e| e.name == name) {
            return Err(format!("cube {name:?} already exists"));
        }
        if let Some(p) = &parent {
            find_bone(m, p)?;
        }

        let (from, to) = match (from, size, to) {
            (Some(f), Some(s), _) => (f, [f[0] + s[0], f[1] + s[1], f[2] + s[2]]),
            (Some(f), None, Some(t)) => (f, t),
            (Some(f), None, None) => (f, [f[0] + 1.0, f[1] + 1.0, f[2] + 1.0]),
            (None, Some(s), _) => {
                let f = [-s[0] / 2.0, 0.0, -s[2] / 2.0];
                (f, [f[0] + s[0], s[1], f[2] + s[2]])
            }
            (None, None, Some(t)) => ([-1.0, 0.0, -1.0], t),
            (None, None, None) => {
                return Err("provide `from` (with optional `to`/`size`), or `size` alone".into())
            }
        };
        if (to[0] - from[0]).abs() < 1e-9
            || (to[1] - from[1]).abs() < 1e-9
            || (to[2] - from[2]).abs() < 1e-9
        {
            return Err("cube has zero volume on at least one axis".into());
        }

        let center = [
            (from[0] + to[0]) / 2.0,
            (from[1] + to[1]) / 2.0,
            (from[2] + to[2]) / 2.0,
        ];
        let uuid = deterministic_uuid(&format!("forge:cube:{}:{}", m.name, m.elements.len()), 0);

        m.elements.push(BbElement {
            uuid,
            kind: "cube".into(),
            name: name.clone(),
            parent_bone: parent,
            from,
            to,
            origin: origin.unwrap_or(center),
            rotation,
            inflate,
            mirror_uv,
            box_uv: true,
            uv_offset: uv_offset
                .map(|v| [v[0], v[1]])
                .unwrap_or([0.0, 0.0]),
            faces: None,
            visibility: true,
        });

        let mut out = Json::object();
        out.insert("added", Json::String(name));
        out.insert("cubes", Json::Number(m.elements.len() as f64));
        out.insert(
            "hint",
            Json::String("run uv_pack + texture_generate to lay out and paint UVs".into()),
        );
        Ok(out)
    })
}

fn cube_update(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    let from = opt_vec3(args, "from")?;
    let to = opt_vec3(args, "to")?;
    let size = opt_vec3(args, "size")?;
    let origin = opt_vec3(args, "origin")?;
    let rotation = opt_vec3(args, "rotation")?;
    let inflate = opt_f64(args, "inflate");
    let has_parent = args.get("parent").is_some();
    let parent = opt_str(args, "parent");

    with_model_mut(ctx, |m| {
        let idx = m
            .elements
            .iter()
            .position(|e| e.name == name)
            .ok_or_else(|| format!("cube {name:?} not found"))?;
        if let Some(p) = &parent {
            if !p.is_empty() {
                find_bone(m, p)?;
            }
        }
        let el = &mut m.elements[idx];
        let mut changed: Vec<&'static str> = Vec::new();

        if let Some(f) = from {
            el.from = f;
            changed.push("from");
        }
        if let Some(s) = size {
            el.to = [el.from[0] + s[0], el.from[1] + s[1], el.from[2] + s[2]];
            changed.push("size");
        } else if let Some(t) = to {
            el.to = t;
            changed.push("to");
        }
        if let Some(o) = origin {
            el.origin = o;
            changed.push("origin");
        }
        if let Some(r) = rotation {
            el.rotation = r;
            changed.push("rotation");
        }
        if let Some(i) = inflate {
            el.inflate = i;
            changed.push("inflate");
        }
        if has_parent {
            el.parent_bone = match parent.as_deref() {
                Some(p) if !p.is_empty() => Some(p.to_string()),
                _ => None,
            };
            changed.push("parent");
        }
        if changed.is_empty() {
            return Err("no updatable fields provided".into());
        }
        if (el.to[0] - el.from[0]).abs() < 1e-9
            || (el.to[1] - el.from[1]).abs() < 1e-9
            || (el.to[2] - el.from[2]).abs() < 1e-9
        {
            return Err("update would produce a zero-volume cube".into());
        }

        let mut out = Json::object();
        out.insert("updated", Json::String(name));
        out.insert(
            "changed",
            Json::Array(changed.into_iter().map(|s| Json::String(s.to_string())).collect()),
        );
        Ok(out)
    })
}

fn cube_remove(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    with_model_mut(ctx, |m| {
        let before = m.elements.len();
        m.elements.retain(|e| e.name != name);
        if m.elements.len() == before {
            return Err(format!("cube {name:?} not found"));
        }
        let mut out = Json::object();
        out.insert("removed", Json::String(name));
        out.insert("cubes", Json::Number(m.elements.len() as f64));
        Ok(out)
    })
}

fn cube_list(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    with_model(ctx, |m| {
        let arr: Vec<Json> = m
            .elements
            .iter()
            .map(|e| {
                let mut o = Json::object();
                o.insert("name", Json::String(e.name.clone()));
                o.insert("uuid", Json::String(e.uuid.clone()));
                o.insert(
                    "parent",
                    e.parent_bone.clone().map(Json::String).unwrap_or(Json::Null),
                );
                o.insert(
                    "from",
                    Json::Array(e.from.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert(
                    "to",
                    Json::Array(e.to.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert(
                    "size",
                    Json::Array(
                        [
                            (e.to[0] - e.from[0]).abs(),
                            (e.to[1] - e.from[1]).abs(),
                            (e.to[2] - e.from[2]).abs(),
                        ]
                        .iter()
                        .map(|v| Json::Number(*v))
                        .collect(),
                    ),
                );
                o.insert(
                    "origin",
                    Json::Array(e.origin.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert(
                    "rotation",
                    Json::Array(e.rotation.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert("inflate", Json::Number(e.inflate));
                o.insert("box_uv", Json::Bool(e.box_uv));
                o.insert(
                    "uv_offset",
                    Json::Array(e.uv_offset.iter().map(|v| Json::Number(*v)).collect()),
                );
                o.insert("visible", Json::Bool(e.visibility));
                o
            })
            .collect();
        let mut out = Json::object();
        out.insert("count", Json::Number(arr.len() as f64));
        out.insert("cubes", Json::Array(arr));
        Ok(out)
    })
}

fn cube_mirror(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let target = opt_str(args, "name");
    let suffix = opt_str(args, "suffix").unwrap_or_else(|| "_mirror".into());

    with_model_mut(ctx, |m| {
        let indices: Vec<usize> = match &target {
            Some(n) => vec![m
                .elements
                .iter()
                .position(|e| e.name == *n)
                .ok_or_else(|| format!("cube {n:?} not found"))?],
            None => (0..m.elements.len()).collect(),
        };

        let mut created = Vec::new();
        for idx in indices {
            let src = m.elements[idx].clone();
            if src.kind != "cube" {
                continue;
            }
            let mirror_name = format!("{}{suffix}", src.name);
            if m.elements.iter().any(|e| e.name == mirror_name) {
                continue;
            }
            let mut dup = src.clone();
            dup.name = mirror_name.clone();
            dup.uuid = deterministic_uuid(
                &format!("forge:mirror:{}:{}", mirror_name, m.elements.len()),
                0,
            );
            // Mirror across the YZ plane (x → -x).
            dup.from = [-src.to[0], src.from[1], src.from[2]];
            dup.to = [-src.from[0], src.to[1], src.to[2]];
            dup.origin = [-src.origin[0], src.origin[1], src.origin[2]];
            dup.rotation = [src.rotation[0], -src.rotation[1], -src.rotation[2]];
            created.push(mirror_name.clone());
            m.elements.push(dup);
        }
        if created.is_empty() {
            return Err(
                "nothing to mirror: target missing, or mirrored counterparts already exist".into(),
            );
        }
        let mut out = Json::object();
        out.insert(
            "created",
            Json::Array(created.into_iter().map(Json::String).collect()),
        );
        out.insert("cubes", Json::Number(m.elements.len() as f64));
        out.insert(
            "limitations",
            Json::Array(vec![Json::String(
                "mirrored rest rotations use the YZ-plane Euler convention [rx,-ry,-rz]; verify complex rotations visually (render_svg) and re-run uv_pack".into(),
            )]),
        );
        Ok(out)
    })
}

fn uv_pack(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let mode = opt_str(args, "mode").unwrap_or_else(|| "box".into());
    let auto_grow = opt_bool(args, "auto_grow").unwrap_or(true);

    with_model_mut(ctx, |m| {
        let report = match mode.as_str() {
            "box" => uvx::pack(m, auto_grow)?,
            "per_face" => uvx::pack_per_face(m, auto_grow)?,
            other => return Err(format!("unknown mode {other:?} (box|per_face)")),
        };
        let mut out = Json::object();
        out.insert("packed", Json::Number(report.packed as f64));
        out.insert("mode", Json::String(report.mode));
        out.insert("texture_width", Json::Number(f64::from(report.texture_width)));
        out.insert("texture_height", Json::Number(f64::from(report.texture_height)));
        out.insert("grew", Json::Bool(report.grew));
        out.insert(
            "evidence",
            Json::Array(vec![Json::String(format!(
                "shelf-packed {} cube(s) into {}x{} (footprint 2*(w+d) x (d+h), 1px gutters)",
                report.packed, report.texture_width, report.texture_height
            ))]),
        );
        Ok(out)
    })
}

fn render_svg_tool(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let view = opt_str(args, "view").unwrap_or_else(|| "iso".into());
    let labels = opt_bool(args, "labels").unwrap_or(true);
    let save_path = opt_str(args, "path");

    with_model(ctx, |m| {
        let svg = crate::render::render_svg(m, &view, labels)?;
        let mut out = Json::object();
        out.insert("view", Json::String(view));
        out.insert("svg_bytes", Json::Number(svg.len() as f64));
        // Visual gate honesty (plan T6): a schematic is never a visual pass.
        out.insert("visual_status", Json::String("not_checked".into()));
        out.insert(
            "limitations",
            Json::Array(vec![
                Json::String(
                    "structural schematic only: rest-pose rotations applied (ZYX), but no texture, UV, or animation frames — not a visual/gameplay sign-off".into(),
                ),
                Json::String(
                    "for texture/animation review use the offline viewer (viewer/) or an in-game smoke test; mark visual checks not_checked until then".into(),
                ),
            ]),
        );
        if let Some(p) = save_path {
            let cfg = ctx.config.read().unwrap();
            let written = crate::sandbox::write_file(&cfg, &p, svg.as_bytes())?;
            out.insert("path", Json::String(written.display().to_string()));
        }
        if svg.len() < 200_000 {
            out.insert("svg", Json::String(svg));
        } else {
            out.insert(
                "note",
                Json::String("SVG too large to inline; use `path` to save it".into()),
            );
        }
        Ok(out)
    })
}
