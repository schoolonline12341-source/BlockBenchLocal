use std::collections::{BTreeMap, BTreeSet};

use crate::base64;
use crate::json::{self, Json};

pub type Vec3 = [f64; 3];

#[derive(Clone, Debug)]
pub struct BbBone {
    pub uuid: String,
    pub name: String,
    pub parent: Option<String>,
    pub origin: Vec3,
    pub rotation: Vec3,
    pub mirror_uv: bool,
    pub visibility: bool,
}

#[derive(Clone, Debug)]
pub struct BbElement {
    pub uuid: String,
    pub kind: String, // "cube" | "mesh" | "locator"
    pub name: String,
    pub parent_bone: Option<String>,
    pub from: Vec3,
    pub to: Vec3,
    pub origin: Vec3,
    pub rotation: Vec3,
    pub inflate: f64,
    pub mirror_uv: bool,
    pub box_uv: bool,
    pub uv_offset: [f64; 2],
    pub faces: Option<Json>,
    pub visibility: bool,
}

#[derive(Clone, Debug)]
pub struct BbTexture {
    pub png_bytes: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct BbKeyframe {
    pub channel: String,
    pub time: f64,
    pub values: [Json; 3],
    /// "linear" (default) | "step" | "catmullrom" | "bezier" — vanilla
    /// Bedrock 1.8.0 runtime supports linear/step/catmullrom only.
    pub interpolation: String,
}

#[derive(Clone, Debug)]
pub struct BbAnimation {
    pub name: String,
    pub loop_mode: String,
    pub length: f64,
    pub bones: BTreeMap<String, Vec<BbKeyframe>>,
}

#[derive(Clone, Debug)]
pub struct BbModel {
    pub name: String,
    pub model_format: String,
    pub model_identifier: String,
    pub tex_width: u32,
    pub tex_height: u32,
    pub bones: Vec<BbBone>,
    pub elements: Vec<BbElement>,
    pub textures: Vec<BbTexture>,
    pub animations: Vec<BbAnimation>,
    pub duplicate_uuids: Vec<String>,
    pub orphan_outliner_refs: Vec<String>,
}

impl BbModel {
    pub fn parse_str(text: &str) -> Result<Self, String> {
        let root = json::parse(text)?;
        Self::from_json(&root)
    }

    pub fn from_json(root: &Json) -> Result<Self, String> {
        let name = root
            .get("name")
            .and_then(Json::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("model")
            .to_string();

        let meta = root.get("meta");
        let model_format = meta
            .and_then(|m| m.get("model_format"))
            .and_then(Json::as_str)
            .unwrap_or("bedrock")
            .to_string();
        let box_uv_default = meta
            .and_then(|m| m.get("box_uv"))
            .and_then(Json::as_bool)
            .unwrap_or(true);

        let raw_ident = root
            .get("model_identifier")
            .and_then(Json::as_str)
            .unwrap_or("");
        let model_identifier = normalize_geo_identifier(raw_ident, &name);

        let res = root.get("resolution");
        let tex_width = res
            .and_then(|r| r.get("width"))
            .and_then(Json::as_f64)
            .unwrap_or(64.0)
            .max(1.0) as u32;
        let tex_height = res
            .and_then(|r| r.get("height"))
            .and_then(Json::as_f64)
            .unwrap_or(64.0)
            .max(1.0) as u32;

        // Blockbench 5.0+ stores group properties in top-level "groups" array by uuid
        let mut group_meta_by_uuid = BTreeMap::new();
        if let Some(groups_arr) = root.get("groups").and_then(Json::as_array) {
            for g in groups_arr {
                if let Some(u) = g.get("uuid").and_then(Json::as_str) {
                    group_meta_by_uuid.insert(u.to_string(), g);
                }
            }
        }

        let mut seen_uuids = BTreeSet::new();
        let mut duplicate_uuids = Vec::new();
        let mut bones = Vec::new();
        let mut elem_parent_by_uuid = BTreeMap::new();
        let mut outliner_elem_refs = Vec::new();

        if let Some(outliner) = root.get("outliner").and_then(Json::as_array) {
            walk_outliner(
                outliner,
                None,
                &group_meta_by_uuid,
                &mut bones,
                &mut elem_parent_by_uuid,
                &mut outliner_elem_refs,
                &mut seen_uuids,
                &mut duplicate_uuids,
            );
        }

        let mut known_elem_uuids = BTreeSet::new();
        let mut elements = Vec::new();
        if let Some(el_arr) = root.get("elements").and_then(Json::as_array) {
            for (idx, item) in el_arr.iter().enumerate() {
                let uuid = item
                    .get("uuid")
                    .and_then(Json::as_str)
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("elem_{idx}"));
                if !seen_uuids.insert(uuid.clone()) {
                    duplicate_uuids.push(uuid.clone());
                }
                known_elem_uuids.insert(uuid.clone());

                let kind = item
                    .get("type")
                    .and_then(Json::as_str)
                    .unwrap_or("cube")
                    .to_string();
                let el_name = item
                    .get("name")
                    .and_then(Json::as_str)
                    .unwrap_or("cube")
                    .to_string();

                let (from, to) = if kind == "mesh" {
                    mesh_bounds(item)
                } else if kind == "locator" {
                    let pos =
                        read_vec3(item.get("position").or_else(|| item.get("from")), [0.0; 3]);
                    (pos, pos)
                } else {
                    (
                        read_vec3(item.get("from"), [0.0; 3]),
                        read_vec3(item.get("to"), [0.0; 3]),
                    )
                };

                let default_origin = [
                    (from[0] + to[0]) * 0.5,
                    (from[1] + to[1]) * 0.5,
                    (from[2] + to[2]) * 0.5,
                ];
                let origin = read_vec3(item.get("origin"), default_origin);
                let rotation = read_vec3(item.get("rotation"), [0.0; 3]);
                let inflate = item.get("inflate").and_then(Json::as_f64).unwrap_or(0.0);
                let mirror_uv = item
                    .get("mirror_uv")
                    .and_then(Json::as_bool)
                    .unwrap_or(false);
                let box_uv = item
                    .get("box_uv")
                    .and_then(Json::as_bool)
                    .unwrap_or(box_uv_default);
                let uv_offset = read_vec2(item.get("uv_offset"), [0.0; 2]);
                let faces = item.get("faces").cloned();
                let visibility = item
                    .get("visibility")
                    .and_then(Json::as_bool)
                    .unwrap_or(true);

                let parent_bone = elem_parent_by_uuid.get(&uuid).cloned();
                elements.push(BbElement {
                    uuid,
                    kind,
                    name: el_name,
                    parent_bone,
                    from,
                    to,
                    origin,
                    rotation,
                    inflate,
                    mirror_uv,
                    box_uv,
                    uv_offset,
                    faces,
                    visibility,
                });
            }
        }

        let mut orphan_outliner_refs = Vec::new();
        for u in outliner_elem_refs {
            if !known_elem_uuids.contains(&u) {
                orphan_outliner_refs.push(u);
            }
        }

        let mut textures = Vec::new();
        if let Some(tex_arr) = root.get("textures").and_then(Json::as_array) {
            for t in tex_arr {
                let mut png_bytes = Vec::new();
                if let Some(src) = t.get("source").and_then(Json::as_str) {
                    if let Some((_, b64)) = src.split_once("base64,") {
                        if let Ok(decoded) = base64::decode(b64) {
                            png_bytes = decoded;
                        }
                    }
                }
                textures.push(BbTexture { png_bytes });
            }
        }

        let bone_name_by_uuid: BTreeMap<String, String> = bones
            .iter()
            .map(|b| (b.uuid.clone(), b.name.clone()))
            .collect();

        let mut animations = Vec::new();
        if let Some(anim_arr) = root.get("animations").and_then(Json::as_array) {
            for (idx, a) in anim_arr.iter().enumerate() {
                let aname = a
                    .get("name")
                    .and_then(Json::as_str)
                    .map(ToString::to_string)
                    .unwrap_or_else(|| format!("animation.{}.clip_{idx}", sanitize_id(&name)));
                let loop_mode = a
                    .get("loop")
                    .and_then(Json::as_str)
                    .unwrap_or("loop")
                    .to_string();
                let length = a.get("length").and_then(Json::as_f64).unwrap_or(1.0);
                let mut anim_bones: BTreeMap<String, Vec<BbKeyframe>> = BTreeMap::new();

                if let Some(animators) = a.get("animators").and_then(Json::as_object) {
                    for (anim_key, animator) in animators {
                        let bone_name = animator
                            .get("name")
                            .and_then(Json::as_str)
                            .map(ToString::to_string)
                            .or_else(|| bone_name_by_uuid.get(anim_key).cloned())
                            .unwrap_or_else(|| anim_key.clone());
                        if let Some(kfs) = animator.get("keyframes").and_then(Json::as_array) {
                            for kf in kfs {
                                let channel = kf
                                    .get("channel")
                                    .and_then(Json::as_str)
                                    .unwrap_or("rotation")
                                    .to_string();
                                if !matches!(channel.as_str(), "rotation" | "position" | "scale") {
                                    continue;
                                }
                                let time = kf.get("time").and_then(Json::as_f64).unwrap_or(0.0);
                                let interpolation = kf
                                    .get("interpolation")
                                    .and_then(Json::as_str)
                                    .unwrap_or("linear")
                                    .to_string();
                                let dp = kf
                                    .get("data_points")
                                    .and_then(Json::as_array)
                                    .and_then(|arr| arr.first());
                                let values = read_keyframe_xyz(dp);
                                anim_bones
                                    .entry(bone_name.clone())
                                    .or_default()
                                    .push(BbKeyframe {
                                        channel,
                                        time,
                                        values,
                                        interpolation,
                                    });
                            }
                        }
                    }
                }

                animations.push(BbAnimation {
                    name: aname,
                    loop_mode,
                    length,
                    bones: anim_bones,
                });
            }
        }

        Ok(Self {
            name,
            model_format,
            model_identifier,
            tex_width,
            tex_height,
            bones,
            elements,
            textures,
            animations,
            duplicate_uuids,
            orphan_outliner_refs,
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn walk_outliner(
    nodes: &[Json],
    parent_bone: Option<&str>,
    group_meta: &BTreeMap<String, &Json>,
    bones: &mut Vec<BbBone>,
    elem_parent: &mut BTreeMap<String, String>,
    elem_refs: &mut Vec<String>,
    seen_uuids: &mut BTreeSet<String>,
    duplicate_uuids: &mut Vec<String>,
) {
    for (idx, node) in nodes.iter().enumerate() {
        if let Some(elem_uuid) = node.as_str() {
            elem_refs.push(elem_uuid.to_string());
            if let Some(p) = parent_bone {
                elem_parent.insert(elem_uuid.to_string(), p.to_string());
            }
            continue;
        }
        if node.as_object().is_some() {
            let uuid = node
                .get("uuid")
                .and_then(Json::as_str)
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("bone_{}_{idx}", bones.len()));
            if !seen_uuids.insert(uuid.clone()) {
                duplicate_uuids.push(uuid.clone());
            }
            let meta = group_meta.get(&uuid).copied();
            let raw_name = node
                .get("name")
                .and_then(Json::as_str)
                .or_else(|| meta.and_then(|m| m.get("name")).and_then(Json::as_str))
                .unwrap_or("bone");
            let name = unique_bone_name(raw_name, bones);

            let origin = read_vec3(
                node.get("origin")
                    .or_else(|| meta.and_then(|m| m.get("origin"))),
                [0.0; 3],
            );
            let rotation = read_vec3(
                node.get("rotation")
                    .or_else(|| meta.and_then(|m| m.get("rotation"))),
                [0.0; 3],
            );
            let mirror_uv = node
                .get("mirror_uv")
                .and_then(Json::as_bool)
                .or_else(|| {
                    meta.and_then(|m| m.get("mirror_uv"))
                        .and_then(Json::as_bool)
                })
                .unwrap_or(false);
            let visibility = node
                .get("visibility")
                .and_then(Json::as_bool)
                .or_else(|| {
                    meta.and_then(|m| m.get("visibility"))
                        .and_then(Json::as_bool)
                })
                .unwrap_or(true);

            bones.push(BbBone {
                uuid,
                name: name.clone(),
                parent: parent_bone.map(ToString::to_string),
                origin,
                rotation,
                mirror_uv,
                visibility,
            });

            if let Some(children) = node.get("children").and_then(Json::as_array) {
                walk_outliner(
                    children,
                    Some(&name),
                    group_meta,
                    bones,
                    elem_parent,
                    elem_refs,
                    seen_uuids,
                    duplicate_uuids,
                );
            }
        }
    }
}

fn unique_bone_name(candidate: &str, existing: &[BbBone]) -> String {
    if !existing.iter().any(|b| b.name == candidate) {
        return candidate.to_string();
    }
    let mut n = 2usize;
    loop {
        let trial = format!("{candidate}_{n}");
        if !existing.iter().any(|b| b.name == trial) {
            return trial;
        }
        n += 1;
    }
}

fn mesh_bounds(item: &Json) -> (Vec3, Vec3) {
    if let Some(verts) = item.get("vertices").and_then(Json::as_object) {
        if !verts.is_empty() {
            let mut min = [f64::INFINITY; 3];
            let mut max = [f64::NEG_INFINITY; 3];
            let origin = read_vec3(item.get("origin"), [0.0; 3]);
            for v in verts.values() {
                let p = read_vec3(Some(v), [0.0; 3]);
                for axis in 0..3 {
                    let w = origin[axis] + p[axis];
                    min[axis] = min[axis].min(w);
                    max[axis] = max[axis].max(w);
                }
            }
            if min[0].is_finite() {
                return (min, max);
            }
        }
    }
    ([0.0; 3], [0.0; 3])
}

fn read_vec3(val: Option<&Json>, fallback: Vec3) -> Vec3 {
    if let Some(arr) = val.and_then(Json::as_array) {
        if arr.len() >= 3 {
            return [
                num_or_str_f64(&arr[0]).unwrap_or(fallback[0]),
                num_or_str_f64(&arr[1]).unwrap_or(fallback[1]),
                num_or_str_f64(&arr[2]).unwrap_or(fallback[2]),
            ];
        }
    }
    fallback
}

fn read_vec2(val: Option<&Json>, fallback: [f64; 2]) -> [f64; 2] {
    if let Some(arr) = val.and_then(Json::as_array) {
        if arr.len() >= 2 {
            return [
                num_or_str_f64(&arr[0]).unwrap_or(fallback[0]),
                num_or_str_f64(&arr[1]).unwrap_or(fallback[1]),
            ];
        }
    }
    fallback
}

fn num_or_str_f64(v: &Json) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
}

fn read_keyframe_xyz(dp: Option<&Json>) -> [Json; 3] {
    let parse_comp = |key: &str| -> Json {
        match dp.and_then(|d| d.get(key)) {
            Some(Json::Number(n)) => Json::Number(*n),
            Some(Json::String(s)) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    Json::Number(0.0)
                } else if let Ok(n) = trimmed.parse::<f64>() {
                    Json::Number(n)
                } else {
                    Json::String(trimmed.to_string())
                }
            }
            _ => Json::Number(0.0),
        }
    };
    [parse_comp("x"), parse_comp("y"), parse_comp("z")]
}

pub fn sanitize_id(input: &str) -> String {
    let out: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .to_string();
    if out.is_empty() {
        "mob".into()
    } else {
        out
    }
}

pub fn normalize_geo_identifier(raw: &str, fallback_name: &str) -> String {
    let trimmed = raw.trim();
    let body = trimmed
        .strip_prefix("geometry.")
        .or_else(|| trimmed.strip_prefix("Geometry."))
        .unwrap_or(trimmed);
    let segments: Vec<String> = body
        .split('.')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(sanitize_id)
        .collect();
    if segments.is_empty() {
        format!("geometry.{}", sanitize_id(fallback_name))
    } else {
        format!("geometry.{}", segments.join("."))
    }
}

pub fn normalize_anim_identifier(raw: &str, model_name: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed
        .strip_prefix("animation.")
        .or_else(|| trimmed.strip_prefix("Animation."))
    {
        let segments: Vec<String> = rest
            .split('.')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(sanitize_id)
            .collect();
        if !segments.is_empty() {
            return format!("animation.{}", segments.join("."));
        }
    }
    let proj = sanitize_id(model_name);
    let clip_segments: Vec<String> = trimmed
        .split('.')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(sanitize_id)
        .collect();
    let clip = if clip_segments.is_empty() {
        "idle".to_string()
    } else {
        clip_segments.join(".")
    };
    format!("animation.{proj}.{clip}")
}
