// Guards the rule that Qualcomm's QAIRT/QNN/Genie runtime, Hexagon binaries and the GenieX
// CLI are never part of this app's installer (DEPENDENCY.md section 8).
//
//   node scripts/check-no-qairt.mjs                     scan src-tauri/ and dist/, and check the bundle config
//   node scripts/check-no-qairt.mjs --nsi <installer.nsi>   also check the files an NSIS installer script packs
//   node scripts/check-no-qairt.mjs <dir> [<dir> ...]   scan these folders as well (e.g. a staged release folder)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forbiddenReason, nsiFiles } from "./lib/policy.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const nsiPath = argv.includes("--nsi") ? argv[argv.indexOf("--nsi") + 1] : null;
const extraDirs = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--nsi");

const SKIP = new Set(["node_modules", ".git", "target", "gen", "_refs", ".download"]);
const problems = [];
let scanned = 0;

function walk(dir, explicit) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!explicit && SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const why = forbiddenReason(full + path.sep);
      if (why) problems.push(`${path.relative(root, full)}  (${why})`);
      walk(full, explicit);
    } else {
      scanned++;
      const why = forbiddenReason(full);
      if (why) problems.push(`${path.relative(root, full)}  (${why})`);
    }
  }
}

walk(path.join(root, "src-tauri"), false);
walk(path.join(root, "dist"), false);
for (const d of extraDirs) walk(path.resolve(d), true);

// The bundle config must not pull anything in from outside the app.
const conf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const res = conf.bundle?.resources;
const resList = Array.isArray(res) ? res : res && typeof res === "object" ? [...Object.keys(res), ...Object.values(res)] : [];
for (const r of resList) {
  const why = forbiddenReason(String(r));
  if (why) problems.push(`tauri.conf.json bundle.resources: ${r}  (${why})`);
}
if (conf.bundle?.externalBin?.length) problems.push(`tauri.conf.json bundle.externalBin is set: ${conf.bundle.externalBin.join(", ")}`);

if (nsiPath) {
  const files = nsiFiles(fs.readFileSync(nsiPath, "utf8"));
  scanned += files.length;
  for (const f of files) {
    const why = forbiddenReason(f);
    if (why) problems.push(`installer packs ${f}  (${why})`);
  }
}

if (problems.length) {
  console.error(`FORBIDDEN FILES (${problems.length}):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`OK: ${scanned} files checked, none belongs to QAIRT/QNN/Genie/Hexagon or the GenieX CLI; no externalBin; ${resList.length} bundle resource(s).`);
