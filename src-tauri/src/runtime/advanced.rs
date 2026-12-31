//! Power-user switches for `geniex serve`: a custom QAIRT runtime, the Hexagon kernel
//! selectors of the llama.cpp backend and multi-DSP. They are process-wide, so a change
//! only takes effect after `geniex serve` restarts (the adapter does that on apply).

use super::device::ComputeDevice;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedOptions {
    /// `--qairt-lib`: a QAIRT SDK root or a folder of QNN libraries (qairt models only).
    #[serde(default)]
    pub qairt_lib: Option<String>,
    /// `--hex-mm-select`: 0 off, 1 HVX, 2 FP16 HMX, 3 W8A8 HMX. `None` inherits.
    #[serde(default)]
    pub hex_mm_select: Option<i32>,
    /// `--hex-mm-fwht`: 0 off, 1 on. `None` inherits.
    #[serde(default)]
    pub hex_mm_fwht: Option<i32>,
    /// `--hex-fa-select`: flash attention engine, same values as the matmul selector.
    #[serde(default)]
    pub hex_fa_select: Option<i32>,
    /// Number of Hexagon devices (X2 Elite exposes several). `GGML_HEXAGON_DEVICES` + `--compute HTP0,..`.
    #[serde(default)]
    pub hexagon_devices: Option<u8>,
    /// `GENIEX_LOG=debug`, the level at which GenieX passes on llama.cpp's buffer sizes. Off by
    /// default: it also raises the log level of the QAIRT runtime.
    #[serde(default)]
    pub detailed_log: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ServeExtras {
    /// Persistent flags, placed before the `serve` sub-command.
    pub global_args: Vec<String>,
    /// Flags of `serve` itself.
    pub serve_args: Vec<String>,
    pub env: Vec<(String, String)>,
}

fn pick(name: &str, v: Option<i32>, max: i32) -> Result<Option<i32>, String> {
    match v {
        None | Some(-1) => Ok(None),
        Some(n) if (0..=max).contains(&n) => Ok(Some(n)),
        Some(n) => Err(format!("{name} must be -1 (inherit) or 0-{max}, got {n}")),
    }
}

pub fn build(opts: &AdvancedOptions) -> Result<ServeExtras, String> {
    let mut x = ServeExtras::default();
    for (flag, v) in [
        ("--hex-mm-select", pick("hex-mm-select", opts.hex_mm_select, 3)?),
        ("--hex-mm-fwht", pick("hex-mm-fwht", opts.hex_mm_fwht, 1)?),
        ("--hex-fa-select", pick("hex-fa-select", opts.hex_fa_select, 3)?),
    ] {
        if let Some(n) = v {
            x.global_args.push(flag.to_string());
            x.global_args.push(n.to_string());
        }
    }
    if let Some(n) = opts.hexagon_devices {
        if !(1..=4).contains(&n) {
            return Err(format!("Hexagon devices must be 1-4, got {n}"));
        }
        if n > 1 {
            x.env.push(("GGML_HEXAGON_DEVICES".into(), n.to_string()));
            x.serve_args.push("--compute".into());
            x.serve_args.push((0..n).map(|i| format!("HTP{i}")).collect::<Vec<_>>().join(","));
        }
    }
    if opts.detailed_log {
        x.env.push(("GENIEX_LOG".into(), "debug".into()));
        x.env.push(("NO_COLOR".into(), "1".into()));
    }
    if let Some(lib) = opts.qairt_lib.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        let p = PathBuf::from(lib.trim_matches('"'));
        if lib.starts_with('-') || !p.is_dir() {
            return Err(format!("QAIRT library path \"{lib}\" is not an existing folder"));
        }
        x.serve_args.push("--qairt-lib".into());
        x.serve_args.push(p.to_string_lossy().to_string());
    }
    Ok(x)
}

/// Adds the device the user picked. `--compute` is process-wide; without it GenieX uses the NPU
/// on most chips. Models from Qualcomm AI Hub run on the NPU whatever it says.
pub fn with_device(mut x: ServeExtras, device: ComputeDevice) -> ServeExtras {
    let listed = x.serve_args.iter().position(|a| a == "--compute");
    match device {
        ComputeDevice::Cpu => {
            if let Some(i) = listed {
                x.serve_args.drain(i..i + 2);
            }
            // llama.cpp opens the NPU even for the CPU. If the NPU hangs, that ends the engine, and
            // opening it may be what makes it hang. "none" names no device; 0 would count as 1.
            x.env.retain(|(k, _)| k != "GGML_HEXAGON_DEVICES");
            x.env.push(("GGML_HEXAGON_DEVICES".into(), "none".into()));
            x.serve_args.extend(["--compute".into(), "cpu".into()]);
            // The picture encoder has its own setting. As a variable, because a CLI too old to
            // know it would refuse the flag.
            x.env.push(("GENIEX_VIT_COMPUTE".into(), "CPU".into()));
        }
        // Several Hexagon devices are the NPU already.
        ComputeDevice::Npu if listed.is_none() => x.serve_args.extend(["--compute".into(), "npu".into()]),
        _ => {}
    }
    x
}

/// The command line `geniex serve` is started with, for display.
pub fn command_preview(exe: &Path, port: u16, x: &ServeExtras) -> String {
    let env: String = x.env.iter().map(|(k, v)| format!("{k}={v} ")).collect();
    let mut parts = vec![exe.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "geniex".into())];
    parts.extend(x.global_args.iter().cloned());
    parts.extend(["serve", "--skip-update", "--metrics", "--host"].map(String::from));
    parts.push(format!("127.0.0.1:{port}"));
    parts.extend(x.serve_args.iter().cloned());
    format!("{env}{}", parts.join(" "))
}

pub fn settings_path() -> PathBuf {
    crate::hardware::default_data_dir().join("advanced.json")
}

pub fn load(path: &Path) -> AdvancedOptions {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save(path: &Path, opts: &AdvancedOptions) -> Result<(), String> {
    let text = serde_json::to_string_pretty(opts).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("cannot save advanced settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_options_add_nothing() {
        assert_eq!(build(&AdvancedOptions::default()).unwrap(), ServeExtras::default());
        let inherit = AdvancedOptions { hex_mm_select: Some(-1), hex_mm_fwht: Some(-1), ..Default::default() };
        assert!(build(&inherit).unwrap().global_args.is_empty());
    }

    #[test]
    fn hexagon_selectors_become_global_flags_before_serve() {
        let o = AdvancedOptions { hex_mm_select: Some(3), hex_mm_fwht: Some(0), hex_fa_select: Some(2), ..Default::default() };
        let x = build(&o).unwrap();
        assert_eq!(x.global_args, ["--hex-mm-select", "3", "--hex-mm-fwht", "0", "--hex-fa-select", "2"]);
        let line = command_preview(Path::new("C:\\x\\geniex.exe"), 18181, &x);
        assert_eq!(line, "geniex.exe --hex-mm-select 3 --hex-mm-fwht 0 --hex-fa-select 2 serve --skip-update --metrics --host 127.0.0.1:18181");
    }

    #[test]
    fn multi_dsp_sets_the_env_and_the_compute_list() {
        let x = build(&AdvancedOptions { hexagon_devices: Some(4), ..Default::default() }).unwrap();
        assert_eq!(x.env, [("GGML_HEXAGON_DEVICES".to_string(), "4".to_string())]);
        assert_eq!(x.serve_args, ["--compute", "HTP0,HTP1,HTP2,HTP3"]);
        assert!(command_preview(Path::new("geniex.exe"), 18181, &x).starts_with("GGML_HEXAGON_DEVICES=4 geniex.exe serve"));
        assert!(build(&AdvancedOptions { hexagon_devices: Some(1), ..Default::default() }).unwrap().env.is_empty());
    }

    #[test]
    fn the_picked_device_becomes_the_compute_flag() {
        let plain = || build(&AdvancedOptions::default()).unwrap();
        let four = || build(&AdvancedOptions { hexagon_devices: Some(4), ..Default::default() }).unwrap();
        assert_eq!(with_device(plain(), ComputeDevice::Auto), ServeExtras::default());
        assert_eq!(with_device(plain(), ComputeDevice::Npu).serve_args, ["--compute", "npu"]);
        assert_eq!(with_device(four(), ComputeDevice::Npu), four());
        for x in [with_device(plain(), ComputeDevice::Cpu), with_device(four(), ComputeDevice::Cpu)] {
            assert_eq!(x.serve_args, ["--compute", "cpu"]);
            assert_eq!(x.env, [("GGML_HEXAGON_DEVICES", "none"), ("GENIEX_VIT_COMPUTE", "CPU")].map(|(k, v)| (k.to_string(), v.to_string())));
        }
    }

    #[test]
    fn values_and_paths_are_validated() {
        assert!(build(&AdvancedOptions { hex_mm_select: Some(4), ..Default::default() }).is_err());
        assert!(build(&AdvancedOptions { hex_mm_fwht: Some(2), ..Default::default() }).is_err());
        assert!(build(&AdvancedOptions { hexagon_devices: Some(0), ..Default::default() }).is_err());
        assert!(build(&AdvancedOptions { hexagon_devices: Some(9), ..Default::default() }).is_err());
        let missing = AdvancedOptions { qairt_lib: Some("C:\\definitely\\not\\here".into()), ..Default::default() };
        assert!(build(&missing).unwrap_err().contains("not an existing folder"));
        let flaglike = AdvancedOptions { qairt_lib: Some("--evil".into()), ..Default::default() };
        assert!(build(&flaglike).is_err());
        let dir = std::env::temp_dir();
        let ok = build(&AdvancedOptions { qairt_lib: Some(format!("\"{}\"", dir.display())), ..Default::default() }).unwrap();
        assert_eq!(ok.serve_args[0], "--qairt-lib");
        assert_eq!(ok.serve_args[1], dir.to_string_lossy());
        assert!(build(&AdvancedOptions { qairt_lib: Some("   ".into()), ..Default::default() }).unwrap().serve_args.is_empty());
    }

    #[test]
    fn settings_survive_a_save_and_load() {
        let p = std::env::temp_dir().join(format!("gx-adv-{}.json", std::process::id()));
        let o = AdvancedOptions { hex_mm_select: Some(3), hexagon_devices: Some(2), ..Default::default() };
        save(&p, &o).unwrap();
        assert_eq!(load(&p), o);
        assert_eq!(load(&std::env::temp_dir().join("gx-adv-missing.json")), AdvancedOptions::default());
        std::fs::write(&p, "{broken").unwrap();
        assert_eq!(load(&p), AdvancedOptions::default());
        let _ = std::fs::remove_file(&p);
    }
}
