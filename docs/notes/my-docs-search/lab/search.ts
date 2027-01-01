import { lab, questions, isRight } from "./lab";
import { libraryQuery, libraryRequest } from "<work>/GenieX/src/lib/library";
const [dir = "search", docs = "docs"] = process.argv.slice(2); const l = lab("<work>/w/lab/" + dir); const t0 = Date.now();
console.log(await l.call({ do: "add", path: "<work>/w/lab/" + docs }));
const s = await l.ready(); console.log("ready", (Date.now() - t0) / 1000, "s", JSON.stringify(s.folders), s.problemCount, s.problems, s.bytes);
const qs = questions(); let top = [0, 0, 0, 0], shown = 0, ms: number[] = []; const miss: string[] = [];
for (const q of qs) {
  const { r, ms: t } = await l.call({ do: "search", ...libraryQuery(q.q, []) }); ms.push(t);
  const at = r.hits.findIndex((h: any) => isRight(q, h)); [1, 3, 5, 8].forEach((k, i) => (top[i] += +(at >= 0 && at < k)));
  const req = libraryRequest(r, q.q, 4096); const ok = req.hits.some((h) => isRight(q, h)); shown += +ok;
  if (!ok) miss.push(`${q.kind}|${q.doc}|${q.q} at=${at}`);
}
ms.sort((a, b) => a - b); console.log(qs.length, "top1/3/5/8", top, "shown", shown, "ms", ms[ms.length >> 1], ms[Math.floor(ms.length * 0.95)], ms.at(-1)); console.log(miss.join("\n"));
l.end();
