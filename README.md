# GenieX Studio

An on-device multimodal AI studio for Qualcomm GenieX and Qualcomm AI Hub: a Tauri v2 (Rust) + React 19 desktop workbench in the style of LM Studio.

- **Windows on Snapdragon**: drives the `geniex` CLI/server (Hexagon NPU via QAIRT bundles, GGUF via llama.cpp).
- **x64 Windows PCs**: manages a downloaded `llama-server` (Vulkan/CPU) as the "x64 Compat Engine", and can connect to a remote `geniex serve`.
- **AI Hub & Model Store**: curated catalog, live Qualcomm AI Hub catalog and NPU metrics through `qai_hub_models_cli` (isolated Python venv), Hugging Face GGUF download with SHA256 verification, and offline bundle/GGUF import.
- **Convert your own model** (Expert mode, `Cloud_Jobs.qai`): with your AI Hub API token, uploads an ONNX, PyTorch (`.pt2`, TorchScript) or DLC file to Qualcomm AI Hub, compiles it to a DLC and links it into a context binary for the chosen Hexagon NPU, or links several DLC jobs into one. It shows which files are sent and asks before uploading. Chat models (GGUF, safetensors) are not covered, and the resulting `.bin` is for your own QNN or ONNX Runtime app.
- **Two screens in one app**: a short beginner screen (chat, models, settings, first-run guide) is the default, in Korean on a Korean Windows and in English elsewhere (Settings > Language changes it); "Expert mode" (전문가 모드) opens the full English workbench, and "Easy mode" (쉬운 모드) goes back. Preferences are kept between launches.
- **"Answer looks wrong"** ("답이 이상해요") under the last reply: answer again (the earlier reply is folded, and the model no longer sees it), ask the next larger model on this PC, or take the question to a new chat, with its document or picture. If there is no larger model yet, it only points to the Models page and downloads nothing; if the larger model gives no answer, the one before is used again.
- **Compute device**: Settings > Run on (Inspector > Compute Device in Expert mode): automatic (default), or only the CPU, graphics card, integrated GPU (experimental) or Snapdragon NPU. Only what this PC, engine and model can use is listed, and a picked device never falls back to another one.
- **Hardware use and logs** (Expert mode): Inspector > "Details, history and log" shows the speed of every reply (prefill, decode, time to first token, token counts), the load and memory of the CPU, RAM and every GPU and NPU over time (up to 3 hours), the PC's hardware and driver versions, how much memory the loaded model takes on each device (read from llama.cpp's log), and the whole engine log with a search. "Save as .txt" writes all of it to one file, without the conversation or the Windows account name. A value that cannot be measured is shown as "n/a", not 0. For GGUF models on a Snapdragon PC, turn on Advanced > "Detailed engine log" first.
- **Dark and light colors**: Settings > Colors (Inspector > Theme in Expert mode): dark, light or the same as Windows.

Status: M0 (scaffold) through M5 (multimodal: images, screen capture, audio with a native/whisper.cpp hybrid router, local TTS; document questions: Word, PDF, HWP, HWPX and text files are read on this PC in a separate process, and the source is shown beside the answer; live telemetry HUD, A/B arena, `llama-bench`/`geniex-bench` runner with charts and CSV/Markdown/JSON export, advanced `geniex serve` flags; AI Hub cloud bridge with the API token in Windows Credential Manager, per-model license consent, SBOM and third-party notices, NSIS installer configuration) are implemented. They are covered by unit tests and test doubles (fake `llama-server`, fake `llama-bench`, fake `geniex`, fake `whisper-cli`, fake `qai-hub` client, mock Hugging Face server). Validation on a real Windows on Snapdragon device, with the real `geniex` CLI and real model downloads, is still pending.

## Prerequisites (Windows)

- Node.js and pnpm, Rust (`rustup`), Visual Studio 2022 Build Tools with the "Desktop development with C++" workload and a Windows 11 SDK, and WebView2 (included in Windows 11).
- **Building for ARM64** (on a Snapdragon PC, or cross-compiling from x64): also `rustup target add aarch64-pc-windows-msvc`, the "MSVC v143 ARM64/ARM64EC build tools" component, and **LLVM `clang` on `PATH`**. The `ring` crate (pulled in by `reqwest`/rustls) compiles its ARM64 code with clang, so without it the build stops with `failed to find tool "clang"`. Check `clang --version` in a new terminal before building.
- The app detects Windows on Snapdragon at compile time. Build for ARM64 to use the GenieX/NPU path; an x64 build running under emulation uses the x64 compat engine instead.

## Develop

```powershell
pnpm install
pnpm tauri dev          # desktop app
pnpm test               # frontend unit tests (vitest)
pnpm sbom               # SBOM + THIRD_PARTY_NOTICES.md (also enforces the license policy)
pnpm check:qairt        # fails if QAIRT/QNN/Genie/Hexagon files could ship
cd src-tauri; cargo test
python src-tauri\bridge\test_aihub_jobs.py   # AI Hub bridge script, with a fake client
```

Installers: `powershell -File scripts\build-installers.ps1 -Arch x64` (or `arm64`, `both`). The installer never contains QAIRT/QNN runtime files, the GenieX CLI, `llama.cpp` binaries or model weights.

GenieX CLI and AI Hub updates: at the same time the app compares the installed GenieX CLI and `qai_hub_models_cli` with the newest published versions. The CLI is updated by its own `geniex update` (Qualcomm's installer, SHA-256 checked by the CLI), the package with pip; both only when asked.

App updates: the app looks for a newer version in the GitHub releases of this repository at start (can be turned off) and installs it only when asked. It accepts only files signed with the private updater key, which is not in the repository. To prepare a release, raise the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `Cargo.lock`, commit, and run `powershell -File scripts\release.ps1`. Upload the three files from `release\<version>\` to a release tagged `v<version>`.

Set `GENIEX_STUDIO_HOME` to point the app at a scratch data folder instead of `%LOCALAPPDATA%\GenieXStudio`.

QAIRT binaries are never bundled or redistributed: runtimes and models are downloaded by the user from their official sources.
