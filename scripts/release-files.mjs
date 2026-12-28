// Collects the signed installers of one version in release/<version>/ and writes the latest.json
// that installed apps read. Uploading is a separate, manual step.
//
//   node scripts/release-files.mjs [--notes notes.md]
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "https://github.com/umchanUmchan/GenieX";
const TARGETS = [
  { key: "windows-x86_64", triple: "x86_64-pc-windows-msvc", arch: "x64" },
  { key: "windows-aarch64", triple: "aarch64-pc-windows-msvc", arch: "arm64" },
];

/** The one version of the app; throws when the files that carry it disagree. */
export function appVersion(root) {
  const read = (p) => readFileSync(join(root, p), "utf8");
  const found = {
    "package.json": JSON.parse(read("package.json")).version,
    "tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
    "Cargo.toml": /^version = "([^"]+)"/m.exec(read("src-tauri/Cargo.toml"))?.[1],
    "Cargo.lock": /name = "geniex-studio"\r?\nversion = "([^"]+)"/.exec(read("src-tauri/Cargo.lock"))?.[1],
  };
  if (new Set(Object.values(found)).size !== 1) throw new Error(`versions differ: ${JSON.stringify(found)}`);
  return found["package.json"];
}

/** `files`: [{ key, name, signature }]. Installed apps reject the whole file if one entry is incomplete. */
export function manifest({ version, notes, date, files }) {
  const platforms = {};
  for (const f of files) {
    if (!f.signature || /\s/.test(f.name)) throw new Error(`incomplete entry for ${f.key}`);
    platforms[f.key] = { signature: f.signature, url: `${REPO}/releases/download/v${version}/${f.name}` };
  }
  for (const t of TARGETS) if (!platforms[t.key]) throw new Error(`no installer for ${t.key}`);
  return { version, notes, pub_date: date, platforms };
}

function main() {
  const root = resolve(import.meta.dirname, "..");
  const at = process.argv.indexOf("--notes");
  const notes = at === -1 ? "" : readFileSync(process.argv[at + 1], "utf8").trim();
  const version = appVersion(root);
  const out = join(root, "release", version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const files = TARGETS.map(({ key, triple, arch }) => {
    const built = join(root, "src-tauri/target", triple, "release/bundle/nsis", `GenieX Studio_${version}_${arch}-setup.exe`);
    for (const p of [built, `${built}.sig`]) if (!existsSync(p)) throw new Error(`missing: ${p}`);
    // GitHub changes spaces in file names, which would break the address.
    const name = `GenieX-Studio_${version}_${arch}-setup.exe`;
    copyFileSync(built, join(out, name));
    return { key, name, signature: readFileSync(`${built}.sig`, "utf8").trim() };
  });
  const json = manifest({ version, notes, date: new Date().toISOString(), files });
  writeFileSync(join(out, "latest.json"), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`release files for v${version}: ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
