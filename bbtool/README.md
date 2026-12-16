# `bbtool` — Zero-Dependency Rust Model Doctor for Blockbench & Minecraft Bedrock

`bbtool` is a pure-Rust (`#![forbid(unsafe_code)]`, **zero external crates**, `--offline` buildable) CLI companion to **BlockBenchLocal** implementing the headless geometry validator, `.bbmodel` compiler, `.mcaddon` packager, and cross-pack integrity checker.

## Build & Test

```bash
cargo test --manifest-path bbtool/Cargo.toml --offline
cargo build --manifest-path bbtool/Cargo.toml --release --offline
```

## Subcommands

```bash
# 1. Validate a .bbmodel (15-axis 3D OBB SAT overlaps, ground contact Y=0, coplanar z-fighting, bone sanity)
./bbtool/target/release/bbtool validate examples/forest_fox.bbmodel

# 2. Compile .bbmodel -> deterministic Bedrock 1.12.0 .geo.json + 1.8.0 .animation.json + .png
./bbtool/target/release/bbtool geo examples/forest_fox.bbmodel -o output/fox_bedrock/

# 3. Package a .bbmodel (or geo directory) into an installable Minecraft Bedrock .mcaddon
./bbtool/target/release/bbtool pack examples/forest_fox.bbmodel -o output/addons/forest_fox.mcaddon --seed v1

# 4. Run cross-pack UUID, entity/geometry/animation/render_controller & PNG IHDR integrity checks
./bbtool/target/release/bbtool check output/addons/forest_fox.mcaddon
```

Pass `--json` to any subcommand for structured JSON output suitable for AI agents and CI pipelines.
