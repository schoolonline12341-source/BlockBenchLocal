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
    pub errors: Vec<String>,
}

impl CheckReport {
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
        let mut report = CheckReport {
            target: display,
            kind: "mcaddon".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        check_mcaddon_bytes(&raw, &mut report);
        return Ok(report);
    }

    if name.ends_with(".geo.json") {
        let text = fs::read_to_string(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport {
            target: display,
            kind: "bedrock_geo".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        match json::parse(&text) {
            Ok(doc) => check_geo_doc(&doc, &mut report),
            Err(e) => report.errors.push(format!("invalid JSON: {e}")),
        }
        return Ok(report);
    }

    if name.ends_with(".animation.json") {
        let text = fs::read_to_string(path).map_err(|e| format!("read {display}: {e}"))?;
        let mut report = CheckReport {
            target: display,
            kind: "bedrock_animation".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        match json::parse(&text) {
            Ok(doc) => check_animation_doc(&doc, &mut report),
            Err(e) => report.errors.push(format!("invalid JSON: {e}")),
        }
        return Ok(report);
    }

    Err(format!(
        "unsupported check target {display} (expected .mcaddon, .geo.json, or .animation.json)"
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

    // Check texture refs + PNG IHDR signature & dimensions
    if let Some(tex_map) = ce.get("textures").and_then(Json::as_object) {
        for tex_val in tex_map.values() {
            let tref = tex_val.as_str().unwrap_or("");
            let png_key = if tref.ends_with(".png") {
                tref.to_string()
            } else {
                format!("{tref}.png")
            };
            match rp_files.get(&png_key) {
                Some(png_bytes) => match verify_png_ihdr(png_bytes) {
                    Ok((w, h)) if w > 0 && h > 0 => {
                        report.checks_passed += 1;
                    }
                    Ok((w, h)) => {
                        report
                            .errors
                            .push(format!("PNG {png_key} has invalid dimensions {w}x{h}"));
                    }
                    Err(e) => {
                        report.errors.push(format!("invalid PNG {png_key}: {e}"));
                    }
                },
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

        if let Some(bones) = g.get("bones").and_then(Json::as_array) {
            let mut bone_names = BTreeSet::new();
            for b in bones {
                if let Some(bname) = b.get("name").and_then(Json::as_str) {
                    if !bone_names.insert(bname.to_string()) {
                        report
                            .errors
                            .push(format!("duplicate bone name {bname:?} in {id}"));
                    }
                } else {
                    report.errors.push(format!("bone missing name in {id}"));
                }
            }
            for b in bones {
                if let Some(parent) = b.get("parent").and_then(Json::as_str) {
                    if !bone_names.contains(parent) {
                        report.errors.push(format!(
                            "bone {:?} references nonexistent parent {parent:?}",
                            b.get("name").and_then(Json::as_str).unwrap_or("?")
                        ));
                    }
                }
            }
            report.checks_passed += 1;
        }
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
