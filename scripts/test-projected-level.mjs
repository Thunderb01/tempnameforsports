import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { levelFieldsFromRow, levelOptions, matchesLevel, projectedLevelFor } from "../src/lib/projectedLevel.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const db = (l, c) => ({ projected_level: l, projected_level_ceiling: c });
const both = { level: "HM Starter", ceiling: "HM All-Conference" };

eq(projectedLevelFor(levelFieldsFromRow(db("HM Starter", "HM All-Conference"))), both, "mapped player");
eq(projectedLevelFor(db("HM Starter", "HM All-Conference")), both, "raw row");
eq(projectedLevelFor(levelFieldsFromRow(db("LM Starter", "LM Starter"))), { level: "LM Starter", ceiling: "LM Starter" }, "same ceiling still shown");
eq(projectedLevelFor(levelFieldsFromRow(db(null, null))), { level: null, ceiling: null }, "not enough minutes");
// No column yet -> old label (null). Same for women's and past seasons.
eq(projectedLevelFor(levelFieldsFromRow({})), null, "column missing");
eq(projectedLevelFor(levelFieldsFromRow(db("HM Starter", null)), { sport: "womens" }), null, "women's");
eq(projectedLevelFor(levelFieldsFromRow(db(null, null)), { season: 2026 }), null, "archived without a label");
eq(projectedLevelFor(levelFieldsFromRow(db("HM Starter", "HM All-Conference")), { season: 2027 }), both, "archived with one");
// Stats-row fallback, live only.
eq(projectedLevelFor({}, { statsRow: db("HM Starter", "HM All-Conference") }), both, "from the stats row");
eq(projectedLevelFor({}, { season: 2026, statsRow: db("HM Starter", null) }), null, "never from live stats in the Time Machine");
eq(projectedLevelFor(null), null);

// Full Board filter.
const board = ["LM Rotation", "MM+ Starter", "HM Starter", "MM Starter", "HM All-Conference", "HM Starter", null]
  .map(l => levelFieldsFromRow(db(l, l)));
eq(levelOptions(board).map(o => o.value), ["HM All-Conference", "HM Starter", "MM+ Starter", "MM Starter", "LM Rotation"], "best first");
eq(levelOptions(board).map(o => o.group), ["High major", "High major", "Mid major+", "Mid major", "Low major"]);
eq(levelOptions([levelFieldsFromRow(db("New Level", null))]), [{ value: "New Level", label: "New Level", group: "Other" }], "unknown label");
eq(levelOptions(board, { sport: "womens" }), [], "women's: filter hidden");
eq(levelOptions(board, { sport: "women" }), [], "women's: filter hidden");
eq(levelOptions([levelFieldsFromRow({})]), [], "no column: filter hidden");
eq(board.filter(p => matchesLevel(p, [])).length, 7, "nothing picked");
eq(board.filter(p => matchesLevel(p, ["MM Starter"])).length, 1, "MM doesn't match MM+");
eq(board.filter(p => matchesLevel(p, ["HM Starter", "LM Rotation"])).length, 3, "any picked level");
// Every label the pipeline can save has a place in the filter.
const saved = readFileSync(new URL("../exports/projected_levels_preview.csv", import.meta.url), "utf8").trim().split("\n").slice(1)
  .flatMap(line => line.match(/(?:HM|MM\+|MM|LM) (?:All-Conference|Starter|Rotation|Bench)/) ?? []);
eq(levelOptions(saved.map(l => levelFieldsFromRow(db(l, l)))).some(o => o.group === "Other"), false);
console.log(`test-projected-level: ${n} checks passed`);
