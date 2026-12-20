//! Tool registry + shared argument/schema helpers.

pub mod anim;
pub mod bridge;
pub mod io;
pub mod meta;
pub mod model;
pub mod research;
pub mod texture;
pub mod web;

use bbtool::bbmodel::BbModel;
use bbtool::json::Json;

use crate::cdi::{Container, Ctx, ToolDef};

pub fn register_all(container: &mut Container) {
    model::register(container);
    texture::register(container);
    anim::register(container);
    io::register(container);
    research::register(container);
    meta::register(container);
    bridge::register(container);
    web::register(container);
}

/// Lazily-built catalog used by the `help` tool (handlers don't receive the
/// container, so the CDI layer hands out a shared singleton instead).
pub fn help_container() -> &'static Container {
    static INSTANCE: std::sync::OnceLock<Container> = std::sync::OnceLock::new();
    INSTANCE.get_or_init(|| {
        let mut c = Container::new();
        register_all(&mut c);
        c
    })
}

// ---------------------------------------------------------------------------
// Schema builders
// ---------------------------------------------------------------------------

pub fn p_str(desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("string".into()));
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_num(desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("number".into()));
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_int(desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("integer".into()));
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_bool(desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("boolean".into()));
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_arr(item: Json, desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("array".into()));
    o.insert("items", item);
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_vec3(desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("array".into()));
    o.insert(
        "items",
        Json::object().tap(|x| {
            x.insert("type", Json::String("number".into()));
        }),
    );
    o.insert("minItems", Json::Number(3.0));
    o.insert("maxItems", Json::Number(3.0));
    o.insert("description", Json::String(desc.to_string()));
    o
}

pub fn p_enum(values: &[&str], desc: &str) -> Json {
    let mut o = Json::object();
    o.insert("type", Json::String("string".into()));
    o.insert(
        "enum",
        Json::Array(values.iter().map(|v| Json::String(v.to_string())).collect()),
    );
    o.insert("description", Json::String(desc.to_string()));
    o
}

/// Build an object JSON-Schema: `schema(&[("name", prop)], &["required"])`.
pub fn schema(props: &[(&str, Json)], required: &[&str]) -> Json {
    let mut properties = Json::object();
    for (name, p) in props {
        properties.insert((*name).to_string(), p.clone());
    }
    let mut o = Json::object();
    o.insert("type", Json::String("object".into()));
    o.insert("properties", properties);
    if !required.is_empty() {
        o.insert(
            "required",
            Json::Array(required.iter().map(|r| Json::String(r.to_string())).collect()),
        );
    }
    o.insert("additionalProperties", Json::Bool(false));
    o
}

pub fn tool(name: &'static str, description: &'static str, schema: Json, handler: fn(&Ctx, &Json) -> Result<Json, String>) -> ToolDef {
    ToolDef {
        name,
        description,
        schema,
        handler,
    }
}

// Tiny helper so `p_vec3` stays readable.
trait Tap: Sized {
    fn tap(self, f: impl FnOnce(&mut Self)) -> Self;
}
impl Tap for Json {
    fn tap(mut self, f: impl FnOnce(&mut Self)) -> Self {
        f(&mut self);
        self
    }
}

// ---------------------------------------------------------------------------
// Argument extraction
// ---------------------------------------------------------------------------

pub fn req_str<'a>(args: &'a Json, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Json::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("missing required string field {key:?}"))
}

pub fn opt_str(args: &Json, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Json::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn opt_f64(args: &Json, key: &str) -> Option<f64> {
    args.get(key).and_then(Json::as_f64)
}

pub fn opt_bool(args: &Json, key: &str) -> Option<bool> {
    args.get(key).and_then(Json::as_bool)
}

pub fn opt_u64(args: &Json, key: &str) -> Option<u64> {
    opt_f64(args, key).map(|v| v as u64)
}

pub fn opt_vec3(args: &Json, key: &str) -> Result<Option<[f64; 3]>, String> {
    match args.get(key) {
        None | Some(Json::Null) => Ok(None),
        Some(v) => vec3_of(v, key).map(Some),
    }
}

pub fn vec3_of(v: &Json, key: &str) -> Result<[f64; 3], String> {
    let arr = v
        .as_array()
        .ok_or_else(|| format!("field {key:?} must be a [x, y, z] array"))?;
    if arr.len() != 3 {
        return Err(format!("field {key:?} must have exactly 3 numbers"));
    }
    let mut out = [0.0f64; 3];
    for (i, item) in arr.iter().enumerate() {
        out[i] = item
            .as_f64()
            .ok_or_else(|| format!("field {key:?}[{i}] must be a number"))?;
    }
    Ok(out)
}

pub fn opt_str_list(args: &Json, key: &str) -> Option<Vec<String>> {
    match args.get(key) {
        Some(Json::Array(arr)) => Some(
            arr.iter()
                .filter_map(Json::as_str)
                .map(str::to_string)
                .collect(),
        ),
        Some(Json::String(s)) => Some(vec![s.clone()]),
        _ => None,
    }
}

/// `faces` accepts "all" or a list of face directions.
pub fn faces_selection(args: &Json) -> Result<Vec<String>, String> {
    const DIRS: [&str; 6] = ["north", "east", "south", "west", "up", "down"];
    match args.get("faces") {
        None | Some(Json::Null) => Ok(DIRS.iter().map(|s| s.to_string()).collect()),
        Some(Json::String(s)) if s == "all" || s == "*" => {
            Ok(DIRS.iter().map(|s| s.to_string()).collect())
        }
        Some(Json::String(s)) => {
            let lower = s.to_ascii_lowercase();
            if DIRS.contains(&lower.as_str()) {
                Ok(vec![lower])
            } else {
                Err(format!("unknown face {s:?} (use all|north|east|south|west|up|down)"))
            }
        }
        Some(Json::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let name = item
                    .as_str()
                    .ok_or("faces array must contain strings")?
                    .to_ascii_lowercase();
                if !DIRS.contains(&name.as_str()) {
                    return Err(format!("unknown face {name:?}"));
                }
                out.push(name);
            }
            if out.is_empty() {
                return Err("faces list is empty".into());
            }
            Ok(out)
        }
        _ => Err("faces must be \"all\" or an array of face names".into()),
    }
}

// ---------------------------------------------------------------------------
// Model access helpers (with auto-persist)
// ---------------------------------------------------------------------------

type ToolResult = Result<Json, String>;

/// Run `f` against the active model, persisting the session afterwards.
pub fn with_model_mut<F>(ctx: &Ctx, f: F) -> ToolResult
where
    F: FnOnce(&mut BbModel) -> ToolResult,
{
    let path = ctx.session_path();
    let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
    let model = sess.require(&path)?;
    let out = f(model)?;
    sess.persist(&path)?;
    Ok(out)
}

/// Run `f` against the active model read-only.
pub fn with_model<F>(ctx: &Ctx, f: F) -> ToolResult
where
    F: FnOnce(&BbModel) -> ToolResult,
{
    let path = ctx.session_path();
    let mut sess = ctx.session.write().unwrap_or_else(|p| p.into_inner());
    let model = sess.require(&path)?;
    f(model)
}

pub fn find_bone<'a>(model: &'a BbModel, name: &str) -> Result<&'a bbtool::bbmodel::BbBone, String> {
    model
        .bones
        .iter()
        .find(|b| b.name == name)
        .ok_or_else(|| format!("bone {name:?} not found (bone_list for available bones)"))
}

#[allow(dead_code)]
pub fn find_bone_mut<'a>(
    model: &'a mut BbModel,
    name: &str,
) -> Result<&'a mut bbtool::bbmodel::BbBone, String> {
    model
        .bones
        .iter_mut()
        .find(|b| b.name == name)
        .ok_or_else(|| format!("bone {name:?} not found (bone_list for available bones)"))
}

#[allow(dead_code)]
pub fn find_element<'a>(
    model: &'a BbModel,
    name: &str,
) -> Result<&'a bbtool::bbmodel::BbElement, String> {
    model
        .elements
        .iter()
        .find(|e| e.name == name)
        .ok_or_else(|| format!("element {name:?} not found (cube_list for available cubes)"))
}

#[allow(dead_code)]
pub fn find_element_mut<'a>(
    model: &'a mut BbModel,
    name: &str,
) -> Result<&'a mut bbtool::bbmodel::BbElement, String> {
    model
        .elements
        .iter_mut()
        .find(|e| e.name == name)
        .ok_or_else(|| format!("element {name:?} not found (cube_list for available cubes)"))
}

#[allow(dead_code)]
pub fn unique_name(existing: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(existing) {
        return existing.to_string();
    }
    let mut n = 2;
    loop {
        let cand = format!("{existing}_{n}");
        if !taken(&cand) {
            return cand;
        }
        n += 1;
    }
}

pub fn counts_json(model: &BbModel) -> Json {
    let mut o = Json::object();
    o.insert("model_name", Json::String(model.name.clone()));
    o.insert("identifier", Json::String(model.model_identifier.clone()));
    o.insert("format", Json::String(model.model_format.clone()));
    o.insert("bones", Json::Number(model.bones.len() as f64));
    o.insert("elements", Json::Number(model.elements.len() as f64));
    o.insert("textures", Json::Number(model.textures.len() as f64));
    o.insert("animations", Json::Number(model.animations.len() as f64));
    o.insert("texture_width", Json::Number(f64::from(model.tex_width)));
    o.insert("texture_height", Json::Number(f64::from(model.tex_height)));
    o
}

/// `#rgb` / `#rrggbb` / `#rrggbbaa` + a few names → RGBA.
pub fn parse_color(s: &str) -> Result<[u8; 4], String> {
    let t = s.trim().to_ascii_lowercase();
    let named: Option<[u8; 4]> = match t.as_str() {
        "transparent" | "none" | "clear" => Some([0, 0, 0, 0]),
        "white" => Some([255, 255, 255, 255]),
        "black" => Some([0, 0, 0, 255]),
        "red" => Some([220, 60, 60, 255]),
        "green" => Some([70, 180, 90, 255]),
        "blue" => Some([70, 120, 220, 255]),
        "yellow" => Some([240, 210, 70, 255]),
        "orange" => Some([240, 150, 50, 255]),
        "purple" => Some([160, 90, 210, 255]),
        "pink" => Some([240, 140, 190, 255]),
        "cyan" => Some([80, 200, 210, 255]),
        "gray" | "grey" => Some([130, 130, 130, 255]),
        _ => None,
    };
    if let Some(c) = named {
        return Ok(c);
    }
    let hex = t.strip_prefix('#').unwrap_or(&t);
    let nib = |c: u8| -> Result<u8, String> {
        (c as char)
            .to_digit(16)
            .map(|d| d as u8)
            .ok_or_else(|| format!("invalid color {s:?}"))
    };
    match hex.len() {
        3 => Ok([
            nib(hex.as_bytes()[0])? * 17,
            nib(hex.as_bytes()[1])? * 17,
            nib(hex.as_bytes()[2])? * 17,
            255,
        ]),
        6 => Ok([
            nib(hex.as_bytes()[0])? * 16 + nib(hex.as_bytes()[1])?,
            nib(hex.as_bytes()[2])? * 16 + nib(hex.as_bytes()[3])?,
            nib(hex.as_bytes()[4])? * 16 + nib(hex.as_bytes()[5])?,
            255,
        ]),
        8 => Ok([
            nib(hex.as_bytes()[0])? * 16 + nib(hex.as_bytes()[1])?,
            nib(hex.as_bytes()[2])? * 16 + nib(hex.as_bytes()[3])?,
            nib(hex.as_bytes()[4])? * 16 + nib(hex.as_bytes()[5])?,
            nib(hex.as_bytes()[6])? * 16 + nib(hex.as_bytes()[7])?,
        ]),
        _ => Err(format!(
            "invalid color {s:?} (use #rgb, #rrggbb, #rrggbbaa or a named color)"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_parsing() {
        assert_eq!(parse_color("#fff").unwrap(), [255, 255, 255, 255]);
        assert_eq!(parse_color("#000000").unwrap(), [0, 0, 0, 255]);
        assert_eq!(parse_color("red").unwrap(), [220, 60, 60, 255]);
        assert_eq!(parse_color("#10203040").unwrap(), [0x10, 0x20, 0x30, 0x40]);
        assert!(parse_color("chartreuse-ish").is_err());
    }

    #[test]
    fn faces_selection_accepts_all_forms() {
        let a = json_obj(&[("faces", Json::String("north".into()))]);
        assert_eq!(faces_selection(&a).unwrap(), vec!["north"]);
        let b = json_obj(&[("faces", Json::String("all".into()))]);
        assert_eq!(faces_selection(&b).unwrap().len(), 6);
        let c = json_obj(&[(
            "faces",
            Json::Array(vec![Json::String("up".into()), Json::String("down".into())]),
        )]);
        assert_eq!(faces_selection(&c).unwrap(), vec!["up", "down"]);
    }

    fn json_obj(pairs: &[(&str, Json)]) -> Json {
        let mut o = Json::object();
        for (k, v) in pairs {
            o.insert(*k, v.clone());
        }
        o
    }
}
