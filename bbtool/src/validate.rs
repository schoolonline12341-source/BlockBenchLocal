use std::collections::{BTreeMap, BTreeSet};

use crate::bbmodel::{BbBone, BbElement, BbModel, Vec3};
use crate::json::Json;

#[derive(Clone, Debug)]
pub struct ObbOverlap {
    pub a: String,
    pub b: String,
    pub penetration: f64,
}

#[derive(Clone, Debug)]
pub struct CoplanarPair {
    pub a: String,
    pub b: String,
    pub axis: &'static str,
}

#[derive(Clone, Debug)]
pub struct ValidationReport {
    pub model_name: String,
    pub format: String,
    pub bone_count: usize,
    pub element_count: usize,
    pub texture_count: usize,
    pub animation_count: usize,
    pub world_bounds: Option<(Vec3, Vec3)>,
    pub grounded_at_y0: bool,
    pub min_y: f64,
    pub zero_volume_elements: Vec<String>,
    pub ungrouped_elements: Vec<String>,
    pub duplicate_uuids: Vec<String>,
    pub orphan_outliner_refs: Vec<String>,
    pub missing_animation_bones: Vec<String>,
    pub obb_overlaps: Vec<ObbOverlap>,
    pub coplanar_zfighting: Vec<CoplanarPair>,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

impl ValidationReport {
    pub fn is_valid(&self) -> bool {
        self.errors.is_empty()
    }

    pub fn to_json(&self) -> Json {
        let mut obj = Json::object();
        obj.insert("valid", Json::Bool(self.is_valid()));
        obj.insert("model_name", Json::String(self.model_name.clone()));
        obj.insert("format", Json::String(self.format.clone()));
        obj.insert("bone_count", Json::Number(self.bone_count as f64));
        obj.insert("element_count", Json::Number(self.element_count as f64));
        obj.insert("texture_count", Json::Number(self.texture_count as f64));
        obj.insert("animation_count", Json::Number(self.animation_count as f64));
        obj.insert("grounded_at_y0", Json::Bool(self.grounded_at_y0));
        obj.insert(
            "min_y",
            Json::Number(if self.min_y.is_finite() {
                self.min_y
            } else {
                0.0
            }),
        );

        if let Some((min, max)) = self.world_bounds {
            let mut b = Json::object();
            b.insert(
                "min",
                Json::Array(vec![
                    Json::Number(min[0]),
                    Json::Number(min[1]),
                    Json::Number(min[2]),
                ]),
            );
            b.insert(
                "max",
                Json::Array(vec![
                    Json::Number(max[0]),
                    Json::Number(max[1]),
                    Json::Number(max[2]),
                ]),
            );
            obj.insert("world_bounds", b);
        } else {
            obj.insert("world_bounds", Json::Null);
        }

        obj.insert(
            "obb_overlaps",
            Json::Array(
                self.obb_overlaps
                    .iter()
                    .map(|o| {
                        let mut m = Json::object();
                        m.insert("a", Json::String(o.a.clone()));
                        m.insert("b", Json::String(o.b.clone()));
                        m.insert(
                            "penetration",
                            Json::Number((o.penetration * 1000.0).round() / 1000.0),
                        );
                        m
                    })
                    .collect(),
            ),
        );
        obj.insert(
            "coplanar_zfighting",
            Json::Array(
                self.coplanar_zfighting
                    .iter()
                    .map(|c| {
                        let mut m = Json::object();
                        m.insert("a", Json::String(c.a.clone()));
                        m.insert("b", Json::String(c.b.clone()));
                        m.insert("axis", Json::String(c.axis.into()));
                        m
                    })
                    .collect(),
            ),
        );
        obj.insert(
            "zero_volume_elements",
            Json::Array(
                self.zero_volume_elements
                    .iter()
                    .cloned()
                    .map(Json::String)
                    .collect(),
            ),
        );
        obj.insert(
            "ungrouped_elements",
            Json::Array(
                self.ungrouped_elements
                    .iter()
                    .cloned()
                    .map(Json::String)
                    .collect(),
            ),
        );
        obj.insert(
            "duplicate_uuids",
            Json::Array(
                self.duplicate_uuids
                    .iter()
                    .cloned()
                    .map(Json::String)
                    .collect(),
            ),
        );
        obj.insert(
            "orphan_outliner_refs",
            Json::Array(
                self.orphan_outliner_refs
                    .iter()
                    .cloned()
                    .map(Json::String)
                    .collect(),
            ),
        );
        obj.insert(
            "missing_animation_bones",
            Json::Array(
                self.missing_animation_bones
                    .iter()
                    .cloned()
                    .map(Json::String)
                    .collect(),
            ),
        );
        obj.insert(
            "errors",
            Json::Array(self.errors.iter().cloned().map(Json::String).collect()),
        );
        obj.insert(
            "warnings",
            Json::Array(self.warnings.iter().cloned().map(Json::String).collect()),
        );
        obj
    }
}

#[derive(Clone, Copy, Debug)]
struct Obb3 {
    center: Vec3,
    axes: [Vec3; 3], // orthonormal columns
    half: Vec3,
}

pub fn validate_bbmodel(model: &BbModel) -> ValidationReport {
    let bone_map: BTreeMap<&str, &BbBone> =
        model.bones.iter().map(|b| (b.name.as_str(), b)).collect();
    let known_bones: BTreeSet<&str> = model.bones.iter().map(|b| b.name.as_str()).collect();

    let mut zero_volume_elements = Vec::new();
    let mut ungrouped_elements = Vec::new();
    let mut obbs: Vec<(&BbElement, Obb3)> = Vec::new();

    let mut world_min = [f64::INFINITY; 3];
    let mut world_max = [f64::NEG_INFINITY; 3];

    for el in &model.elements {
        if !el.visibility || el.kind == "locator" {
            continue;
        }
        if el.parent_bone.is_none() && !model.bones.is_empty() && model.model_format == "bedrock" {
            ungrouped_elements.push(el.name.clone());
        }

        let dx = (el.to[0] - el.from[0]).abs();
        let dy = (el.to[1] - el.from[1]).abs();
        let dz = (el.to[2] - el.from[2]).abs();
        // Note: 0-thickness planes/fins (1 axis == 0, 2 axes > 0) are valid billboards in Blockbench;
        // flag elements where >= 2 axes are degenerate!
        let zero_axes = usize::from(dx < 1e-5) + usize::from(dy < 1e-5) + usize::from(dz < 1e-5);
        if el.kind == "cube" && zero_axes >= 2 {
            zero_volume_elements.push(el.name.clone());
        }

        let obb = element_world_obb(el, &bone_map);
        for corner in obb_corners(&obb) {
            for axis in 0..3 {
                world_min[axis] = world_min[axis].min(corner[axis]);
                world_max[axis] = world_max[axis].max(corner[axis]);
            }
        }
        obbs.push((el, obb));
    }

    let mut obb_overlaps = Vec::new();
    let mut coplanar_zfighting = Vec::new();

    for i in 0..obbs.len() {
        for j in (i + 1)..obbs.len() {
            let (ea, oa) = &obbs[i];
            let (eb, ob) = &obbs[j];
            let pen = obb_penetration(oa, ob);
            if pen > 0.05 {
                obb_overlaps.push(ObbOverlap {
                    a: ea.name.clone(),
                    b: eb.name.clone(),
                    penetration: pen,
                });
            } else if ea.kind == "cube"
                && eb.kind == "cube"
                && is_zero_rot(&ea.rotation)
                && is_zero_rot(&eb.rotation)
                && (ea.inflate - eb.inflate).abs() < 1e-4
            {
                if let Some(axis) = detect_coplanar_touch(ea, eb) {
                    coplanar_zfighting.push(CoplanarPair {
                        a: ea.name.clone(),
                        b: eb.name.clone(),
                        axis,
                    });
                }
            }
        }
    }

    let mut missing_animation_bones = Vec::new();
    for anim in &model.animations {
        for bone_name in anim.bones.keys() {
            if !known_bones.is_empty() && !known_bones.contains(bone_name.as_str()) {
                missing_animation_bones.push(format!("{}:{}", anim.name, bone_name));
            }
        }
    }

    let has_bounds = world_min[0].is_finite();
    let min_y = if has_bounds { world_min[1] } else { 0.0 };
    let grounded_at_y0 = !has_bounds || min_y.abs() <= 0.75;

    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    if !model.duplicate_uuids.is_empty() {
        errors.push(format!(
            "duplicate UUIDs detected: {}",
            model.duplicate_uuids.join(", ")
        ));
    }
    if !model.orphan_outliner_refs.is_empty() {
        errors.push(format!(
            "outliner references missing element UUIDs: {}",
            model.orphan_outliner_refs.join(", ")
        ));
    }
    if !zero_volume_elements.is_empty() {
        errors.push(format!(
            "degenerate zero-area/volume cubes: {}",
            zero_volume_elements.join(", ")
        ));
    }
    if !missing_animation_bones.is_empty() {
        warnings.push(format!(
            "animation channels target nonexistent bones: {}",
            missing_animation_bones.join(", ")
        ));
    }
    if !ungrouped_elements.is_empty() {
        warnings.push(format!(
            "Bedrock cubes not parented to any bone: {}",
            ungrouped_elements.join(", ")
        ));
    }
    if !grounded_at_y0 {
        warnings.push(format!(
            "model lowest point min_y={min_y:.2} deviates from ground plane Y=0"
        ));
    }
    if !obb_overlaps.is_empty() {
        warnings.push(format!(
            "{} OBB volume overlap(s) detected (deepest={:.2}u)",
            obb_overlaps.len(),
            obb_overlaps
                .iter()
                .map(|o| o.penetration)
                .fold(0.0f64, f64::max)
        ));
    }
    if !coplanar_zfighting.is_empty() {
        warnings.push(format!(
            "{} coplanar face touch(es) with identical inflate (potential z-fighting)",
            coplanar_zfighting.len()
        ));
    }

    ValidationReport {
        model_name: model.name.clone(),
        format: model.model_format.clone(),
        bone_count: model.bones.len(),
        element_count: model.elements.len(),
        texture_count: model.textures.len(),
        animation_count: model.animations.len(),
        world_bounds: if has_bounds {
            Some((world_min, world_max))
        } else {
            None
        },
        grounded_at_y0,
        min_y,
        zero_volume_elements,
        ungrouped_elements,
        duplicate_uuids: model.duplicate_uuids.clone(),
        orphan_outliner_refs: model.orphan_outliner_refs.clone(),
        missing_animation_bones,
        obb_overlaps,
        coplanar_zfighting,
        errors,
        warnings,
    }
}

// ───────────────────── 3D Math & 15-Axis OBB SAT ─────────────────────

fn is_zero_rot(r: &Vec3) -> bool {
    r[0].abs() < 1e-5 && r[1].abs() < 1e-5 && r[2].abs() < 1e-5
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn scale(v: Vec3, s: f64) -> Vec3 {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn rot_zyx(deg: Vec3) -> [Vec3; 3] {
    let rx = deg[0].to_radians();
    let ry = deg[1].to_radians();
    let rz = deg[2].to_radians();
    let (cx, sx) = (rx.cos(), rx.sin());
    let (cy, sy) = (ry.cos(), ry.sin());
    let (cz, sz) = (rz.cos(), rz.sin());
    [
        [cz * cy, sz * cy, -sy],
        [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
        [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx],
    ]
}

fn mat_vec(cols: &[Vec3; 3], v: Vec3) -> Vec3 {
    [
        cols[0][0] * v[0] + cols[1][0] * v[1] + cols[2][0] * v[2],
        cols[0][1] * v[0] + cols[1][1] * v[1] + cols[2][1] * v[2],
        cols[0][2] * v[0] + cols[1][2] * v[1] + cols[2][2] * v[2],
    ]
}

fn mat_mul(a: &[Vec3; 3], b: &[Vec3; 3]) -> [Vec3; 3] {
    [mat_vec(a, b[0]), mat_vec(a, b[1]), mat_vec(a, b[2])]
}

fn element_world_obb(el: &BbElement, bone_map: &BTreeMap<&str, &BbBone>) -> Obb3 {
    let inf = el.inflate;
    let min = [
        el.from[0].min(el.to[0]) - inf,
        el.from[1].min(el.to[1]) - inf,
        el.from[2].min(el.to[2]) - inf,
    ];
    let max = [
        el.from[0].max(el.to[0]) + inf,
        el.from[1].max(el.to[1]) + inf,
        el.from[2].max(el.to[2]) + inf,
    ];
    let half = [
        (max[0] - min[0]) * 0.5,
        (max[1] - min[1]) * 0.5,
        (max[2] - min[2]) * 0.5,
    ];
    let mid = [
        (min[0] + max[0]) * 0.5,
        (min[1] + max[1]) * 0.5,
        (min[2] + max[2]) * 0.5,
    ];

    // Local element rotation around el.origin
    let mut axes = rot_zyx(el.rotation);
    let mut center = add(el.origin, mat_vec(&axes, sub(mid, el.origin)));

    // Walk bone chain upward (Blockbench cube coords are in model space; bone rest rotations pivot around bone.origin)
    let mut cur = el.parent_bone.as_deref();
    let mut guard = 0usize;
    while let Some(bname) = cur {
        if guard > 64 {
            break;
        }
        guard += 1;
        if let Some(bone) = bone_map.get(bname) {
            if !is_zero_rot(&bone.rotation) {
                let brot = rot_zyx(bone.rotation);
                center = add(bone.origin, mat_vec(&brot, sub(center, bone.origin)));
                axes = mat_mul(&brot, &axes);
            }
            cur = bone.parent.as_deref();
        } else {
            break;
        }
    }

    Obb3 { center, axes, half }
}

fn obb_corners(obb: &Obb3) -> [Vec3; 8] {
    let mut out = [[0.0; 3]; 8];
    let mut idx = 0;
    for sx in [-1.0, 1.0] {
        for sy in [-1.0, 1.0] {
            for sz in [-1.0, 1.0] {
                let offset = add(
                    add(
                        scale(obb.axes[0], obb.half[0] * sx),
                        scale(obb.axes[1], obb.half[1] * sy),
                    ),
                    scale(obb.axes[2], obb.half[2] * sz),
                );
                out[idx] = add(obb.center, offset);
                idx += 1;
            }
        }
    }
    out
}

fn obb_penetration(a: &Obb3, b: &Obb3) -> f64 {
    // Skip zero-thickness planes in volumetric overlap checks
    if a.half[0] < 1e-4
        || a.half[1] < 1e-4
        || a.half[2] < 1e-4
        || b.half[0] < 1e-4
        || b.half[1] < 1e-4
        || b.half[2] < 1e-4
    {
        return 0.0;
    }

    let diff = sub(b.center, a.center);
    let mut axes = Vec::with_capacity(15);
    axes.extend_from_slice(&a.axes);
    axes.extend_from_slice(&b.axes);
    for ax in &a.axes {
        for bx in &b.axes {
            axes.push(cross(*ax, *bx));
        }
    }

    let mut min_overlap = f64::INFINITY;
    for raw in axes {
        let len = (raw[0] * raw[0] + raw[1] * raw[1] + raw[2] * raw[2]).sqrt();
        if len < 1e-6 {
            continue;
        }
        let n = [raw[0] / len, raw[1] / len, raw[2] / len];
        let ra = a.half[0] * dot(a.axes[0], n).abs()
            + a.half[1] * dot(a.axes[1], n).abs()
            + a.half[2] * dot(a.axes[2], n).abs();
        let rb = b.half[0] * dot(b.axes[0], n).abs()
            + b.half[1] * dot(b.axes[1], n).abs()
            + b.half[2] * dot(b.axes[2], n).abs();
        let dist = dot(diff, n).abs();
        let overlap = ra + rb - dist;
        if overlap <= 1e-4 {
            return 0.0;
        }
        min_overlap = min_overlap.min(overlap);
    }
    if min_overlap.is_finite() {
        min_overlap
    } else {
        0.0
    }
}

fn detect_coplanar_touch(a: &BbElement, b: &BbElement) -> Option<&'static str> {
    let amin = [
        a.from[0].min(a.to[0]) - a.inflate,
        a.from[1].min(a.to[1]) - a.inflate,
        a.from[2].min(a.to[2]) - a.inflate,
    ];
    let amax = [
        a.from[0].max(a.to[0]) + a.inflate,
        a.from[1].max(a.to[1]) + a.inflate,
        a.from[2].max(a.to[2]) + a.inflate,
    ];
    let bmin = [
        b.from[0].min(b.to[0]) - b.inflate,
        b.from[1].min(b.to[1]) - b.inflate,
        b.from[2].min(b.to[2]) - b.inflate,
    ];
    let bmax = [
        b.from[0].max(b.to[0]) + b.inflate,
        b.from[1].max(b.to[1]) + b.inflate,
        b.from[2].max(b.to[2]) + b.inflate,
    ];

    let overlap_1d = |l1: f64, r1: f64, l2: f64, r2: f64| -> f64 { r1.min(r2) - l1.max(l2) };

    // Coplanar z-fighting occurs when two cubes share an identical min/max plane on one axis
    // AND overlap on BOTH other axes (interior overlap/coplanar faces), rather than merely abutting!
    let ox = overlap_1d(amin[0], amax[0], bmin[0], bmax[0]);
    let oy = overlap_1d(amin[1], amax[1], bmin[1], bmax[1]);
    let oz = overlap_1d(amin[2], amax[2], bmin[2], bmax[2]);

    if ((amin[0] - bmin[0]).abs() < 1e-4 || (amax[0] - bmax[0]).abs() < 1e-4)
        && ox > 0.01
        && oy > 0.01
        && oz > 0.01
    {
        return Some("x");
    }
    if ((amin[1] - bmin[1]).abs() < 1e-4 || (amax[1] - bmax[1]).abs() < 1e-4)
        && ox > 0.01
        && oy > 0.01
        && oz > 0.01
    {
        return Some("y");
    }
    if ((amin[2] - bmin[2]).abs() < 1e-4 || (amax[2] - bmax[2]).abs() < 1e-4)
        && ox > 0.01
        && oy > 0.01
        && oz > 0.01
    {
        return Some("z");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sat_detects_rotated_overlap_and_separates_disjoint_obbs() {
        let a = Obb3 {
            center: [0.0, 4.0, 0.0],
            axes: rot_zyx([0.0, 45.0, 0.0]),
            half: [2.0, 2.0, 2.0],
        };
        let b_overlap = Obb3 {
            center: [2.2, 4.0, 0.0],
            axes: rot_zyx([0.0, 0.0, 0.0]),
            half: [2.0, 2.0, 2.0],
        };
        let b_disjoint = Obb3 {
            center: [10.0, 4.0, 0.0],
            axes: rot_zyx([0.0, 0.0, 0.0]),
            half: [2.0, 2.0, 2.0],
        };
        assert!(obb_penetration(&a, &b_overlap) > 0.5);
        assert_eq!(obb_penetration(&a, &b_disjoint), 0.0);
    }
}
