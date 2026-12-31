import { writeFileSync, readFileSync } from "node:fs";
import { lab, questions, isRight } from "./lab";
import { libraryQuery, libraryRequest } from "<work>/GenieX/src/lib/library";
const l = lab("<work>/w/lab/search"); 
await l.call({ do: "add", path: "<work>/w/lab/docs" });
const s = await l.ready(); console.log(JSON.stringify(s).slice(0, 600));
const none = readFileSync("docs/notes/my-docs-search/test/none.txt", "utf8").trim().split("\n").map((q) => ({ kind: "none", doc: "", q, ev: "" }));
const old = JSON.parse(readFileSync("docs/notes/doc-attach/test/data.json", "utf8")).qa.filter((x: any) => !x.ev).map((x: any) => ({ kind: "none", doc: x.doc, q: x.q, ev: "" }));
const out: any[] = [];
for (const q of [...questions(), ...none, ...old]) {
  const { r } = await l.call({ do: "search", ...libraryQuery(q.q, []) });
  const req = libraryRequest(r, q.q, 4096);
  out.push({ ...q, system: req.system, prompt: req.prompt, files: req.hits.map((h) => h.file.name), at: req.hits.findIndex((h) => q.ev && isRight(q as any, h)) });
}
writeFileSync("<work>/w/hits.json", JSON.stringify(out, null, 1));
const a = out.filter((x) => x.ev); console.log(a.length, "first", a.filter((x) => x.at === 0).length, "top3", a.filter((x) => x.at >= 0 && x.at < 3).length, "any", a.filter((x) => x.at >= 0).length);
l.end();
