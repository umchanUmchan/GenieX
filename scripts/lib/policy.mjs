// License policy and "what must never ship" rules, shared by the SBOM generator, the
// QAIRT guard and their tests. Pure functions only.

/** SPDX identifiers the project accepts without a manual review. */
export const ALLOWED = new Set([
  "MIT", "MIT-0", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "0BSD", "Unlicense",
  "CC0-1.0", "BSL-1.0", "Unicode-3.0", "Unicode-DFS-2016", "OpenSSL", "CDLA-Permissive-2.0",
  "BlueOak-1.0.0", "Python-2.0", "MPL-2.0", "WTFPL", "IJG",
  "bzip2-1.0.6", // BSD-style; libbz2-rs-sys, by way of the HWPX reader
]);

/** Licenses that require a sentence in the product documentation (added to the notices). */
export const ATTRIBUTION = {
  IJG: "This software is based in part on the work of the Independent JPEG Group.",
};

/** Attribution sentences owed by a component with this license expression. */
export function attributionFor(expression) {
  return Object.entries(ATTRIBUTION)
    .filter(([id]) => new RegExp(`(^|[^A-Za-z0-9-])${id}([^A-Za-z0-9-]|$)`).test(expression || ""))
    .map(([, text]) => text);
}

/** Accepted, but listed in the notices as weak copyleft (file-level): modifications must be shared. */
export const WEAK_COPYLEFT = new Set(["MPL-2.0"]);

/** Strong copyleft or network copyleft: not acceptable in a distributed desktop app. */
const STRONG = /^(A?GPL|SSPL|EUPL|OSL|CPAL|RPL)/i;

function tokenize(expr) {
  return expr
    .replace(/\//g, " OR ") // legacy `MIT/Apache-2.0`
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Evaluates an SPDX expression against the allow list.
 * `OR` is satisfied by any allowed branch, `AND` needs all, `WITH <exception>` follows its base license.
 * Returns { ok, licenses } where licenses are the identifiers that were examined.
 */
export function evaluate(expression) {
  if (!expression || !expression.trim()) return { ok: false, licenses: [], reason: "no license declared" };
  const toks = tokenize(expression);
  let i = 0;
  const seen = [];
  const bad = [];

  function atom() {
    const t = toks[i++];
    if (t === "(") {
      const r = orExpr();
      if (toks[i] === ")") i++;
      return r;
    }
    if (t === undefined) return false;
    let id = t.replace(/\+$/, ""); // `GPL-2.0+`
    if (toks[i] === "WITH") i += 2; // exception names do not change acceptability
    seen.push(id);
    if (STRONG.test(id)) {
      bad.push(id);
      return false;
    }
    if (/^LGPL/i.test(id)) {
      bad.push(id);
      return false;
    }
    return ALLOWED.has(id);
  }
  function andExpr() {
    let ok = atom();
    while (toks[i] === "AND") {
      i++;
      const r = atom();
      ok = ok && r;
    }
    return ok;
  }
  function orExpr() {
    let ok = andExpr();
    while (toks[i] === "OR") {
      i++;
      const r = andExpr();
      ok = ok || r;
    }
    return ok;
  }
  const ok = orExpr();
  return { ok, licenses: [...new Set(seen)], reason: ok ? "" : bad.length ? `copyleft: ${bad.join(", ")}` : "license not on the allow list" };
}

/** Components that need attention in the notices (accepted, but with conditions). */
export function needsNote(expression) {
  return [...WEAK_COPYLEFT].some((l) => expression.includes(l)) && !/\bOR\b/.test(expression.replace(/\(.*?\)/g, ""));
}

// ---- QAIRT / runtime files that must not ship in the installer ----------------------

/** File names that belong to Qualcomm's separately licensed runtime or to user-installed tools. */
export const FORBIDDEN_NAMES = [
  { re: /(^|[\\/])(lib)?qnn[^\\/]*\.(dll|so|lib|cat|bin)$/i, why: "QNN / QAIRT runtime library" },
  { re: /(^|[\\/])(lib)?genie[^\\/]*\.(dll|so|lib)$/i, why: "Genie runtime library" },
  { re: /(^|[\\/])libcalculator_skel\.so$/i, why: "Hexagon skel library" },
  { re: /(^|[\\/])hexagon-v\d+([\\/]|$)/i, why: "Hexagon DSP binary" },
  { re: /(^|[\\/])[^\\/]*_skel\.(so|cat)$/i, why: "Hexagon skel / catalog file" },
  { re: /(^|[\\/])geniex(-bench)?\.exe$/i, why: "GenieX CLI (installed by the user, not by this app)" },
  { re: /(^|[\\/])libggml-hexagon[^\\/]*$/i, why: "Hexagon backend library" },
];

export function forbiddenReason(path) {
  const hit = FORBIDDEN_NAMES.find((f) => f.re.test(path));
  return hit ? hit.why : null;
}

/** Quoted paths from NSIS `File` lines of the installer script Tauri generates. */
export function nsiFiles(nsi) {
  const out = [];
  for (const line of nsi.split(/\r?\n/)) {
    if (!/^\s*File\b/i.test(line)) continue;
    for (const m of line.matchAll(/"([^"]+)"/g)) out.push(m[1].replace(/^\/oname=/i, ""));
    if (!line.includes('"')) out.push(line.replace(/^\s*File\s+(\/\S+\s+)*/i, "").trim());
  }
  return out.filter(Boolean);
}
