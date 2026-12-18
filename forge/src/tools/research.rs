//! autoresearch-style improvement loop (pattern: karpathy/autoresearch).
//!
//! - **One metric** — `model_score` (0..1, higher better) derived from the
//!   bbtool validation report + session structure. Comparable across runs.
//! - **One ledger** — `research_append` records hypothesis → action →
//!   before/after → keep/discard, append-only (JSONL).
//! - **One report** — `research_report` summarizes the ledger so an agent
//!   (or a human in the morning) can see what actually improved.
//!
//! The timebox discipline (≈5 min per experiment) and the rule "the agent
//! modifies the model, the human edits the playbook" live in
//! `forge/skills/forge-playbook.md` (this project's `program.md`).

use std::path::PathBuf;

use bbtool::bbmodel::BbModel;
use bbtool::json::{self, Json};
use bbtool::validate::{validate_bbmodel, ValidationReport};

use super::{
    opt_f64, opt_str, p_enum, p_num, p_str, req_str, schema, tool, Container, Ctx,
};

pub fn register(c: &mut Container) {
    c.register(tool(
        "model_score",
        "Single quality metric (0..1, higher better) for the active model: validation gate + structure (bones/cubes/textures/animation/keyframes) + ground contact + z-fight + sane bounds. Returns score, verdict and per-component breakdown. Pair with render_svg/compare_models for fidelity work.",
        schema(&[], &[]),
        model_score,
    ));
    c.register(tool(
        "research_append",
        "Append one experiment entry to the research ledger (output/forge/experiments.jsonl): hypothesis, action, before/after scores, delta, verdict (kept|discarded|inconclusive), notes. Timebox each experiment (~5 min) and only keep changes that raise model_score or fix a validation error.",
        schema(
            &[
                ("hypothesis", p_str("What do you expect this change to improve?")),
                ("action", p_str("What you changed (tool calls / edit description)")),
                ("before", p_num("model_score before the change")),
                ("after", p_num("model_score after the change")),
                (
                    "verdict",
                    p_enum(&["kept", "discarded", "inconclusive"], "Experiment outcome"),
                ),
                ("notes", p_str("Optional observations")),
            ],
            &["hypothesis", "verdict"],
        ),
        research_append,
    ));
    c.register(tool(
        "research_report",
        "Summarize the research ledger: totals by verdict, average/best delta, and the most recent experiments. Empty ledger → zeros (not an error).",
        schema(&[], &[]),
        research_report,
    ));
}

// ---------------------------------------------------------------------------
// The metric
// ---------------------------------------------------------------------------

/// Pure scorer — unit-testable without a Ctx. Weights sum to 1.0.
pub fn score_from(report: &ValidationReport, model: &BbModel) -> Json {
    let has_keyframes = model
        .animations
        .iter()
        .any(|a| a.bones.values().any(|kfs| !kfs.is_empty()));
    let bounds_sane = match report.world_bounds {
        Some((min, max)) => (0..3).all(|i| min[i].is_finite() && max[i].is_finite())
            && (0..3).all(|i| (max[i] - min[i]).abs() <= 256.0),
        None => false,
    };

    let mut score = 0.0_f64;
    let mut breakdown = Vec::new();
    let mut push = |name: &str, weight: f64, passed: bool, detail: String| {
        if passed {
            score += weight;
        }
        let mut o = Json::object();
        o.insert("component", Json::String(name.to_string()));
        o.insert("weight", Json::Number(weight));
        o.insert("passed", Json::Bool(passed));
        o.insert("detail", Json::String(detail));
        breakdown.push(o);
    };

    push(
        "valid",
        0.35,
        report.errors.is_empty() && report.element_count > 0,
        format!(
            "{} validation error(s), {} cube(s)",
            report.errors.len(),
            report.element_count
        ),
    );
    push(
        "bones",
        0.10,
        report.bone_count > 0,
        format!("{} bone(s)", report.bone_count),
    );
    push(
        "elements",
        0.10,
        report.element_count > 0,
        format!("{} cube(s)", report.element_count),
    );
    push(
        "textures",
        0.10,
        report.texture_count > 0,
        format!("{} texture(s)", report.texture_count),
    );
    push(
        "animations",
        0.05,
        report.animation_count > 0,
        format!("{} clip(s)", report.animation_count),
    );
    push(
        "keyframes",
        0.10,
        has_keyframes,
        if has_keyframes {
            "at least one keyframe".into()
        } else {
            "no keyframes yet".into()
        },
    );
    push(
        "grounded",
        0.10,
        report.grounded_at_y0,
        format!("min_y = {}", report.min_y),
    );
    push(
        "no_zfight",
        0.05,
        report.coplanar_zfighting.is_empty(),
        format!(
            "{} coplanar touch(es)",
            report.coplanar_zfighting.len()
        ),
    );
    push(
        "bounds",
        0.05,
        bounds_sane,
        match report.world_bounds {
            Some((min, max)) => format!(
                "extent [{:.1}, {:.1}, {:.1}]",
                max[0] - min[0],
                max[1] - min[1],
                max[2] - min[2]
            ),
            None => "no world bounds".into(),
        },
    );

    let score = (score * 10_000.0).round() / 10_000.0;
    let verdict = if score >= 0.9 {
        "excellent"
    } else if score >= 0.75 {
        "good"
    } else if score >= 0.5 {
        "usable"
    } else {
        "needs_work"
    };

    let mut out = Json::object();
    out.insert("ok", Json::Bool(true));
    out.insert("score", Json::Number(score));
    out.insert("verdict", Json::String(verdict.to_string()));
    out.insert("model_name", Json::String(report.model_name.clone()));
    out.insert("breakdown", Json::Array(breakdown));
    out.insert(
        "evidence",
        Json::Array(vec![Json::String(format!(
            "scored from bbtool ValidationReport ({} error(s), {} warning(s)) + session structure",
            report.errors.len(),
            report.warnings.len()
        ))]),
    );
    out.insert(
        "limitations",
        Json::Array(vec![Json::String(
            "heuristic quality metric — always confirm fidelity with render_svg and compare_models".into(),
        )]),
    );
    out
}

fn model_score(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    super::with_model(ctx, |m| {
        let report = validate_bbmodel(m);
        Ok(score_from(&report, m))
    })
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

fn ledger_path(ctx: &Ctx) -> PathBuf {
    let cfg = ctx.config.read().unwrap_or_else(|p| p.into_inner());
    cfg.export_dir.join("experiments.jsonl")
}

fn research_append(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let hypothesis = req_str(args, "hypothesis")?.to_string();
    let verdict = req_str(args, "verdict")?.to_string();
    if !["kept", "discarded", "inconclusive"].contains(&verdict.as_str()) {
        return Err(format!(
            "verdict must be kept|discarded|inconclusive, got {verdict:?}"
        ));
    }
    let action = opt_str(args, "action").unwrap_or_default();
    let notes = opt_str(args, "notes").unwrap_or_default();
    let before = opt_f64(args, "before");
    let after = opt_f64(args, "after");
    let delta = match (before, after) {
        (Some(b), Some(a)) => Some((a - b) * 10_000.0).map(|d| d.round() / 10_000.0),
        _ => None,
    };

    let mut entry = Json::object();
    entry.insert(
        "ts",
        Json::Number(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as f64)
                .unwrap_or(0.0),
        ),
    );
    entry.insert("hypothesis", Json::String(hypothesis));
    entry.insert("action", Json::String(action));
    if let Some(b) = before {
        entry.insert("before", Json::Number(b));
    }
    if let Some(a) = after {
        entry.insert("after", Json::Number(a));
    }
    if let Some(d) = delta {
        entry.insert("delta", Json::Number(d));
    }
    entry.insert("verdict", Json::String(verdict));
    entry.insert("notes", Json::String(notes));

    let path = ledger_path(ctx);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let line = entry.stringify();
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    writeln!(f, "{line}").map_err(|e| format!("append: {e}"))?;
    drop(f);

    let total = std::fs::read_to_string(&path)
        .map(|t| t.lines().filter(|l| !l.trim().is_empty()).count())
        .unwrap_or(0);

    let mut out = Json::object();
    out.insert("appended", Json::Bool(true));
    out.insert("path", Json::String(path.display().to_string()));
    out.insert("experiments_total", Json::Number(total as f64));
    if let Some(d) = delta {
        out.insert("delta", Json::Number(d));
    }
    Ok(out)
}

fn research_report(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    let path = ledger_path(ctx);
    let text = std::fs::read_to_string(&path).unwrap_or_default();

    let mut kept = 0.0;
    let mut discarded = 0.0;
    let mut inconclusive = 0.0;
    let mut deltas: Vec<f64> = Vec::new();
    let mut entries: Vec<Json> = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        if let Ok(e) = json::parse(line) {
            match e.get("verdict").and_then(Json::as_str) {
                Some("kept") => kept += 1.0,
                Some("discarded") => discarded += 1.0,
                Some("inconclusive") => inconclusive += 1.0,
                _ => {}
            }
            if let Some(d) = e.get("delta").and_then(Json::as_f64) {
                deltas.push(d);
            }
            entries.push(e);
        }
    }
    let avg_delta = if deltas.is_empty() {
        None
    } else {
        Some(deltas.iter().sum::<f64>() / deltas.len() as f64)
    };
    let best_delta = deltas.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let recent: Vec<Json> = entries.iter().rev().take(5).rev().cloned().collect();

    let mut out = Json::object();
    out.insert("ok", Json::Bool(true));
    out.insert("ledger", Json::String(path.display().to_string()));
    out.insert("experiments", Json::Number(entries.len() as f64));
    out.insert("kept", Json::Number(kept));
    out.insert("discarded", Json::Number(discarded));
    out.insert("inconclusive", Json::Number(inconclusive));
    if let Some(a) = avg_delta {
        out.insert("avg_delta", Json::Number((a * 10_000.0).round() / 10_000.0));
    }
    if deltas.is_empty() {
        out.insert("best_delta", Json::Null);
    } else {
        out.insert("best_delta", Json::Number(best_delta));
    }
    out.insert("recent", Json::Array(recent));
    out.insert(
        "evidence",
        Json::Array(vec![Json::String(format!(
            "read {} line(s) from {}",
            entries.len(),
            path.display()
        ))]),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bbtool::bbmodel::{BbAnimation, BbBone, BbElement, BbKeyframe, BbTexture};
    use std::collections::BTreeMap;

    fn bare_model() -> BbModel {
        BbModel {
            name: "t".into(),
            model_format: "bedrock".into(),
            model_identifier: "geometry.t".into(),
            tex_width: 64,
            tex_height: 64,
            bones: vec![BbBone {
                uuid: "u1".into(),
                name: "root".into(),
                parent: None,
                origin: [0.0, 0.0, 0.0],
                rotation: [0.0, 0.0, 0.0],
                mirror_uv: false,
                visibility: true,
            }],
            elements: vec![BbElement {
                uuid: "u2".into(),
                kind: "cube".into(),
                name: "cube".into(),
                parent_bone: Some("root".into()),
                from: [0.0, 0.0, 0.0],
                to: [4.0, 4.0, 4.0],
                origin: [0.0, 0.0, 0.0],
                rotation: [0.0, 0.0, 0.0],
                inflate: 0.0,
                mirror_uv: false,
                box_uv: true,
                uv_offset: [0.0, 0.0],
                faces: None,
                visibility: true,
            }],
            textures: vec![BbTexture {
                png_bytes: vec![0x89, b'P', b'N', b'G'],
            }],
            animations: vec![],
            duplicate_uuids: vec![],
            orphan_outliner_refs: vec![],
        }
    }

    #[test]
    fn score_penalizes_missing_everything() {
        let mut m = bare_model();
        m.bones.clear();
        m.elements.clear();
        m.textures.clear();
        let report = validate_bbmodel(&m);
        let s = score_from(&report, &m);
        let score = s.get("score").and_then(Json::as_f64).unwrap();
        assert!(score < 0.4, "empty model should score low, got {score}");
        assert_eq!(
            s.get("verdict").and_then(Json::as_str),
            Some("needs_work")
        );
    }

    #[test]
    fn score_weights_sum_and_components_present() {
        let m = bare_model();
        let report = validate_bbmodel(&m);
        let s = score_from(&report, &m);
        let breakdown = s.get("breakdown").and_then(Json::as_array).unwrap();
        let total: f64 = breakdown
            .iter()
            .filter_map(|c| c.get("weight").and_then(Json::as_f64))
            .sum();
        assert!(
            (total - 1.0).abs() < 1e-9,
            "weights must sum to 1.0, got {total}"
        );
        let score = s.get("score").and_then(Json::as_f64).unwrap();
        assert!(
            score > 0.3 && score < 1.0,
            "partial model mid-range, got {score}"
        );
    }

    #[test]
    fn score_high_for_complete_model() {
        let mut m = bare_model();
        m.animations.push(BbAnimation {
            name: "animation.t.idle".into(),
            loop_mode: "loop".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "root".to_string(),
                vec![BbKeyframe {
                    channel: "rotation".into(),
                    time: 0.0,
                    values: [Json::Number(0.0), Json::Number(0.0), Json::Number(0.0)],
                }],
            )]),
        });
        let report = validate_bbmodel(&m);
        let s = score_from(&report, &m);
        let score = s.get("score").and_then(Json::as_f64).unwrap();
        assert!(score >= 0.9, "complete model should be excellent, got {score}");
    }

    #[test]
    fn verdict_thresholds() {
        let mut m = bare_model();
        // complete-ish model: bones+cube+texture+anim+keyframes, grounded at 0
        m.animations.push(BbAnimation {
            name: "animation.t.idle".into(),
            loop_mode: "loop".into(),
            length: 1.0,
            bones: BTreeMap::from([(
                "root".to_string(),
                vec![BbKeyframe {
                    channel: "rotation".into(),
                    time: 0.0,
                    values: [Json::Number(0.0), Json::Number(0.0), Json::Number(0.0)],
                }],
            )]),
        });
        let report = validate_bbmodel(&m);
        let s = score_from(&report, &m);
        let v = s.get("verdict").and_then(Json::as_str).unwrap();
        assert!(["excellent", "good", "usable"].contains(&v), "got {v}");
    }
}
