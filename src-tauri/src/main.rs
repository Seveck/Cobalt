// Prevents an extra console window on Windows release builds. MCP clients spawn
// `cobalt --mcp-stdio` with redirected pipes, which GUI-subsystem processes still inherit.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cobalt_core::paths::{
    CONNECT_FLAG, HELP_FLAG, HOOK_FLAG, MCP_STDIO_FLAG, REMOVE_INTEGRATIONS_FLAG, VERSION_FLAG,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let has = |flags: &[&str]| args.iter().any(|a| flags.contains(&a.as_str()));
    if has(&[MCP_STDIO_FLAG]) {
        std::process::exit(cobalt_app_lib::run_mcp_stdio_bridge());
    }
    if has(&[
        HELP_FLAG,
        "-h",
        VERSION_FLAG,
        "-V",
        CONNECT_FLAG,
        REMOVE_INTEGRATIONS_FLAG,
    ]) {
        attach_terminal();
    }
    if has(&[HELP_FLAG, "-h"]) {
        print!("{}", cobalt_app_lib::help_text());
        std::process::exit(0);
    }
    if has(&[VERSION_FLAG, "-V"]) {
        println!("Cobalt {}", env!("CARGO_PKG_VERSION"));
        std::process::exit(0);
    }
    if let Some(pos) = args.iter().position(|a| a == CONNECT_FLAG) {
        let ai = args.get(pos + 1).map(String::as_str);
        std::process::exit(cobalt_app_lib::run_connect(ai));
    }
    if has(&[REMOVE_INTEGRATIONS_FLAG]) {
        std::process::exit(cobalt_app_lib::run_remove_integrations());
    }
    if let Some(pos) = args.iter().position(|a| a == HOOK_FLAG) {
        let source = args.get(pos + 1).cloned().unwrap_or_default();
        let last = args.get(pos + 2).cloned();
        std::process::exit(cobalt_app_lib::run_hook(&source, last));
    }
    cobalt_app_lib::run();
}

/// Release builds on Windows have no console of their own: write to the terminal that ran
/// `cobalt --help` (when output is piped, as AI tools do, it already works).
#[cfg(windows)]
fn attach_terminal() {
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    // SAFETY: a plain Win32 call without pointers; failing (no parent console) is harmless.
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

#[cfg(not(windows))]
fn attach_terminal() {}
