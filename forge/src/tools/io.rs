//! Import/export tools — .bbmodel, Bedrock .geo.json/.animation.json,
//! .mcaddon packaging, integrity checks, model comparison and the
//! study → build → check loop.

use std::fs;

use bbtool::bbmodel::{BbAnimation, BbBone, BbElement, BbKeyframe, BbModel, BbTexture, Vec3};
use bbtool::check;
use bbtool::geo;
use bbtool::json::{self, Json};
use bbtool::pack::{self, PackOptions};

use crate::cdi::{Container, Ctx};
use crate::sandbox;
use crate::uvx;
use crate::sha256::sha256_hex;
use crate::tools::*;

pub fn register(c: &mut Container) {
    c.register(tool(
        "import_bbmodel",
        "Load an existing Blockbench .bbmodel file into the session (e.g. examples/forest_fox.bbmodel) so you can study, modify and re-export it.",
        schema(&[("path", p_str("Path to a .bbmodel inside the sandbox"))], &["path"]),
        import_bbmodel,
    ));
    c.register(tool(
        "import_geo",
        "Load a Bedrock .geo.json (minecraft:geometry) into the session as an editable model — the reverse of export_bedrock. Optional texture attaches a PNG.",
        schema(
            &[
                ("path", p_str("Path to a .geo.json inside the sandbox")),
                ("texture", p_str("Optional PNG texture to attach")),
            ],
            &["path"],
        ),
        import_geo,
    ));
    c.register(tool(
        "import_animation",
        "Load a Bedrock .animation.json into the session, matching animator entries to bones by name/uuid (merges by clip name).",
        schema(&[("path", p_str("Path to a .animation.json"))], &["path"]),
        import_animation,
    ));
    c.register(tool(
        "export_bbmodel",
        "Write the active model as a Blockbench-compatible .bbmodel (round-trips through the real editor).",
        schema(
            &[
                ("path", p_str("Output path (default output/forge/<name>.bbmodel)")),
                ("no_clobber", p_bool("Refuse to overwrite an existing file")),
            ],
            &[],
        ),
        export_bbmodel,
    ));
    c.register(tool(
        "export_bedrock",
        "Compile the active model to Bedrock 1.12.0 .geo.json + 1.8.0 .animation.json + .png texture (the exact bbtool pipeline).",
        schema(
            &[
                ("dir", p_str("Output directory (default output/forge/<name>_bedrock/)")),
                ("no_clobber", p_bool("Refuse to overwrite existing files")),
            ],
            &[],
        ),
        export_bedrock,
    ));
    c.register(tool(
        "pack_mcaddon",
        "Package the active model into an installable .mcaddon (Resource Pack + Behavior Pack with deterministic RFC-4122 UUIDs).",
        schema(
            &[
                ("path", p_str("Output .mcaddon path (default output/forge/<name>.mcaddon)")),
                ("id", p_str("Mob id (default: derived from model name)")),
                ("name", p_str("Display name (default: model name)")),
                ("namespace", p_str("Namespace (default custom)")),
                ("seed", p_str("UUID seed for deterministic manifests")),
            ],
            &[],
        ),
        pack_mcaddon_tool,
    ));
    c.register(tool(
        "check_pack",
        "Verify a .mcaddon / .geo.json / .animation.json / .png: manifests, UUIDs, geometry semantics, animation refs, PNG integrity.",
        schema(&[("path", p_str("File to check"))], &["path"]),
        check_pack,
    ));
    c.register(tool(
        "validate_model",
        "Full validation suite (bbtool Model Doctor): 15-axis OBB overlaps, zero-volume cubes, ground contact, coplanar z-fighting, orphan refs, duplicate UUIDs, animation→bone references. Returns `valid` plus errors/warnings.",
        schema(&[], &[]),
        validate_model,
    ));
    c.register(tool(
        "compare_models",
        "Compare two models (study → build → check): structural diff of bones/cubes/animations + a0..1 similarity score. Accepts .bbmodel or .geo.json on either side.",
        schema(
            &[
                ("a", p_str("First path (e.g. the original you are re-creating)")),
                ("b", p_str("Second path (e.g. your re-creation)")),
            ],
            &["a", "b"],
        ),
        compare_models,
    ));
}

fn load_any_model(cfg: &crate::config::Config, path_str: &str) -> Result<BbModel, String> {
    let path = sandbox::resolve(cfg, path_str)?;
    let text = fs::read_to_string(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if text.contains("\"minecraft:geometry\"") {
        let doc = json::parse(&text).map_err(|e| format!("parse {}: {e}", path.display()))?;
        let mut m = model_from_geo(&doc, None)?;
        // Adopt the file stem as the model name for round-tripping.
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            m.name = stem.to_string();
        }
        return Ok(m);
    }
    BbModel::parse_str(&text).map_err(|e| format!("parse {}: {e}", path.display()))
}

/// Convert a Bedrock geometry document into an editable `BbModel`.
fn model_from_geo(doc: &Json, texture: Option<Vec<u8>>) -> Result<BbModel, String> {
    let geo = doc
        .get("minecraft:geometry")
        .and_then(Json::as_array)
        .and_then(|a| a.first())
        .ok_or("document has no minecraft:geometry[0]")?;

    let desc = geo.get("description").ok_or("geometry missing description")?;
    let identifier = desc
        .get("identifier")
        .and_then(Json::as_str)
        .unwrap_or("geometry.model")
        .to_string();
    let tex_w = desc
        .get("texture_width")
        .and_then(Json::as_f64)
        .unwrap_or(64.0) as u32;
    let tex_h = desc
        .get("texture_height")
        .and_then(Json::as_f64)
        .unwrap_or(64.0) as u32;

    let bones_src = geo.get("bones").and_then(Json::as_array).ok_or("geometry missing bones")?;
    let mut bones = Vec::new();
    let mut elements = Vec::new();

    for (i, b) in bones_src.iter().enumerate() {
        let name = b
            .get("name")
            .and_then(Json::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("bone_{i}"));
        let parent = b
            .get("parent")
            .and_then(Json::as_str)
            .map(str::to_string);
        let pivot = read_vec3(b.get("pivot"), [0.0; 3]);
        // geo rotation [-rx,-ry,rz] → Blockbench [rx,ry,rz]
        let g_rot = read_vec3(b.get("rotation"), [0.0; 3]);
        let rotation = [-g_rot[0], -g_rot[1], g_rot[2]];
        let mirror_uv = b.get("mirror").and_then(Json::as_bool).unwrap_or(false);
        let uuid = pack::deterministic_uuid(&format!("forge:geo:bone:{name}"), 0);

        bones.push(BbBone {
            uuid: uuid.clone(),
            name: name.clone(),
            parent,
            origin: pivot,
            rotation,
            mirror_uv,
            visibility: true,
        });

        if let Some(cubes) = b.get("cubes").and_then(Json::as_array) {
            for (ci, c) in cubes.iter().enumerate() {
                let c_origin = read_vec3(c.get("origin"), [0.0; 3]);
                let c_size = read_vec3(c.get("size"), [0.0; 3]);
                let from = c_origin;
                let to = [
                    c_origin[0] + c_size[0],
                    c_origin[1] + c_size[1],
                    c_origin[2] + c_size[2],
                ];
                let c_rot = read_vec3(c.get("rotation"), [0.0; 3]);
                let rotation = [-c_rot[0], -c_rot[1], c_rot[2]];
                let inflate = c.get("inflate").and_then(Json::as_f64).unwrap_or(0.0);
                let mirror_uv = c.get("mirror").and_then(Json::as_bool).unwrap_or(false);
                let uv = c.get("uv");
                let (box_uv, uv_offset, faces) = match uv {
                    Some(Json::Array(arr)) if arr.len() >= 2 => (
                        true,
                        [
                            arr[0].as_f64().unwrap_or(0.0),
                            arr[1].as_f64().unwrap_or(0.0),
                        ],
                        None,
                    ),
                    Some(Json::Object(map)) => {
                        let mut out = Json::object();
                        for dir in uvx::FACE_DIRS {
                            if let Some(f) = map.get(dir) {
                                let u = f.get("uv").and_then(Json::as_array);
                                let s = f.get("uv_size").and_then(Json::as_array);
                                if let (Some(u), Some(s)) = (u, s) {
                                    if u.len() >= 2 && s.len() >= 2 {
                                        let x = u[0].as_f64().unwrap_or(0.0);
                                        let y = u[1].as_f64().unwrap_or(0.0);
                                        let w = s[0].as_f64().unwrap_or(0.0);
                                        let h = s[1].as_f64().unwrap_or(0.0);
                                        let mut face = Json::object();
                                        face.insert(
                                            "uv",
                                            Json::Array(vec![
                                                Json::Number(x),
                                                Json::Number(y),
                                                Json::Number(x + w),
                                                Json::Number(y + h),
                                            ]),
                                        );
                                        face.insert("texture", Json::Number(0.0));
                                        out.insert(dir, face);
                                    }
                                }
                            }
                        }
                        (false, [0.0, 0.0], Some(out))
                    }
                    _ => (true, [0.0, 0.0], None),
                };
                let uuid = pack::deterministic_uuid(
                    &format!("forge:geo:cube:{name}:{ci}"),
                    0,
                );
                elements.push(BbElement {
                    uuid,
                    kind: "cube".into(),
                    name: format!("{name}_c{ci}"),
                    parent_bone: Some(name.clone()),
                    from,
                    to,
                    origin: [
                        (from[0] + to[0]) / 2.0,
                        (from[1] + to[1]) / 2.0,
                        (from[2] + to[2]) / 2.0,
                    ],
                    rotation,
                    inflate,
                    mirror_uv,
                    box_uv,
                    uv_offset,
                    faces,
                    visibility: true,
                });
            }
        }
    }

    let textures = match texture {
        Some(png) if !png.is_empty() => vec![BbTexture { png_bytes: png }],
        _ => Vec::new(),
    };

    Ok(BbModel {
        name: identifier
            .strip_prefix("geometry.")
            .unwrap_or(&identifier)
            .to_string(),
        model_format: "bedrock".into(),
        model_identifier: identifier,
        tex_width: tex_w.max(1),
        tex_height: tex_h.max(1),
        bones,
        elements,
        textures,
        animations: Vec::new(),
        duplicate_uuids: Vec::new(),
        orphan_outliner_refs: Vec::new(),
    })
}

fn read_vec3(val: Option<&Json>, fallback: Vec3) -> Vec3 {
    if let Some(arr) = val.and_then(Json::as_array) {
        if arr.len() >= 3 {
            return [
                arr[0].as_f64().unwrap_or(fallback[0]),
                arr[1].as_f64().unwrap_or(fallback[1]),
                arr[2].as_f64().unwrap_or(fallback[2]),
            ];
        }
    }
    fallback
}

fn import_bbmodel(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let cfg = ctx.config.read().unwrap().clone();
    let model = load_any_model(&cfg, &path)?;
    let summary = {
        let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
        sess.set(model, format!("import:{path}"));
        let sess_path = cfg.session_path.clone();
        sess.persist(&sess_path)?;
        sess.summary_json(&sess_path)
    };
    let mut out = Json::object();
    out.insert("imported", Json::String(path));
    out.insert("session", summary);
    out.insert(
        "evidence",
        Json::Array(vec![Json::String(
            "session persisted as .bbmodel — export_bbmodel round-trips it through Blockbench".into(),
        )]),
    );
    Ok(out)
}

fn import_geo(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let texture_path = opt_str(args, "texture");
    let cfg = ctx.config.read().unwrap().clone();

    let texture = match texture_path {
        Some(tp) => Some(sandbox::read_file(&cfg, &tp)?),
        None => None,
    };
    let resolved = sandbox::resolve(&cfg, &path)?;
    let text = fs::read_to_string(&resolved)
        .map_err(|e| format!("read {}: {e}", resolved.display()))?;
    let doc = json::parse(&text).map_err(|e| format!("parse {path}: {e}"))?;
    let model = model_from_geo(&doc, texture)?;
    let counts = counts_json(&model);

    let summary = {
        let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
        sess.set(model, format!("import_geo:{path}"));
        let sess_path = cfg.session_path.clone();
        sess.persist(&sess_path)?;
        sess.summary_json(&sess_path)
    };

    let mut out = Json::object();
    out.insert("imported", Json::String(path));
    out.insert("model", counts);
    out.insert("session", summary);
    Ok(out)
}

fn import_animation(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let cfg = ctx.config.read().unwrap().clone();
    let resolved = sandbox::resolve(&cfg, &path)?;
    let text = fs::read_to_string(&resolved)
        .map_err(|e| format!("read {}: {e}", resolved.display()))?;
    let doc = json::parse(&text).map_err(|e| format!("parse {path}: {e}"))?;
    let anims = doc
        .get("animations")
        .and_then(Json::as_array)
        .ok_or("document has no `animations` array")?
        .to_vec();

    with_model_mut(ctx, |m| {
        let mut imported = 0;
        let mut skipped = 0;
        for a in &anims {
            let name = a
                .get("identifier")
                .or_else(|| a.get("name"))
                .and_then(Json::as_str)
                .unwrap_or("");
            if name.is_empty() {
                skipped += 1;
                continue;
            }
            let loop_mode = a.get("loop").and_then(Json::as_str).unwrap_or("loop").to_string();
            let length = a.get("length").and_then(Json::as_f64).unwrap_or(1.0);
            let mut bones: std::collections::BTreeMap<String, Vec<BbKeyframe>> =
                std::collections::BTreeMap::new();

            if let Some(animators) = a.get("animators").and_then(Json::as_object) {
                for (key, animator) in animators {
                    let bone_name = animator
                        .get("name")
                        .and_then(Json::as_str)
                        .map(str::to_string)
                        .or_else(|| {
                            m.bones
                                .iter()
                                .find(|b| b.uuid == *key || b.name == *key)
                                .map(|b| b.name.clone())
                        })
                        .unwrap_or_else(|| key.clone());
                    if !m.bones.iter().any(|b| b.name == bone_name) {
                        continue; // animator for a bone we do not have
                    }
                    let Some(kfs) = animator.get("keyframes").and_then(Json::as_array) else {
                        continue;
                    };
                    for kf in kfs {
                        let channel =
                            kf.get("channel").and_then(Json::as_str).unwrap_or("rotation");
                        if !matches!(channel, "rotation" | "position" | "scale") {
                            continue;
                        }
                        let time = kf.get("time").and_then(Json::as_f64).unwrap_or(0.0);
                        let dp = kf
                            .get("data_points")
                            .and_then(Json::as_array)
                            .and_then(|arr| arr.first());
                        let val = match dp {
                            Some(d) => [
                                d.get("x").cloned().unwrap_or(Json::Number(0.0)),
                                d.get("y").cloned().unwrap_or(Json::Number(0.0)),
                                d.get("z").cloned().unwrap_or(Json::Number(0.0)),
                            ],
                            None => std::array::from_fn(|_| Json::Number(0.0)),
                        };
                        bones
                            .entry(bone_name.clone())
                            .or_default()
                            .push(BbKeyframe {
                                channel: channel.to_string(),
                                time,
                                values: val,
                            });
                    }
                }
            }

            let anim = BbAnimation {
                name: name.to_string(),
                loop_mode,
                length,
                bones,
            };
            if let Some(existing) = m.animations.iter_mut().find(|x| x.name == anim.name) {
                *existing = anim;
            } else {
                m.animations.push(anim);
            }
            imported += 1;
        }
        let mut out = Json::object();
        out.insert("imported_clips", Json::Number(imported as f64));
        out.insert("skipped", Json::Number(skipped as f64));
        out.insert("animations", Json::Number(m.animations.len() as f64));
        Ok(out)
    })
}

fn default_export_path(ctx: &Ctx, ext: &str, subdir: Option<&str>) -> std::path::PathBuf {
    let cfg = ctx.config.read().unwrap();
    let stem = ctx
        .session
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .model
        .as_ref()
        .map(|m| bbtool::bbmodel::sanitize_id(&m.name))
        .unwrap_or_else(|| "model".into());
    let mut p = cfg.export_dir.clone();
    if let Some(sub) = subdir {
        p.push(sub.replace("{stem}", &stem));
    }
    p.push(format!("{stem}{ext}"));
    p
}

fn export_bbmodel(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let no_clobber = opt_bool(args, "no_clobber").unwrap_or(false);
    let target = match opt_str(args, "path") {
        Some(p) => {
            let cfg = ctx.config.read().unwrap().clone();
            sandbox::resolve(&cfg, &p)?
        }
        None => default_export_path(ctx, ".bbmodel", None),
    };

    with_model(ctx, |m| {
        if no_clobber && target.exists() {
            return Err(format!(
                "refusing to overwrite existing {} (no_clobber)",
                target.display()
            ));
        }
        let text = format!("{}\n", crate::bbwrite::model_to_json(m).stringify_pretty());
        let bytes = text.as_bytes();
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        fs::write(&target, bytes).map_err(|e| format!("write {}: {e}", target.display()))?;
        let mut out = Json::object();
        out.insert("path", Json::String(target.display().to_string()));
        out.insert("bytes", Json::Number(bytes.len() as f64));
        out.insert("sha256", Json::String(sha256_hex(bytes)));
        out.insert("model", counts_json(m));
        Ok(out)
    })
}

fn export_bedrock(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let no_clobber = opt_bool(args, "no_clobber").unwrap_or(false);
    let dir = match opt_str(args, "dir") {
        Some(p) => {
            let cfg = ctx.config.read().unwrap().clone();
            sandbox::resolve(&cfg, &p)?
        }
        None => {
            let cfg = ctx.config.read().unwrap();
            let stem = ctx
                .session
                .read()
                .unwrap_or_else(|p| p.into_inner())
                .model
                .as_ref()
                .map(|m| bbtool::bbmodel::sanitize_id(&m.name))
                .unwrap_or_else(|| "model".into());
            cfg.export_dir.join(format!("{stem}_bedrock"))
        }
    };

    with_model(ctx, |m| {
        let compiled = geo::compile_bedrock(m);
        let written = geo::write_compiled_to_dir(&compiled, &dir, no_clobber)?;
        let mut files = Vec::new();
        for f in &written.files {
            let bytes = fs::read(f).map_err(|e| format!("read {f}: {e}"))?;
            let mut o = Json::object();
            o.insert("path", Json::String(f.clone()));
            o.insert("bytes", Json::Number(bytes.len() as f64));
            o.insert("sha256", Json::String(sha256_hex(&bytes)));
            files.push(o);
        }
        let mut out = Json::object();
        out.insert("identifier", Json::String(m.model_identifier.clone()));
        out.insert("directory", Json::String(dir.display().to_string()));
        out.insert("files", Json::Array(files));
        out.insert(
            "overwrote",
            Json::Array(
                written
                    .overwrote_files
                    .into_iter()
                    .map(Json::String)
                    .collect(),
            ),
        );
        out.insert(
            "evidence",
            Json::Array(vec![Json::String(
                "compiled with the same bbtool pipeline as `bbtool geo` (format_version 1.12.0 geometry, 1.8.0 animations)".into(),
            )]),
        );
        Ok(out)
    })
}

fn pack_mcaddon_tool(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let mob_id = opt_str(args, "id");
    let display_name = opt_str(args, "name");
    let namespace = opt_str(args, "namespace").unwrap_or_else(|| "custom".into());
    let seed = opt_str(args, "seed");
    let no_clobber = opt_bool(args, "no_clobber").unwrap_or(false);

    // Ensure the session file reflects the in-memory model before packing.
    let sess_path = ctx.session_path();
    {
        let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
        let m = sess.require(&sess_path)?;
        let _ = m;
        sess.persist(&sess_path)?;
    }

    let out_path = match opt_str(args, "path") {
        Some(p) => {
            let cfg = ctx.config.read().unwrap().clone();
            sandbox::resolve(&cfg, &p)?
        }
        None => default_export_path(ctx, ".mcaddon", None),
    };

    let cfg = ctx.config.read().unwrap().clone();
    let opts = PackOptions {
        mob_id,
        display_name,
        namespace,
        seed,
        no_clobber,
    };
    let res = pack::pack_mcaddon(&sess_path, &out_path, &opts)?;
    let bytes = fs::read(&out_path).map_err(|e| format!("read {}: {e}", out_path.display()))?;

    let mut out = Json::object();
    out.insert("output", Json::String(out_path.display().to_string()));
    out.insert("mob_id", Json::String(res.mob_id));
    out.insert("entity_identifier", Json::String(res.entity_identifier));
    out.insert("rp_uuid", Json::String(res.rp_uuid));
    out.insert("bp_uuid", Json::String(res.bp_uuid));
    out.insert("archived_files", Json::Number(res.archived_files as f64));
    out.insert("size_bytes", Json::Number(bytes.len() as f64));
    out.insert("sha256", Json::String(sha256_hex(&bytes)));
    out.insert("overwrote_existing", Json::Bool(res.overwrote_existing));
    out.insert(
        "evidence",
        Json::Array(vec![Json::String(format!(
            "pack built from {} ({} archived files), deterministic UUIDs from seed {:?}",
            sess_path.display(),
            res.archived_files,
            opts_seed_display(&cfg, args)
        ))]),
    );
    Ok(out)
}

fn opts_seed_display(_cfg: &crate::config::Config, args: &Json) -> String {
    opt_str(args, "seed")
        .or_else(|| Some("blockbench-local:<entity>".to_string()))
        .unwrap_or_default()
}

fn check_pack(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let path = req_str(args, "path")?.to_string();
    let cfg = ctx.config.read().unwrap().clone();
    let resolved = sandbox::resolve(&cfg, &path)?;
    let report = check::check_path(&resolved)?;
    let mut out = report.to_json();
    out.insert("path", Json::String(path));
    Ok(out)
}

fn validate_model(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    with_model(ctx, |m| {
        let report = bbtool::validate::validate_bbmodel(m);
        let mut out = report.to_json();
        out.insert(
            "evidence",
            Json::Array(vec![Json::String(format!(
                "checked {} bone(s), {} element(s), {} texture(s), {} animation(s) against Bedrock sanity rules",
                report.bone_count,
                report.element_count,
                report.texture_count,
                report.animation_count
            ))]),
        );
        Ok(out)
    })
}

fn compare_models(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let a_path = req_str(args, "a")?.to_string();
    let b_path = req_str(args, "b")?.to_string();
    let cfg = ctx.config.read().unwrap().clone();

    let a = load_any_model(&cfg, &a_path)?;
    let b = load_any_model(&cfg, &b_path)?;

    let names_a: Vec<&str> = a.bones.iter().map(|x| x.name.as_str()).collect();
    let names_b: Vec<&str> = b.bones.iter().map(|x| x.name.as_str()).collect();
    let bone_j = jaccard(&names_a, &names_b);

    let cubes_a: Vec<&str> = a.elements.iter().map(|x| x.name.as_str()).collect();
    let cubes_b: Vec<&str> = b.elements.iter().map(|x| x.name.as_str()).collect();
    let cube_j = jaccard(&cubes_a, &cubes_b);

    // Geometric accuracy over cubes matched by name.
    let mut delta_notes: Vec<Json> = Vec::new();
    let mut geom_err = 0.0f64;
    let mut matched = 0usize;
    for ea in &a.elements {
        if let Some(eb) = b.elements.iter().find(|e| e.name == ea.name) {
            let ca = [
                (ea.from[0] + ea.to[0]) / 2.0,
                (ea.from[1] + ea.to[1]) / 2.0,
                (ea.from[2] + ea.to[2]) / 2.0,
            ];
            let cb = [
                (eb.from[0] + eb.to[0]) / 2.0,
                (eb.from[1] + eb.to[1]) / 2.0,
                (eb.from[2] + eb.to[2]) / 2.0,
            ];
            let dist = ((ca[0] - cb[0]).powi(2)
                + (ca[1] - cb[1]).powi(2)
                + (ca[2] - cb[2]).powi(2))
            .sqrt();
            let sa = [
                (ea.to[0] - ea.from[0]).abs(),
                (ea.to[1] - ea.from[1]).abs(),
                (ea.to[2] - ea.from[2]).abs(),
            ];
            let sb = [
                (eb.to[0] - eb.from[0]).abs(),
                (eb.to[1] - eb.from[1]).abs(),
                (eb.to[2] - eb.from[2]).abs(),
            ];
            let mean_abs = ((sa[0] - sb[0]).abs()
                + (sa[1] - sb[1]).abs()
                + (sa[2] - sb[2]).abs())
                / 3.0;
            let max_dim = sa[0].max(sa[1]).max(sa[2]).max(1.0);
            let size_err = mean_abs / max_dim;
            let err = dist / 16.0 + size_err; // model units → normalized-ish
            geom_err += err;
            matched += 1;
            if err > 0.01 {
                delta_notes.push(Json::String(format!(
                    "cube {name}: center Δ {dist:.3}u, size err {size_err:.3}",
                    name = ea.name
                )));
            }
        }
    }
    let geom_acc = if matched > 0 {
        (1.0 - geom_err / matched as f64).clamp(0.0, 1.0)
    } else if a.elements.is_empty() && b.elements.is_empty() {
        1.0
    } else {
        0.0
    };

    let anims_a: Vec<&str> = a.animations.iter().map(|x| x.name.as_str()).collect();
    let anims_b: Vec<&str> = b.animations.iter().map(|x| x.name.as_str()).collect();
    let anim_j = jaccard(&anims_a, &anims_b);

    let identifier_match = a.model_identifier == b.model_identifier;
    let tex_match = a.tex_width == b.tex_width && a.tex_height == b.tex_height;

    let similarity =
        0.25 * bone_j + 0.30 * cube_j + 0.30 * geom_acc + 0.10 * anim_j + 0.05 * f64::from(identifier_match as u8);

    let mut missing_bones: Vec<Json> = Vec::new();
    for n in &names_a {
        if !names_b.contains(n) {
            missing_bones.push(Json::String(n.to_string()));
        }
    }
    let mut extra_bones: Vec<Json> = Vec::new();
    for n in &names_b {
        if !names_a.contains(n) {
            extra_bones.push(Json::String(n.to_string()));
        }
    }

    let mut report = Json::object();
    report.insert(
        "a",
        Json::Object(
            [
                ("path", Json::String(a_path.clone())),
                ("bones", Json::Number(a.bones.len() as f64)),
                ("cubes", Json::Number(a.elements.len() as f64)),
                ("animations", Json::Number(a.animations.len() as f64)),
                ("identifier", Json::String(a.model_identifier.clone())),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        ),
    );
    report.insert(
        "b",
        Json::Object(
            [
                ("path", Json::String(b_path.clone())),
                ("bones", Json::Number(b.bones.len() as f64)),
                ("cubes", Json::Number(b.elements.len() as f64)),
                ("animations", Json::Number(b.animations.len() as f64)),
                ("identifier", Json::String(b.model_identifier.clone())),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        ),
    );
    report.insert("bone_jaccard", Json::Number(bone_j));
    report.insert("cube_jaccard", Json::Number(cube_j));
    report.insert("geometry_accuracy", Json::Number(geom_acc));
    report.insert("animation_jaccard", Json::Number(anim_j));
    report.insert("identifier_match", Json::Bool(identifier_match));
    report.insert("texture_size_match", Json::Bool(tex_match));
    report.insert("missing_in_b_bones", Json::Array(missing_bones));
    report.insert("extra_in_b_bones", Json::Array(extra_bones));
    report.insert("geometry_deltas", Json::Array(delta_notes));

    let mut out = Json::object();
    out.insert("similarity", Json::Number(similarity));
    out.insert("verdict", Json::String(verdict(similarity).to_string()));
    out.insert("report", report);
    out.insert(
        "evidence",
        Json::Array(vec![
            Json::String(format!(
                "weighted: bones {bone_j:.3}*0.25 + cubes {cube_j:.3}*0.30 + geometry {geom_acc:.3}*0.30 + animations {anim_j:.3}*0.10 + identifier {identifier_match}*0.05"
            )),
        ]),
    );
    out.insert(
        "limitations",
        Json::Array(vec![Json::String(
            "similarity is structural (names + bounds + clip names), not pixel/visual — pair with validate_model and render_svg".into(),
        )]),
    );
    Ok(out)
}

fn verdict(s: f64) -> &'static str {
    if s >= 0.999 {
        "identical (structure and geometry match)"
    } else if s >= 0.95 {
        "ready — near-identical"
    } else if s >= 0.80 {
        "close — review the deltas"
    } else if s >= 0.50 {
        "partial — significant differences"
    } else {
        "different — rebuild needed"
    }
}

fn jaccard(a: &[&str], b: &[&str]) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let set_a: std::collections::BTreeSet<&str> = a.iter().copied().collect();
    let set_b: std::collections::BTreeSet<&str> = b.iter().copied().collect();
    let inter = set_a.intersection(&set_b).count();
    let union = set_a.union(&set_b).count();
    if union == 0 {
        1.0
    } else {
        inter as f64 / union as f64
    }
}
