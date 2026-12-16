#![forbid(unsafe_code)]

mod base64;
mod bbmodel;
mod check;
mod geo;
mod json;
mod pack;
mod validate;
mod zip_archive;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use bbmodel::BbModel;
use json::Json;
use pack::PackOptions;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "-h" || a == "--help") {
        print_usage();
        return ExitCode::SUCCESS;
    }
    if args.iter().any(|a| a == "-V" || a == "--version") {
        println!("bbtool {VERSION}");
        return ExitCode::SUCCESS;
    }

    match run(&args) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::from(2)
        }
    }
}

fn print_usage() {
    println!(
        "\
bbtool {VERSION} — Headless Blockbench & Minecraft Bedrock Model Doctor

USAGE:
  bbtool validate <model.bbmodel> [--json]
  bbtool geo      <model.bbmodel> -o <out_dir/> [--id <geometry.id>] [--json]
  bbtool pack     <dir_or_bbmodel> -o <mob.mcaddon> [--id <id>] [--name <Name>] [--namespace <ns>] [--seed <seed>] [--json]
  bbtool check    <mob.mcaddon | model.geo.json | model.animation.json> [--json]

SUBCOMMANDS:
  validate   Run 15-axis 3D OBB overlap checks, ground contact (Y=0), zero-volume, coplanar z-fighting & bone sanity
  geo        Compile .bbmodel -> deterministic Bedrock 1.12.0 .geo.json + 1.8.0 .animation.json + .png texture
  pack       Package Bedrock Resource Pack + Behavior Pack + RFC-4122 UUIDs into an installable .mcaddon
  check      Verify .mcaddon / .geo.json / .animation.json cross-pack UUIDs, identifiers, PNG IHDR & references"
    );
}

fn run(args: &[String]) -> Result<bool, String> {
    let sub = args[0].as_str();
    let rest = &args[1..];
    let json_mode = rest.iter().any(|a| a == "--json");

    match sub {
        "validate" => cmd_validate(rest, json_mode),
        "geo" => cmd_geo(rest, json_mode),
        "pack" => cmd_pack(rest, json_mode),
        "check" => cmd_check(rest, json_mode),
        other => Err(format!(
            "unknown subcommand {other:?} (run `bbtool --help`)"
        )),
    }
}

fn cmd_validate(args: &[String], json_mode: bool) -> Result<bool, String> {
    let positional = positional_args(args, &[]);
    if positional.is_empty() {
        return Err("validate requires at least one <model.bbmodel> path".into());
    }

    let mut all_valid = true;
    let mut reports = Vec::new();

    for p in positional {
        let text = fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))?;
        let model = BbModel::parse_str(&text)?;
        let report = validate::validate_bbmodel(&model);
        if !report.is_valid() {
            all_valid = false;
        }
        if json_mode {
            reports.push(report.to_json());
        } else {
            let status = if report.is_valid() { "PASS" } else { "FAIL" };
            println!(
                "[{status}] {} (format={}, bones={}, elements={}, textures={}, animations={})",
                p.display(),
                report.format,
                report.bone_count,
                report.element_count,
                report.texture_count,
                report.animation_count
            );
            if let Some((min, max)) = report.world_bounds {
                println!(
                    "       bounds: [{:.2}, {:.2}, {:.2}] -> [{:.2}, {:.2}, {:.2}] (grounded_y0={})",
                    min[0], min[1], min[2], max[0], max[1], max[2], report.grounded_at_y0
                );
            }
            for w in &report.warnings {
                println!("       warn  : {w}");
            }
            for e in &report.errors {
                println!("       error : {e}");
            }
        }
    }

    if json_mode {
        let payload = if reports.len() == 1 {
            reports.into_iter().next().unwrap()
        } else {
            Json::Array(reports)
        };
        println!("{}", payload.stringify_pretty());
    }

    Ok(all_valid)
}

fn cmd_geo(args: &[String], json_mode: bool) -> Result<bool, String> {
    let out_dir = flag_value(args, "-o")
        .or_else(|| flag_value(args, "--out-dir"))
        .or_else(|| flag_value(args, "--out"))
        .map(PathBuf::from)
        .ok_or("geo requires `-o <out_dir>`")?;
    let id_override = flag_value(args, "--id").or_else(|| flag_value(args, "--identifier"));
    let positional = positional_args(
        args,
        &["-o", "--out-dir", "--out", "--id", "--identifier"],
    );
    let input = positional
        .first()
        .ok_or("geo requires `<model.bbmodel>` input path")?;

    let text = fs::read_to_string(input).map_err(|e| format!("read {}: {e}", input.display()))?;
    let mut model = BbModel::parse_str(&text)?;
    if let Some(custom_id) = id_override {
        model.model_identifier = bbmodel::normalize_geo_identifier(&custom_id, &model.name);
    }
    let compiled = geo::compile_bedrock(&model);
    let written = geo::write_compiled_to_dir(&compiled, &out_dir)?;

    if json_mode {
        let mut obj = Json::object();
        obj.insert("ok", Json::Bool(true));
        obj.insert("stem", Json::String(compiled.stem));
        obj.insert("identifier", Json::String(model.model_identifier));
        obj.insert(
            "files",
            Json::Array(written.into_iter().map(Json::String).collect()),
        );
        println!("{}", obj.stringify_pretty());
    } else {
        println!(
            "Compiled {} -> {} file(s) in {}:",
            input.display(),
            written.len(),
            out_dir.display()
        );
        for f in &written {
            println!("  - {f}");
        }
    }
    Ok(true)
}

fn cmd_pack(args: &[String], json_mode: bool) -> Result<bool, String> {
    let out_file = flag_value(args, "-o")
        .or_else(|| flag_value(args, "--out"))
        .map(PathBuf::from)
        .ok_or("pack requires `-o <mob.mcaddon>`")?;
    let opts = PackOptions {
        mob_id: flag_value(args, "--id"),
        display_name: flag_value(args, "--name"),
        namespace: flag_value(args, "--namespace").unwrap_or_else(|| "custom".into()),
        seed: flag_value(args, "--seed"),
    };
    let positional = positional_args(
        args,
        &["-o", "--out", "--id", "--name", "--namespace", "--seed"],
    );
    let input = positional
        .first()
        .ok_or("pack requires `<dir_or_bbmodel>` input path")?;

    let res = pack::pack_mcaddon(input, &out_file, &opts)?;
    if json_mode {
        let mut obj = Json::object();
        obj.insert("ok", Json::Bool(true));
        obj.insert("output", Json::String(out_file.display().to_string()));
        obj.insert("mob_id", Json::String(res.mob_id));
        obj.insert("entity_identifier", Json::String(res.entity_identifier));
        obj.insert("rp_uuid", Json::String(res.rp_uuid));
        obj.insert("bp_uuid", Json::String(res.bp_uuid));
        obj.insert("archived_files", Json::Number(res.archived_files as f64));
        obj.insert("size_bytes", Json::Number(res.size_bytes as f64));
        println!("{}", obj.stringify_pretty());
    } else {
        println!(
            "Packed {} ({}, {} files, {} bytes, RP={}, BP={})",
            out_file.display(),
            res.entity_identifier,
            res.archived_files,
            res.size_bytes,
            res.rp_uuid,
            res.bp_uuid
        );
    }
    Ok(true)
}

fn cmd_check(args: &[String], json_mode: bool) -> Result<bool, String> {
    let positional = positional_args(args, &[]);
    if positional.is_empty() {
        return Err(
            "check requires at least one <.mcaddon | .geo.json | .animation.json> path".into(),
        );
    }

    let mut all_ok = true;
    let mut reports = Vec::new();
    for p in positional {
        let rep = check::check_path(Path::new(&p))?;
        if !rep.ok() {
            all_ok = false;
        }
        if json_mode {
            reports.push(rep.to_json());
        } else if rep.ok() {
            println!(
                "[PASS] {} ({}, {} integrity checks passed)",
                rep.target, rep.kind, rep.checks_passed
            );
        } else {
            println!("[FAIL] {} ({}):", rep.target, rep.kind);
            for err in &rep.errors {
                println!("       - {err}");
            }
        }
    }

    if json_mode {
        let payload = if reports.len() == 1 {
            reports.into_iter().next().unwrap()
        } else {
            Json::Array(reports)
        };
        println!("{}", payload.stringify_pretty());
    }

    Ok(all_ok)
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == flag {
            return iter.next().cloned();
        }
    }
    None
}

fn positional_args(args: &[String], flags_with_values: &[&str]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if flags_with_values.contains(&arg.as_str()) {
            skip_next = true;
            continue;
        }
        if arg.starts_with('-') {
            continue;
        }
        out.push(PathBuf::from(arg));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_to_end_bbmodel_validate_geo_pack_and_check() {
        let sample_bbmodel = r#"{
          "meta": { "format_version": "4.10", "model_format": "bedrock", "box_uv": true },
          "name": "test_beetle",
          "model_identifier": "geometry.test_beetle",
          "resolution": { "width": 32, "height": 32 },
          "elements": [
            {
              "uuid": "e1",
              "type": "cube",
              "name": "body_cube",
              "from": [-3, 0, -4],
              "to": [3, 4, 4],
              "origin": [0, 2, 0],
              "rotation": [0, 0, 0],
              "uv_offset": [0, 0]
            }
          ],
          "outliner": [
            {
              "uuid": "g1",
              "name": "root",
              "origin": [0, 0, 0],
              "rotation": [0, 0, 0],
              "children": ["e1"]
            }
          ],
          "textures": [],
          "animations": [
            {
              "uuid": "a1",
              "name": "animation.test_beetle.idle",
              "loop": "loop",
              "length": 1.0,
              "animators": {
                "g1": {
                  "name": "root",
                  "keyframes": [
                    { "channel": "rotation", "time": 0.0, "data_points": [{ "x": "0", "y": "0", "z": "math.sin(query.anim_time*180)*2" }] }
                  ]
                }
              }
            }
          ]
        }"#;

        let model = BbModel::parse_str(sample_bbmodel).unwrap();
        let val = validate::validate_bbmodel(&model);
        assert!(val.is_valid(), "errors: {:?}", val.errors);
        assert!(val.grounded_at_y0);
        assert_eq!(val.obb_overlaps.len(), 0);

        let compiled = geo::compile_bedrock(&model);
        let mut geo_rep = check::CheckReport {
            target: "mem.geo.json".into(),
            kind: "bedrock_geo".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        check::check_geo_doc(&compiled.geo_json, &mut geo_rep);
        assert!(geo_rep.ok(), "geo errors: {:?}", geo_rep.errors);

        let tmp_dir = std::env::temp_dir().join("bbtool_unit_test");
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).unwrap();
        let bb_path = tmp_dir.join("test_beetle.bbmodel");
        let addon_path = tmp_dir.join("test_beetle.mcaddon");
        fs::write(&bb_path, sample_bbmodel).unwrap();

        let pack_res = pack::pack_mcaddon(
            &bb_path,
            &addon_path,
            &PackOptions {
                mob_id: None,
                display_name: Some("Test Beetle".into()),
                namespace: "custom".into(),
                seed: Some("deterministic-seed".into()),
            },
        )
        .unwrap();
        assert_eq!(pack_res.entity_identifier, "custom:test_beetle");

        let check_rep = check::check_path(&addon_path).unwrap();
        assert!(
            check_rep.ok(),
            "mcaddon check errors: {:?}",
            check_rep.errors
        );
        assert!(check_rep.checks_passed >= 10);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn bare_model_and_animation_names_compile_to_valid_bedrock() {
        // Regression test for Recheck Findings #1 & #2:
        // Blockbench 5.x stores bare `model_identifier` ("forest_fox") and users author
        // bare animation names ("idle") without `geometry.` / `animation.` prefixes.
        let bare_bbmodel = r#"{
          "meta": { "format_version": "5.0", "model_format": "bedrock", "box_uv": true },
          "name": "forest_fox",
          "model_identifier": "forest_fox",
          "resolution": { "width": 64, "height": 64 },
          "elements": [
            {
              "uuid": "e1",
              "type": "cube",
              "name": "torso",
              "from": [-3, 0, -5],
              "to": [3, 6, 5],
              "origin": [0, 3, 0],
              "rotation": [0, 0, 0],
              "uv_offset": [0, 0]
            }
          ],
          "groups": [
            { "uuid": "g1", "name": "body", "origin": [0, 3, 0], "rotation": [0, 0, 0] }
          ],
          "outliner": [
            { "uuid": "g1", "children": ["e1"] }
          ],
          "textures": [],
          "animations": [
            {
              "uuid": "a1",
              "name": "idle",
              "loop": "loop",
              "length": 1.5,
              "animators": {
                "g1": {
                  "name": "body",
                  "keyframes": [
                    { "channel": "rotation", "time": 0.0, "data_points": [{ "x": 0, "y": -4, "z": 0 }] },
                    { "channel": "rotation", "time": 1.5, "data_points": [{ "x": 0, "y": 4, "z": 0 }] }
                  ]
                }
              }
            }
          ]
        }"#;

        let model = BbModel::parse_str(bare_bbmodel).unwrap();
        assert_eq!(model.model_identifier, "geometry.forest_fox");

        let compiled = geo::compile_bedrock(&model);
        let mut geo_rep = check::CheckReport {
            target: "forest_fox.geo.json".into(),
            kind: "bedrock_geo".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        check::check_geo_doc(&compiled.geo_json, &mut geo_rep);
        assert!(geo_rep.ok(), "bare geo errors: {:?}", geo_rep.errors);

        let anim_doc = compiled.animation_json.as_ref().expect("animation json");
        let mut anim_rep = check::CheckReport {
            target: "forest_fox.animation.json".into(),
            kind: "bedrock_animation".into(),
            checks_passed: 0,
            errors: Vec::new(),
        };
        check::check_animation_doc(anim_doc, &mut anim_rep);
        assert!(anim_rep.ok(), "bare anim errors: {:?}", anim_rep.errors);
        assert!(
            anim_doc
                .get("animations")
                .and_then(|a| a.get("animation.forest_fox.idle"))
                .is_some(),
            "expected normalized key animation.forest_fox.idle"
        );
    }
}
