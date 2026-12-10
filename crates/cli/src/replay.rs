//! `w3proj replay`: what a replay (.w3g) holds, read by `w3proj::replay`. The summary names how much could be read
//! (its coverage); `--json` prints all of it, each order's point included.

use std::path::Path;
use std::process::ExitCode;

use anyhow::{Context, Result};
use w3proj::replay::{clock, parse, version_name, Replay};

pub fn run(file: &Path, json: bool) -> Result<ExitCode> {
    let bytes = std::fs::read(file).with_context(|| format!("reading {}", file.display()))?;
    let r = parse(&bytes).map_err(|e| anyhow::anyhow!("{}: {e}", file.display()))?;
    if json {
        println!("{}", serde_json::to_string_pretty(&r)?);
    } else {
        print_summary(&r);
    }
    Ok(ExitCode::SUCCESS)
}

fn print_summary(r: &Replay) {
    println!("Replay version {}, build {}{}", version_name(r.version), r.build, if r.multiplayer { ", multiplayer" } else { "" });
    println!("Length:  {}", clock(r.length_ms));
    println!("Map:     {}", r.map_path);
    if !r.game_name.is_empty() {
        println!("Game:    {}", r.game_name);
    }
    println!("Players:");
    for p in &r.players {
        let left = p.left_ms.map(|t| format!(", left at {}", clock(t))).unwrap_or_default();
        let team = if p.observer { "observer".to_string() } else { format!("team {}", p.team + 1) };
        let clan = p.clan.as_deref().map(|c| format!(" [{c}]")).unwrap_or_default();
        println!(
            "  {:<24} {:<8} {:<9} slot {:<2} colour {:<2} {:>6} actions {:>6} orders{left}",
            format!("{}{clan}", p.name),
            p.race,
            team,
            p.slot + 1,
            p.color,
            p.actions,
            p.orders
        );
    }
    if !r.chat.is_empty() {
        println!("Chat:");
        for c in &r.chat {
            let who = r.players.iter().find(|p| p.id == c.player).map(|p| p.name.as_str()).unwrap_or("?");
            println!("  {:>7}  [{}] {who}: {}", clock(c.time_ms), c.to, c.text);
        }
    }
    let cov = &r.coverage;
    let share = if cov.data_bytes == 0 { 100.0 } else { cov.parsed_bytes as f64 * 100.0 / cov.data_bytes as f64 };
    println!(
        "Coverage: {} of {} bytes read ({share:.2} %), {} command blocks whole, {} cut short",
        cov.parsed_bytes, cov.data_bytes, cov.whole_blocks, cov.cut_blocks
    );
    if !cov.unknown_actions.is_empty() {
        let ids: Vec<String> = cov.unknown_actions.iter().map(|(id, n)| format!("{id} x{n}")).collect();
        println!("  unknown actions (cut their blocks): {}", ids.join(", "));
    }
    match &cov.stopped {
        Some(why) => println!("  stopped: {why}; the timeline holds up to {}", clock(cov.trusted_ms)),
        None => println!("  the timeline holds to the end ({})", clock(cov.trusted_ms)),
    }
    for w in &r.warnings {
        println!("warning: {w}");
    }
    println!("A replay holds the orders players gave, not where units were, fought or died.");
}
