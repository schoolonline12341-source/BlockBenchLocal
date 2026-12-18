//! bbtool — zero-dependency headless Blockbench & Minecraft Bedrock model library.
//!
//! Exposed as a library so higher-level tools (e.g. the `bedrock-forge` AI
//! sandbox) can reuse the exact same validated `.bbmodel` → Bedrock pipeline
//! as the `bbtool` CLI: parsing, OBB validation, geometry/animation compile,
//! `.mcaddon` packaging and integrity checks.

#![forbid(unsafe_code)]

pub mod base64;
pub mod bbmodel;
pub mod check;
pub mod geo;
pub mod json;
pub mod pack;
pub mod validate;
pub mod zip_archive;
