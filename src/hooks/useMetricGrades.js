// ── useMetricGrades.js ───────────────────────────────────────────────────────
// Loads the peer population that src/lib/metricGrades.js grades against, for
// views (PlayerModal) that open on a single player and don't otherwise hold
// the whole board. Views that already hold the board (PlayerComparison) call
// buildGradeIndex() on it directly instead.
//
// Populations, each fetched at most once per page load (module-level promise
// cache, shared across every modal open):
//   season = <calendar_year>  → that season's player_stats / w_player_stats
//                               rows, so a past season is graded against its
//                               own peers, not this season's. The newest
//                               season keeps only players on the board
//                               (inSeasonGradePool in metricGrades.js).
//   season = "current"        → current-season metrics on vw_players /
//                               vw_w_players (players with no player_stats
//                               row, e.g. team_freshmen, fall back here).
//   season = "overall"        → the *_overall multi-season blend on the same
//                               view, so career blends rank against career
//                               blends.
// Position buckets for a past season come from the players / w_players
// table (not the view), so players since off the board still count.
//
// Shared component code driven by `sport`, the same pattern PlayerModal uses
// for its own players / w_players switch.

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { buildGradeIndex, GRADED_METRICS, SHOT_METRICS, inSeasonGradePool } from "@/lib/metricGrades";
import { metricBucketFor } from "@/lib/positions";

const TABLES = {
  mens:   { view: "vw_players",   players: "players",   stats: "player_stats"   },
  womens: { view: "vw_w_players", players: "w_players", stats: "w_player_stats" },
};

const PAGE = 1000;
async function fetchAll(build) {
  const all = [];
  for (let page = 0; ; page++) {
    const { data, error } = await build().range(page * PAGE, (page + 1) * PAGE - 1);
    if (error) throw error;
    all.push(...(data || []));
    if ((data || []).length < PAGE) break;
  }
  return all;
}

const _cache = new Map(); // key -> Promise<index>
function cached(key, load) {
  if (!_cache.has(key)) {
    const p = load().catch(err => {
      console.error(`metric grade population (${key}):`, err);
      _cache.delete(key); // allow a retry on the next open
      return null;        // null index → metricGrade() falls back to raw score
    });
    _cache.set(key, p);
  }
  return _cache.get(key);
}

const OVERALL_COLS = GRADED_METRICS.map(k => `${k}_overall`);

function loadViewRows(sport) {
  const t = TABLES[sport];
  return cached(`${sport}:view`, () =>
    fetchAll(() => supabase
      .from(t.view)
      .select(["id", "positions", "primary_position", ...GRADED_METRICS, ...OVERALL_COLS].join(","))
      .order("id")));
}

function loadPositions(sport) {
  const t = TABLES[sport];
  return cached(`${sport}:positions`, async () => {
    const rows = await fetchAll(() => supabase
      .from(t.players)
      .select("id,positions,primary_position,on_board")
      .order("id"));
    return new Map(rows.map(r => [r.id, r]));
  });
}

// Newest calendar_year in the stats table: the live season, whose pool is
// limited to players on the board. null if the lookup fails, which keeps
// every row in the pool.
function loadLiveSeason(sport) {
  const t = TABLES[sport];
  return cached(`${sport}:liveSeason`, async () => {
    const { data, error } = await supabase
      .from(t.stats)
      .select("calendar_year")
      .not("calendar_year", "is", null)
      .order("calendar_year", { ascending: false })
      .limit(1);
    if (error) throw error;
    return data?.[0]?.calendar_year ?? null;
  });
}

export function loadGradeIndex(sport, season) {
  const t = TABLES[sport] ? sport : "mens"; // sport key, not the table map
  if (season === "current" || season === "overall") {
    return cached(`${t}:index:${season}`, async () => {
      const rows = await loadViewRows(t);
      if (!rows) return null;
      return season === "overall"
        ? buildGradeIndex(rows, { valuesOf: r => Object.fromEntries(GRADED_METRICS.map(k => [k, r[`${k}_overall`]])) })
        : buildGradeIndex(rows);
    });
  }
  const year = Number(season);
  if (!Number.isFinite(year)) return Promise.resolve(null);
  return cached(`${t}:index:${year}`, async () => {
    const [stats, positions, liveSeason] = await Promise.all([
      fetchAll(() => supabase
        .from(TABLES[t].stats)
        .select(["player_id", ...GRADED_METRICS, ...(t === "mens" ? SHOT_METRICS : [])].join(","))
        .eq("calendar_year", year)
        .order("player_id")),
      loadPositions(t),
      loadLiveSeason(t),
    ]);
    if (!positions) return null;
    return buildGradeIndex(
      stats.filter(s => inSeasonGradePool(positions.get(s.player_id), year, liveSeason)),
      { bucketOf: s => metricBucketFor(positions.get(s.player_id)) },
    );
  });
}

/**
 * React hook: the grade index for (sport, season), or
 *   undefined while loading, null if it failed / season is unknown.
 */
export function useMetricGradeIndex(sport, season) {
  const [state, setState] = useState({ key: null, index: undefined });
  const key = `${sport}:${season}`;
  useEffect(() => {
    if (season == null) return;
    let alive = true;
    loadGradeIndex(sport, season).then(index => { if (alive) setState({ key, index }); });
    return () => { alive = false; };
  }, [key]);
  if (season == null) return null;
  return state.key === key ? state.index : undefined;
}
