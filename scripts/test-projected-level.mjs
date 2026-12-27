import assert from "node:assert/strict";
import { levelFieldsFromRow, projectedLevelFor } from "../src/lib/projectedLevel.js";

let n = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const db = (l, c) => ({ projected_level: l, projected_level_ceiling: c });
const both = { level: "HM Starter", ceiling: "HM All-Conference" };

eq(projectedLevelFor(levelFieldsFromRow(db("HM Starter", "HM All-Conference"))), both, "mapped player");
eq(projectedLevelFor(db("HM Starter", "HM All-Conference")), both, "raw row");
eq(projectedLevelFor(levelFieldsFromRow(db("LM Starter", "LM Starter"))), { level: "LM Starter", ceiling: null }, "same ceiling hidden");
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
console.log(`test-projected-level: ${n} checks passed`);
