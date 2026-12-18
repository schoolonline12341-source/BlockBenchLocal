//! forge — headless, sandboxed, AI-native Bedrock entity forge.
//!
//! Subcommands:
//!   forge serve [--host H] [--port P] [--config FILE]   start the HTTP + MCP server (default)
//!   forge tools [--json]                               print the tool catalog
//!   forge call <tool> '<json>'                         invoke one tool in-process
//!   forge mcp                                          stdio MCP server (newline-delimited JSON-RPC)
//!   forge --version | --help

#![forbid(unsafe_code)]

mod audit;
mod bbwrite;
mod cdi;
mod config;
mod http;
mod mcp;
mod pngx;
mod render;
mod sandbox;
mod session;
mod sha256;
mod tools;
mod uvx;

use std::process::ExitCode;
use std::sync::Arc;

use bbtool::json::parse as json_parse;
use cdi::{Container, Ctx};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::from(2)
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let cmd = args.first().map(String::as_str).unwrap_or("serve");
    match cmd {
        "-h" | "--help" => {
            print_help();
            Ok(())
        }
        "-V" | "--version" => {
            println!("forge {VERSION}");
            Ok(())
        }
        "serve" => {
            let cfg = config::load_from_args(&args[1..])?;
            let ctx = Arc::new(Ctx::new(cfg));
            let container = Arc::new(build_container());
            http::serve(ctx, container)
        }
        "tools" => {
            let cfg = config::load(None)?;
            let ctx = Ctx::new(cfg);
            let container = build_container();
            println!("{}", container.to_list_json(&ctx).stringify_pretty());
            Ok(())
        }
        "call" => {
            let name = args
                .get(1)
                .ok_or("usage: forge call <tool> '<json args>'")?
                .clone();
            let raw = args.get(2).cloned().unwrap_or_else(|| "{}".to_string());
            let parsed = json_parse(&raw).map_err(|e| format!("invalid JSON args: {e}"))?;
            let cfg = config::load(None)?;
            let ctx = Ctx::new(cfg);
            let container = build_container();
            let result = container.invoke(&ctx, &name, &parsed)?;
            println!("{}", result.stringify_pretty());
            Ok(())
        }
        "mcp" => {
            let cfg = config::load(None)?;
            let ctx = Arc::new(Ctx::new(cfg));
            let container = Arc::new(build_container());
            mcp::run_stdio(&container, &ctx)
        }
        other => Err(format!(
            "unknown command {other:?} (run `forge --help`)"
        )),
    }
}

fn build_container() -> Container {
    let mut container = Container::new();
    tools::register_all(&mut container);
    container
}

fn print_help() {
    println!(
        "\
forge {VERSION} — headless sandboxed Bedrock entity forge (Blockbench-equivalent, AI-native)

USAGE:
  forge serve [--host <H>] [--port <P>] [--config <FILE>]   Start HTTP + MCP server (default command)
  forge tools                                              Print the enabled tool catalog as JSON
  forge call <tool> '<json>'                               Invoke a single tool in-process and print JSON
  forge mcp                                                Serve MCP over stdio (newline-delimited JSON-RPC)
  forge --version | --help

SERVER ROUTES (default http://127.0.0.1:8000/):
  GET  /                 interactive dashboard
  GET  /health           liveness probe
  GET  /status           runtime + session + bridge status
  GET  /llms.txt         machine-readable AI instructions
  GET  /skills           agent skill list        GET /skills/<name>   skill document
  GET  /api/tools        tool catalog with JSON Schemas
  POST /api/tools/<name> invoke one tool with a JSON body
  POST /mcp              MCP streamable-HTTP endpoint (initialize / tools/list / tools/call)
  GET  /files/<path>     download files inside the sandboxed export directory

ENV:
  FORGE_CONFIG, FORGE_HOST, FORGE_PORT, FORGE_AUTH_TOKEN,
  FORGE_ALLOW_NON_LOOPBACK=1, FORGE_DISABLED_TOOLS=a,b

Design influences: github.com/morluto/rea (MCP + agent skills + evidence/limitations)
and github.com/storytold/craft-anything (pure-Rust study→build→check→ready loop)."
    );
}
