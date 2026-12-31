// The source shown for saved answers, checked again without the model.
import fs from "node:fs";
import { load } from "./live-lib";
import { documentRequest, answerSources, citations } from "<work>/GenieX/src/lib/document";
const sq = (s: string) => s.replace(/\s/g, ""); const docs: any = {};
for (const f of process.argv.slice(2)) {
  let n = 0, right = 0, rawRight = 0;
  for (const x of JSON.parse(fs.readFileSync(f, "utf8"))) {
    if (!x.ev || !x.good) continue;
    const d = (docs[x.doc] ??= load(`docs/notes/doc-attach/samples/${x.doc}.docx`));
    const r = documentRequest(d, x.q, [], 4096); const s = answerSources(r, x.a);
    const has = (p: any) => sq(p.text + (p.rows ?? []).map((r: any) => r.join(" | ")).join("\n")).includes(sq(x.ev));
    n++; const ok = s.passages.some(has); right += +ok; rawRight += +citations(x.a, r.shown.length).some((c) => has(d.passages[r.shown[c - 1]]));
    if (!ok) console.log("  ", x.q, "=>", x.a.replace(/\s+/g, " ").slice(0, 160), s.basis, s.passages.map((p) => `${p.n} ${p.head}`));
  }
  console.log(`${f}: source right ${right}/${n}, by the model alone ${rawRight}/${n}`);
}
