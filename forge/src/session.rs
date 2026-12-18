//! The modeling session: one active `.bbmodel`, persisted after every mutation.

use std::fs;
use std::path::Path;

use bbtool::bbmodel::BbModel;
use bbtool::json::Json;

use crate::bbwrite;

pub struct Session {
    pub model: Option<BbModel>,
    /// Whether a disk load has already been attempted for this session.
    pub load_attempted: bool,
    /// Where the model came from ("session", an import path, ...).
    pub origin: Option<String>,
}

impl Session {
    pub fn new() -> Self {
        Self {
            model: None,
            load_attempted: false,
            origin: None,
        }
    }

    /// Load the persisted session file once, if nothing is in memory yet.
    pub fn ensure_loaded(&mut self, path: &Path) -> Result<(), String> {
        if self.model.is_none() && !self.load_attempted {
            self.load_attempted = true;
            if path.exists() {
                let text = fs::read_to_string(path)
                    .map_err(|e| format!("read session {}: {e}", path.display()))?;
                let model = BbModel::parse_str(&text)
                    .map_err(|e| format!("parse session {}: {e}", path.display()))?;
                self.origin = Some(path.display().to_string());
                self.model = Some(model);
            }
        }
        Ok(())
    }

    /// The active model, loading the persisted session on first use.
    pub fn require(&mut self, path: &Path) -> Result<&mut BbModel, String> {
        self.ensure_loaded(path)?;
        self.model.as_mut().ok_or_else(|| {
            "no active model — run model_create (new) or import_bbmodel (existing .bbmodel)".to_string()
        })
    }

    pub fn set(&mut self, model: BbModel, origin: impl Into<String>) {
        self.load_attempted = true;
        self.origin = Some(origin.into());
        self.model = Some(model);
    }

    #[allow(dead_code)]
    pub fn clear(&mut self) {
        self.load_attempted = false;
        self.origin = None;
        self.model = None;
    }

    /// Persist the active model back to its session file (bbmodel JSON).
    pub fn persist(&self, path: &Path) -> Result<(), String> {
        if let Some(model) = &self.model {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("create {}: {e}", parent.display()))?;
            }
            let text = format!("{}\n", bbwrite::model_to_json(model).stringify_pretty());
            fs::write(path, text).map_err(|e| format!("write session {}: {e}", path.display()))?;
        }
        Ok(())
    }

    pub fn summary_json(&self, path: &Path) -> Json {
        let mut o = Json::object();
        o.insert("active", Json::Bool(self.model.is_some()));
        o.insert(
            "session_path",
            Json::String(path.display().to_string()),
        );
        if let Some(origin) = &self.origin {
            o.insert("origin", Json::String(origin.clone()));
        }
        if let Some(m) = &self.model {
            o.insert("model_name", Json::String(m.name.clone()));
            o.insert(
                "identifier",
                Json::String(m.model_identifier.clone()),
            );
            o.insert("bones", Json::Number(m.bones.len() as f64));
            o.insert("elements", Json::Number(m.elements.len() as f64));
            o.insert("animations", Json::Number(m.animations.len() as f64));
            o.insert("textures", Json::Number(m.textures.len() as f64));
            o.insert("texture_width", Json::Number(f64::from(m.tex_width)));
            o.insert("texture_height", Json::Number(f64::from(m.tex_height)));
        }
        o
    }
}
