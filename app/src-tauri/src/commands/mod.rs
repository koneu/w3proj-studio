//! The backend's commands by domain; `lib.rs` registers them, `scoped.rs` holds the path-taking ones to the scope.

pub(crate) mod codecs;
pub(crate) mod config;
pub(crate) mod fs;
pub(crate) mod game;
pub(crate) mod git;
pub(crate) mod launch;
pub(crate) mod objects;
pub(crate) mod project;
pub(crate) mod terrain;
pub(crate) mod triggers;
