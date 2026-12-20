use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::bbmodel::{
    normalize_anim_identifier, normalize_geo_identifier, sanitize_id, BbBone, BbElement, BbModel,
};
use crate::json::Json;

/// (millis, values, interpolation) keyframe tuples per channel, for clip export.
type ChannelMap<'a> = BTreeMap<&'a str, Vec<(i64, [Json; 3], String)>>;

pub struct CompiledBedrock {
    pub stem: String,
    pub geo_json: Json,
    pub animation_json: Option<Json>,
    pub png_bytes: Option<Vec<u8>>,
}

pub fn compile_bedrock(model: &BbModel) -> CompiledBedrock {
    let stem = sanitize_id(&model.name);
    let geo_json = build_geo_json(model);
    let animation_json = if model.animations.is_empty() {
        None
    } else {
        Some(build_animation_json(model))
    };
    let png_bytes = model
        .textures
        .iter()
        .find(|t| !t.png_bytes.is_empty())
        .map(|t| t.png_bytes.clone());

    CompiledBedrock {
        stem,
        geo_json,
        animation_json,
        png_bytes,
    }
}

pub struct WrittenGeoFiles {
    pub files: Vec<String>,
    pub overwrote_files: Vec<String>,
}

pub fn write_compiled_to_dir(
    compiled: &CompiledBedrock,
    out_dir: &Path,
    no_clobber: bool,
) -> Result<WrittenGeoFiles, String> {
    fs::create_dir_all(out_dir).map_err(|e| format!("create {}: {e}", out_dir.display()))?;
    let mut written = Vec::new();
    let mut overwrote = Vec::new();

    let geo_path = out_dir.join(format!("{}.geo.json", compiled.stem));
    let anim_target = compiled
        .animation_json
        .as_ref()
        .map(|a| (out_dir.join(format!("{}.animation.json", compiled.stem)), a));
    let png_target = compiled
        .png_bytes
        .as_ref()
        .map(|p| (out_dir.join(format!("{}.png", compiled.stem)), p));

    if no_clobber {
        for cand in [
            Some(&geo_path),
            anim_target.as_ref().map(|(p, _)| p),
            png_target.as_ref().map(|(p, _)| p),
        ]
        .into_iter()
        .flatten()
        {
            if cand.exists() {
                return Err(format!(
                    "refusing to overwrite existing {} (--no-clobber is set)",
                    cand.display()
                ));
            }
        }
    }

    if geo_path.exists() {
        overwrote.push(geo_path.display().to_string());
    }
    let geo_text = format!("{}\n", compiled.geo_json.stringify_pretty());
    fs::write(&geo_path, geo_text).map_err(|e| format!("write {}: {e}", geo_path.display()))?;
    written.push(geo_path.display().to_string());

    if let Some((anim_path, anim)) = anim_target {
        if anim_path.exists() {
            overwrote.push(anim_path.display().to_string());
        }
        let anim_text = format!("{}\n", anim.stringify_pretty());
        fs::write(&anim_path, anim_text)
            .map_err(|e| format!("write {}: {e}", anim_path.display()))?;
        written.push(anim_path.display().to_string());
    }

    if let Some((png_path, png)) = png_target {
        if png_path.exists() {
            overwrote.push(png_path.display().to_string());
        }
        fs::write(&png_path, png).map_err(|e| format!("write {}: {e}", png_path.display()))?;
        written.push(png_path.display().to_string());
    }

    Ok(WrittenGeoFiles {
        files: written,
        overwrote_files: overwrote,
    })
}

pub fn build_geo_json(model: &BbModel) -> Json {
    let mut min_x = -8.0f64;
    let mut max_x = 8.0f64;
    let mut max_y = 24.0f64;
    let mut min_z = -8.0f64;
    let mut max_z = 8.0f64;

    for el in &model.elements {
        if !el.visibility || el.kind == "locator" {
            continue;
        }
        min_x = min_x.min(el.from[0]).min(el.to[0]);
        max_x = max_x.max(el.from[0]).max(el.to[0]);
        max_y = max_y.max(el.from[1]).max(el.to[1]);
        min_z = min_z.min(el.from[2]).min(el.to[2]);
        max_z = max_z.max(el.from[2]).max(el.to[2]);
    }

    let vis_width = (((max_x - min_x).max(max_z - min_z) / 16.0).ceil() + 1.0).max(1.0);
    let vis_height = ((max_y / 16.0).ceil() + 1.0).max(1.0);

    let fallback_bones;
    let bones_src: &[BbBone] = if model.bones.is_empty() {
        fallback_bones = vec![BbBone {
            uuid: "root".into(),
            name: "root".into(),
            parent: None,
            origin: [0.0, 0.0, 0.0],
            rotation: [0.0, 0.0, 0.0],
            mirror_uv: false,
            visibility: true,
        }];
        &fallback_bones
    } else {
        &model.bones
    };

    let first_bone_name = bones_src[0].name.as_str();
    let mut bones_json = Vec::with_capacity(bones_src.len());

    for bone in bones_src {
        if !bone.visibility {
            continue;
        }
        let mut b = Json::object();
        b.insert("name", Json::String(bone.name.clone()));
        if let Some(parent) = &bone.parent {
            b.insert("parent", Json::String(parent.clone()));
        }
        b.insert("pivot", vec3_json(bone.origin));
        if has_nonzero(bone.rotation) {
            // Blockbench -> Bedrock rotation convention: [-rx, -ry, rz]
            b.insert(
                "rotation",
                vec3_json([-bone.rotation[0], -bone.rotation[1], bone.rotation[2]]),
            );
        }
        if bone.mirror_uv {
            b.insert("mirror", Json::Bool(true));
        }

        let mut cubes_json = Vec::new();
        for el in &model.elements {
            if !el.visibility || el.kind != "cube" {
                continue;
            }
            let belongs = match &el.parent_bone {
                Some(p) => p == &bone.name,
                None => bone.name == first_bone_name,
            };
            if belongs {
                cubes_json.push(cube_to_bedrock_json(el));
            }
        }
        if !cubes_json.is_empty() {
            b.insert("cubes", Json::Array(cubes_json));
        }

        // First-class locators (plan T5): attachment points ride along with
        // the bone. `offset` carries the locator position (our round-trip
        // convention — see forge/skills/bedrock-entity-authoring notes).
        let mut locators_json = Json::object();
        for el in &model.elements {
            if !el.visibility || el.kind != "locator" {
                continue;
            }
            if el.parent_bone.as_deref() == Some(bone.name.as_str()) {
                let mut loc = Json::object();
                loc.insert("offset", vec3_json([el.from[0], el.from[1], el.from[2]]));
                locators_json.insert(el.name.clone(), loc);
            }
        }
        if let Json::Object(map) = &locators_json {
            if !map.is_empty() {
                b.insert("locators", locators_json);
            }
        }
        bones_json.push(b);
    }

    let mut desc = Json::object();
    let geo_id = normalize_geo_identifier(&model.model_identifier, &model.name);
    desc.insert("identifier", Json::String(geo_id));
    desc.insert("texture_width", Json::Number(f64::from(model.tex_width)));
    desc.insert("texture_height", Json::Number(f64::from(model.tex_height)));
    desc.insert("visible_bounds_width", Json::Number(vis_width));
    desc.insert("visible_bounds_height", Json::Number(vis_height));
    desc.insert(
        "visible_bounds_offset",
        vec3_json([0.0, (vis_height * 50.0).round() / 100.0, 0.0]),
    );

    let mut geo_entry = Json::object();
    geo_entry.insert("description", desc);
    geo_entry.insert("bones", Json::Array(bones_json));

    let mut root = Json::object();
    root.insert("format_version", Json::String("1.12.0".into()));
    root.insert("minecraft:geometry", Json::Array(vec![geo_entry]));
    root
}

fn cube_to_bedrock_json(el: &BbElement) -> Json {
    let min = [
        el.from[0].min(el.to[0]),
        el.from[1].min(el.to[1]),
        el.from[2].min(el.to[2]),
    ];
    let size = [
        round4((el.to[0] - el.from[0]).abs()),
        round4((el.to[1] - el.from[1]).abs()),
        round4((el.to[2] - el.from[2]).abs()),
    ];

    let mut c = Json::object();
    c.insert("origin", vec3_json(min));
    c.insert("size", vec3_json(size));

    if el.box_uv {
        c.insert(
            "uv",
            Json::Array(vec![
                Json::Number(round4(el.uv_offset[0])),
                Json::Number(round4(el.uv_offset[1])),
            ]),
        );
    } else if let Some(faces) = &el.faces {
        c.insert("uv", convert_per_face_uv(faces));
    } else {
        c.insert(
            "uv",
            Json::Array(vec![
                Json::Number(round4(el.uv_offset[0])),
                Json::Number(round4(el.uv_offset[1])),
            ]),
        );
    }

    if el.inflate.abs() > 1e-5 {
        c.insert("inflate", Json::Number(round4(el.inflate)));
    }
    if el.mirror_uv {
        c.insert("mirror", Json::Bool(true));
    }
    if has_nonzero(el.rotation) {
        c.insert("pivot", vec3_json(el.origin));
        c.insert(
            "rotation",
            vec3_json([-el.rotation[0], -el.rotation[1], el.rotation[2]]),
        );
    }
    c
}

fn convert_per_face_uv(faces: &Json) -> Json {
    let mut out = Json::object();
    if let Some(map) = faces.as_object() {
        for dir in ["north", "east", "south", "west", "up", "down"] {
            if let Some(f) = map.get(dir) {
                if let Some(uv) = f.get("uv").and_then(Json::as_array) {
                    if uv.len() >= 4 {
                        let u0 = uv[0].as_f64().unwrap_or(0.0);
                        let v0 = uv[1].as_f64().unwrap_or(0.0);
                        let u1 = uv[2].as_f64().unwrap_or(0.0);
                        let v1 = uv[3].as_f64().unwrap_or(0.0);
                        let mut f_out = Json::object();
                        f_out.insert(
                            "uv",
                            Json::Array(vec![
                                Json::Number(round4(u0.min(u1))),
                                Json::Number(round4(v0.min(v1))),
                            ]),
                        );
                        f_out.insert(
                            "uv_size",
                            Json::Array(vec![
                                Json::Number(round4((u1 - u0).abs())),
                                Json::Number(round4((v1 - v0).abs())),
                            ]),
                        );
                        out.insert(dir, f_out);
                    }
                }
            }
        }
    }
    out
}

pub fn build_animation_json(model: &BbModel) -> Json {
    let mut anims_obj = Json::object();
    for anim in &model.animations {
        let mut clip = Json::object();
        match anim.loop_mode.as_str() {
            "loop" => clip.insert("loop", Json::Bool(true)),
            "hold" => clip.insert("loop", Json::String("hold_on_last_frame".into())),
            _ => clip.insert("loop", Json::Bool(false)),
        }
        clip.insert("animation_length", Json::Number(round4(anim.length)));

        let mut bones_obj = Json::object();
        for (bone_name, kfs) in &anim.bones {
            let mut by_channel: ChannelMap = BTreeMap::new();
            for kf in kfs {
                let millis = (kf.time * 10_000.0).round() as i64;
                by_channel.entry(kf.channel.as_str()).or_default().push((
                    millis,
                    kf.values.clone(),
                    kf.interpolation.clone(),
                ));
            }
            let mut bone_channels = Json::object();
            for (chan, mut pts) in by_channel {
                pts.sort_by_key(|(t, _, _)| *t);
                let mut timeline = Json::object();
                for (millis, vals, interp) in pts {
                    let t_sec = (millis as f64) / 10_000.0;
                    let key = format_timestamp(t_sec);
                    // Vanilla Bedrock keyframes: array = linear; object form
                    // carries lerp_mode (step | catmullrom). Bezier is not
                    // runtime-supported and degrades to linear (validate warns).
                    match interp.as_str() {
                        "step" | "catmullrom" => {
                            let mut kf = Json::object();
                            kf.insert("lerp_mode", Json::String(interp.clone()));
                            kf.insert("post", Json::Array(vals.to_vec()));
                            timeline.insert(key, kf);
                        }
                        _ => {
                            timeline.insert(key, Json::Array(vals.to_vec()));
                        }
                    }
                }
                bone_channels.insert(chan, timeline);
            }
            bones_obj.insert(bone_name.clone(), bone_channels);
        }
        clip.insert("bones", bones_obj);
        let anim_key = normalize_anim_identifier(&anim.name, &model.name);
        anims_obj.insert(anim_key, clip);
    }

    let mut root = Json::object();
    root.insert("format_version", Json::String("1.8.0".into()));
    root.insert("animations", anims_obj);
    root
}

fn format_timestamp(t: f64) -> String {
    if t.fract().abs() < 1e-6 {
        format!("{:.1}", t)
    } else {
        let s = format!("{t:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn has_nonzero(v: [f64; 3]) -> bool {
    v[0].abs() > 1e-5 || v[1].abs() > 1e-5 || v[2].abs() > 1e-5
}

fn round4(v: f64) -> f64 {
    let r = (v * 10_000.0).round() / 10_000.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

fn vec3_json(v: [f64; 3]) -> Json {
    Json::Array(vec![
        Json::Number(round4(v[0])),
        Json::Number(round4(v[1])),
        Json::Number(round4(v[2])),
    ])
}
