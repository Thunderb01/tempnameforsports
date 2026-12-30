// Loads what Player Finder needs beyond the board. Each piece is fetched once
// per page load (module-level promise cache) and a failed one can be retried.
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import cutoffs from "@/data/finderCutoffs.json";
import { MIN_MINUTES_PCT, findPastPid, pastProfile } from "@/lib/playerMatch";

const PAGE = 1000;
const _cache = new Map();
function once(key, load) {
  if (!_cache.has(key)) _cache.set(key, load().catch(err => { _cache.delete(key); throw err; }));
  return _cache.get(key);
}

/**
 * One position group's players this season: Map(player id -> archetype inputs + group,
 * torvik_pid, eligibility_years). Only the group being matched, one page at a time: asking
 * for all 5,200 at once was slow enough to hit Supabase's statement timeout.
 */
const loadGroup = (year, group) => once(`group:${year}:${group}`, async () => {
  const rows = new Map();
  for (let from = 0; ; from += PAGE) {
    // Whole archetype_inputs column: pulling single keys out of it is slower on later pages.
    const { data, error } = await supabase.from("player_stats")
      .select("player_id,archetype_inputs,players(torvik_pid,eligibility_years)")
      .eq("calendar_year", year).eq("archetype_group", group).order("id").range(from, from + PAGE - 1);
    if (error) throw error;
    for (const r of data) if (r.archetype_inputs) rows.set(r.player_id, { ...r.archetype_inputs, ...r.players, group });
    if (data.length < PAGE) return rows;
  }
});

const loadPlayerGroup = (year, id) => once(`player:${year}:${id}`, async () => {
  const { data, error } = await supabase.from("player_stats").select("archetype_group")
    .eq("player_id", id).eq("calendar_year", year).limit(1);
  if (error) throw error;
  return data[0]?.archetype_group ?? null;
});

/**
 * The players to match against: those in `group`, or in `playerId`'s own group.
 * { rows: Map | null while loading, failed, retry }. Women's has no archetype inputs, so it
 * gets an empty Map and liveProfiles() ranks players on their board stats.
 */
export function useFinderGroup({ sport, year, group = null, playerId = null }) {
  const [state, setState] = useState({ key: null, rows: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  const womens = sport === "womens";
  const key = womens ? "womens" : year && (group || playerId) ? `${year}:${group ?? playerId}` : null;
  useEffect(() => {
    if (!key || womens) return;
    let alive = true;
    const done = s => { if (alive) setState({ key, failed: false, ...s }); };
    done({ rows: null });
    (async () => {
      const g = group ?? await loadPlayerGroup(year, playerId);
      return g ? loadGroup(year, g) : new Map();
    })().then(rows => done({ rows }), err => { console.error("finder players:", err); done({ rows: null, failed: true }); });
    return () => { alive = false; };
  }, [key, attempt]);
  if (womens) return { rows: NONE, failed: false };
  return { ...(state.key === key ? state : { rows: null, failed: false }), retry: () => setAttempt(n => n + 1) };
}
const NONE = new Map();

export const loadFinderNames = () => once("names", async () => {
  const res = await fetch("/finder-names.json");
  if (!res.ok) throw new Error(`finder-names.json: ${res.status}`);
  return res.json();
});

/** Every matchable season of one past player, oldest first. By torvik_pid, never by name. */
export const loadPastSeasons = pid => once(`past:${pid}`, async () => {
  const [old, archived] = await Promise.all([
    supabase.from("historical_stats")
      .select("year,name,team,class_yr,height,ppg,rpg,apg,archetype,archetype_group,archetype_inputs")
      .eq("torvik_pid", pid).not("archetype_inputs", "is", null),
    supabase.from("season_board_archive")
      .select("year:season_year,name,team,class_yr:year,height,ppg,rpg,apg,archetype,archetype_group,archetype_inputs")
      .eq("torvik_pid", pid).not("archetype_inputs", "is", null),
  ]);
  if (old.error) throw old.error;
  // The archive has no archetype_inputs until supabase/add_archive_archetype_inputs.sql has run.
  if (archived.error) console.warn("archived seasons:", archived.error.message);
  return [...old.data, ...(archived.data || [])]
    .filter(r => (r.archetype_inputs.min_pct ?? 0) >= MIN_MINUTES_PCT)
    .sort((a, b) => a.year - b.year)
    .map(r => ({ ...r, profile: pastProfile({ inputs: r.archetype_inputs, group: r.archetype_group, height: r.height }, cutoffs[r.year]) }))
    .filter(r => r.profile);
});

/**
 * The past season behind a Sandbox role: { pid, season }, where season is a loadPastSeasons row or
 * null when that season can't be matched. `past` is null while loading, or without a player.
 */
export function useRoleSeason(name, team, season) {
  const [state, setState] = useState({ key: null, past: null });
  const key = name ? `${name}|${team}|${season}` : null;
  useEffect(() => {
    if (!key) return;
    let alive = true;
    (async () => {
      const pid = findPastPid(await loadFinderNames(), { name, team, season });
      const seasons = pid ? await loadPastSeasons(pid) : [];
      return { pid, season: seasons.find(s => s.year === season) ?? null };
    })().catch(err => { console.error("past player:", err); return { pid: null, season: null }; })
      .then(past => { if (alive) setState({ key, past }); });
    return () => { alive = false; };
  }, [key]);
  return state.key === key ? state.past : null;
}
