// Generates the software bill of materials and third-party notices, and enforces the
// license policy (scripts/lib/policy.mjs).
//
//   node scripts/gen-sbom.mjs                 write sbom.cdx.json, THIRD_PARTY_NOTICES.md and
//                                             src/generated/license-summary.json
//   node scripts/gen-sbom.mjs --check         policy check only, exit 1 on a violation
//   node scripts/gen-sbom.mjs --triple <t>    Rust target to resolve (default x86_64-pc-windows-msvc)
//
// Reads `cargo metadata --offline` and `pnpm licenses`, and the license files already present
// in the cargo registry and node_modules. It only goes online (`cargo fetch --locked`) when the
// registry lacks crates of the requested target.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attributionFor, evaluate, needsNote } from "./lib/policy.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const triple = args.includes("--triple") ? args[args.indexOf("--triple") + 1] : "x86_64-pc-windows-msvc";

/** Packages whose manifest carries no SPDX `license`; value verified by reading their repository. */
const OVERRIDES = {};

function run(cmd, cmdArgs, cwd, shell = false) {
  return execFileSync(cmd, cmdArgs, { cwd, encoding: "utf8", maxBuffer: 1 << 29, shell, stdio: ["ignore", "pipe", "pipe"] });
}

function licenseFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /^(licen[sc]e|copying|notice|unlicense)([-_.].*)?$/i.test(e.name))
    .map((e) => path.join(dir, e.name))
    .filter((f) => fs.statSync(f).size < 200 * 1024);
}

function cargoMetadata() {
  const cwd = path.join(root, "src-tauri");
  const read = () => JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--offline", "--filter-platform", triple], cwd));
  try {
    return read();
  } catch {
    // A PC that never built this target (x86_64 on a Snapdragon PC) does not have its crates.
    console.log(`fetching crates for ${triple}`);
    run("cargo", ["fetch", "--locked", "--target", triple], cwd);
    return read();
  }
}

function cargoComponents() {
  const meta = cargoMetadata();
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      // dev-dependencies never ship
      if (d.dep_kinds.some((k) => k.kind !== "dev")) stack.push(d.pkg);
    }
  }
  seen.delete(meta.resolve.root);
  return [...seen].map((id) => {
    const p = byId.get(id);
    return {
      ecosystem: "cargo",
      name: p.name,
      version: p.version,
      license: OVERRIDES[p.name] ?? p.license ?? "",
      repository: p.repository ?? "",
      files: licenseFiles(path.dirname(p.manifest_path)),
    };
  });
}

function npmComponents() {
  const out = JSON.parse(run("pnpm", ["licenses", "list", "--json", "--prod"], root, true));
  const list = [];
  for (const [license, pkgs] of Object.entries(out)) {
    for (const p of pkgs) {
      p.versions.forEach((version, i) =>
        list.push({
          ecosystem: "npm",
          name: p.name,
          version,
          license: OVERRIDES[p.name] ?? p.license ?? license,
          repository: p.homepage ?? "",
          files: licenseFiles(p.paths?.[i]),
        }),
      );
    }
  }
  return list;
}

const components = [...cargoComponents(), ...npmComponents()].sort((a, b) => (a.ecosystem + a.name + a.version).localeCompare(b.ecosystem + b.name + b.version));
const verdicts = components.map((c) => ({ c, v: evaluate(c.license) }));
const violations = verdicts.filter((x) => !x.v.ok);

const byLicense = new Map();
for (const { c } of verdicts) byLicense.set(c.license || "UNKNOWN", (byLicense.get(c.license || "UNKNOWN") ?? 0) + 1);

console.log(`${components.length} components (${components.filter((c) => c.ecosystem === "cargo").length} crates for ${triple}, ${components.filter((c) => c.ecosystem === "npm").length} npm packages)`);
for (const [l, n] of [...byLicense].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(n).padStart(4)}  ${l}`);
if (violations.length) {
  console.log(`\nPOLICY VIOLATIONS (${violations.length}):`);
  for (const { c, v } of violations) console.log(`  ${c.ecosystem}:${c.name}@${c.version}  [${c.license || "none"}]  ${v.reason}`);
}
if (checkOnly) process.exit(violations.length ? 1 : 0);

// ---- CycloneDX ------------------------------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const purl = (c) => (c.ecosystem === "cargo" ? `pkg:cargo/${c.name}@${c.version}` : `pkg:npm/${encodeURIComponent(c.name).replace("%40", "@")}@${c.version}`);
const bom = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  version: 1,
  metadata: { component: { type: "application", name: pkg.name, version: pkg.version }, properties: [{ name: "rust-target", value: triple }] },
  components: components.map((c) => ({
    type: "library",
    name: c.name,
    version: c.version,
    purl: purl(c),
    licenses: c.license ? [{ expression: c.license }] : [],
    ...(c.repository ? { externalReferences: [{ type: "website", url: c.repository }] } : {}),
  })),
};
fs.writeFileSync(path.join(root, "sbom.cdx.json"), JSON.stringify(bom, null, 2) + "\n");

// ---- notices with full license texts, de-duplicated -------------------------------------
const texts = new Map(); // hash -> { text, users: [] }
for (const c of components) {
  for (const f of c.files) {
    const text = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n").trim();
    if (!text) continue;
    const h = crypto.createHash("sha256").update(text).digest("hex");
    if (!texts.has(h)) texts.set(h, { text, users: [] });
    texts.get(h).users.push(`${c.name} ${c.version}`);
  }
}
const noticeLines = [
  "# Third-party notices",
  "",
  "GenieX Studio includes the open-source components listed below. Each is used under the license shown.",
  "",
  "## Not included in this application",
  "",
  "- Qualcomm AI Engine Direct (QAIRT/QNN) runtime libraries, Hexagon binaries and the Genie runtime are subject to Qualcomm's own terms and are **not** redistributed. They are obtained through the GenieX CLI or AI Hub by the user.",
  "- The `geniex` CLI (BSD-3-Clause, Qualcomm) and `geniex-bench` are installed separately by the user.",
  "- Python, PyTorch, Transformers and the packages they need to convert a model to GGUF are downloaded from NuGet and PyPI on the user's request, each under its own license.",
  "- `llama.cpp` and `whisper.cpp` (MIT) binaries and all model weights are downloaded on the user's request; weights stay under their publishers' licenses.",
  "",
  ...[...new Set(components.flatMap((c) => attributionFor(c.license)))].flatMap((t) => ["## Required attribution", "", t, ""]),
  "## llama.cpp model converter",
  "",
  "Included unchanged (`src-tauri/bridge/gguf-converter.zip`).",
  "",
  "```text",
  fs.readFileSync(path.join(root, "src-tauri/bridge/gguf-converter-LICENSE.txt"), "utf8").trim(),
  "```",
  "",
  "## Components",
  "",
  "| Component | Version | License |",
  "| --- | --- | --- |",
  ...components.map((c) => `| ${c.ecosystem}:${c.name} | ${c.version} | ${(c.license || "UNKNOWN").replace(/\|/g, "\\|")}${needsNote(c.license) ? " (weak copyleft: file-level)" : ""} |`),
  "",
  "## License texts",
  "",
];
for (const { text, users } of texts.values()) {
  const shown = users.length > 6 ? `${users.slice(0, 6).join(", ")} and ${users.length - 6} more` : users.join(", ");
  noticeLines.push(`### ${shown}`, "", "```text", text, "```", "");
}
fs.writeFileSync(path.join(root, "THIRD_PARTY_NOTICES.md"), noticeLines.join("\n"));

// ---- summary shown in the app (deterministic, no timestamps) ------------------------------
const summary = {
  rustTarget: triple,
  counts: { cargo: components.filter((c) => c.ecosystem === "cargo").length, npm: components.filter((c) => c.ecosystem === "npm").length },
  byLicense: [...byLicense].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([license, count]) => ({ license, count })),
  weakCopyleft: components.filter((c) => needsNote(c.license)).map((c) => `${c.name} ${c.version}`),
  violations: violations.map(({ c, v }) => ({ name: `${c.name} ${c.version}`, license: c.license || "none", reason: v.reason })),
};
fs.mkdirSync(path.join(root, "src", "generated"), { recursive: true });
fs.writeFileSync(path.join(root, "src", "generated", "license-summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(`\nwrote sbom.cdx.json, THIRD_PARTY_NOTICES.md (${(fs.statSync(path.join(root, "THIRD_PARTY_NOTICES.md")).size / 1024).toFixed(0)} KB, ${texts.size} distinct texts), src/generated/license-summary.json`);
process.exit(violations.length ? 1 : 0);
