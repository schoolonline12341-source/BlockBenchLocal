//! Texture tools — template generation and face/region painting on RGBA PNGs.

use bbtool::bbmodel::BbTexture;
use bbtool::json::Json;

use crate::cdi::{Container, Ctx};
use crate::pngx::{self, Image};
use crate::sha256::sha256_hex;
use crate::tools::*;
use crate::uvx;

pub fn register(c: &mut Container) {
    c.register(tool(
        "texture_generate",
        "Generate the model's texture template as an RGBA PNG: auto UV-packs first, then fills every cube face with a distinct hue (style=faces), a solid color, or a checkerboard. Replaces the session texture.",
        schema(
            &[
                ("style", p_enum(&["faces", "solid", "checker"], "Template style (default faces: per-face hue + border)")),
                ("color", p_str("Base color (#rrggbb / named) for solid or checker (default #3a4a5a)")),
                ("checker_alt", p_str("Second checker color (default #26323f)")),
                ("pack_uv", p_bool("Run box-UV packing first (default true)")),
                ("save_path", p_str("Also write the PNG to this sandbox path")),
            ],
            &[],
        ),
        texture_generate,
    ));
    c.register(tool(
        "texture_paint",
        "Paint the session texture: either a cube's faces (element+faces+color, uses exact box-UV rects) or a raw texture rectangle (rect=[x,y,w,h]). Colors: #rrggbb, #rrggbbaa, or names (red, transparent, ...).",
        schema(
            &[
                ("element", p_str("Cube name whose faces to paint")),
                ("faces", p_str("\"all\" (default) or list of north/east/south/west/up/down")),
                ("color", p_str("Paint color (#rgb, #rrggbb, #rrggbbaa, named)")),
                ("rect", p_arr(p_num("number"), "Raw texture rect [x,y,w,h] when no element is given")),
            ],
            &["color"],
        ),
        texture_paint,
    ));
}

/// Ensure a texture exists in the session; returns its RGBA image.
fn load_texture(model: &bbtool::bbmodel::BbModel) -> Result<Image, String> {
    let w = model.tex_width.max(1);
    let h = model.tex_height.max(1);
    if let Some(t) = model.textures.first() {
        if !t.png_bytes.is_empty() {
            let img = pngx::decode(&t.png_bytes)?;
            if img.width != w || img.height != h {
                // Texture resolution changed since paint time: resample by
                // clamping into the new canvas (paint into fresh buffer).
                let mut fresh = Image::new(w, h);
                for y in 0..h.min(img.height) {
                    for x in 0..w.min(img.width) {
                        fresh.set_pixel(x, y, img.get_pixel(x, y));
                    }
                }
                return Ok(fresh);
            }
            return Ok(img);
        }
    }
    Ok(Image::new(w, h))
}

fn store_texture(model: &mut bbtool::bbmodel::BbModel, img: &Image) -> Result<(), String> {
    let png = pngx::encode(img)?;
    if model.textures.is_empty() {
        model.textures.push(BbTexture { png_bytes: png });
    } else {
        model.textures[0].png_bytes = png;
    }
    Ok(())
}

fn darken(c: [u8; 4], f: f64) -> [u8; 4] {
    [
        (f64::from(c[0]) * f) as u8,
        (f64::from(c[1]) * f) as u8,
        (f64::from(c[2]) * f) as u8,
        c[3],
    ]
}

fn texture_generate(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let style = opt_str(args, "style").unwrap_or_else(|| "faces".into());
    let color = opt_str(args, "color").unwrap_or_else(|| "#3a4a5a".into());
    let checker_alt = opt_str(args, "checker_alt").unwrap_or_else(|| "#26323f".into());
    let pack_uv = opt_bool(args, "pack_uv").unwrap_or(true);
    let save_path = opt_str(args, "path").or_else(|| opt_str(args, "save_path"));

    let base = parse_color(&color)?;
    let alt = parse_color(&checker_alt)?;

    with_model_mut(ctx, |m| {
        let mut packed = false;
        if pack_uv && m.elements.iter().any(|e| e.kind == "cube") {
            uvx::pack(m, true)?;
            packed = true;
        }
        let w = m.tex_width.max(1);
        let h = m.tex_height.max(1);
        let mut img = Image::new(w, h);

        match style.as_str() {
            "solid" => img.fill(base),
            "checker" => img.fill_checker(base, alt, 8),
            "faces" => {
                img.fill([0, 0, 0, 0]);
                for el in m.elements.iter().filter(|e| e.kind == "cube" && e.visibility) {
                    for dir in uvx::FACE_DIRS {
                        let Some(rect) = uvx::face_rect(el, dir) else {
                            continue;
                        };
                        let (r, g, b) = face_hue(&el.name, dir);
                        let x = rect[0].min(rect[2]).round() as i64;
                        let y = rect[1].min(rect[3]).round() as i64;
                        let rw = (rect[0] - rect[2]).abs().round() as i64;
                        let rh = (rect[1] - rect[3]).abs().round() as i64;
                        let fill = [r, g, b, 255];
                        img.fill_rect(x, y, rw, rh, fill);
                        // 1px border for readability.
                        let edge = darken(fill, 0.62);
                        img.fill_rect(x, y, rw, 1, edge);
                        img.fill_rect(x, y + rh - 1, rw, 1, edge);
                        img.fill_rect(x, y, 1, rh, edge);
                        img.fill_rect(x + rw - 1, y, 1, rh, edge);
                    }
                }
            }
            other => return Err(format!("unknown style {other:?} (faces|solid|checker)")),
        }

        let png = pngx::encode(&img)?;
        let sha = sha256_hex(&png);
        store_texture(m, &img)?;

        let mut out = Json::object();
        out.insert("generated", Json::Bool(true));
        out.insert("style", Json::String(style));
        out.insert("width", Json::Number(f64::from(w)));
        out.insert("height", Json::Number(f64::from(h)));
        out.insert("uv_packed", Json::Bool(packed));
        out.insert("png_bytes", Json::Number(png.len() as f64));
        out.insert("sha256", Json::String(sha));
        if let Some(p) = save_path {
            let cfg = ctx.config.read().unwrap();
            let written = crate::sandbox::write_file(&cfg, &p, &png)?;
            out.insert("path", Json::String(written.display().to_string()));
        }
        out.insert(
            "evidence",
            Json::Array(vec![Json::String(format!(
                "decoded template is {w}x{h} RGBA; face rects come from the same box-UV math as Bedrock export"
            ))]),
        );
        Ok(out)
    })
}

fn face_hue(cube: &str, dir: &str) -> (u8, u8, u8) {
    let mut h: u32 = 2166136261;
    for b in cube.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(16777619);
    }
    for b in dir.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(16777619);
    }
    // Distinct hue per face direction, jittered per cube.
    let dir_idx = match dir {
        "north" => 0.0,
        "east" => 60.0,
        "south" => 120.0,
        "west" => 180.0,
        "up" => 240.0,
        _ => 300.0,
    };
    let hue = (dir_idx + f64::from(h % 30)) % 360.0;
    hue_rgb(hue, 0.62, 0.6)
}

fn hue_rgb(h: f64, s: f64, l: f64) -> (u8, u8, u8) {
    let h = h.rem_euclid(360.0);
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = h / 60.0;
    let x = c * (1.0 - (hp.rem_euclid(2.0) - 1.0).abs());
    let (r1, g1, b1) = match hp as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    (
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

fn texture_paint(ctx: &Ctx, args: &Json) -> Result<Json, String> {
    let color_str = req_str(args, "color")?;
    let rgba = parse_color(color_str)?;
    let element = opt_str(args, "element");
    let faces = faces_selection(args)?;
    let rect = match args.get("rect") {
        None | Some(Json::Null) => None,
        Some(v) => {
            let arr = v
                .as_array()
                .ok_or("rect must be [x,y,w,h]")?;
            if arr.len() != 4 {
                return Err("rect must be [x,y,w,h]".into());
            }
            let mut nums = [0.0f64; 4];
            for (i, item) in arr.iter().enumerate() {
                nums[i] = item.as_f64().ok_or_else(|| format!("rect[{i}] must be a number"))?;
            }
            Some(nums)
        }
    };

    if element.is_none() && rect.is_none() {
        return Err("provide either `element` (+faces) or a raw `rect`".into());
    }

    with_model_mut(ctx, |m| {
        let mut img = load_texture(m)?;
        let mut painted: Vec<Json> = Vec::new();
        let mut pixels = 0u64;

        if let Some(el_name) = element {
            let idx = m
                .elements
                .iter()
                .position(|e| e.name == el_name)
                .ok_or_else(|| format!("cube {el_name:?} not found"))?;
            if !m.elements[idx].box_uv && m.elements[idx].faces.is_none() {
                return Err(format!(
                    "cube {el_name:?} has no UV layout — run uv_pack first"
                ));
            }
            for dir in &faces {
                let Some(r) = uvx::face_rect(&m.elements[idx], dir) else {
                    continue;
                };
                let x = r[0].min(r[2]).round() as i64;
                let y = r[1].min(r[3]).round() as i64;
                let rw = (r[0] - r[2]).abs().round() as i64;
                let rh = (r[1] - r[3]).abs().round() as i64;
                let n = img.fill_rect(x, y, rw, rh, rgba);
                pixels += n;
                painted.push(Json::String(format!(
                    "{el_name}:{dir} -> [{x},{y},{rw},{rh}] ({n} px)"
                )));
            }
        } else if let Some(r) = rect {
            let n = img.fill_rect(r[0] as i64, r[1] as i64, r[2] as i64, r[3] as i64, rgba);
            pixels += n;
            painted.push(Json::String(format!(
                "rect [{},{},{},{}] ({n} px)",
                r[0], r[1], r[2], r[3]
            )));
        }

        if pixels == 0 {
            return Err("nothing painted (check face rects / bounds)".into());
        }
        let png = pngx::encode(&img)?;
        let sha = sha256_hex(&png);
        store_texture(m, &img)?;

        let mut out = Json::object();
        out.insert("painted_pixels", Json::Number(pixels as f64));
        out.insert("rects", Json::Array(painted));
        out.insert("sha256", Json::String(sha));
        out.insert("texture_width", Json::Number(f64::from(m.tex_width)));
        out.insert("texture_height", Json::Number(f64::from(m.tex_height)));
        Ok(out)
    })
}
