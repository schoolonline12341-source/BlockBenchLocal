//! `.bbmodel` writer — serializes a parsed `BbModel` back to Blockbench's
//! project JSON so a headless session round-trips through the real editor.

use std::collections::BTreeMap;

use bbtool::bbmodel::{BbBone, BbElement, BbModel};
use bbtool::json::Json;
use bbtool::pack::deterministic_uuid;

fn vec3(v: [f64; 3]) -> Json {
    Json::Array(v.iter().map(|n| Json::Number(*n)).collect())
}

fn vec2(v: [f64; 2]) -> Json {
    Json::Array(v.iter().map(|n| Json::Number(*n)).collect())
}

fn element_to_json(el: &BbElement) -> Json {
    let mut o = Json::object();
    o.insert("name", Json::String(el.name.clone()));
    o.insert("uuid", Json::String(el.uuid.clone()));
    o.insert("type", Json::String(el.kind.clone()));
    match el.kind.as_str() {
        "locator" => {
            o.insert("position", vec3(el.from));
        }
        "mesh" => {
            o.insert("from", vec3(el.from));
            o.insert("to", vec3(el.to));
            // meshes keep their raw vertex payload through `faces` passthrough only;
            // bounds round-trip as a cube-like envelope for headless sessions.
            o.insert("origin", vec3(el.origin));
        }
        _ => {
            o.insert("from", vec3(el.from));
            o.insert("to", vec3(el.to));
            o.insert("origin", vec3(el.origin));
        }
    }
    if el.rotation.iter().any(|r| r.abs() > 1e-12) {
        o.insert("rotation", vec3(el.rotation));
    }
    if el.inflate.abs() > 1e-12 {
        o.insert("inflate", Json::Number(el.inflate));
    }
    o.insert("mirror_uv", Json::Bool(el.mirror_uv));
    o.insert("box_uv", Json::Bool(el.box_uv));
    o.insert("uv_offset", vec2(el.uv_offset));
    if let Some(faces) = &el.faces {
        o.insert("faces", faces.clone());
    }
    o.insert("visibility", Json::Bool(el.visibility));
    o
}

fn bone_node_to_json(bone: &BbBone, children: &[Json]) -> Json {
    let mut o = Json::object();
    o.insert("name", Json::String(bone.name.clone()));
    o.insert("uuid", Json::String(bone.uuid.clone()));
    o.insert("origin", vec3(bone.origin));
    if bone.rotation.iter().any(|r| r.abs() > 1e-12) {
        o.insert("rotation", vec3(bone.rotation));
    }
    o.insert("mirror_uv", Json::Bool(bone.mirror_uv));
    o.insert("visibility", Json::Bool(bone.visibility));
    o.insert("children", Json::Array(children.to_vec()));
    o
}

/// Build the outliner tree from the flat bone/element lists.
fn build_outliner(model: &BbModel) -> Json {
    let elements_by_bone: BTreeMap<&str, Vec<&BbElement>> = {
        let mut map: BTreeMap<&str, Vec<&BbElement>> = BTreeMap::new();
        for el in &model.elements {
            let key = el.parent_bone.as_deref().unwrap_or("");
            map.entry(key).or_default().push(el);
        }
        map
    };

    // Children bones per parent, preserving model order.
    let children_by_parent: BTreeMap<&str, Vec<&BbBone>> = {
        let mut map: BTreeMap<&str, Vec<&BbBone>> = BTreeMap::new();
        for b in &model.bones {
            let key = b.parent.as_deref().unwrap_or("");
            map.entry(key).or_default().push(b);
        }
        map
    };

    fn bone_node(
        bone: &BbBone,
        children_by_parent: &BTreeMap<&str, Vec<&BbBone>>,
        elements_by_bone: &BTreeMap<&str, Vec<&BbElement>>,
    ) -> Json {
        let mut children: Vec<Json> = Vec::new();
        if let Some(kids) = children_by_parent.get(bone.name.as_str()) {
            for k in kids {
                children.push(bone_node(k, children_by_parent, elements_by_bone));
            }
        }
        if let Some(els) = elements_by_bone.get(bone.name.as_str()) {
            for el in els {
                children.push(Json::String(el.uuid.clone()));
            }
        }
        bone_node_to_json(bone, &children)
    }

    let mut roots: Vec<Json> = Vec::new();
    // Ungrouped elements first (Blockbench keeps them at the top of the outliner).
    if let Some(els) = elements_by_bone.get("") {
        for el in els {
            roots.push(Json::String(el.uuid.clone()));
        }
    }
    if let Some(top) = children_by_parent.get("") {
        for b in top {
            roots.push(bone_node(b, &children_by_parent, &elements_by_bone));
        }
    }
    Json::Array(roots)
}

fn group_meta(model: &BbModel) -> Json {
    let mut arr = Vec::new();
    for b in &model.bones {
        let mut g = Json::object();
        g.insert("name", Json::String(b.name.clone()));
        g.insert("uuid", Json::String(b.uuid.clone()));
        g.insert("origin", vec3(b.origin));
        if b.rotation.iter().any(|r| r.abs() > 1e-12) {
            g.insert("rotation", vec3(b.rotation));
        }
        g.insert("mirror_uv", Json::Bool(b.mirror_uv));
        g.insert("visibility", Json::Bool(b.visibility));
        arr.push(g);
    }
    Json::Array(arr)
}

fn animation_to_json(model: &BbModel, anim_idx: usize) -> Json {
    let bone_uuid_by_name: BTreeMap<&str, &str> = model
        .bones
        .iter()
        .map(|b| (b.name.as_str(), b.uuid.as_str()))
        .collect();

    let mut o = Json::object();
    let uuid_seed = format!("forge:animation:{}:{anim_idx}", model.name);
    o.insert("uuid", Json::String(deterministic_uuid(&uuid_seed, 0)));
    o.insert("name", Json::String(model.animations[anim_idx].name.clone()));
    o.insert(
        "loop",
        Json::String(model.animations[anim_idx].loop_mode.clone()),
    );
    o.insert(
        "length",
        Json::Number(model.animations[anim_idx].length),
    );
    o.insert("override", Json::Bool(false));

    let mut animators = Json::object();
    let anim = &model.animations[anim_idx];
    for (bone_name, keyframes) in &anim.bones {
        let bone_uuid = bone_uuid_by_name
            .get(bone_name.as_str())
            .copied()
            .unwrap_or(bone_name.as_str())
            .to_string();
        let mut animator = Json::object();
        animator.insert("name", Json::String(bone_name.clone()));
        animator.insert("type", Json::String("bone".into()));
        let mut kfs = Vec::new();
        for kf in keyframes {
            let mut k = Json::object();
            k.insert("channel", Json::String(kf.channel.clone()));
            k.insert("time", Json::Number(kf.time));
            k.insert(
                "data_points",
                Json::Array(vec![Json::Object(
                    [(
                        "x".to_string(),
                        kf.values[0].clone()),
                        ("y".to_string(), kf.values[1].clone()),
                        ("z".to_string(), kf.values[2].clone()),
                    ]
                    .into_iter()
                    .collect(),
                )]),
            );
            kfs.push(k);
        }
        animator.insert("keyframes", Json::Array(kfs));
        animators.insert(bone_uuid, animator);
    }
    o.insert("animators", animators);
    o
}

/// Serialize a `BbModel` to Blockbench `.bbmodel` JSON.
pub fn model_to_json(model: &BbModel) -> Json {
    let mut root = Json::object();

    let mut meta = Json::object();
    meta.insert("format_version", Json::String("4.10".into()));
    meta.insert("model_format", Json::String(model.model_format.clone()));
    let box_uv = model.elements.iter().any(|e| e.box_uv);
    meta.insert("box_uv", Json::Bool(box_uv));
    meta.insert("creation_time", Json::Number(0.0));
    meta.insert("edit_time", Json::Number(0.0));
    root.insert("meta", meta);

    root.insert("name", Json::String(model.name.clone()));
    root.insert(
        "model_identifier",
        Json::String(model.model_identifier.clone()),
    );

    let mut res = Json::object();
    res.insert("width", Json::Number(f64::from(model.tex_width)));
    res.insert("height", Json::Number(f64::from(model.tex_height)));
    root.insert("resolution", res);

    root.insert(
        "elements",
        Json::Array(model.elements.iter().map(element_to_json).collect()),
    );
    root.insert("outliner", build_outliner(model));
    root.insert("groups", group_meta(model));

    let textures: Vec<Json> = model
        .textures
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let mut tex = Json::object();
            tex.insert(
                "name",
                Json::String(format!("{}_texture", model.name)),
            );
            tex.insert("id", Json::String(i.to_string()));
            tex.insert(
                "uuid",
                Json::String(deterministic_uuid(
                    &format!("forge:texture:{}:{i}", model.name),
                    0,
                )),
            );
            tex.insert("uv_width", Json::Number(f64::from(model.tex_width)));
            tex.insert("uv_height", Json::Number(f64::from(model.tex_height)));
            if !t.png_bytes.is_empty() {
                tex.insert(
                    "source",
                    Json::String(format!(
                        "data:image/png;base64,{}",
                        bbtool::base64::encode(&t.png_bytes)
                    )),
                );
            }
            tex
        })
        .collect();
    root.insert("textures", Json::Array(textures));

    root.insert(
        "animations",
        Json::Array(
            (0..model.animations.len())
                .map(|i| animation_to_json(model, i))
                .collect(),
        ),
    );

    root
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::uvx;

    #[test]
    fn roundtrip_preserves_counts() {
        let mut model = BbModel::parse_str(
            r#"{
              "name": "rt",
              "meta": {"model_format": "bedrock", "box_uv": true},
              "resolution": {"width": 32, "height": 32},
              "elements": [
                {"name": "body", "uuid": "u-body", "type": "cube",
                 "from": [-4, 0, -3], "to": [4, 12, 3], "origin": [0, 6, 0]}
              ],
              "outliner": [
                {"name": "root", "uuid": "u-root", "origin": [0, 0, 0], "children": ["u-body"]}
              ],
              "groups": [],
              "textures": [],
              "animations": []
            }"#,
        )
        .unwrap();
        uvx::pack(&mut model, true).unwrap();
        let json = model_to_json(&model);
        let text = json.stringify_pretty();
        let reparsed = BbModel::parse_str(&text).unwrap();
        assert_eq!(reparsed.bones.len(), model.bones.len());
        assert_eq!(reparsed.elements.len(), model.elements.len());
        assert_eq!(reparsed.elements[0].uuid, "u-body");
        assert_eq!(reparsed.elements[0].uv_offset, model.elements[0].uv_offset);
        assert_eq!(reparsed.tex_width, model.tex_width);
    }
}
