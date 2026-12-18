//! Headless SVG renderer — projects the active model with an orthographic or
//! isometric camera so agents (and humans) can *see* a model with zero GPU.
//!
//! Honesty contract (plan T6): this is a **structural schematic**. Rest-pose
//! element/bone rotations ARE applied (same ZYX convention as bbtool
//! validation), but textures, UVs and animated poses are NOT rendered —
//! never present this as a visual/gameplay pass.

use bbtool::bbmodel::{BbModel, BbElement};

use crate::uvx;

const VIEWS: [&str; 4] = ["iso", "front", "side", "top"];

#[derive(Clone, Copy)]
struct Pt3 {
    x: f64,
    y: f64,
    z: f64,
}

fn corners(el: &BbElement) -> [Pt3; 8] {
    let (x0, x1) = (el.from[0].min(el.to[0]), el.from[0].max(el.to[0]));
    let (y0, y1) = (el.from[1].min(el.to[1]), el.from[1].max(el.to[1]));
    let (z0, z1) = (el.from[2].min(el.to[2]), el.from[2].max(el.to[2]));
    let mut c = [Pt3 { x: 0.0, y: 0.0, z: 0.0 }; 8];
    for (i, p) in c.iter_mut().enumerate() {
        p.x = if i & 1 == 0 { x0 } else { x1 };
        p.y = if i & 2 == 0 { y0 } else { y1 };
        p.z = if i & 4 == 0 { z0 } else { z1 };
    }
    c
}

/// Project world → screen (x right, y down) plus a depth scalar (bigger = nearer).
fn project(p: Pt3, view: &str) -> (f64, f64, f64) {
    match view {
        "front" => (p.x, -p.y, -p.z),           // camera at -Z
        "side" => (-p.z, -p.y, p.x),            // camera at +X
        "top" => (p.x, p.z, p.y),               // camera at +Y
        _ => {
            // isometric, camera in the (+X,+Y,+Z) octant
            let c30 = 0.866_025_4;
            let s30 = 0.5;
            (
                (p.x - p.z) * c30,
                (p.x + p.z) * s30 - p.y,
                -(p.x + p.y + p.z),
            )
        }
    }
}

// Rest-pose transform math — identical ZYX Euler convention to
// bbtool::validate::rot_zyx so preview and validation agree.
type M3 = [[f64; 3]; 3];

fn rot_zyx(deg: [f64; 3]) -> M3 {
    let (rx, ry, rz) = (deg[0].to_radians(), deg[1].to_radians(), deg[2].to_radians());
    let (cx, sx) = (rx.cos(), rx.sin());
    let (cy, sy) = (ry.cos(), ry.sin());
    let (cz, sz) = (rz.cos(), rz.sin());
    [
        [cz * cy, sz * cy, -sy],
        [cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
        [cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx],
    ]
}

fn mat_vec(m: &M3, v: [f64; 3]) -> [f64; 3] {
    [
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}

fn is_zero_rot(r: &[f64; 3]) -> bool {
    r[0].abs() < 1e-5 && r[1].abs() < 1e-5 && r[2].abs() < 1e-5
}

fn rotate_about(m: &M3, pivot: [f64; 3], p: [f64; 3]) -> [f64; 3] {
    let d = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
    let r = mat_vec(m, d);
    [r[0] + pivot[0], r[1] + pivot[1], r[2] + pivot[2]]
}

/// World-space point for a model-space corner: element rotation about its
/// origin, then each ancestor bone's rest rotation about its pivot.
fn world_point(
    bone_map: &std::collections::BTreeMap<&str, &bbtool::bbmodel::BbBone>,
    el: &BbElement,
    p: [f64; 3],
) -> [f64; 3] {
    let mut q = if is_zero_rot(&el.rotation) {
        p
    } else {
        rotate_about(&rot_zyx(el.rotation), el.origin, p)
    };
    let mut cur = el.parent_bone.as_deref();
    let mut guard = 0usize;
    while let Some(name) = cur {
        let Some(b) = bone_map.get(name) else { break };
        if !is_zero_rot(&b.rotation) {
            q = rotate_about(&rot_zyx(b.rotation), b.origin, q);
        }
        cur = b.parent.as_deref();
        guard += 1;
        if guard > 64 {
            break;
        }
    }
    q
}

/// Bone pivot in world space (ancestor rotations only — a bone's own
/// rotation pivots around its origin, which is invariant).
fn bone_pivot_world(
    bone_map: &std::collections::BTreeMap<&str, &bbtool::bbmodel::BbBone>,
    b: &bbtool::bbmodel::BbBone,
) -> [f64; 3] {
    let mut q = b.origin;
    let mut cur = b.parent.as_deref();
    let mut guard = 0usize;
    while let Some(name) = cur {
        let Some(p) = bone_map.get(name) else { break };
        if !is_zero_rot(&p.rotation) {
            q = rotate_about(&rot_zyx(p.rotation), p.origin, q);
        }
        cur = p.parent.as_deref();
        guard += 1;
        if guard > 64 {
            break;
        }
    }
    q
}

fn hue_to_rgb(h: f64) -> (u8, u8, u8) {
    let h = h.rem_euclid(360.0);
    let s: f64 = 0.65;
    let l: f64 = 0.55;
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

fn name_hue(name: &str) -> f64 {
    let mut h: u32 = 2166136261;
    for b in name.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(16777619);
    }
    f64::from(h % 360)
}

/// Render the model as a standalone SVG document.
pub fn render_svg(model: &BbModel, view: &str, show_labels: bool) -> Result<String, String> {
    let view = if VIEWS.contains(&view) {
        view
    } else {
        return Err(format!(
            "unknown view {view:?} (choose one of {VIEWS:?})"
        ));
    };

    let cubes: Vec<&BbElement> = model
        .elements
        .iter()
        .filter(|e| e.visibility && e.kind == "cube")
        .collect();
    if cubes.is_empty() {
        return Err("model has no visible cubes to render".into());
    }

    // Transform-aware projection: rest-pose element + bone rotations are
    // applied BEFORE projection (T6 — the old schematic ignored them).
    let bone_map: std::collections::BTreeMap<&str, &bbtool::bbmodel::BbBone> =
        model.bones.iter().map(|b| (b.name.as_str(), b)).collect();

    // Project everything, gather bounds.
    let mut min_s = [f64::INFINITY, f64::INFINITY];
    let mut max_s = [f64::NEG_INFINITY, f64::NEG_INFINITY];
    let mut cube_pts: Vec<[(f64, f64, f64); 8]> = Vec::with_capacity(cubes.len());
    for el in &cubes {
        let mut pts = [(0.0, 0.0, 0.0); 8];
        for (i, p) in corners(el).iter().enumerate() {
            let w = world_point(&bone_map, el, [p.x, p.y, p.z]);
            pts[i] = project(Pt3 { x: w[0], y: w[1], z: w[2] }, view);
            min_s[0] = min_s[0].min(pts[i].0);
            max_s[0] = max_s[0].max(pts[i].0);
            min_s[1] = min_s[1].min(pts[i].1);
            max_s[1] = max_s[1].max(pts[i].1);
        }
        cube_pts.push(pts);
    }
    // Include bone pivots.
    let mut pivots = Vec::new();
    for b in &model.bones {
        let w = bone_pivot_world(&bone_map, b);
        let (sx, sy, d) = project(Pt3 { x: w[0], y: w[1], z: w[2] }, view);
        min_s[0] = min_s[0].min(sx);
        max_s[0] = max_s[0].max(sx);
        min_s[1] = min_s[1].min(sy);
        max_s[1] = max_s[1].max(sy);
        pivots.push((b.name.clone(), sx, sy, d));
    }

    let pad = 18.0f64;
    let vb_x = min_s[0] - pad;
    let vb_y = min_s[1] - pad;
    let vb_w = (max_s[0] - min_s[0] + pad * 2.0).max(1.0);
    let vb_h = (max_s[1] - min_s[1] + pad * 2.0).max(1.0);

    // Painter's algorithm: draw far faces first.
    const FACES: [[usize; 4]; 6] = [
        [0, 1, 3, 2], // bottom (y0)
        [4, 6, 7, 5], // top (y1)
        [0, 4, 5, 1], // z0 (north)
        [2, 3, 7, 6], // z1 (south)
        [0, 2, 6, 4], // x0 (west)
        [1, 5, 7, 3], // x1 (east)
    ];
    const EDGES: [[usize; 2]; 12] = [
        [0, 1],
        [1, 3],
        [3, 2],
        [2, 0],
        [4, 5],
        [5, 7],
        [7, 6],
        [6, 4],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
    ];

    let mut faces: Vec<(f64, String)> = Vec::new(); // (depth, svg)
    for (ci, el) in cubes.iter().enumerate() {
        let pts = cube_pts[ci];
        let (r, g, b) = hue_to_rgb(name_hue(&el.name));
        let depth_base = pts.iter().map(|p| p.2).sum::<f64>() / 8.0;
        for face in FACES {
            let depth = face
                .iter()
                .map(|&i| pts[i].2)
                .sum::<f64>()
                / 4.0;
            let poly: String = face
                .iter()
                .map(|&i| format!("{:.3},{:.3}", pts[i].0, pts[i].1))
                .collect::<Vec<_>>()
                .join(" ");
            faces.push((
                depth,
                format!(
                    "<polygon points=\"{poly}\" fill=\"rgba({r},{g},{b},0.16)\" stroke=\"#{r:02x}{g:02x}{b:02x}\" stroke-width=\"0.35\" stroke-linejoin=\"round\"/>"
                ),
            ));
            let _ = depth_base;
        }
        // Cube outline (always on top of its own fills).
        let outline: String = EDGES
            .iter()
            .map(|e| {
                let (a, bidx) = (e[0], e[1]);
                format!(
                    "<line x1=\"{:.3}\" y1=\"{:.3}\" x2=\"{:.3}\" y2=\"{:.3}\"/>",
                    pts[a].0, pts[a].1, pts[bidx].0, pts[bidx].1
                )
            })
            .collect::<Vec<_>>()
            .join("");
        faces.push((
            f64::INFINITY,
            format!(
                "<g stroke=\"#{r:02x}{g:02x}{b:02x}\" stroke-width=\"0.7\" stroke-linecap=\"round\">{outline}</g>"
            ),
        ));
        if show_labels {
            let cx = pts.iter().map(|p| p.0).sum::<f64>() / 8.0;
            let cy = pts.iter().map(|p| p.1).sum::<f64>() / 8.0;
            faces.push((
                f64::INFINITY,
                format!(
                    "<text x=\"{cx:.3}\" y=\"{cy:.3}\" font-size=\"2.4\" fill=\"#e8e8e8\" text-anchor=\"middle\" font-family=\"monospace\">{}</text>",
                    xml_escape(&el.name)
                ),
            ));
        }
    }
    faces.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut svg = String::with_capacity(8192);
    svg.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"760\" height=\"{}\" viewBox=\"{vb_x:.3} {vb_y:.3} {vb_w:.3} {vb_h:.3}\" font-family=\"monospace\">\n",
        ((760.0 * vb_h) / vb_w).round().clamp(200.0, 900.0) as u32
    ));
    svg.push_str("<rect x=\"-10000\" y=\"-10000\" width=\"20000\" height=\"20000\" fill=\"#101418\"/>\n");

    // Ground line (y = 0) for views where it is meaningful.
    if let Some((min_w, max_w)) = uvx::world_bounds(model) {
        if view != "top" {
            let a = project(Pt3 { x: min_w[0] - 4.0, y: 0.0, z: min_w[2] }, view);
            let b = project(Pt3 { x: max_w[0] + 4.0, y: 0.0, z: max_w[2] }, view);
            svg.push_str(&format!(
                "<line x1=\"{:.3}\" y1=\"{:.3}\" x2=\"{:.3}\" y2=\"{:.3}\" stroke=\"#2f3a45\" stroke-width=\"0.5\" stroke-dasharray=\"2,2\"/>\n",
                a.0, a.1, b.0, b.1
            ));
        }
    }

    for (_, markup) in faces {
        svg.push_str(&markup);
        svg.push('\n');
    }

    for (name, sx, sy, _) in &pivots {
        svg.push_str(&format!(
            "<circle cx=\"{sx:.3}\" cy=\"{sy:.3}\" r=\"1.4\" fill=\"#ffb454\" stroke=\"#101418\" stroke-width=\"0.4\"/>\n"
        ));
        if show_labels {
            svg.push_str(&format!(
                "<text x=\"{:.3}\" y=\"{:.3}\" font-size=\"2.2\" fill=\"#ffb454\" text-anchor=\"start\" font-family=\"monospace\">{}</text>\n",
                sx + 2.0,
                sy - 1.0,
                xml_escape(name)
            ));
        }
    }

    svg.push_str(&format!(
        "<text x=\"{:.3}\" y=\"{:.3}\" font-size=\"3\" fill=\"#5c6b7a\" text-anchor=\"start\" font-family=\"monospace\">forge view: {view} · bones: {} · cubes: {}</text>\n",
        vb_x + 4.0,
        vb_y + 7.0,
        model.bones.len(),
        cubes.len()
    ));
    svg.push_str("</svg>\n");
    Ok(svg)
}

fn xml_escape(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '&' => "&amp;".to_string(),
            '"' => "&quot;".to_string(),
            other => other.to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use bbtool::bbmodel::BbElement;

    fn cube() -> BbElement {
        BbElement {
            uuid: "u".into(),
            kind: "cube".into(),
            name: "body".into(),
            parent_bone: None,
            from: [-4.0, 0.0, -3.0],
            to: [4.0, 12.0, 3.0],
            origin: [0.0, 6.0, 0.0],
            rotation: [0.0; 3],
            inflate: 0.0,
            mirror_uv: false,
            box_uv: true,
            uv_offset: [0.0, 0.0],
            faces: None,
            visibility: true,
        }
    }

    #[test]
    fn renders_svg_for_every_view() {
        let model = BbModel {
            name: "t".into(),
            model_format: "bedrock".into(),
            model_identifier: "geometry.t".into(),
            tex_width: 64,
            tex_height: 64,
            bones: Vec::new(),
            elements: vec![cube()],
            textures: Vec::new(),
            animations: Vec::new(),
            duplicate_uuids: Vec::new(),
            orphan_outliner_refs: Vec::new(),
        };
        for v in VIEWS {
            let svg = render_svg(&model, v, true).unwrap();
            assert!(svg.starts_with("<svg"), "view {v}");
            assert!(svg.contains("body"), "view {v}");
            assert!(svg.ends_with("</svg>\n"), "view {v}");
        }
        assert!(render_svg(&model, "worm", false).is_err());
    }

    #[test]
    fn rotation_changes_projection() {
        use bbtool::bbmodel::{BbBone, BbElement, BbModel};
        let mk = |rot: [f64; 3]| BbModel {
            name: "r".into(),
            model_format: "bedrock".into(),
            model_identifier: "geometry.r".into(),
            tex_width: 64,
            tex_height: 64,
            bones: vec![BbBone {
                uuid: "b".into(),
                name: "root".into(),
                parent: None,
                origin: [0.0; 3],
                rotation: [0.0; 3],
                mirror_uv: false,
                visibility: true,
            }],
            elements: vec![BbElement {
                uuid: "e".into(),
                kind: "cube".into(),
                name: "bar".into(),
                parent_bone: Some("root".into()),
                // long thin bar: rotation about Z must visibly change its footprint
                from: [0.0, 0.0, 0.0],
                to: [20.0, 2.0, 2.0],
                origin: [0.0; 3],
                rotation: rot,
                inflate: 0.0,
                mirror_uv: false,
                box_uv: true,
                uv_offset: [0.0, 0.0],
                faces: None,
                visibility: true,
            }],
            textures: vec![],
            animations: vec![],
            duplicate_uuids: vec![],
            orphan_outliner_refs: vec![],
        };
        let plain = render_svg(&mk([0.0; 3]), "front", false).unwrap();
        let turned = render_svg(&mk([0.0, 0.0, 90.0]), "front", false).unwrap();
        assert_ne!(plain, turned, "rotated cube must project differently");
        // bone rest rotation must matter too
        let mut bone_rot = mk([0.0; 3]);
        bone_rot.bones[0].rotation = [0.0, 0.0, 90.0];
        let bone_turned = render_svg(&bone_rot, "front", false).unwrap();
        assert_ne!(plain, bone_turned, "bone rotation must be applied");
    }
}
