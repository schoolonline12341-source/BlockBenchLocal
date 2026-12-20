use std::collections::{BTreeMap, BTreeSet};

use crate::bbmodel::{BbBone, BbElement, BbKeyframe, BbModel, Vec3};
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
    /// Structured findings with stable rule ids (gate input).
    pub findings: Vec<Finding>,
    /// True when no Error-severity finding exists under the applied policy.
    pub ready_for_pack: bool,
    /// Checks deliberately not performed (never silently passed).
    pub not_checked: Vec<String>,
    /// Echo of the PackPolicy used for this report.
    pub policy: String,
    /// Number of animation time-samples actually collision-checked.
    pub pose_samples_checked: usize,
}

/// Severity of a structured finding (stable rule IDs for gates/agents).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
}

impl Severity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Info => "info",
        }
    }
}

/// One structured validation finding with a stable rule id.
#[derive(Clone, Debug)]
pub struct Finding {
    pub id: String,
    pub severity: Severity,
    pub subject: String,
    pub detail: String,
}

impl Finding {
    fn new(
        id: &str,
        severity: Severity,
        subject: impl Into<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            id: id.to_string(),
            severity,
            subject: subject.into(),
            detail: detail.into(),
        }
    }

    pub fn to_json(&self) -> Json {
        let mut o = Json::object();
        o.insert("id", Json::String(self.id.clone()));
        o.insert("severity", Json::String(self.severity.as_str().to_string()));
        o.insert("subject", Json::String(self.subject.clone()));
        o.insert("detail", Json::String(self.detail.clone()));
        o
    }
}

/// Ground contact policy: not every Bedrock entity sits on Y=0.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GroundPolicy {
    Grounded,
    Floating,
}

/// Explicit pack-gate policy. Defaults are the strict Bedrock profile:
/// grounded entities, no silent OBB overlaps, rest-pose z-fighting only
/// reported (visual, non-blocking), animation bones and UV bounds required.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PackPolicy {
    pub ground: GroundPolicy,
    pub allow_obb_overlap: bool,
    pub strict_zfight: bool,
    pub require_anim_bones: bool,
    pub require_uv_in_bounds: bool,
    /// Sample animation poses (rotation + position channels) for mid-motion collisions.
    pub sample_animations: bool,
    /// Promote pairwise UV-rectangle overlap findings to blocking errors.
    pub strict_uv_overlap: bool,
}

impl Default for PackPolicy {
    fn default() -> Self {
        Self {
            ground: GroundPolicy::Grounded,
            allow_obb_overlap: false,
            strict_zfight: false,
            require_anim_bones: true,
            require_uv_in_bounds: true,
            sample_animations: true,
            strict_uv_overlap: false,
        }
    }
}

impl PackPolicy {
    pub fn describe(&self) -> String {
        format!(
            "ground={:?},allow_obb_overlap={},strict_zfight={},require_anim_bones={},require_uv_in_bounds={},sample_animations={},strict_uv_overlap={}",
            self.ground,
            self.allow_obb_overlap,
            self.strict_zfight,
            self.require_anim_bones,
            self.require_uv_in_bounds,
            self.sample_animations,
            self.strict_uv_overlap
        )
    }
}

impl ValidationReport {
    pub fn is_valid(&self) -> bool {
        self.errors.is_empty()
    }

    pub fn to_json(&self) -> Json {
        let mut obj = Json::object();
        obj.insert("valid", Json::Bool(self.is_valid()));
        obj.insert("ready_for_pack", Json::Bool(self.ready_for_pack));
        obj.insert("policy", Json::String(self.policy.clone()));
        obj.insert(
            "pose_samples_checked",
            Json::Number(self.pose_samples_checked as f64),
        );
        obj.insert(
            "findings",
            Json::Array(self.findings.iter().map(|f| f.to_json()).collect()),
        );
        obj.insert(
            "not_checked",
            Json::Array(self.not_checked.iter().cloned().map(Json::String).collect()),
        );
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

/// Linear interpolation across rotation keyframes at time `t`.
/// Convention (documented, to verify against vanilla fixtures): keyframe
/// rotation values are DELTAS added to the bone's rest rotation; values
/// before the first key hold the first key, after the last hold the last.
fn interp_rotation(kfs: &[&crate::bbmodel::BbKeyframe], t: f64) -> Option<Vec3> {
    if kfs.is_empty() {
        return None;
    }
    let mut sorted: Vec<&crate::bbmodel::BbKeyframe> = kfs.to_vec();
    sorted.sort_by(|a, b| {
        a.time
            .partial_cmp(&b.time)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let val = |k: &crate::bbmodel::BbKeyframe| -> Option<Vec3> {
        let v = [
            k.values[0].as_f64()?,
            k.values[1].as_f64()?,
            k.values[2].as_f64()?,
        ];
        v.iter().all(|x| x.is_finite()).then_some(v)
    };
    let first = sorted[0];
    if t <= first.time {
        return val(first);
    }
    let last = sorted[sorted.len() - 1];
    if t >= last.time {
        return val(last);
    }
    for w in sorted.windows(2) {
        let (a, b) = (w[0], w[1]);
        if t >= a.time && t <= b.time {
            let (va, vb) = (val(a)?, val(b)?);
            let span = b.time - a.time;
            let f = if span <= f64::EPSILON {
                0.0
            } else {
                (t - a.time) / span
            };
            return Some([
                va[0] + (vb[0] - va[0]) * f,
                va[1] + (vb[1] - va[1]) * f,
                va[2] + (vb[2] - va[2]) * f,
            ]);
        }
    }
    None
}

/// Sample times for one clip: every rotation key time + interval midpoints,
/// capped at 32 samples (bounded validation budget).
fn pose_sample_times(kfs_all: &[f64], length: f64) -> Vec<f64> {
    let mut times: Vec<f64> = kfs_all
        .iter()
        .copied()
        .filter(|t| t.is_finite() && *t >= 0.0)
        .collect();
    if times.is_empty() {
        times.push(0.0);
        if length.is_finite() && length > 0.0 {
            times.push(length);
        }
    }
    times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    times.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    let mut with_mid = Vec::with_capacity(times.len() * 2);
    for w in times.windows(2) {
        with_mid.push(w[0]);
        with_mid.push((w[0] + w[1]) * 0.5);
    }
    with_mid.push(*times.last().unwrap_or(&0.0));
    if with_mid.len() > 32 {
        // even down-select, always keeping first and last
        let n = with_mid.len();
        let step = (n - 1) as f64 / 31.0;
        let mut out: Vec<f64> = (0..32)
            .map(|i| with_mid[(i as f64 * step).round() as usize])
            .collect();
        out[0] = with_mid[0];
        out[31] = with_mid[n - 1];
        out.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
        out
    } else {
        with_mid
    }
}

fn kfs_values(kf: &BbKeyframe) -> [Json; 3] {
    kf.values.clone()
}

/// Left/right mate name for twinning detection ("arm_left" -> "arm_right",
/// "leg_l" -> "leg_r", "LeftArm" -> "RightArm"), None if not a side name.
fn symmetric_mate(name: &str) -> Option<String> {
    if let Some(idx) = name.find("left") {
        return Some(format!("{}right{}", &name[..idx], &name[idx + 4..]));
    }
    if let Some(idx) = name.find("Left") {
        return Some(format!("{}Right{}", &name[..idx], &name[idx + 4..]));
    }
    if let Some(idx) = name.find("right") {
        return Some(format!("{}left{}", &name[..idx], &name[idx + 5..]));
    }
    if let Some(idx) = name.find("Right") {
        return Some(format!("{}Left{}", &name[..idx], &name[idx + 5..]));
    }
    // token l/r: "_l" at end or "_l_" between separators
    let bytes = name.as_bytes();
    for i in 0..bytes.len() {
        if (bytes[i] == b'l' || bytes[i] == b'L')
            && (i == 0 || bytes[i - 1] == b'_' || bytes[i - 1] == b'-' || bytes[i - 1] == b'.')
            && (i + 1 == bytes.len()
                || bytes[i + 1] == b'_'
                || bytes[i + 1] == b'-'
                || bytes[i + 1] == b'.')
        {
            let mut out = name.to_string();
            let rep = if bytes[i] == b'l' { b'r' } else { b'R' };
            out.replace_range(i..i + 1, &(rep as char).to_string());
            return Some(out);
        }
        if (bytes[i] == b'r' || bytes[i] == b'R')
            && (i == 0 || bytes[i - 1] == b'_' || bytes[i - 1] == b'-' || bytes[i - 1] == b'.')
            && (i + 1 == bytes.len()
                || bytes[i + 1] == b'_'
                || bytes[i + 1] == b'-'
                || bytes[i + 1] == b'.')
        {
            let mut out = name.to_string();
            let rep = if bytes[i] == b'r' { b'l' } else { b'L' };
            out.replace_range(i..i + 1, &(rep as char).to_string());
            return Some(out);
        }
    }
    None
}

pub fn validate_bbmodel(model: &BbModel) -> ValidationReport {
    validate_bbmodel_with_policy(model, &PackPolicy::default())
}

/// Validate under an explicit pack policy. `errors`/`warnings` keep their
/// historical lenient semantics (`valid` = no hard errors); the structured
/// `findings` + `ready_for_pack` bit are what pack gates consult.
pub fn validate_bbmodel_with_policy(model: &BbModel, policy: &PackPolicy) -> ValidationReport {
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

    // ---- T3: sampled animation poses (rotation channels) ----
    let mut pose_samples_checked = 0usize;
    // pair (a,b) → (worst penetration, time, clip)
    let mut pose_pairs: BTreeMap<(String, String), (f64, f64, String)> = BTreeMap::new();
    if policy.sample_animations && !model.animations.is_empty() {
        for anim in &model.animations {
            let mut key_times: Vec<f64> = Vec::new();
            for kfs in anim.bones.values() {
                for k in kfs {
                    if k.channel == "rotation" || k.channel == "position" {
                        key_times.push(k.time);
                    }
                }
            }
            let samples = pose_sample_times(&key_times, anim.length);
            for t in samples {
                pose_samples_checked += 1;
                let mut anim_rot: BTreeMap<String, Vec3> = BTreeMap::new();
                for (bone_name, kfs) in &anim.bones {
                    let rot_keys: Vec<&crate::bbmodel::BbKeyframe> =
                        kfs.iter().filter(|k| k.channel == "rotation").collect();
                    if let Some(delta) = interp_rotation(&rot_keys, t) {
                        if let Some(bone) = bone_map.get(bone_name.as_str()) {
                            anim_rot.insert(
                                bone_name.clone(),
                                [
                                    bone.rotation[0] + delta[0],
                                    bone.rotation[1] + delta[1],
                                    bone.rotation[2] + delta[2],
                                ],
                            );
                        }
                    }
                }
                let mut anim_pos: BTreeMap<String, Vec3> = BTreeMap::new();
                for (bone_name, kfs) in &anim.bones {
                    let pos_keys: Vec<&crate::bbmodel::BbKeyframe> =
                        kfs.iter().filter(|k| k.channel == "position").collect();
                    if let Some(delta) = interp_rotation(&pos_keys, t) {
                        if bone_map.contains_key(bone_name.as_str()) {
                            anim_pos.insert(bone_name.clone(), delta);
                        }
                    }
                }
                let pose_obbs: Vec<(&BbElement, Obb3)> = model
                    .elements
                    .iter()
                    .filter(|e| e.visibility && e.kind != "locator")
                    .map(|e| (e, element_world_obb_ex(e, &bone_map, &anim_rot, &anim_pos)))
                    .collect();
                for i in 0..pose_obbs.len() {
                    for j in (i + 1)..pose_obbs.len() {
                        let (ea, oa) = &pose_obbs[i];
                        let (eb, ob) = &pose_obbs[j];
                        let pen = obb_penetration(oa, ob);
                        if pen > 0.05 {
                            let key = if ea.name <= eb.name {
                                (ea.name.clone(), eb.name.clone())
                            } else {
                                (eb.name.clone(), ea.name.clone())
                            };
                            let entry =
                                pose_pairs.entry(key).or_insert((pen, t, anim.name.clone()));
                            if pen > entry.0 {
                                *entry = (pen, t, anim.name.clone());
                            }
                        }
                    }
                }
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

    // ---- structured findings (stable rule ids; the pack gate input) ----
    let mut findings = Vec::new();
    if !model.duplicate_uuids.is_empty() {
        findings.push(Finding::new(
            "dup_uuid",
            Severity::Error,
            "-",
            format!("duplicate UUIDs: {}", model.duplicate_uuids.join(", ")),
        ));
    }

    // Duplicate bone names collapse animation targeting (Bedrock resolves
    // bones by name) — the audit rule DUPLICATE_BONE_NAME, ported.
    {
        let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
        for b in &model.bones {
            *seen.entry(b.name.as_str()).or_insert(0) += 1;
        }
        let dups: Vec<String> = seen
            .iter()
            .filter(|(_, n)| **n > 1)
            .map(|(name, n)| format!("{name}×{n}"))
            .collect();
        if !dups.is_empty() {
            findings.push(Finding::new(
                "dup_bone_name",
                Severity::Error,
                dups.join(","),
                "duplicate bone names break Bedrock animation targeting".to_string(),
            ));
        }
    }
    if !model.orphan_outliner_refs.is_empty() {
        findings.push(Finding::new(
            "orphan_ref",
            Severity::Error,
            "-",
            format!(
                "outliner refs to missing UUIDs: {}",
                model.orphan_outliner_refs.join(", ")
            ),
        ));
    }
    if !zero_volume_elements.is_empty() {
        findings.push(Finding::new(
            "zero_volume",
            Severity::Error,
            zero_volume_elements.join(","),
            "degenerate zero-area/volume cubes".to_string(),
        ));
    }
    if !missing_animation_bones.is_empty() {
        findings.push(Finding::new(
            "anim_missing_bone",
            if policy.require_anim_bones {
                Severity::Error
            } else {
                Severity::Warning
            },
            missing_animation_bones.join(","),
            "animation channels target nonexistent bones".to_string(),
        ));
    }
    if !ungrouped_elements.is_empty() {
        findings.push(Finding::new(
            "ungrouped_cube",
            Severity::Warning,
            ungrouped_elements.join(","),
            "Bedrock cubes not parented to any bone".to_string(),
        ));
    }
    if !has_bounds
        && model
            .elements
            .iter()
            .any(|e| e.visibility && e.kind != "locator")
    {
        findings.push(Finding::new(
            "no_bounds",
            Severity::Error,
            "-",
            "visible elements produced no world bounds".to_string(),
        ));
    } else if !grounded_at_y0 {
        match policy.ground {
            GroundPolicy::Grounded => findings.push(Finding::new(
                "ground_deviation",
                Severity::Error,
                "-",
                format!("min_y={min_y:.2} deviates from ground plane Y=0 (policy=grounded; pass ground_policy=floating for flying/hanging entities)"),
            )),
            GroundPolicy::Floating => findings.push(Finding::new(
                "ground_deviation",
                Severity::Info,
                "-",
                format!("min_y={min_y:.2} — not applicable under policy=floating"),
            )),
        }
    } else if policy.ground == GroundPolicy::Floating {
        findings.push(Finding::new(
            "ground_deviation",
            Severity::Info,
            "-",
            "ground check skipped (policy=floating)".to_string(),
        ));
    }
    for o in &obb_overlaps {
        findings.push(Finding::new(
            "obb_overlap",
            if policy.allow_obb_overlap {
                Severity::Warning
            } else {
                Severity::Error
            },
            format!("{}↔{}", o.a, o.b),
            format!("penetration {:.2}u", o.penetration),
        ));
    }
    for ((a, b), (pen, t, clip)) in &pose_pairs {
        findings.push(Finding::new(
            "anim_pose_overlap",
            if policy.allow_obb_overlap {
                Severity::Warning
            } else {
                Severity::Error
            },
            format!("{a}↔{b}"),
            format!("penetration {pen:.2}u at t={t:.2}s in {clip} (sampled pose)"),
        ));
    }
    for c in &coplanar_zfighting {
        findings.push(Finding::new(
            "zfight_coplanar",
            if policy.strict_zfight {
                Severity::Error
            } else {
                Severity::Warning
            },
            format!("{}↔{} ({})", c.a, c.b, c.axis),
            "coplanar faces with identical inflate".to_string(),
        ));
    }

    // finite-everything scan (coords, rotations, inflate, uv, keyframes)
    let mut non_finite = Vec::new();
    let check3 = |name: &str, v: &Vec3, sink: &mut Vec<String>| {
        if v.iter().any(|x| !x.is_finite()) {
            sink.push(name.to_string());
        }
    };
    for b in &model.bones {
        check3(&b.name, &b.origin, &mut non_finite);
        check3(&b.name, &b.rotation, &mut non_finite);
    }
    for e in &model.elements {
        check3(&e.name, &e.from, &mut non_finite);
        check3(&e.name, &e.to, &mut non_finite);
        check3(&e.name, &e.origin, &mut non_finite);
        check3(&e.name, &e.rotation, &mut non_finite);
        if e.uv_offset.iter().any(|x| !x.is_finite()) || !e.inflate.is_finite() {
            non_finite.push(e.name.clone());
        }
    }
    for a in &model.animations {
        if !a.length.is_finite() {
            non_finite.push(format!("{}:length", a.name));
        }
        for (bone, kfs) in &a.bones {
            for k in kfs {
                if !k.time.is_finite()
                    || k.values
                        .iter()
                        .any(|v| v.as_f64().map(|n| !n.is_finite()).unwrap_or(true))
                {
                    non_finite.push(format!("{}:{}@{}", a.name, bone, k.time));
                }
            }
        }
    }
    if !non_finite.is_empty() {
        findings.push(Finding::new(
            "non_finite",
            Severity::Error,
            non_finite.join(","),
            "non-finite coordinates/rotations/uv/keyframes".to_string(),
        ));
    }

    // UV bounds (box-UV footprint + per-face rects) — finite and on-canvas
    if policy.require_uv_in_bounds {
        let tw = model.tex_width as f64;
        let th = model.tex_height as f64;
        let mut uv_bad = Vec::new();
        for e in &model.elements {
            if !e.visibility || e.kind != "cube" {
                continue;
            }
            if e.box_uv {
                let r = |v: f64| (v.abs().round() as i64).max(1) as f64;
                let (w, h, d) = (
                    r(e.to[0] - e.from[0]),
                    r(e.to[1] - e.from[1]),
                    r(e.to[2] - e.from[2]),
                );
                let (fw, fh) = (2.0 * (w + d), d + h);
                let (u0, v0) = (e.uv_offset[0], e.uv_offset[1]);
                if u0 < 0.0 || v0 < 0.0 || u0 + fw > tw + 0.5 || v0 + fh > th + 0.5 {
                    uv_bad.push(format!("{}(box {u0},{v0} {fw}x{fh})", e.name));
                }
            } else if let Some(faces) = &e.faces {
                if let Some(map) = faces.as_object() {
                    for (face, val) in map {
                        let Some(fo) = val.as_object() else { continue };
                        let Some(uv) = fo.get("uv").and_then(Json::as_array) else {
                            continue;
                        };
                        if uv.len() != 2 {
                            continue;
                        }
                        let (u, v) = (
                            uv[0].as_f64().unwrap_or(f64::NAN),
                            uv[1].as_f64().unwrap_or(f64::NAN),
                        );
                        let (sw, sh) = match fo.get("uv_size").and_then(Json::as_array) {
                            Some(sz) if sz.len() == 2 => {
                                (sz[0].as_f64().unwrap_or(0.0), sz[1].as_f64().unwrap_or(0.0))
                            }
                            _ => (0.0, 0.0),
                        };
                        if !u.is_finite()
                            || !v.is_finite()
                            || u < 0.0
                            || v < 0.0
                            || u + sw.abs() > tw + 0.5
                            || v + sh.abs() > th + 0.5
                        {
                            uv_bad.push(format!("{}:{face}", e.name));
                        }
                    }
                }
            }
        }
        if !uv_bad.is_empty() {
            findings.push(Finding::new(
                "uv_out_of_bounds",
                Severity::Error,
                uv_bad.join(","),
                format!(
                    "UV rectangles outside {}x{} canvas",
                    model.tex_width, model.tex_height
                ),
            ));
        }
    }

    // Pairwise UV-rectangle overlap (box-UV layout + per-face rects).
    // Touching edges are fine (zero-area); positive-area overlap bleeds.
    {
        let mut rects: Vec<(String, [f64; 4])> = Vec::new();
        for e in &model.elements {
            if !e.visibility || e.kind != "cube" {
                continue;
            }
            if e.box_uv {
                for (face, r) in box_uv_faces(e) {
                    let rect = [
                        r[0].min(r[2]),
                        r[1].min(r[3]),
                        r[0].max(r[2]),
                        r[1].max(r[3]),
                    ];
                    rects.push((format!("{}:{face}", e.name), rect));
                }
            } else if let Some(map) = e.faces.as_ref().and_then(|f| f.as_object()) {
                for (face, val) in map {
                    let Some(fo) = val.as_object() else { continue };
                    let Some(uv) = fo.get("uv").and_then(Json::as_array) else {
                        continue;
                    };
                    if uv.len() != 2 {
                        continue;
                    }
                    let u = uv[0].as_f64().unwrap_or(f64::NAN);
                    let v = uv[1].as_f64().unwrap_or(f64::NAN);
                    let (sw, sh) = match fo.get("uv_size").and_then(Json::as_array) {
                        Some(sz) if sz.len() == 2 => {
                            (sz[0].as_f64().unwrap_or(0.0), sz[1].as_f64().unwrap_or(0.0))
                        }
                        _ => (0.0, 0.0),
                    };
                    if !u.is_finite() || !v.is_finite() {
                        continue;
                    }
                    rects.push((
                        format!("{}:{face}", e.name),
                        [u.min(u + sw), v.min(v + sh), u.max(u + sw), v.max(v + sh)],
                    ));
                }
            }
        }
        let mut overlaps = Vec::new();
        for i in 0..rects.len() {
            for j in (i + 1)..rects.len() {
                let (na, ra) = &rects[i];
                let (nb, rb) = &rects[j];
                let ox = ra[2].min(rb[2]) - ra[0].max(rb[0]);
                let oy = ra[3].min(rb[3]) - ra[1].max(rb[1]);
                if ox > 0.01 && oy > 0.01 {
                    overlaps.push(format!("{na}↔{nb} ({ox:.1}x{oy:.1}px)"));
                }
            }
        }
        if !overlaps.is_empty() {
            let shown: Vec<String> = overlaps.iter().take(8).cloned().collect();
            let extra = if overlaps.len() > 8 {
                format!(" +{} more", overlaps.len() - 8)
            } else {
                String::new()
            };
            findings.push(Finding::new(
                "uv_overlap",
                if policy.strict_uv_overlap {
                    Severity::Error
                } else {
                    Severity::Warning
                },
                shown.join(","),
                format!(
                    "positive-area UV rectangles overlap in texture space (bleeds in-game){extra}"
                ),
            ));
        }
    }

    // ---- audit ports: box-UV fractional sizes, per-face UV stretch/mixels ----
    {
        let mut fractional_uv = Vec::new();
        let mut densities: Vec<(String, f64)> = Vec::new();
        let mut stretches = Vec::new();
        for e in &model.elements {
            if !e.visibility || e.kind != "cube" {
                continue;
            }
            let size = [
                (e.to[0] - e.from[0]).abs(),
                (e.to[1] - e.from[1]).abs(),
                (e.to[2] - e.from[2]).abs(),
            ];
            if e.box_uv {
                let frac: Vec<f64> = size
                    .iter()
                    .copied()
                    .filter(|s| *s > 1e-4 && (s - s.round()).abs() > 1e-3)
                    .collect();
                if !frac.is_empty() {
                    fractional_uv.push(format!("{}({:?})", e.name, frac));
                }
                continue; // box-UV spans mirror world dims → aspect 1 by construction
            }
            let Some(map) = e.faces.as_ref().and_then(|f| f.as_object()) else {
                continue;
            };
            for (face, val) in map {
                let Some(fo) = val.as_object() else { continue };
                let dims = match face.as_str() {
                    "north" | "south" => [size[0], size[1]],
                    "east" | "west" => [size[2], size[1]],
                    "up" | "down" => [size[0], size[2]],
                    _ => continue,
                };
                if dims[0] < 1e-3 || dims[1] < 1e-3 {
                    continue;
                }
                let (du, dv) = match (
                    fo.get("uv").and_then(Json::as_array),
                    fo.get("uv_size").and_then(Json::as_array),
                ) {
                    (Some(uv), Some(sz)) if uv.len() == 2 && sz.len() == 2 => (
                        sz[0].as_f64().unwrap_or(0.0).abs(),
                        sz[1].as_f64().unwrap_or(0.0).abs(),
                    ),
                    (Some(uv), _) if uv.len() == 4 => (
                        (uv[2].as_f64().unwrap_or(0.0) - uv[0].as_f64().unwrap_or(0.0)).abs(),
                        (uv[3].as_f64().unwrap_or(0.0) - uv[1].as_f64().unwrap_or(0.0)).abs(),
                    ),
                    _ => continue,
                };
                if du < 1e-4 || dv < 1e-4 {
                    continue;
                }
                let du_per_u = du / dims[0];
                let dv_per_v = dv / dims[1];
                let aspect = du_per_u.max(dv_per_v) / du_per_u.min(dv_per_v).max(1e-6);
                if aspect > 1.5 {
                    stretches.push(format!("{}:{face}({aspect:.2}x)", e.name));
                }
                densities.push((format!("{}:{face}", e.name), (du_per_u * dv_per_v).sqrt()));
            }
        }
        if !fractional_uv.is_empty() {
            findings.push(Finding::new(
                "box_uv_fractional",
                Severity::Warning,
                fractional_uv.join(","),
                "box-UV cube has fractional size — UV truncation causes half-pixel blur; use integer sizes".to_string(),
            ));
        }
        if !stretches.is_empty() {
            findings.push(Finding::new(
                "uv_stretch",
                Severity::Warning,
                stretches.join(","),
                "per-face UV aspect distortion >1.5x — pixels will look stretched".to_string(),
            ));
        }
        if densities.len() >= 2 {
            let mut vals: Vec<f64> = densities.iter().map(|(_, d)| *d).collect();
            vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let median = vals[vals.len() / 2];
            if median > 1e-6 {
                let outliers: Vec<String> = densities
                    .iter()
                    .filter(|(_, d)| *d / median > 1.6 || median / *d > 1.6)
                    .map(|(name, d)| format!("{name}({d:.2} vs med {median:.2})"))
                    .take(6)
                    .collect();
                if !outliers.is_empty() {
                    findings.push(Finding::new(
                        "mixel_density",
                        Severity::Warning,
                        outliers.join(","),
                        "inconsistent texel density >1.6x vs median — mixels (mixed pixel sizes)"
                            .to_string(),
                    ));
                }
            }
        }
    }

    // ---- audit port: generic naming on large models ----
    {
        let cubes: Vec<&BbElement> = model
            .elements
            .iter()
            .filter(|e| e.visibility && e.kind == "cube")
            .collect();
        if cubes.len() >= 12 {
            let generic = cubes
                .iter()
                .filter(|e| {
                    let n = e.name.to_ascii_lowercase();
                    n == "cube" || n == "element" || n.starts_with("cube.")
                })
                .count();
            if generic * 10 >= cubes.len() * 7 {
                findings.push(Finding::new(
                    "generic_naming",
                    Severity::Warning,
                    format!("{generic}/{}", cubes.len()),
                    "most cubes keep default names — name semantic parts for rigging and maintenance".to_string(),
                ));
            }
        }
    }

    // ---- animation anti-stiffness audit (clean-room ports of the
    // audit_blockbench_anim checks from kltyton's animation skill; no code
    // copied — thresholds and semantics re-derived) ----
    {
        const FPS: f64 = 20.0;
        let frame_dt = 1.0 / FPS;
        let dead_hold_sec = 4.0 * frame_dt; // >=4 frames of identical values
        let is_part = |name: &str, parts: &[&str]| -> bool {
            let lname = name.to_ascii_lowercase();
            lname.split(['_', '-', '.']).any(|p| parts.contains(&p))
        };
        let core_parts = [
            "body", "torso", "chest", "waist", "pelvis", "spine", "head", "neck",
        ];
        let anchor_parts = ["foot", "feet", "leg", "toe", "ankle", "sole", "root"];
        let num = |j: &Json| j.as_f64();
        let is_molang = |v: &[Json; 3]| v.iter().any(|j| matches!(j, Json::String(_)));
        let vec_close = |a: &[Json; 3], b: &[Json; 3], eps: f64| -> bool {
            for j in 0..3 {
                let (Some(x), Some(y)) = (num(&a[j]), num(&b[j])) else {
                    return false;
                };
                if (x - y).abs() > eps {
                    return false;
                }
            }
            true
        };
        let vec_f =
            |v: &[Json; 3]| -> Option<[f64; 3]> { Some([num(&v[0])?, num(&v[1])?, num(&v[2])?]) };

        for anim in &model.animations {
            let mut multi_kf = 0usize;
            let mut pure_linear = 0usize;
            let mut seam_report: Vec<String> = Vec::new();

            // per-bone, per-channel checks
            for (bone, kfs) in &anim.bones {
                let mut by_ch: BTreeMap<&str, Vec<&BbKeyframe>> = BTreeMap::new();
                for kf in kfs {
                    by_ch.entry(kf.channel.as_str()).or_default().push(kf);
                }
                for (ch, mut list) in by_ch {
                    list.sort_by(|a, b| {
                        a.time
                            .partial_cmp(&b.time)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    });
                    if list.is_empty() {
                        continue;
                    }
                    let molang_any = list.iter().any(|k| is_molang(&k.values));

                    // molang + spline conflict (runtime hazard)
                    for kf in &list {
                        if is_molang(&kfs_values(kf))
                            && matches!(kf.interpolation.as_str(), "catmullrom" | "bezier")
                        {
                            findings.push(Finding::new(
                                "anim_molang_curve",
                                Severity::Error,
                                format!("{}:{bone}:{ch}@{:.2}s", anim.name, kf.time),
                                "Molang expression with spline interpolation — runtime conflict/baking hazard".to_string(),
                            ));
                        }
                        if kf.interpolation == "bezier" {
                            findings.push(Finding::new(
                                "anim_bezier_export",
                                Severity::Warning,
                                format!("{}:{bone}:{ch}@{:.2}s", anim.name, kf.time),
                                "bezier keyframes degrade to linear on vanilla Bedrock 1.8.0 — approximate with sparse+dense keys".to_string(),
                            ));
                        }
                    }

                    if list.len() >= 2 {
                        multi_kf += 1;
                        let all_linear = list[..list.len() - 1]
                            .iter()
                            .all(|k| k.interpolation == "linear");
                        if all_linear && !molang_any {
                            pure_linear += 1;
                        }
                    }

                    // loop seam mismatch (loop contract pop)
                    if anim.loop_mode == "loop"
                        && anim.length > 0.0
                        && list.len() >= 2
                        && !molang_any
                    {
                        let first = list[0];
                        let last = list[list.len() - 1];
                        if first.time.abs() < 1e-3
                            && (last.time - anim.length).abs() < 1e-3
                            && !vec_close(&first.values, &last.values, 0.05)
                        {
                            seam_report.push(format!("{bone}:{ch}"));
                            findings.push(Finding::new(
                                "anim_loop_seam",
                                Severity::Error,
                                format!("{}:{bone}:{ch}", anim.name),
                                format!(
                                    "loop seam mismatch: t=0 vs t={:.2}s values differ — will pop on loop",
                                    anim.length
                                ),
                            ));
                        }
                    }

                    // dead hold: identical values across >=4 frames on non-anchor bones
                    if !is_part(bone, &anchor_parts) && list.len() >= 2 && !molang_any {
                        for w in list.windows(2) {
                            let dt = w[1].time - w[0].time;
                            if dt >= dead_hold_sec - 1e-6
                                && vec_close(&w[0].values, &w[1].values, 1e-3)
                            {
                                let is_scale_zero = ch == "scale"
                                    && vec_f(&w[0].values)
                                        .map(|v| v.iter().all(|x| x.abs() < 1e-4))
                                        .unwrap_or(false);
                                if !is_scale_zero {
                                    findings.push(Finding::new(
                                        "anim_dead_hold",
                                        Severity::Warning,
                                        format!("{}:{bone}:{ch}", anim.name),
                                        format!(
                                            "identical values held {dt:.2}s ({:.2}s->{:.2}s) — add moving-hold micro-trend, not a 3D statue freeze",
                                            w[0].time, w[1].time
                                        ),
                                    ));
                                    break;
                                }
                            }
                        }
                    }

                    // catmullrom across a flat hold bordered by motion (spline bulge)
                    if ch != "scale" && list.len() >= 3 && !molang_any {
                        for i in 0..list.len() - 1 {
                            if list[i].interpolation != "catmullrom" {
                                continue;
                            }
                            if vec_close(&list[i].values, &list[i + 1].values, 1e-3) {
                                let prev_diff =
                                    i > 0 && !vec_close(&list[i - 1].values, &list[i].values, 1e-3);
                                let next_diff = i + 2 < list.len()
                                    && !vec_close(&list[i + 1].values, &list[i + 2].values, 1e-3);
                                if prev_diff || next_diff {
                                    findings.push(Finding::new(
                                        "anim_catmull_plateau",
                                        Severity::Warning,
                                        format!("{}:{bone}:{ch}", anim.name),
                                        format!(
                                            "catmullrom across flat hold ({:.2}s->{:.2}s) bordered by motion — spline will bulge; add guard keys or use linear",
                                            list[i].time, list[i + 1].time
                                        ),
                                    ));
                                    break;
                                }
                            }
                        }
                    }

                    // scale visibility swap without step interpolation
                    if ch == "scale" && list.len() >= 2 && !molang_any {
                        for w in list.windows(2) {
                            let (Some(a), Some(b)) = (vec_f(&w[0].values), vec_f(&w[1].values))
                            else {
                                continue;
                            };
                            let m1 = a.iter().fold(0.0f64, |m, x| m.max(x.abs()));
                            let m2 = b.iter().fold(0.0f64, |m, x| m.max(x.abs()));
                            let dt = w[1].time - w[0].time;
                            if ((m1 < 0.01 && m2 >= 0.5) || (m2 < 0.01 && m1 >= 0.5))
                                && w[0].interpolation != "step"
                                && dt > frame_dt * 1.1
                            {
                                findings.push(Finding::new(
                                    "anim_scale_swap",
                                    Severity::Error,
                                    format!("{}:{bone}", anim.name),
                                    format!(
                                        "scale {m1:.2}<->{m2:.2} over {dt:.2}s with '{}' — visibility swaps must use step interpolation",
                                        w[0].interpolation
                                    ),
                                ));
                                break;
                            }
                        }
                    }

                    // single-axis core bone rotation (robotic flat torso)
                    if ch == "rotation"
                        && is_part(bone, &core_parts)
                        && list.len() >= 3
                        && !molang_any
                    {
                        let mut active = 0usize;
                        for ax in 0..3 {
                            let vals: Vec<f64> = list
                                .iter()
                                .filter_map(|k| vec_f(&k.values).map(|v| v[ax]))
                                .collect();
                            if !vals.is_empty() {
                                let lo = vals.iter().cloned().fold(f64::INFINITY, f64::min);
                                let hi = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                                if (hi - lo) > 0.5 {
                                    active += 1;
                                }
                            }
                        }
                        if active == 1 {
                            findings.push(Finding::new(
                                "anim_single_axis_core",
                                Severity::Warning,
                                format!("{}:{bone}", anim.name),
                                "core bone rotation animates only 1 Euler axis — add subtle secondary pitch/yaw/roll to cure stiffness"
                                    .to_string(),
                            ));
                        }
                    }

                    // over-keyframed dense channel (>=8 keys, >=70% gaps <=1 frame)
                    if list.len() >= 8 {
                        let dense = list
                            .windows(2)
                            .filter(|w| (w[1].time - w[0].time) <= frame_dt * 1.15)
                            .count();
                        if dense * 10 >= (list.len() - 1) * 7 {
                            findings.push(Finding::new(
                                "anim_dense_keys",
                                Severity::Warning,
                                format!("{}:{bone}:{ch}", anim.name),
                                format!(
                                    "{} keys with {dense}/{} gaps <=1 frame — prune non-extreme keys so spacing stays editable",
                                    list.len(),
                                    list.len() - 1
                                ),
                            ));
                        }
                    }
                }
            }

            // linear overuse at animation level (robotic constant-speed drift)
            if multi_kf >= 3 && pure_linear * 4 >= multi_kf * 3 {
                findings.push(Finding::new(
                    "anim_linear_overuse",
                    Severity::Warning,
                    anim.name.clone(),
                    format!(
                        "{pure_linear}/{multi_kf} animated channels are pure linear — use step for blocking, catmullrom for organic motion"
                    ),
                ));
            }
            let _ = &seam_report; // details already pushed per channel

            // twinning: symmetric left/right pairs sharing rotation timestamps
            let bone_names: Vec<&String> = anim.bones.keys().collect();
            let mut seen_pairs: BTreeSet<(String, String)> = BTreeSet::new();
            for b in &bone_names {
                let cand = symmetric_mate(b);
                if let Some(mate) = cand {
                    if !anim.bones.contains_key(&mate) {
                        continue;
                    }
                    let key = if b.as_str() < mate.as_str() {
                        ((*b).clone(), mate.clone())
                    } else {
                        (mate.clone(), (*b).clone())
                    };
                    if !seen_pairs.insert(key) {
                        continue;
                    }
                    let lrot: Vec<&BbKeyframe> = anim.bones[*b]
                        .iter()
                        .filter(|k| k.channel == "rotation")
                        .collect();
                    let rrot: Vec<&BbKeyframe> = anim.bones[&mate]
                        .iter()
                        .filter(|k| k.channel == "rotation")
                        .collect();
                    if lrot.len() >= 3 && rrot.len() >= 3 {
                        let lt: BTreeSet<i64> = lrot
                            .iter()
                            .map(|k| (k.time * 1000.0).round() as i64)
                            .collect();
                        let rt: BTreeSet<i64> = rrot
                            .iter()
                            .map(|k| (k.time * 1000.0).round() as i64)
                            .collect();
                        let common = lt.intersection(&rt).count();
                        let denom = lt.len().max(rt.len());
                        if denom > 0 && common * 100 >= denom * 85 {
                            findings.push(Finding::new(
                                "anim_twinned_sync",
                                Severity::Warning,
                                format!("{}:{b}<->{mate}", anim.name),
                                format!(
                                    "symmetric pair shares {common}/{denom} identical rotation timestamps — stagger one side 0.08-0.12s unless symmetry is deliberate"
                                ),
                            ));
                        }
                    }
                }
            }
        }
    }

    if model
        .elements
        .iter()
        .all(|e| e.kind == "locator" || !e.visibility)
    {
        findings.push(Finding::new(
            "empty_model",
            Severity::Error,
            "-",
            "no visible cubes — nothing to pack".to_string(),
        ));
    }

    let ready_for_pack =
        !findings.iter().any(|f| f.severity == Severity::Error) && errors.is_empty();
    let not_checked = vec![
        if policy.sample_animations {
            format!(
                "pose sampling ({} time-sample(s)): rotation + position channels, linear interp, additive-to-rest convention — easing curves, interpolation modes beyond linear (e.g. catmullrom) and root motion not_checked",
                pose_samples_checked
            )
        } else {
            "animated_pose_sampling: disabled by policy (sample_animations=false)".to_string()
        },
        "visual/in-game: not_checked — structural checks only; use the offline viewer for texture/animation sign-off".to_string(),
    ];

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
        findings,
        ready_for_pack,
        not_checked,
        policy: policy.describe(),
        pose_samples_checked,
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
    element_world_obb_ex(el, bone_map, &BTreeMap::new(), &BTreeMap::new())
}

/// `anim_rot` overrides bone rest rotations (total = rest + sampled delta);
/// `anim_pos` adds bone-local position deltas (relative-to-rest convention).
fn element_world_obb_ex(
    el: &BbElement,
    bone_map: &BTreeMap<&str, &BbBone>,
    anim_rot: &BTreeMap<String, Vec3>,
    anim_pos: &BTreeMap<String, Vec3>,
) -> Obb3 {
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
            let total = anim_rot.get(bname).copied().unwrap_or(bone.rotation);
            if !is_zero_rot(&total) {
                let brot = rot_zyx(total);
                center = add(bone.origin, mat_vec(&brot, sub(center, bone.origin)));
                axes = mat_mul(&brot, &axes);
            }
            if let Some(delta) = anim_pos.get(bname) {
                // Position channel: bone-local offset applied after this bone's
                // rotation, before ancestor rotations (relative-to-rest).
                center = add(center, *delta);
            }
            cur = bone.parent.as_deref();
        } else {
            break;
        }
    }

    Obb3 { center, axes, half }
}

/// Box-UV face rectangles (Blockbench layout — same formulas as
/// forge/src/uvx.rs::default_faces). Rect = [x1,y1,x2,y2].
fn box_uv_faces(el: &BbElement) -> Vec<(&'static str, [f64; 4])> {
    let r = |v: f64| (v.abs().round() as i64).max(1) as f64;
    let (w, h, d) = (
        r(el.to[0] - el.from[0]),
        r(el.to[1] - el.from[1]),
        r(el.to[2] - el.from[2]),
    );
    let (u0, v0) = (el.uv_offset[0], el.uv_offset[1]);
    vec![
        ("north", [u0 + d, v0 + d, u0 + d + w, v0 + d + h]),
        ("east", [u0, v0 + d, u0 + d, v0 + d + h]),
        (
            "south",
            [u0 + d * 2.0 + w, v0 + d, u0 + d * 2.0 + w * 2.0, v0 + d + h],
        ),
        ("west", [u0 + d + w, v0 + d, u0 + d * 2.0 + w, v0 + d + h]),
        ("up", [u0 + d, v0, u0 + d + w, v0 + d]),
        ("down", [u0 + d + w, v0, u0 + d + 2.0 * w, v0 + d]),
    ]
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

    fn cube(name: &str, from: Vec3, to: Vec3) -> crate::bbmodel::BbElement {
        crate::bbmodel::BbElement {
            uuid: format!("u-{name}"),
            kind: "cube".into(),
            name: name.into(),
            parent_bone: Some("root".into()),
            from,
            to,
            origin: [0.0; 3],
            rotation: [0.0; 3],
            inflate: 0.0,
            mirror_uv: false,
            box_uv: true,
            uv_offset: [0.0, 0.0],
            faces: None,
            visibility: true,
        }
    }

    fn root_bone() -> crate::bbmodel::BbBone {
        crate::bbmodel::BbBone {
            uuid: "b1".into(),
            name: "root".into(),
            parent: None,
            origin: [0.0; 3],
            rotation: [0.0; 3],
            mirror_uv: false,
            visibility: true,
        }
    }

    fn model(elements: Vec<crate::bbmodel::BbElement>) -> crate::bbmodel::BbModel {
        crate::bbmodel::BbModel {
            name: "t".into(),
            model_format: "bedrock".into(),
            model_identifier: "geometry.t".into(),
            tex_width: 64,
            tex_height: 64,
            bones: vec![root_bone()],
            elements,
            textures: vec![crate::bbmodel::BbTexture {
                png_bytes: vec![0x89, b'P', b'N', b'G'],
            }],
            animations: vec![],
            duplicate_uuids: vec![],
            orphan_outliner_refs: vec![],
        }
    }

    fn has_finding(r: &ValidationReport, id: &str, sev: Severity) -> bool {
        r.findings.iter().any(|f| f.id == id && f.severity == sev)
    }

    #[test]
    fn ready_for_pack_clean_grounded_model() {
        let m = model(vec![cube("body", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0])]);
        let r = validate_bbmodel(&m);
        assert!(r.is_valid());
        assert!(r.ready_for_pack, "findings: {:?}", r.findings);
        assert!(!r.not_checked.is_empty(), "must state what was not checked");
    }

    fn anim_model(
        anim: crate::bbmodel::BbAnimation,
        extra_bones: &[&str],
    ) -> crate::bbmodel::BbModel {
        use crate::bbmodel::BbBone;
        let mut m = model(vec![cube("body", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0])]);
        for (i, name) in extra_bones.iter().enumerate() {
            m.bones.push(BbBone {
                uuid: format!("bx{i}"),
                name: (*name).into(),
                parent: Some("root".into()),
                origin: [0.0; 3],
                rotation: [0.0; 3],
                mirror_uv: false,
                visibility: true,
            });
        }
        m.animations.push(anim);
        m
    }

    fn kf(channel: &str, time: f64, v: [f64; 3], interp: &str) -> crate::bbmodel::BbKeyframe {
        crate::bbmodel::BbKeyframe {
            channel: channel.into(),
            time,
            values: [Json::Number(v[0]), Json::Number(v[1]), Json::Number(v[2])],
            interpolation: interp.into(),
        }
    }

    #[test]
    fn anim_loop_seam_blocks_pack() {
        use crate::bbmodel::BbAnimation;
        use std::collections::BTreeMap;
        let anim = BbAnimation {
            name: "animation.t.walk".into(),
            loop_mode: "loop".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "root".to_string(),
                vec![
                    kf("rotation", 0.0, [0.0, 0.0, 0.0], "linear"),
                    kf("rotation", 1.0, [10.0, 0.0, 0.0], "linear"),
                ],
            )]),
        };
        let m = anim_model(anim, &[]);
        let r = validate_bbmodel(&m);
        assert!(
            has_finding(&r, "anim_loop_seam", Severity::Error),
            "findings: {:?}",
            r.findings
        );
        assert!(!r.ready_for_pack, "loop seam pop must block pack");
    }

    #[test]
    fn anim_antistiffness_checks_warn_not_block() {
        use crate::bbmodel::BbAnimation;
        use std::collections::BTreeMap;
        // body: dead hold (t0==t0.2) + single-axis rotation
        // arm_left/arm_right: identical rotation timestamps (twinning)
        // tail: 8 keys, gaps <= 1 frame (dense)
        // all linear, 4 multi-key channels -> linear overuse
        let anim = BbAnimation {
            name: "animation.t.idle".into(),
            loop_mode: "once".into(),
            length: 1.0,
            bones: BTreeMap::from([
                (
                    "body".to_string(),
                    vec![
                        kf("rotation", 0.0, [0.0, 0.0, 0.0], "linear"),
                        kf("rotation", 0.2, [0.0, 0.0, 0.0], "linear"),
                        kf("rotation", 1.0, [10.0, 0.0, 0.0], "linear"),
                    ],
                ),
                (
                    "arm_left".to_string(),
                    vec![
                        kf("rotation", 0.0, [0.0, 0.0, 30.0], "linear"),
                        kf("rotation", 0.5, [0.0, 0.0, -30.0], "linear"),
                        kf("rotation", 1.0, [0.0, 0.0, 30.0], "linear"),
                    ],
                ),
                (
                    "arm_right".to_string(),
                    vec![
                        kf("rotation", 0.0, [0.0, 0.0, -30.0], "linear"),
                        kf("rotation", 0.5, [0.0, 0.0, 30.0], "linear"),
                        kf("rotation", 1.0, [0.0, 0.0, -30.0], "linear"),
                    ],
                ),
                (
                    "tail".to_string(),
                    (0..8)
                        .map(|i| kf("position", i as f64 * 0.05, [i as f64, 0.0, 0.0], "linear"))
                        .collect(),
                ),
            ]),
        };
        let m = anim_model(anim, &["body", "arm_left", "arm_right", "tail"]);
        let r = validate_bbmodel(&m);
        for id in [
            "anim_dead_hold",
            "anim_single_axis_core",
            "anim_twinned_sync",
            "anim_dense_keys",
            "anim_linear_overuse",
        ] {
            assert!(
                r.findings
                    .iter()
                    .any(|f| f.id == id && f.severity == Severity::Warning),
                "missing warning {id}: {:?}",
                r.findings
            );
        }
        assert!(
            r.ready_for_pack,
            "anti-stiffness findings are warnings by default: {:?}",
            r.findings
        );
    }

    #[test]
    fn anim_scale_swap_molang_and_bezier() {
        use crate::bbmodel::BbAnimation;
        use std::collections::BTreeMap;
        let mut molang = kf("rotation", 0.5, [0.0, 0.0, 0.0], "catmullrom");
        molang.values[0] = Json::String("q.anim_time * 10".into());
        let anim = BbAnimation {
            name: "animation.t.swap".into(),
            loop_mode: "once".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "gear".to_string(),
                vec![
                    kf("scale", 0.0, [1.0, 1.0, 1.0], "linear"),
                    kf("scale", 0.5, [0.0, 0.0, 0.0], "linear"),
                    kf("rotation", 0.0, [0.0, 0.0, 0.0], "bezier"),
                    molang,
                ],
            )]),
        };
        let m = anim_model(anim, &["gear"]);
        let r = validate_bbmodel(&m);
        assert!(
            has_finding(&r, "anim_scale_swap", Severity::Error),
            "findings: {:?}",
            r.findings
        );
        assert!(
            has_finding(&r, "anim_molang_curve", Severity::Error),
            "findings: {:?}",
            r.findings
        );
        assert!(
            r.findings
                .iter()
                .any(|f| f.id == "anim_bezier_export" && f.severity == Severity::Warning),
            "findings: {:?}",
            r.findings
        );
        assert!(!r.ready_for_pack, "scale swap + molang curve are errors");
    }

    #[test]
    fn dup_bone_name_blocks_pack() {
        let mut m = model(vec![cube("body", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0])]);
        let mut twin = root_bone();
        twin.uuid = "b2".into();
        m.bones.push(twin); // second bone also named "root"
        let r = validate_bbmodel(&m);
        assert!(
            has_finding(&r, "dup_bone_name", Severity::Error),
            "findings: {:?}",
            r.findings
        );
        assert!(!r.ready_for_pack, "duplicate bone names must block pack");
    }

    #[test]
    fn box_uv_fractional_and_generic_naming_warn() {
        let mut elements = Vec::new();
        // one fractional-size cube among >=12 generically named cubes
        elements.push(cube("cube", [0.0, 0.0, 0.0], [1.5, 2.0, 2.0]));
        for i in 1..12 {
            let x = (i as f64) * 4.0;
            elements.push(cube("cube", [x, 0.0, 0.0], [x + 2.0, 2.0, 2.0]));
        }
        let m = model(elements);
        let r = validate_bbmodel(&m);
        assert!(
            has_finding(&r, "box_uv_fractional", Severity::Warning),
            "findings: {:?}",
            r.findings
        );
        assert!(
            has_finding(&r, "generic_naming", Severity::Warning),
            "findings: {:?}",
            r.findings
        );
        assert!(
            r.ready_for_pack,
            "warnings must not block by default: {:?}",
            r.findings
        );
    }

    #[test]
    fn per_face_uv_stretch_and_mixel_density_warn() {
        fn face_cube(
            name: &str,
            from: Vec3,
            to: Vec3,
            uv: Vec<f64>,
            uv_size: Vec<f64>,
        ) -> crate::bbmodel::BbElement {
            let mut e = cube(name, from, to);
            e.box_uv = false;
            let mut north = crate::json::Json::object();
            north.insert(
                "uv",
                crate::json::Json::Array(uv.into_iter().map(crate::json::Json::Number).collect()),
            );
            north.insert(
                "uv_size",
                crate::json::Json::Array(
                    uv_size.into_iter().map(crate::json::Json::Number).collect(),
                ),
            );
            let mut faces = crate::json::Json::object();
            faces.insert("north", north);
            e.faces = Some(faces);
            e
        }
        // cube A: 4x4 world face, 2x2 uv → density 0.5
        // cube B: 4x4 world face, 8x2 uv → density sqrt(2*0.5)=1.0, aspect 4x
        let m = model(vec![
            face_cube(
                "a",
                [0.0, 0.0, 0.0],
                [4.0, 4.0, 4.0],
                vec![0.0, 0.0],
                vec![2.0, 2.0],
            ),
            face_cube(
                "b",
                [8.0, 0.0, 0.0],
                [12.0, 4.0, 4.0],
                vec![0.0, 0.0],
                vec![8.0, 2.0],
            ),
        ]);
        let r = validate_bbmodel(&m);
        assert!(
            has_finding(&r, "uv_stretch", Severity::Warning),
            "findings: {:?}",
            r.findings
        );
        assert!(
            has_finding(&r, "mixel_density", Severity::Warning),
            "findings: {:?}",
            r.findings
        );
        assert!(
            r.ready_for_pack,
            "warnings must not block: {:?}",
            r.findings
        );
    }

    #[test]
    fn empty_model_never_ready() {
        let m = model(vec![]);
        let r = validate_bbmodel(&m);
        assert!(!r.ready_for_pack, "empty model must not pass the gate");
        assert!(has_finding(&r, "empty_model", Severity::Error));
    }

    #[test]
    fn ground_policy_gates_floating_entities() {
        let m = model(vec![cube("body", [0.0, 10.0, 0.0], [4.0, 14.0, 4.0])]);
        let strict = validate_bbmodel(&m);
        assert!(
            !strict.ready_for_pack,
            "floating model fails grounded policy"
        );
        assert!(has_finding(&strict, "ground_deviation", Severity::Error));

        let floating = PackPolicy {
            ground: GroundPolicy::Floating,
            ..PackPolicy::default()
        };
        let r = validate_bbmodel_with_policy(&m, &floating);
        assert!(
            r.ready_for_pack,
            "floating policy must accept it: {:?}",
            r.findings
        );
        assert!(has_finding(&r, "ground_deviation", Severity::Info));
        assert!(r.policy.contains("Floating"));
    }

    #[test]
    fn obb_overlap_policy_controls_gate() {
        let m = model(vec![
            cube("a", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0]),
            cube("b", [2.0, 0.0, 0.0], [6.0, 4.0, 4.0]),
        ]);
        let strict = validate_bbmodel(&m);
        assert!(!strict.ready_for_pack, "overlap must block by default");
        assert!(has_finding(&strict, "obb_overlap", Severity::Error));

        let allow = PackPolicy {
            allow_obb_overlap: true,
            ..PackPolicy::default()
        };
        let r = validate_bbmodel_with_policy(&m, &allow);
        assert!(
            r.ready_for_pack,
            "allowed overlap must pass: {:?}",
            r.findings
        );
        assert!(has_finding(&r, "obb_overlap", Severity::Warning));
    }

    #[test]
    fn uv_out_of_bounds_blocks() {
        let mut c = cube("body", [0.0, 0.0, 0.0], [40.0, 40.0, 4.0]);
        c.uv_offset = [60.0, 60.0]; // footprint far exceeds 64x64
        let r = validate_bbmodel(&model(vec![c]));
        assert!(!r.ready_for_pack);
        assert!(has_finding(&r, "uv_out_of_bounds", Severity::Error));
    }

    #[test]
    fn non_finite_blocks() {
        let mut c = cube("body", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
        c.from[1] = f64::NAN;
        let r = validate_bbmodel(&model(vec![c]));
        assert!(!r.ready_for_pack);
        assert!(has_finding(&r, "non_finite", Severity::Error));
    }

    #[test]
    fn strict_zfight_is_optional() {
        // two cubes sharing a face plane with equal inflate
        let m = model(vec![
            cube("a", [0.0, 0.0, 0.0], [4.0, 4.0, 4.0]),
            cube("b", [1.0, 4.0, 1.0], [3.0, 8.0, 3.0]),
        ]);
        let r = validate_bbmodel(&m);
        let has_z = r.findings.iter().any(|f| f.id == "zfight_coplanar");
        if has_z {
            assert!(r.ready_for_pack, "z-fight is warning-only by default");
            let strict = PackPolicy {
                strict_zfight: true,
                ..PackPolicy::default()
            };
            let r2 = validate_bbmodel_with_policy(&m, &strict);
            assert!(!r2.ready_for_pack, "strict_zfight must block");
        }
    }

    #[test]
    fn pose_sampling_catches_mid_anim_collision() {
        use crate::bbmodel::{BbAnimation, BbKeyframe};
        use std::collections::BTreeMap;
        // rest pose: body x0..3, arm x5..6 — a safe gap; both grounded.
        let body = cube("body", [0.0, 0.0, 0.0], [3.0, 4.0, 2.0]);
        let mut arm = cube("arm", [5.0, 0.0, 0.0], [6.0, 4.0, 2.0]);
        arm.parent_bone = Some("arm_b".into());
        let mut m = model(vec![body, arm]);
        m.bones.push(crate::bbmodel::BbBone {
            uuid: "b2".into(),
            name: "arm_b".into(),
            parent: Some("root".into()),
            origin: [4.0, 2.0, 0.0],
            rotation: [0.0; 3],
            mirror_uv: false,
            visibility: true,
        });
        // swing the arm -90° about Z at t=1 → sweeps into the body
        m.animations.push(BbAnimation {
            name: "animation.t.swing".into(),
            loop_mode: "loop".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "arm_b".to_string(),
                vec![BbKeyframe {
                    channel: "rotation".into(),
                    time: 1.0,
                    values: [Json::Number(0.0), Json::Number(0.0), Json::Number(-90.0)],
                    interpolation: "linear".into(),
                }],
            )]),
        });

        // rest pose is fine; sampling off keeps it that way
        let rest = validate_bbmodel_with_policy(
            &m,
            &PackPolicy {
                sample_animations: false,
                ..PackPolicy::default()
            },
        );
        assert!(
            rest.ready_for_pack,
            "rest pose must be safe: {:?}",
            rest.findings
        );
        assert_eq!(rest.pose_samples_checked, 0);

        // default policy samples poses and catches the swing
        let r = validate_bbmodel(&m);
        assert!(r.pose_samples_checked > 0, "must report samples checked");
        let hit = r
            .findings
            .iter()
            .find(|f| f.id == "anim_pose_overlap")
            .unwrap_or_else(|| panic!("pose overlap missed; findings: {:?}", r.findings));
        assert!(
            hit.detail.contains("t="),
            "evidence must carry time: {}",
            hit.detail
        );
        assert!(!r.ready_for_pack);
    }

    #[test]
    fn uv_overlap_warned_by_default_strict_blocks() {
        // two grounded, non-touching cubes sharing the same box-UV offset
        let a = cube("a", [0.0, 0.0, 0.0], [2.0, 4.0, 2.0]);
        let b = cube("b", [4.0, 0.0, 0.0], [6.0, 4.0, 2.0]);
        let m = model(vec![a, b]);

        let r = validate_bbmodel(&m);
        let f = r
            .findings
            .iter()
            .find(|f| f.id == "uv_overlap")
            .unwrap_or_else(|| panic!("overlap must be found: {:?}", r.findings));
        assert!(matches!(f.severity, Severity::Warning), "default must warn");
        assert!(r.ready_for_pack, "warning must not block: {:?}", r.findings);

        // offset moved apart → clean
        let mut b2 = cube("b", [4.0, 0.0, 0.0], [6.0, 4.0, 2.0]);
        b2.uv_offset = [16.0, 0.0];
        let r2 = validate_bbmodel(&model(vec![
            cube("a", [0.0, 0.0, 0.0], [2.0, 4.0, 2.0]),
            b2,
        ]));
        assert!(
            !r2.findings.iter().any(|f| f.id == "uv_overlap"),
            "disjoint UVs must be clean: {:?}",
            r2.findings
        );

        // strict policy promotes to error → blocks ready_for_pack
        let r3 = validate_bbmodel_with_policy(
            &m,
            &PackPolicy {
                strict_uv_overlap: true,
                ..PackPolicy::default()
            },
        );
        assert!(!r3.ready_for_pack);
        assert!(r3
            .findings
            .iter()
            .any(|f| f.id == "uv_overlap" && matches!(f.severity, Severity::Error)));
    }

    #[test]
    fn pose_position_channel_collision() {
        use crate::bbmodel::{BbAnimation, BbKeyframe};
        use std::collections::BTreeMap;
        // rest: body x0..3, arm x5..6 (safe gap). Position keyframes slide
        // the arm -3 on X at t=1 → penetrates the body mid-animation.
        // loop_mode "once": a loop would legitimately fail anim_loop_seam
        // (t=0 and t=1 values differ) — this fixture is a one-shot slide.
        let body = cube("body", [0.0, 0.0, 0.0], [3.0, 4.0, 2.0]);
        let mut arm = cube("arm", [5.0, 0.0, 0.0], [6.0, 4.0, 2.0]);
        arm.parent_bone = Some("arm_b".into());
        let mut m = model(vec![body, arm]);
        m.bones.push(crate::bbmodel::BbBone {
            uuid: "b2".into(),
            name: "arm_b".into(),
            parent: Some("root".into()),
            origin: [4.0, 2.0, 0.0],
            rotation: [0.0; 3],
            mirror_uv: false,
            visibility: true,
        });
        m.animations.push(BbAnimation {
            name: "animation.t.slide".into(),
            loop_mode: "once".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "arm_b".to_string(),
                vec![
                    BbKeyframe {
                        channel: "position".into(),
                        time: 0.0,
                        values: [Json::Number(0.0), Json::Number(0.0), Json::Number(0.0)],
                        interpolation: "linear".into(),
                    },
                    BbKeyframe {
                        channel: "position".into(),
                        time: 1.0,
                        values: [Json::Number(-3.0), Json::Number(0.0), Json::Number(0.0)],
                        interpolation: "linear".into(),
                    },
                ],
            )]),
        });

        let rest = validate_bbmodel_with_policy(
            &m,
            &PackPolicy {
                sample_animations: false,
                ..PackPolicy::default()
            },
        );
        assert!(
            rest.ready_for_pack,
            "rest pose must be safe: {:?}",
            rest.findings
        );

        let r = validate_bbmodel(&m);
        assert!(r.pose_samples_checked > 0);
        let hit = r
            .findings
            .iter()
            .find(|f| f.id == "anim_pose_overlap")
            .unwrap_or_else(|| panic!("position-slide collision missed: {:?}", r.findings));
        assert!(hit.detail.contains("t="), "time evidence: {}", hit.detail);
        assert!(!r.ready_for_pack);
    }
}
