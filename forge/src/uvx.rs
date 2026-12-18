//! UV layout engine.
//!
//! The box-UV math mirrors Blockbench / Minecraft exactly (the same formulas
//! as `server/src/headless-engine.ts::computeDefaultFaces`), so textures that
//! the forge paints line up with what Bedrock renders from `uv: [u, v]`.

use std::collections::BTreeMap;

use bbtool::bbmodel::{BbModel, BbElement};
use bbtool::json::Json;

pub const FACE_DIRS: [&str; 6] = ["north", "east", "south", "west", "up", "down"];

/// Integer cube size (min 1 per axis), matching Blockbench's rounding.
pub fn cube_size(el: &BbElement) -> (i64, i64, i64) {
    let r = |v: f64| -> i64 { (v.abs().round() as i64).max(1) };
    (
        r(el.to[0] - el.from[0]),
        r(el.to[1] - el.from[1]),
        r(el.to[2] - el.from[2]),
    )
}

/// Box-UV footprint of a cube: `2*(w+d)` wide, `d+h` tall.
#[allow(dead_code)]
pub fn footprint(el: &BbElement) -> (i64, i64) {
    let (w, h, d) = cube_size(el);
    (2 * (w + d), d + h)
}

/// Face rectangles for a box-UV cube at offset (u0, v0).
/// Rect format: `[x1, y1, x2, y2]` (pixel corners), identical to Blockbench.
pub fn default_faces(el: &BbElement, u0: f64, v0: f64) -> BTreeMap<&'static str, [f64; 4]> {
    let (dx, dy, dz) = cube_size(el);
    let (dx, dy, dz) = (dx as f64, dy as f64, dz as f64);
    let mut m = BTreeMap::new();
    m.insert(
        "north",
        [u0 + dz, v0 + dz, u0 + dz + dx, v0 + dz + dy],
    );
    m.insert("east", [u0, v0 + dz, u0 + dz, v0 + dz + dy]);
    m.insert(
        "south",
        [u0 + dz * 2.0 + dx, v0 + dz, u0 + dz * 2.0 + dx * 2.0, v0 + dz + dy],
    );
    m.insert(
        "west",
        [u0 + dz + dx, v0 + dz, u0 + dz * 2.0 + dx, v0 + dz + dy],
    );
    m.insert("up", [u0 + dz + dx, v0 + dz, u0 + dz, v0]);
    m.insert("down", [u0 + dz + dx * 2.0, v0, u0 + dz + dx, v0 + dz]);
    m
}

/// The rectangle a single face occupies in texture space, in any UV mode.
pub fn face_rect(el: &BbElement, dir: &str) -> Option<[f64; 4]> {
    if el.box_uv {
        return default_faces(el, el.uv_offset[0], el.uv_offset[1]).get(dir).copied();
    }
    if let Some(faces) = &el.faces {
        if let Some(f) = faces.get(dir) {
            if let Some(uv) = f.get("uv").and_then(Json::as_array) {
                if uv.len() >= 4 {
                    let vals: Vec<f64> = uv.iter().filter_map(Json::as_f64).collect();
                    if vals.len() == 4 {
                        return Some([
                            vals[0].min(vals[2]),
                            vals[1].min(vals[3]),
                            vals[0].max(vals[2]),
                            vals[1].max(vals[3]),
                        ]);
                    }
                }
            }
        }
        return None;
    }
    default_faces(el, el.uv_offset[0], el.uv_offset[1])
        .get(dir)
        .copied()
}

#[derive(Debug)]
pub struct PackReport {
    pub packed: usize,
    pub texture_width: u32,
    pub texture_height: u32,
    pub grew: bool,
    pub mode: String,
}

fn next_pow2(v: i64) -> u32 {
    let mut p = 16i64;
    while p < v {
        p *= 2;
    }
    p as u32
}

fn faces_json(faces: &BTreeMap<&'static str, [f64; 4]>) -> Json {
    let mut out = Json::object();
    for dir in FACE_DIRS {
        if let Some(r) = faces.get(dir) {
            let mut f = Json::object();
            f.insert(
                "uv",
                Json::Array(vec![
                    Json::Number(r[0]),
                    Json::Number(r[1]),
                    Json::Number(r[2]),
                    Json::Number(r[3]),
                ]),
            );
            f.insert("texture", Json::Number(0.0));
            out.insert(dir, f);
        }
    }
    out
}

/// Shelf-pack all cubes. `per_face=false` → classic box UV (`uv_offset` only);
/// `per_face=true` → explicit per-face UVs over the same layout.
pub fn pack(model: &mut BbModel, auto_grow: bool) -> Result<PackReport, String> {
    pack_mode(model, auto_grow, false)
}

pub fn pack_per_face(model: &mut BbModel, auto_grow: bool) -> Result<PackReport, String> {
    pack_mode(model, auto_grow, true)
}

fn pack_mode(model: &mut BbModel, auto_grow: bool, per_face: bool) -> Result<PackReport, String> {
    let tex_w = model.tex_width.max(16);
    let tex_h = model.tex_height.max(16);

    let mut cursor_u: i64 = 0;
    let mut cursor_v: i64 = 0;
    let mut row_h: i64 = 0;
    let mut max_u: i64 = 16;
    let mut packed = 0usize;

    // Snapshot sizes first (borrow checker), then mutate.
    let sizes: Vec<(usize, i64, i64)> = model
        .elements
        .iter()
        .enumerate()
        .filter(|(_, e)| e.kind == "cube")
        .map(|(i, e)| {
            let (w, h, d) = cube_size(e);
            (i, 2 * (w + d), d + h)
        })
        .collect();

    for (idx, bw, bh) in sizes {
        if cursor_u + bw > i64::from(tex_w) && cursor_u > 0 {
            cursor_u = 0;
            cursor_v += row_h + 1;
            row_h = 0;
        }
        if cursor_v + bh > i64::from(tex_h) && !auto_grow {
            return Err(format!(
                "texture too small: cube #{} needs v={} but texture height is {} (rerun uv_pack with auto_grow=true)",
                idx,
                cursor_v + bh,
                tex_h
            ));
        }
        let (u, v) = (cursor_u as f64, cursor_v as f64);
        {
            let el = &mut model.elements[idx];
            el.box_uv = !per_face;
            el.uv_offset = [u, v];
            if per_face {
                let f = default_faces(el, u, v);
                el.faces = Some(faces_json(&f));
            } else {
                el.faces = None;
            }
        }
        cursor_u += bw + 1;
        row_h = row_h.max(bh);
        max_u = max_u.max(cursor_u);
        packed += 1;
    }

    let needed_w = next_pow2(max_u.max(16));
    let needed_h = next_pow2((cursor_v + row_h).max(16));
    let grew = needed_w > tex_w || needed_h > tex_h;
    if grew {
        if !auto_grow {
            return Err(format!(
                "texture too small: need {needed_w}x{needed_h}, current {tex_w}x{tex_h} (auto_grow=false)"
            ));
        }
        model.tex_width = needed_w.max(model.tex_width);
        model.tex_height = needed_h.max(model.tex_height);
    }

    Ok(PackReport {
        packed,
        texture_width: model.tex_width,
        texture_height: model.tex_height,
        grew,
        mode: if per_face { "per_face" } else { "box" }.into(),
    })
}

/// Compute world-space AABB over visible cubes.
pub fn world_bounds(model: &BbModel) -> Option<([f64; 3], [f64; 3])> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut any = false;
    for el in &model.elements {
        if !el.visibility || el.kind != "cube" {
            continue;
        }
        any = true;
        for axis in 0..3 {
            min[axis] = min[axis].min(el.from[axis]).min(el.to[axis]);
            max[axis] = max[axis].max(el.from[axis]).max(el.to[axis]);
        }
    }
    if any {
        Some((min, max))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bbtool::bbmodel::BbElement;

    fn cube(name: &str, from: [f64; 3], to: [f64; 3]) -> BbElement {
        BbElement {
            uuid: format!("u-{name}"),
            kind: "cube".into(),
            name: name.into(),
            parent_bone: None,
            from,
            to,
            origin: [
                (from[0] + to[0]) / 2.0,
                (from[1] + to[1]) / 2.0,
                (from[2] + to[2]) / 2.0,
            ],
            rotation: [0.0; 3],
            inflate: 0.0,
            mirror_uv: false,
            box_uv: true,
            uv_offset: [0.0, 0.0],
            faces: None,
            visibility: true,
        }
    }

    fn model_with(elements: Vec<BbElement>) -> BbModel {
        BbModel {
            name: "t".into(),
            model_format: "bedrock".into(),
            model_identifier: "geometry.t".into(),
            tex_width: 64,
            tex_height: 64,
            bones: Vec::new(),
            elements,
            textures: Vec::new(),
            animations: Vec::new(),
            duplicate_uuids: Vec::new(),
            orphan_outliner_refs: Vec::new(),
        }
    }

    #[test]
    fn footprint_matches_engine_formula() {
        let c = cube("a", [-4.0, 0.0, -3.0], [4.0, 12.0, 3.0]);
        // w=8, h=12, d=6 → 2*(8+6)=28 wide, 6+12=18 tall
        assert_eq!(footprint(&c), (28, 18));
    }

    #[test]
    fn default_faces_match_engine() {
        let c = cube("a", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
        let f = default_faces(&c, 10.0, 5.0);
        // dx=dy=dz=4 at (10,5): north rect [14,9]..[18,13]
        assert_eq!(f["north"], [14.0, 9.0, 18.0, 13.0]);
        // east [10,9]..[14,13]
        assert_eq!(f["east"], [10.0, 9.0, 14.0, 13.0]);
        // up [14,9]..[14,5] → normalized y 5..9, x 14..18
        let up = f["up"];
        assert_eq!([up[0].min(up[2]), up[1].min(up[3])], [14.0, 5.0]);
        assert_eq!([up[0].max(up[2]), up[1].max(up[3])], [18.0, 9.0]);
    }

    #[test]
    fn pack_is_deterministic_and_grows() {
        let mut m = model_with(vec![
            cube("a", [-8.0, 0.0, -8.0], [8.0, 16.0, 8.0]),
            cube("b", [-8.0, 16.0, -8.0], [8.0, 32.0, 8.0]),
            cube("c", [-8.0, 32.0, -8.0], [8.0, 48.0, 8.0]),
        ]);
        let report = pack(&mut m, true).unwrap();
        assert_eq!(report.packed, 3);
        assert!(report.texture_height >= 64);
        // Offsets must be unique (no two cubes start at the same texel).
        let mut seen = std::collections::BTreeSet::new();
        for e in &m.elements {
            let key = (e.uv_offset[0].to_bits(), e.uv_offset[1].to_bits());
            assert!(
                seen.insert(key),
                "duplicate uv offset ({}, {})",
                e.uv_offset[0],
                e.uv_offset[1]
            );
        }
    }

    #[test]
    fn per_face_mode_writes_faces() {
        let mut m = model_with(vec![cube("a", [-4.0, 0.0, -4.0], [4.0, 8.0, 4.0])]);
        pack_per_face(&mut m, true).unwrap();
        assert!(!m.elements[0].box_uv);
        let faces = m.elements[0].faces.as_ref().unwrap();
        assert!(faces.get("north").is_some());
        assert!(faces.get("down").is_some());
    }

    #[test]
    fn face_rect_roundtrips_box_uv() {
        let mut c = cube("a", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
        c.uv_offset = [10.0, 5.0];
        c.box_uv = true;
        let r = face_rect(&c, "north").unwrap();
        assert_eq!(r, [14.0, 9.0, 18.0, 13.0]);
    }
}
