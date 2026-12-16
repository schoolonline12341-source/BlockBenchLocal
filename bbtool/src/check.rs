use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use crate::json::{self, Json};
use crate::zip_archive;

#[derive(Clone, Debug)]
pub struct CheckReport {
    pub target: String,
    pub kind: String,
    pub checks_passed: usize,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
}

impl CheckReport {
    pub fn new(target: impl Into<String>, kind: impl Into<String>) -> Self {
        Self {
            target: target.into(),
            kind: kind.into(),
            checks_passed: 0,
            warnings: Vec::new(),
            errors: Vec::new(),
        }
    }

    pub fn ok(&self) -> bool {
        self.errors.is_empty()
    }

    pub fn to_json(&self) -> Json {
        let mut obj = Json::object();
        obj.insert("ok", Json::Bool(self.ok()));
        obj.insert("target", Json::String(self.target.clone()));
        obj.insert("kind", Json::String(self.kind.clone()));
        obj.insert("checks_passed", Json::Number(self.checks_passed as f64));
        obj.insert(
            "warnings",
            Json::Array(self.warnings.iter().cloned().map(Json::String).collect()),
        );
        obj.insert(
            "errors",
            Json::Array(self.errors.iter().cloned().map(Json::String).collect()),
        );
        obj
    }
}

pub fn check_path(path: &Path) -> Result<CheckReport, String> {
    let display = path.display().to_string();
    if !path.exists() {
        return Err(format!("path does not exist: {display}"));
    }

    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if name.ends_with(".mcaddon") || name.ends_with(".zip") {
        let raw = fs::read(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport::new(display, "mcaddon");
        check_mcaddon_bytes(&raw, &mut report);
        return Ok(report);
    }

    if name.ends_with(".geo.json") {
        let text = fs::read_to_string(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport::new(display, "bedrock_geo");
        match json::parse(&text) {
            Ok(doc) => check_geo_doc(&doc, &mut report),
            Err(e) => report.errors.push(format!("invalid JSON: {e}")),
        }
        return Ok(report);
    }

    if name.ends_with(".animation.json") {
        let text = fs::read_to_string(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport::new(display, "bedrock_animation");
        match json::parse(&text) {
            Ok(doc) => check_animation_doc(&doc, &mut report),
            Err(e) => report.errors.push(format!("invalid JSON: {e}")),
        }
        return Ok(report);
    }

    if name.ends_with(".png") {
        let raw = fs::read(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport::new(display.clone(), "png_texture");
        inspect_png_texture(&raw, &display, &mut report);
        return Ok(report);
    }

    Err(format!(
        "unsupported check target {display} (expected .mcaddon, .geo.json, .animation.json, or .png)"
    ))
}

pub fn check_mcaddon_bytes(raw: &[u8], report: &mut CheckReport) {
    let outer = match zip_archive::read_zip(raw) {
        Ok(m) => {
            report.checks_passed += 1;
            m
        }
        Err(e) => {
            report
                .errors
                .push(format!("invalid .mcaddon ZIP container: {e}"));
            return;
        }
    };

    let (rp_files, bp_files) = match extract_rp_and_bp(&outer) {
        Ok(pair) => {
            report.checks_passed += 1;
            pair
        }
        Err(e) => {
            report.errors.push(e);
            return;
        }
    };

    // Parse & verify manifests
    let rp_manifest = match parse_pack_json(&rp_files, "manifest.json", "RP", report) {
        Some(m) => m,
        None => return,
    };
    let bp_manifest = match parse_pack_json(&bp_files, "manifest.json", "BP", report) {
        Some(m) => m,
        None => return,
    };

    let mut seen_uuids = BTreeSet::new();
    let rp_hdr_uuid = extract_manifest_uuid(&rp_manifest, "RP header", &mut seen_uuids, report);
    let _rp_mod_uuid = extract_module_uuid(&rp_manifest, "RP module", &mut seen_uuids, report);
    let _bp_hdr_uuid = extract_manifest_uuid(&bp_manifest, "BP header", &mut seen_uuids, report);
    let _bp_mod_uuid = extract_module_uuid(&bp_manifest, "BP module", &mut seen_uuids, report);

    if let Some(rp_u) = &rp_hdr_uuid {
        let deps = bp_manifest
            .get("dependencies")
            .and_then(Json::as_array)
            .unwrap_or(&[]);
        let linked = deps
            .iter()
            .filter_map(|d| d.get("uuid").and_then(Json::as_str))
            .any(|u| u == rp_u);
        if linked {
            report.checks_passed += 1;
        } else {
            report.errors.push(
                "Behavior Pack manifest missing dependency on Resource Pack header UUID".into(),
            );
        }
    }

    // Collect geometries, animations, render controllers in RP
    let mut geometries = BTreeSet::new();
    let mut animations = BTreeSet::new();
    let mut render_controllers = BTreeSet::new();

    for (path, bytes) in &rp_files {
        if path.ends_with(".geo.json") {
            if let Some(doc) = parse_bytes_json(bytes, path, report) {
                check_geo_doc(&doc, report);
                if let Some(arr) = doc.get("minecraft:geometry").and_then(Json::as_array) {
                    for g in arr {
                        if let Some(id) = g
                            .get("description")
                            .and_then(|d| d.get("identifier"))
                            .and_then(Json::as_str)
                        {
                            geometries.insert(id.to_string());
                        }
                    }
                }
            }
        } else if path.ends_with(".animation.json") {
            if let Some(doc) = parse_bytes_json(bytes, path, report) {
                check_animation_doc(&doc, report);
                if let Some(anims) = doc.get("animations").and_then(Json::as_object) {
                    for k in anims.keys() {
                        animations.insert(k.clone());
                    }
                }
            }
        } else if path.ends_with(".render_controllers.json") {
            if let Some(doc) = parse_bytes_json(bytes, path, report) {
                if let Some(rcs) = doc.get("render_controllers").and_then(Json::as_object) {
                    for k in rcs.keys() {
                        render_controllers.insert(k.clone());
                    }
                }
            }
        }
    }

    // Client & Server Entity cross-checks
    let client_entity = rp_files
        .iter()
        .find(|(k, _)| k.starts_with("entity/") && k.ends_with(".json"))
        .and_then(|(k, v)| parse_bytes_json(v, k, report));
    let server_entity = bp_files
        .iter()
        .find(|(k, _)| k.starts_with("entities/") && k.ends_with(".json"))
        .and_then(|(k, v)| parse_bytes_json(v, k, report));

    let (Some(ce_doc), Some(se_doc)) = (client_entity, server_entity) else {
        report
            .errors
            .push("missing RP entity/*.json or BP entities/*.json definition".into());
        return;
    };

    let ce_desc = ce_doc
        .get("minecraft:client_entity")
        .and_then(|c| c.get("description"));
    let se_desc = se_doc
        .get("minecraft:entity")
        .and_then(|e| e.get("description"));

    let (Some(ce), Some(se)) = (ce_desc, se_desc) else {
        report
            .errors
            .push("malformed client_entity or server entity description".into());
        return;
    };

    let ce_id = ce.get("identifier").and_then(Json::as_str).unwrap_or("");
    let se_id = se.get("identifier").and_then(Json::as_str).unwrap_or("");
    if !ce_id.is_empty() && ce_id == se_id && ce_id.contains(':') {
        report.checks_passed += 1;
    } else {
        report.errors.push(format!(
            "entity identifier mismatch or missing namespace: RP={ce_id:?} vs BP={se_id:?}"
        ));
    }

    // Check geometry refs
    if let Some(geo_map) = ce.get("geometry").and_then(Json::as_object) {
        for geo_id_val in geo_map.values() {
            let gid = geo_id_val.as_str().unwrap_or("");
            if geometries.contains(gid) {
                report.checks_passed += 1;
            } else {
                report
                    .errors
                    .push(format!("client entity references missing geometry {gid:?}"));
            }
        }
    }

    // Check texture refs + PNG IHDR/IDAT pixel decode & flat-color hint
    if let Some(tex_map) = ce.get("textures").and_then(Json::as_object) {
        for tex_val in tex_map.values() {
            let tref = tex_val.as_str().unwrap_or("");
            let png_key = if tref.ends_with(".png") {
                tref.to_string()
            } else {
                format!("{tref}.png")
            };
            match rp_files.get(&png_key) {
                Some(png_bytes) => inspect_png_texture(png_bytes, &png_key, report),
                None => {
                    report
                        .errors
                        .push(format!("referenced texture missing from RP: {png_key}"));
                }
            }
        }
    }

    // Check animation refs
    if let Some(anim_map) = ce.get("animations").and_then(Json::as_object) {
        for anim_val in anim_map.values() {
            let aid = anim_val.as_str().unwrap_or("");
            if animations.contains(aid) {
                report.checks_passed += 1;
            } else {
                report
                    .errors
                    .push(format!("referenced animation {aid:?} missing from RP"));
            }
        }
    }

    // Check render controller refs
    if let Some(rc_arr) = ce.get("render_controllers").and_then(Json::as_array) {
        for rc_entry in rc_arr {
            let rc_id = match rc_entry {
                Json::String(s) => s.as_str(),
                Json::Object(m) => m.keys().next().map(String::as_str).unwrap_or(""),
                _ => "",
            };
            if render_controllers.contains(rc_id) {
                report.checks_passed += 1;
            } else {
                report.errors.push(format!(
                    "referenced render controller {rc_id:?} missing from RP"
                ));
            }
        }
    }
}

type PackFilePair = (BTreeMap<String, Vec<u8>>, BTreeMap<String, Vec<u8>>);

fn extract_rp_and_bp(outer: &BTreeMap<String, Vec<u8>>) -> Result<PackFilePair, String> {
    // Layout 1: nested *_RP.mcpack and *_BP.mcpack archives
    let rp_mcpack = outer
        .iter()
        .find(|(k, _)| k.to_ascii_lowercase().ends_with("_rp.mcpack"));
    let bp_mcpack = outer
        .iter()
        .find(|(k, _)| k.to_ascii_lowercase().ends_with("_bp.mcpack"));
    if let (Some((_, rp_bytes)), Some((_, bp_bytes))) = (rp_mcpack, bp_mcpack) {
        let rp = zip_archive::read_zip(rp_bytes)
            .map_err(|e| format!("corrupt Resource Pack .mcpack: {e}"))?;
        let bp = zip_archive::read_zip(bp_bytes)
            .map_err(|e| format!("corrupt Behavior Pack .mcpack: {e}"))?;
        return Ok((rp, bp));
    }

    // Layout 2: subfolder *_RP/... and *_BP/... entries inside .mcaddon
    let mut rp = BTreeMap::new();
    let mut bp = BTreeMap::new();
    for (k, v) in outer {
        if let Some((folder, rest)) = k.split_once('/') {
            let lower = folder.to_ascii_lowercase();
            if lower.ends_with("_rp") || lower == "rp" || lower.contains("resource") {
                rp.insert(rest.to_string(), v.clone());
            } else if lower.ends_with("_bp") || lower == "bp" || lower.contains("behavior") {
                bp.insert(rest.to_string(), v.clone());
            }
        }
    }
    if !rp.is_empty() && !bp.is_empty() {
        return Ok((rp, bp));
    }

    Err(
        "archive must contain both Resource Pack (*_RP.mcpack or *_RP/) and Behavior Pack (*_BP.mcpack or *_BP/)"
            .into(),
    )
}

pub fn check_geo_doc(doc: &Json, report: &mut CheckReport) {
    let fv = doc
        .get("format_version")
        .and_then(Json::as_str)
        .unwrap_or("");
    if fv == "1.12.0" || fv == "1.16.0" || fv == "1.21.0" {
        report.checks_passed += 1;
    } else {
        report
            .errors
            .push(format!("unexpected Bedrock geometry format_version {fv:?}"));
    }

    let Some(geos) = doc.get("minecraft:geometry").and_then(Json::as_array) else {
        report
            .errors
            .push("missing minecraft:geometry array".into());
        return;
    };
    if geos.is_empty() {
        report
            .errors
            .push("minecraft:geometry array is empty".into());
        return;
    }

    for g in geos {
        let desc = g.get("description");
        let id = desc
            .and_then(|d| d.get("identifier"))
            .and_then(Json::as_str)
            .unwrap_or("");
        if is_valid_geo_identifier(id) {
            report.checks_passed += 1;
        } else {
            report.errors.push(format!(
                "geometry identifier {id:?} must match 'geometry.<slug>'"
            ));
        }

        let tw = desc
            .and_then(|d| d.get("texture_width"))
            .and_then(Json::as_f64)
            .unwrap_or(0.0);
        let th = desc
            .and_then(|d| d.get("texture_height"))
            .and_then(Json::as_f64)
            .unwrap_or(0.0);
        if tw >= 1.0 && th >= 1.0 {
            report.checks_passed += 1;
        } else {
            report
                .errors
                .push(format!("invalid texture dimensions {tw}x{th}"));
        }

        let Some(bones) = g.get("bones").and_then(Json::as_array) else {
            report
                .errors
                .push(format!("missing bones array in geometry {id}"));
            continue;
        };
        if bones.is_empty() {
            report
                .errors
                .push(format!("bones array is empty in geometry {id}"));
            continue;
        }

        let mut bone_names = BTreeSet::new();
        let mut parent_map = BTreeMap::new();

        for (bi, b) in bones.iter().enumerate() {
            let Some(bname) = b.get("name").and_then(Json::as_str) else {
                report
                    .errors
                    .push(format!("bone[{bi}] missing name in {id}"));
                continue;
            };
            if bname.is_empty() {
                report
                    .errors
                    .push(format!("bone[{bi}] has empty name in {id}"));
                continue;
            }
            if !bone_names.insert(bname.to_string()) {
                report
                    .errors
                    .push(format!("duplicate bone name {bname:?} in {id}"));
            }
            if let Some(parent) = b.get("parent").and_then(Json::as_str) {
                if !parent.is_empty() {
                    parent_map.insert(bname.to_string(), parent.to_string());
                }
            }
            if parse_finite_vec3(b.get("pivot")).is_none() {
                report
                    .errors
                    .push(format!("bone {bname:?} missing finite pivot [x, y, z]"));
            }
            if let Some(rot) = b.get("rotation") {
                if parse_finite_vec3(Some(rot)).is_none() {
                    report
                        .errors
                        .push(format!("bone {bname:?} has invalid rotation [x, y, z]"));
                }
            }

            if let Some(cubes_val) = b.get("cubes") {
                let Some(cubes) = cubes_val.as_array() else {
                    report
                        .errors
                        .push(format!("bone {bname:?}: cubes must be an array"));
                    continue;
                };
                for (ci, cube) in cubes.iter().enumerate() {
                    check_geo_cube(cube, bname, ci, report);
                }
            }
        }

        for (bname, parent) in &parent_map {
            if !bone_names.contains(parent) {
                report.errors.push(format!(
                    "bone {bname:?} references nonexistent parent {parent:?}"
                ));
                continue;
            }
            let mut seen = BTreeSet::new();
            seen.insert(bname.as_str());
            let mut cur = parent.as_str();
            loop {
                if !seen.insert(cur) {
                    report.errors.push(format!(
                        "bone {bname:?} has cyclic parent chain involving {cur:?}"
                    ));
                    break;
                }
                match parent_map.get(cur) {
                    Some(next) => cur = next.as_str(),
                    None => break,
                }
            }
        }
        report.checks_passed += 1;
    }
}

fn check_geo_cube(cube: &Json, bone_name: &str, cube_idx: usize, report: &mut CheckReport) {
    if parse_finite_vec3(cube.get("origin")).is_none() {
        report.errors.push(format!(
            "bone {bone_name:?}.cubes[{cube_idx}] missing finite origin [x, y, z]"
        ));
    }
    match parse_finite_vec3(cube.get("size")) {
        Some(sz) => {
            if sz[0] <= 0.0 || sz[1] <= 0.0 || sz[2] <= 0.0 {
                report.errors.push(format!(
                    "bone {bone_name:?}.cubes[{cube_idx}] has degenerate size [{}, {}, {}] (all dimensions must be > 0)",
                    sz[0], sz[1], sz[2]
                ));
            } else {
                report.checks_passed += 1;
            }
        }
        None => {
            report.errors.push(format!(
                "bone {bone_name:?}.cubes[{cube_idx}] missing finite size [x, y, z]"
            ));
        }
    }
    if let Some(piv) = cube.get("pivot") {
        if parse_finite_vec3(Some(piv)).is_none() {
            report.errors.push(format!(
                "bone {bone_name:?}.cubes[{cube_idx}] has invalid pivot [x, y, z]"
            ));
        }
    }
    if let Some(rot) = cube.get("rotation") {
        if parse_finite_vec3(Some(rot)).is_none() {
            report.errors.push(format!(
                "bone {bone_name:?}.cubes[{cube_idx}] has invalid rotation [x, y, z]"
            ));
        }
    }
    if let Some(inf) = cube.get("inflate") {
        if !matches!(inf.as_f64(), Some(v) if v.is_finite()) {
            report.errors.push(format!(
                "bone {bone_name:?}.cubes[{cube_idx}] has non-finite inflate"
            ));
        }
    }
    match cube.get("uv") {
        Some(uv) if uv.as_array().is_some() => {
            if parse_finite_vec2(Some(uv)).is_none() {
                report.errors.push(format!(
                    "bone {bone_name:?}.cubes[{cube_idx}] box uv must be finite [u, v]"
                ));
            }
        }
        Some(uv) if uv.as_object().is_some() => {
            let faces = uv.as_object().unwrap();
            if faces.is_empty() {
                report.errors.push(format!(
                    "bone {bone_name:?}.cubes[{cube_idx}] per-face uv object is empty"
                ));
            }
            for (fname, fval) in faces {
                if !is_valid_cube_face(fname) {
                    report.errors.push(format!(
                        "bone {bone_name:?}.cubes[{cube_idx}] unknown uv face {fname:?}"
                    ));
                    continue;
                }
                if parse_finite_vec2(fval.get("uv")).is_none() {
                    report.errors.push(format!(
                        "bone {bone_name:?}.cubes[{cube_idx}].uv.{fname} missing finite [u, v]"
                    ));
                }
                if let Some(uv_sz) = fval.get("uv_size") {
                    if parse_finite_vec2(Some(uv_sz)).is_none() {
                        report.errors.push(format!(
                            "bone {bone_name:?}.cubes[{cube_idx}].uv.{fname} invalid uv_size"
                        ));
                    }
                }
            }
        }
        _ => {
            report.errors.push(format!(
                "bone {bone_name:?}.cubes[{cube_idx}] uv must be [u, v] or per-face object"
            ));
        }
    }
}

fn is_valid_cube_face(s: &str) -> bool {
    matches!(s, "north" | "south" | "east" | "west" | "up" | "down")
}

fn parse_finite_vec2(val: Option<&Json>) -> Option<[f64; 2]> {
    let arr = val?.as_array()?;
    if arr.len() != 2 {
        return None;
    }
    let a = arr[0].as_f64()?;
    let b = arr[1].as_f64()?;
    if a.is_finite() && b.is_finite() {
        Some([a, b])
    } else {
        None
    }
}

fn parse_finite_vec3(val: Option<&Json>) -> Option<[f64; 3]> {
    let arr = val?.as_array()?;
    if arr.len() != 3 {
        return None;
    }
    let a = arr[0].as_f64()?;
    let b = arr[1].as_f64()?;
    let c = arr[2].as_f64()?;
    if a.is_finite() && b.is_finite() && c.is_finite() {
        Some([a, b, c])
    } else {
        None
    }
}

pub fn check_animation_doc(doc: &Json, report: &mut CheckReport) {
    let fv = doc
        .get("format_version")
        .and_then(Json::as_str)
        .unwrap_or("");
    if fv == "1.8.0" {
        report.checks_passed += 1;
    } else {
        report.errors.push(format!(
            "unexpected animation format_version {fv:?} (expected '1.8.0')"
        ));
    }

    match doc.get("animations").and_then(Json::as_object) {
        Some(anims) if !anims.is_empty() => {
            for name in anims.keys() {
                if !name.starts_with("animation.") {
                    report.errors.push(format!(
                        "animation identifier {name:?} should start with 'animation.'"
                    ));
                }
            }
            report.checks_passed += 1;
        }
        _ => {
            report
                .errors
                .push("animations object is missing or empty".into());
        }
    }
}

fn parse_pack_json(
    files: &BTreeMap<String, Vec<u8>>,
    key: &str,
    pack_label: &str,
    report: &mut CheckReport,
) -> Option<Json> {
    let bytes = match files.get(key) {
        Some(b) => b,
        None => {
            report
                .errors
                .push(format!("{pack_label} missing required {key}"));
            return None;
        }
    };
    parse_bytes_json(bytes, &format!("{pack_label}:{key}"), report)
}

fn parse_bytes_json(bytes: &[u8], label: &str, report: &mut CheckReport) -> Option<Json> {
    let text = match std::str::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) => {
            report
                .errors
                .push(format!("{label} is not valid UTF-8: {e}"));
            return None;
        }
    };
    match json::parse(text) {
        Ok(doc) => {
            report.checks_passed += 1;
            Some(doc)
        }
        Err(e) => {
            report.errors.push(format!("{label} invalid JSON: {e}"));
            None
        }
    }
}

fn extract_manifest_uuid(
    manifest: &Json,
    label: &str,
    seen: &mut BTreeSet<String>,
    report: &mut CheckReport,
) -> Option<String> {
    let u = manifest
        .get("header")
        .and_then(|h| h.get("uuid"))
        .and_then(Json::as_str)
        .unwrap_or("");
    validate_and_record_uuid(u, label, seen, report)
}

fn extract_module_uuid(
    manifest: &Json,
    label: &str,
    seen: &mut BTreeSet<String>,
    report: &mut CheckReport,
) -> Option<String> {
    let u = manifest
        .get("modules")
        .and_then(Json::as_array)
        .and_then(|arr| arr.first())
        .and_then(|m| m.get("uuid"))
        .and_then(Json::as_str)
        .unwrap_or("");
    validate_and_record_uuid(u, label, seen, report)
}

fn validate_and_record_uuid(
    u: &str,
    label: &str,
    seen: &mut BTreeSet<String>,
    report: &mut CheckReport,
) -> Option<String> {
    if !is_valid_uuid(u) {
        report
            .errors
            .push(format!("invalid RFC-4122 UUID for {label}: {u:?}"));
        return None;
    }
    let lower = u.to_ascii_lowercase();
    if !seen.insert(lower.clone()) {
        report
            .errors
            .push(format!("duplicate UUID reused for {label}: {u}"));
        return None;
    }
    report.checks_passed += 1;
    Some(u.to_string())
}

pub fn is_valid_geo_identifier(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("geometry.") else {
        return false;
    };
    !rest.is_empty()
        && rest.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'.' | b'-')
        })
}

pub fn is_valid_uuid(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

pub fn verify_png_ihdr(bytes: &[u8]) -> Result<(u32, u32), String> {
    const SIG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 24 || bytes[..8] != SIG {
        return Err("missing 8-byte PNG signature".into());
    }
    if &bytes[12..16] != b"IHDR" {
        return Err("first PNG chunk is not IHDR".into());
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Ok((w, h))
}

pub fn inspect_png_texture(bytes: &[u8], label: &str, report: &mut CheckReport) {
    let (w, h) = match verify_png_ihdr(bytes) {
        Ok((w, h)) if w > 0 && h > 0 => (w, h),
        Ok((w, h)) => {
            report
                .errors
                .push(format!("PNG {label} has invalid dimensions {w}x{h}"));
            return;
        }
        Err(e) => {
            report.errors.push(format!("invalid PNG {label}: {e}"));
            return;
        }
    };

    match count_png_visible_colors(bytes, w, h) {
        Ok(Some(distinct)) => {
            report.checks_passed += 1;
            if distinct == 0 {
                report.warnings.push(format!(
                    "texture {label} ({w}x{h}) is 100% transparent (0 visible pixels); did you mean to call paint_faces or paint_texture?"
                ));
            } else if distinct == 1 {
                report.warnings.push(format!(
                    "texture {label} ({w}x{h}) has only 1 distinct color; did you mean to call paint_faces or paint_texture?"
                ));
            }
        }
        Ok(None) => {
            report.checks_passed += 1;
        }
        Err(e) => {
            report.errors.push(format!("invalid PNG {label}: {e}"));
        }
    }
}

fn count_png_visible_colors(bytes: &[u8], w_u32: u32, h_u32: u32) -> Result<Option<usize>, String> {
    if bytes.len() < 29 {
        return Err("truncated PNG IHDR".into());
    }
    let bit_depth = bytes[24];
    let color_type = bytes[25];
    let interlace = bytes[28];

    let mut pos = 8usize;
    let mut idat = Vec::new();
    let mut plte: Vec<[u8; 3]> = Vec::new();
    let mut trns: Vec<u8> = Vec::new();

    while pos + 8 <= bytes.len() {
        let hdr = [bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]];
        let len = u32::from_be_bytes(hdr) as usize;
        let ctype = &bytes[pos + 4..pos + 8];
        let data_start = pos + 8;
        let data_end = data_start
            .checked_add(len)
            .ok_or("PNG chunk length overflow")?;
        if data_end + 4 > bytes.len() {
            return Err("truncated PNG chunk".into());
        }
        let chunk = &bytes[data_start..data_end];
        pos = data_end + 4;

        if ctype == b"PLTE" {
            let entries = chunk.len() / 3;
            plte.clear();
            for i in 0..entries {
                plte.push([chunk[i * 3], chunk[i * 3 + 1], chunk[i * 3 + 2]]);
            }
        } else if ctype == b"tRNS" {
            trns = chunk.to_vec();
        } else if ctype == b"IDAT" {
            idat.extend_from_slice(chunk);
        } else if ctype == b"IEND" {
            break;
        }
    }

    if idat.is_empty() {
        return Err("PNG contains no IDAT chunks".into());
    }

    let w = w_u32 as usize;
    let h = h_u32 as usize;
    let bpp = match color_type {
        0 | 3 => 1usize,
        4 => 2usize,
        2 => 3usize,
        6 => 4usize,
        _ => return Ok(None),
    };
    let expected = h.saturating_mul(1 + w.saturating_mul(bpp));
    let inflated = zip_archive::inflate_zlib(&idat, expected)?;

    if interlace != 0 || bit_depth != 8 {
        return Ok(None);
    }
    let stride = w.checked_mul(bpp).ok_or("PNG stride overflow")?;
    let needed = h
        .checked_mul(1 + stride)
        .ok_or("PNG scanline size overflow")?;
    if inflated.len() < needed {
        return Err(format!(
            "truncated PNG scanlines ({} < {needed})",
            inflated.len()
        ));
    }

    let mut prev = vec![0u8; stride];
    let mut cur = vec![0u8; stride];
    let mut colors = BTreeSet::new();
    let mut offset = 0usize;

    for _ in 0..h {
        let ftype = inflated[offset];
        offset += 1;
        let row = &inflated[offset..offset + stride];
        offset += stride;

        for i in 0..stride {
            let raw_b = row[i];
            let left = if i >= bpp { cur[i - bpp] } else { 0 };
            let up = prev[i];
            let up_left = if i >= bpp { prev[i - bpp] } else { 0 };
            cur[i] = match ftype {
                0 => raw_b,
                1 => raw_b.wrapping_add(left),
                2 => raw_b.wrapping_add(up),
                3 => raw_b.wrapping_add(((u16::from(left) + u16::from(up)) >> 1) as u8),
                4 => raw_b.wrapping_add(paeth_predictor(left, up, up_left)),
                other => return Err(format!("invalid PNG row filter {other}")),
            };
        }

        for x in 0..w {
            let px = x * bpp;
            let rgba = match color_type {
                6 => [cur[px], cur[px + 1], cur[px + 2], cur[px + 3]],
                2 => [cur[px], cur[px + 1], cur[px + 2], 255],
                4 => [cur[px], cur[px], cur[px], cur[px + 1]],
                0 => [cur[px], cur[px], cur[px], 255],
                _ => {
                    let idx = usize::from(cur[px]);
                    let [r, g, b] = plte.get(idx).copied().unwrap_or([0, 0, 0]);
                    let a = trns.get(idx).copied().unwrap_or(255);
                    [r, g, b, a]
                }
            };
            if rgba[3] > 0 && colors.len() < 16 {
                colors.insert(rgba);
            }
        }
        prev.copy_from_slice(&cur);
    }

    Ok(Some(colors.len()))
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let pa = (p - i32::from(a)).abs();
    let pb = (p - i32::from(b)).abs();
    let pc = (p - i32::from(c)).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}
