mod valley;
mod world;

#[cfg(any(target_arch = "wasm32", test))]
mod web;

pub use world::{Event, World};
