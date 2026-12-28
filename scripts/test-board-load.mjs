import assert from "node:assert/strict";
import { PAGE, PARALLEL, BOARD_TTL, STATUS_COLUMNS, agoLabel, isFresh, loadPages, mergeStatuses, withRetry } from "../src/lib/boardLoad.js";

let n = 0, calls = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const fast = { delay: 1 };
const table = count => Array.from({ length: count }, (_, id) => ({ id }));

// Paging: every row once and in order, never more than PARALLEL at a time.
for (const count of [0, 1, PAGE, PAGE + 1, 5200]) {
  const all = table(count); let now = 0, most = 0;
  const rows = await loadPages(async (from, to) => {
    most = Math.max(most, ++now); await new Promise(r => setTimeout(r, (from / PAGE) % 2 ? 1 : 4)); now--;
    return { data: all.slice(from, to + 1) };
  }, fast);
  eq(rows, all, `${count} rows`); assert.ok(most <= PARALLEL); n++;
}
eq((await loadPages(async from => ({ data: from ? [{ id: PAGE - 1 }] : table(PAGE) }), fast)).length, PAGE, "a row on two pages counts once");

await loadPages(async () => { calls++; return { data: table(5) }; }, { parallel: 1 }); eq(calls, 1, "a short list costs one request");

// Retries: a busy database is retried, a refusal isn't, and a dead one gives up.
calls = 0;
eq(await withRetry(async () => (++calls < 3 ? { error: { code: "57014" }, status: 500 } : { data: [1] }), fast), [1]); eq(calls, 3);
calls = 0; await assert.rejects(withRetry(async () => { calls++; return { error: new Error("no"), status: 401 }; }, fast)); eq(calls, 1);
calls = 0; await assert.rejects(withRetry(async () => { calls++; return { error: new Error("down"), status: 500 }; }, fast)); eq(calls, 4);
await assert.rejects(loadPages(async from => (from ? { error: new Error("x"), status: 500 } : { data: table(PAGE) }), fast)); n++;

// How long a saved list is good for.
const rows = [{ id: 1 }], t = 1e12;
eq(isFresh({ rows, v: 3, ts: t }, 3, t + BOARD_TTL - 1), true);
eq(isFresh({ rows, v: 3, ts: t }, 3, t + BOARD_TTL), false, "a day old");
eq(isFresh({ rows, v: 2, ts: t }, 3, t), false, "saved by an older version");
eq(isFresh({ rows, v: 3, ts: t + 5 }, 3, t), false, "clock moved back");
eq(isFresh({ rows: [], v: 3, ts: t }, 3, t), false); eq(isFresh(undefined, 3, t), false);

// Statuses.
const none = Object.fromEntries(STATUS_COLUMNS.map(c => [c, null]));
const saved = [{ id: "a", ppg: 9, ...none }, { id: "b", ...none, player_status: "transferring", transfer_status: "uncommitted" }, { id: "c", ...none }];
const committed = { id: "b", ...none, player_status: "transferring", transfer_status: "committed", transfer_to_team: "Texas" };
let m = mergeStatuses(saved, [saved[1]]);
eq([m.rows === saved, m.changed, m.unknown], [true, false, false], "nothing changed: same list");
m = mergeStatuses(saved, [committed, { id: "a", ...none, player_status: "transferring", transfer_status: "uncommitted" }]);
eq([m.changed, m.rows[1], m.rows[0].ppg, m.rows[0].player_status, m.rows[2] === saved[2]], [true, committed, 9, "transferring", true]);
m = mergeStatuses(saved, []); eq([m.changed, m.rows[1].player_status], [true, null], "a removed status is cleared");
const old = [{ id: "z", ...none, transfer_status: "committed", transfer_to_team: "Iowa" }];
eq(mergeStatuses(old, []).rows === old, true, "a leftover from a past season is left alone");
eq(mergeStatuses(saved, [saved[1], { id: "new", ...none, player_status: "transferring" }]).unknown, true);

eq([10e3, 60e3, 45 * 60e3, 3600e3, 23.9 * 3600e3].map(d => agoLabel(t, t + d)), ["just now", "1 minute ago", "45 minutes ago", "1 hour ago", "23 hours ago"]);
console.log(`test-board-load: ${n} checks passed`);
