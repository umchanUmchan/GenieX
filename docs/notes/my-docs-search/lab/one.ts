import { lab } from "./lab"; import { libraryQuery } from "<work>/GenieX/src/lib/library";
const l = lab(); await l.ready();
for (const q of process.argv.slice(2)) { const { r } = await l.call({ do: "search", ...libraryQuery(q, []) }); console.log(q); for (const h of r.hits) console.log("  ", h.file.name, h.closeness?.toFixed(3), h.head, "|", h.text.slice(0, 70).replace(/\n/g, " ")); }
l.end();
