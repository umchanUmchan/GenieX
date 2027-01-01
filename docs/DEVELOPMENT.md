# GenieX Studio: development

The user guide is [README.md](../README.md) (Korean). This page is for building, testing and releasing the app.

GenieX Studio is a Tauri v2 (Rust) + React 19 desktop app.

- **Windows on Snapdragon**: drives the `geniex` CLI/server (Hexagon NPU via QAIRT bundles, GGUF via llama.cpp).
- **x64 Windows PCs**: manages a downloaded `llama-server` (Vulkan/CPU) as the "x64 Compat Engine", and can connect to a remote `geniex serve`.
- **AI Hub & Model Store**: curated catalog, live Qualcomm AI Hub catalog and NPU metrics through `qai_hub_models_cli` (isolated Python venv), Hugging Face GGUF download with SHA256 verification, and offline bundle/GGUF import.

Most tests run against test doubles (fake `llama-server`, fake `llama-bench`, fake `geniex`, fake `whisper-cli`, fake `qai-hub` client, mock Hugging Face server). What has been tried on real PCs, and what has not, is listed in the user guide.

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
python src-tauri\bridge\test_gguf_convert.py # GGUF converter script
```

Installers: `powershell -File scripts\build-installers.ps1 -Arch x64` (or `arm64`, `both`). The installer never contains QAIRT/QNN runtime files, the GenieX CLI, `llama.cpp` binaries or model weights.

App updates: the app looks for a newer version in the GitHub releases of this repository at start (can be turned off) and installs it only when asked. It accepts only files signed with the private updater key, which is not in the repository. To prepare a release, raise the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `Cargo.lock`, commit, and run `powershell -File scripts\release.ps1`. Upload the three files from `release\<version>\` to a release tagged `v<version>`.

GenieX CLI and AI Hub updates: at the same time the app compares the installed GenieX CLI and `qai_hub_models_cli` with the newest published versions. The CLI is updated by its own `geniex update` (Qualcomm's installer, SHA-256 checked by the CLI), the package with pip; both only when asked.

Set `GENIEX_STUDIO_HOME` to point the app at a scratch data folder instead of `%LOCALAPPDATA%\GenieXStudio`.

Converting a fine-tuned model to GGUF: llama.cpp's converter script is carried in the app (`src-tauri/bridge/gguf-converter.md` says which version and how to update it). The app downloads its own Python and the packages once, on request, into `gguf-tool` in the data folder.

QAIRT binaries are never bundled or redistributed: runtimes and models are downloaded by the user from their official sources.

## Known weakness: small models depend on the wording

The app cannot fix a model, only what it says to it. `src/lib/pictureAgain.ts` is a stopgap of that kind: with a document attached, on Snapdragon, the model is first asked whether a question is about the picture. It was chosen and checked with 134 questions of our own, and people ask in far more ways than that, so expect misses. With Qwen3-VL-4B on the NPU it missed 23 of 67 questions about a picture and mistook 1 of 67 others.

- **Try English for instructions to the model.** The questions stayed Korean, but the best wording was in English: 0 of 46 mistaken, against 12 of 46 for the Korean one. This is not proof that the language did it, because the choices in the two wordings differ as well ("picture" or "other", not "picture" or "document"). Another English wording, asked with the picture itself, mistook 26 of 46.
- **Questions asked in English** did better about a picture and worse about a Korean document. In the app on the Snapdragon NPU (Qwen3-VL-4B, one penguin picture, one Korean contract, some questions repeated), Korean against English: picture questions right 6 of 10 against 10 of 10, document questions right 8 of 8 against 4 of 6 (the same penalty read wrongly twice), and "not in the document" where it should be 4 of 6 against 6 of 6. A small sample: take it as a direction, not a rate.
- **Measure on the device.** The GGUF of the same model in the cloud did not predict what the NPU model does.
- A lasting fix is a better model, not more wording. Try the questions again when the recommended Snapdragon model changes, and remove this step if it is no longer needed.
