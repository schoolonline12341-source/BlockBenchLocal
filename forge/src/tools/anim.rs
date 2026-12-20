//! Animation tools — Bedrock bone animations and keyframes.

use std::collections::BTreeMap;

use bbtool::bbmodel::{normalize_anim_identifier, BbAnimation, BbKeyframe};
use bbtool::json::Json;

use crate::cdi::{Container, Ctx};
use crate::tools::*;

pub fn register(c: &mut Container) {
    c.register(tool(
        "anim_create",
        "Create an animation clip for the active model (auto-prefixed to animation.<model>.<name> when needed).",
        schema(
            &[
                ("name", p_str("Clip name, e.g. idle → animation.<model>.idle")),
                ("loop", p_enum(&["loop", "hold_once", "once", "ping_pong"], "Loop mode (default loop)")),
                ("length", p_num("Clip length in seconds (default 1.0)")),
            ],
            &["name"],
        ),
        anim_create,
    ));
    c.register(tool(
        "anim_list",
        "List animations with loop mode, length and per-bone keyframe counts.",
        schema(&[], &[]),
        anim_list,
    ));
    c.register(tool(
        "anim_remove",
        "Delete an animation clip by name (full or suffix match).",
        schema(&[("name", p_str("Clip name"))], &["name"]),
        anim_remove,
    ));
    c.register(tool(
        "keyframe_set",
        "Set (upsert) a keyframe on a bone: channel rotation|position|scale at `time` seconds with value [x,y,z]. Auto-extends the clip length when needed.",
        schema(
            &[
                ("animation", p_str("Clip name (full or unique suffix)")),
                ("bone", p_str("Bone name")),
                ("channel", p_enum(&["rotation", "position", "scale"], "Channel (default rotation)")),
                ("time", p_num("Keyframe time in seconds (>= 0)")),
                ("value", p_vec3("[x,y,z] value; rotations in degrees, positions in model units")),
            ],
            &["animation", "bone", "time", "value"],
        ),
        keyframe_set,
    ));
    c.register(tool(
        "keyframe_remove",
        "Remove keyframes: one at (animation, bone, channel, time) or all for a bone/channel when time is omitted.",
        schema(
            &[
                ("animation", p_str("Clip name (full or unique suffix)")),
                ("bone", p_str("Bone name")),
                ("channel", p_enum(&["rotation", "position", "scale"], "Channel filter (default: all channels)")),
                ("time", p_num("Exact time to remove (omit to remove all for the filters)")),
            ],
            &["animation", "bone"],
        ),
        keyframe_remove,
    ));
}

fn resolve_anim<'a>(m: &'a BbModelAlias, name: &str) -> Result<usize, String> {
    if let Some(i) = m.animations.iter().position(|a| a.name == name) {
        return Ok(i);
    }
    let matches: Vec<usize> = m
        .animations
        .iter()
        .enumerate()
        .filter(|(_, a)| a.name.ends_with(name) || a.name.ends_with(&format!(".{name}")))
        .map(|(i, _)| i)
        .collect();
    match matches.len() {
        0 => Err(format!(
            "animation {name:?} not found (anim_list for available clips)"
        )),
        1 => Ok(matches[0]),
        _ => Err(format!(
            "animation name {name:?} is ambiguous — use the full name (anim_list)"
        )),
    }
}

type BbModelAlias = bbtool::bbmodel::BbModel;

fn anim_create(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    let loop_mode = opt_str(args, "loop").unwrap_or_else(|| "loop".into());
    let length = opt_f64(args, "length").unwrap_or(1.0).max(0.05);

    if !matches!(loop_mode.as_str(), "loop" | "hold_once" | "once" | "ping_pong") {
        return Err(format!(
            "invalid loop mode {loop_mode:?} (loop|hold_once|once|ping_pong)"
        ));
    }

    with_model_mut(ctx, |m| {
        let full = normalize_anim_identifier(&name, &m.name);
        let target = if m.animations.iter().any(|a| a.name == name) {
            name.clone()
        } else {
            full
        };
        if m.animations.iter().any(|a| a.name == target) {
            return Err(format!("animation {target:?} already exists"));
        }
        m.animations.push(BbAnimation {
            name: target.clone(),
            loop_mode,
            length,
            bones: BTreeMap::new(),
        });
        let mut out = Json::object();
        out.insert("created", Json::String(target));
        out.insert("animations", Json::Number(m.animations.len() as f64));
        out.insert(
            "hint",
            Json::String("next: keyframe_set {animation, bone, channel, time, value}".into()),
        );
        Ok(out)
    })
}

fn anim_list(ctx: &Ctx, _args: &Json) -> Result<Json, String> {
    with_model(ctx, |m| {
        let arr: Vec<Json> = m
            .animations
            .iter()
            .map(|a| {
                let mut o = Json::object();
                o.insert("name", Json::String(a.name.clone()));
                o.insert("loop", Json::String(a.loop_mode.clone()));
                o.insert("length", Json::Number(a.length));
                o.insert(
                    "bones",
                    Json::Number(a.bones.len() as f64),
                );
                let total: usize = a.bones.values().map(Vec::len).sum();
                o.insert("keyframes", Json::Number(total as f64));
                o
            })
            .collect();
        let mut out = Json::object();
        out.insert("count", Json::Number(arr.len() as f64));
        out.insert("animations", Json::Array(arr));
        Ok(out)
    })
}

fn anim_remove(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let name = req_str(args, "name")?.to_string();
    with_model_mut(ctx, |m| {
        let idx = resolve_anim(m, &name)?;
        let removed = m.animations.remove(idx);
        let mut out = Json::object();
        out.insert("removed", Json::String(removed.name));
        out.insert("animations", Json::Number(m.animations.len() as f64));
        Ok(out)
    })
}

fn keyframe_set(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let anim_name = req_str(args, "animation")?.to_string();
    let bone_name = req_str(args, "bone")?.to_string();
    let channel = opt_str(args, "channel").unwrap_or_else(|| "rotation".into());
    let time = opt_f64(args, "time").ok_or("missing required number field \"time\"")?;
    let value = opt_vec3(args, "value")?.ok_or("missing required field \"value\" [x,y,z]")?;
    let interpolation = opt_str(args, "interpolation").unwrap_or_else(|| "linear".into());
    if !matches!(interpolation.as_str(), "linear" | "step" | "catmullrom") {
        return Err(format!(
            "invalid interpolation {interpolation:?} (vanilla Bedrock 1.8.0 supports linear|step|catmullrom; bezier degrades to linear at runtime)"
        ));
    }

    if time < 0.0 {
        return Err("time must be >= 0".into());
    }
    if !matches!(channel.as_str(), "rotation" | "position" | "scale") {
        return Err(format!(
            "invalid channel {channel:?} (rotation|position|scale)"
        ));
    }

    with_model_mut(ctx, |m| {
        let bone_exists = m.bones.iter().any(|b| b.name == bone_name);
        if !bone_exists {
            return Err(format!("bone {bone_name:?} not found (bone_list)"));
        }
        let aidx = resolve_anim(m, &anim_name)?;
        let anim = &mut m.animations[aidx];
        let kfs = anim.bones.entry(bone_name.clone()).or_default();

        let mut replaced = false;
        for kf in kfs.iter_mut() {
            if kf.channel == channel && (kf.time - time).abs() < 1e-9 {
                kf.values = [
                    Json::Number(value[0]),
                    Json::Number(value[1]),
                    Json::Number(value[2]),
                ];
                kf.interpolation = interpolation.clone();
                replaced = true;
                break;
            }
        }
        if !replaced {
            kfs.push(BbKeyframe {
                channel: channel.clone(),
                time,
                values: [
                    Json::Number(value[0]),
                    Json::Number(value[1]),
                    Json::Number(value[2]),
                ],
                interpolation: interpolation.clone(),
            });
            kfs.sort_by(|a, b| {
                a.time
                    .partial_cmp(&b.time)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        }
        let count = kfs.len();
        if time > anim.length {
            anim.length = time;
        }
        let clip = anim.name.clone();
        let length = anim.length;

        let mut out = Json::object();
        out.insert("animation", Json::String(clip));
        out.insert("bone", Json::String(bone_name));
        out.insert("channel", Json::String(channel));
        out.insert("time", Json::Number(time));
        out.insert("value", Json::Array(value.iter().map(|v| Json::Number(*v)).collect()));
        out.insert("interpolation", Json::String(interpolation.clone()));
        out.insert("keyframes_for_bone", Json::Number(count as f64));
        out.insert("upserted", Json::Bool(replaced));
        out.insert("clip_length", Json::Number(length));
        Ok(out)
    })
}

fn keyframe_remove(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let anim_name = req_str(args, "animation")?.to_string();
    let bone_name = req_str(args, "bone")?.to_string();
    let channel = opt_str(args, "channel");
    let time = opt_f64(args, "time");

    with_model_mut(ctx, |m| {
        let aidx = resolve_anim(m, &anim_name)?;
        let anim = &mut m.animations[aidx];
        let Some(kfs) = anim.bones.get_mut(&bone_name) else {
            return Err(format!(
                "no keyframes for bone {bone_name:?} in {}",
                anim.name
            ));
        };
        let before = kfs.len();
        kfs.retain(|kf| {
            if let Some(c) = &channel {
                if &kf.channel != c {
                    return true;
                }
            }
            if let Some(t) = time {
                if (kf.time - t).abs() >= 1e-9 {
                    return true;
                }
            }
            false
        });
        let removed = before - kfs.len();
        if kfs.is_empty() {
            anim.bones.remove(&bone_name);
        }
        let mut out = Json::object();
        out.insert("removed", Json::Number(removed as f64));
        if removed == 0 {
            out.insert(
                "note",
                Json::String("no keyframes matched the filter".into()),
            );
        }
        Ok(out)
    })
}
