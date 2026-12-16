# `bbtool` — Zero-Dependency Rust Model Doctor for Blockbench & Minecraft Bedrock

`bbtool` is a pure-Rust (`#![forbid(unsafe_code)]`, **zero external crates**, MSRV **`1.75`**, `--offline` buildable — works out-of-the-box with Debian/Ubuntu `apt install cargo` as well as `rustup stable`) CLI companion to **BlockBenchLocal** implementing headless 3D OBB geometry validation, `.bbmodel` compilation, `.mcaddon` packaging, and cross-pack integrity verification.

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
#    (Bare Blockbench identifiers like "forest_fox" or "idle" are automatically normalized
#     to "geometry.forest_fox" and "animation.forest_fox.idle"; override with --id if desired)
./bbtool/target/release/bbtool geo examples/forest_fox.bbmodel -o output/fox_bedrock/
./bbtool/target/release/bbtool check output/fox_bedrock/forest_fox.geo.json

# 3. Package a .bbmodel (or geo directory) into an installable Minecraft Bedrock .mcaddon
./bbtool/target/release/bbtool pack examples/forest_fox.bbmodel -o output/addons/forest_fox.mcaddon --seed v1

# 4. Run cross-pack UUID, entity/geometry/animation/render_controller & PNG IHDR integrity checks
./bbtool/target/release/bbtool check output/addons/forest_fox.mcaddon
```

Pass `--json` to any subcommand for structured JSON output suitable for AI agents and CI pipelines.

## Loading & Verifying `.mcaddon` Files in Minecraft Bedrock Edition

Every `.mcaddon` emitted by `bbtool pack` (and `mobkit/make_addon.py`) contains nested `<id>_RP.mcpack` and `<id>_BP.mcpack` archives with:
- Deterministic RFC-4122 v4 header & module UUIDs + BP → RP manifest `dependencies` linkage
- `format_version: "1.12.0"` geometry (`geometry.<id>`), `1.8.0` animations (`animation.<id>.*`), `1.8.0` render controller (`controller.render.<id>`), and `1.10.0` client entity (`<namespace>:<id>`)
- `texts/languages.json` (`["en_US"]`) + `texts/en_US.lang` so spawn eggs and `/summon` names localize cleanly without Content Log warnings
- `format_version: "1.16.0"` server entity with `minecraft:type_family`, `minecraft:collision_box`, `minecraft:nameable`, `minecraft:physics`, `minecraft:health`, `minecraft:movement`, `minecraft:navigation.walk`, `minecraft:behavior.random_stroll`, and `minecraft:behavior.look_at_player`

To verify in-game on Windows / iOS / Android / macOS (via Bedrock Launcher):
1. Double-click `output/addons/frost_golem.mcaddon` (or `forest_fox.mcaddon`) to trigger Minecraft's pack importer (`Import started...` → `Successfully imported Resource Pack & Behavior Pack`).
2. Create a Creative test world with **Cheats → On**, enable **Settings → Creator → Enable Content Log GUI + Content Log File**, and activate the Behavior Pack (which auto-activates the linked Resource Pack).
3. In-game, verify zero red/yellow errors in the Content Log, grab the localized **Spawn `<Name>`** egg from the Creative Nature/Spawn Eggs tab, or run:
   ```mcfunction
   /summon custom:frost_golem ~ ~ ~
   ```
