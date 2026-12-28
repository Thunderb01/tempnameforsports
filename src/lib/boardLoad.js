// Downloading the player list, and keeping its portal status current.
// Pure apart from the queries passed in, so scripts/test-board-load.mjs can run it.
export const PAGE = 1000;
// Two at a time on purpose. All six at once was fastest on an idle database, but
// 5 of 6 requests timed out once it was busy (2026-12-28). Don't raise this.
export const PARALLEL = 2;
export const BOARD_TTL = 24 * 60 * 60 * 1000;

/** Columns that change when a player enters the portal or commits. */
export const STATUS_COLUMNS = ["player_status", "transfer_status", "transfer_from_team", "transfer_to_team", "transfer_season_year"];

const wait = ms => new Promise(r => setTimeout(r, ms));

/** Runs a Supabase query, retrying a busy database. Throws if it still fails. */
export async function withRetry(query, { attempts = 4, delay = 1000 } = {}) {
  for (let n = 1; ; n++) {
    const { data, error, status } = await query();
    if (!error) return data ?? [];
    const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;   // e.g. signed out
    if (refused || n === attempts) throw error;
    // Randomised, so coaches who failed together don't all come back together.
    await wait(delay * 2 ** (n - 1) * (0.5 + Math.random()));
  }
}

/** Every row of a paged query. pageQuery(from, to) must order by a unique column last.
 *  parallel: 1 for a list that usually fits on one page, so it costs one request. */
export async function loadPages(pageQuery, { parallel = PARALLEL, ...retry } = {}) {
  const pages = [];
  let next = 0, done = false;
  async function worker() {
    while (!done) {
      const n = next++;
      try {
        pages[n] = await withRetry(() => pageQuery(n * PAGE, (n + 1) * PAGE - 1), retry);
      } catch (err) { done = true; throw err; }
      if (pages[n].length < PAGE) done = true;
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));
  // A row can shift between pages if the table changes mid-download.
  return [...new Map(pages.flat().map(r => [r.id, r])).values()];
}

export const isFresh = (saved, version, now = Date.now()) =>
  !!saved?.rows?.length && saved.v === version && now - saved.ts >= 0 && now - saved.ts < BOARD_TTL;

/**
 * Puts today's statuses on saved rows. `statuses` holds only the players who have
 * player_status, so anyone missing from it has none. About 1,100 rows still carry a
 * transfer_status from a past season without one; the site ignores those, and so
 * does this. Returns { rows, changed, unknown };
 * unknown = a player with a status isn't in the saved list, so it's out of date.
 */
export function mergeStatuses(rows, statuses) {
  const byId = new Map(statuses.map(s => [s.id, s]));
  let changed = false;
  const out = rows.map(row => {
    const s = byId.get(row.id);
    byId.delete(row.id);
    if (!s && !row.player_status) return row;
    if (STATUS_COLUMNS.every(c => (row[c] ?? null) === (s?.[c] ?? null))) return row;
    changed = true;
    return { ...row, ...Object.fromEntries(STATUS_COLUMNS.map(c => [c, s?.[c] ?? null])) };
  });
  return { rows: changed ? out : rows, changed, unknown: byId.size > 0 };
}

/** "just now", "12 minutes ago", "3 hours ago" */
export function agoLabel(ts, now = Date.now()) {
  const min = Math.floor((now - ts) / 60000);
  if (min < 1) return "just now";
  const [n, unit] = min < 60 ? [min, "minute"] : [Math.floor(min / 60), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
