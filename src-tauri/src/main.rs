// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if geniex_studio_lib::docs::worker::run_if_asked() {
        return;
    }
    geniex_studio_lib::run()
}
