// Loads what Player Finder needs beyond the board. Each piece is fetched once
// per page load (module-level promise cache) and a failed one can be retried.
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import cutoffs from "@/data/finderCutoffs.json";
import averages from "@/data/finderProduction.json";
import { METRICS, pastRole, roleOnFile } from "@/lib/coachFit";
import { overallFor } from "@/lib/display";
import { nilFieldsFromRow, nilTierForConference } from "@/lib/nilBudget";
import { conferenceCode } from "@/lib/teamLookup";
import { MIN_MINUTES_PCT, STYLE_TRAITS, findPastPid, pastProfile } from "@/lib/playerMatch";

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
      .select("year,name,team,class_yr,height,ppg,rpg,apg,archetype,archetype_base,archetype_group,archetype_inputs,conf,torvik_bpm,torvik_gp,nil_valuation,open_market_high,nil_rating_value,nil_ovr_value")
      .eq("torvik_pid", pid).not("archetype_inputs", "is", null),
    supabase.from("season_board_archive")
      .select("year:season_year,name,team,class_yr:year,height,ppg,rpg,apg,archetype,archetype_base,archetype_group,archetype_inputs,conf:conference,player_id,nil_valuation,open_market_high,nil_rating_value,nil_ovr_value")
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

// Conferences were at other levels then: level() in transfer_study.py counts the old Pac-10 and Pac-12 as high major.
const tierThen = (conf, year) => (conf === "P10" || (conferenceCode(conf) === "P12" && year <= 2024) ? "HM" : nilTierForConference(conferenceCode(conf)));

/** The rest of a past season: impact and minutes a game. min_pct is a share of the team's games, so it needs how many they played. */
const loadPastMinutes = s => once(`minutes:${s.name}:${s.team}:${s.year}`, async () => {
  const perGame = 0.4 * s.archetype_inputs.min_pct;
  if (s.player_id) {   // archived seasons keep their full stats in player_stats
    const { data, error } = await supabase.from("player_stats").select("torvik_bpm,tot_mp,tot_g").eq("player_id", s.player_id).eq("calendar_year", s.year).limit(1);
    if (error) throw error;
    const r = data[0];
    return { bpm: r?.torvik_bpm ?? null, minutes: r?.tot_mp && r.tot_g ? r.tot_mp / r.tot_g : perGame };
  }
  const { data, error } = await supabase.from("historical_stats").select("torvik_gp").eq("year", s.year).eq("team", s.team)
    .not("torvik_gp", "is", null).order("torvik_gp", { ascending: false }).limit(1);
  if (error) throw error;
  return { bpm: s.torvik_bpm, minutes: Math.min(40, perGame * (data[0] && s.torvik_gp ? data[0].torvik_gp / s.torvik_gp : 1)) };
});

/**
 * A past season (a loadPastSeasons row) as a Sandbox role, for the production score. { role: null while loading or when it
 * can't be worked out, loading }. `profile` = the coach's; without one there's nothing to score against, so no role.
 */
export function usePastRole(season, profile, to) {
  const [state, setState] = useState({ key: null, extra: null });
  const known = useMemo(() => season && profile && roleOnFile(profile, { name: season.name, team: season.team, season: season.year }), [season, profile]);
  const key = season && profile && !known ? `${season.name}:${season.team}:${season.year}` : null;
  useEffect(() => {
    if (!key) return;
    let alive = true;
    loadPastMinutes(season).catch(err => { console.error("past player's minutes:", err); return null; })
      .then(extra => { if (alive) setState({ key, extra }); });
    return () => { alive = false; };
  }, [key]);
  const extra = state.key === key ? state.extra : null;
  const role = useMemo(() => known || (key && extra ? pastRole({
    season: season.year, name: season.name, group: season.archetype_group, base: season.archetype_base, archetype: season.archetype,
    pct: METRICS.map(m => season.archetype_inputs[m] ?? null), style: STYLE_TRAITS.map(t => season.profile.pct[t.key] ?? null), from: tierThen(season.conf, season.year),
    ovr: overallFor({ source: "archive", ...nilFieldsFromRow(season) }), ...extra,
  }, to, averages) : null), [known, key, extra, season, to]);
  return { role: role || null, loading: !!key && state.key !== key };
}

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
