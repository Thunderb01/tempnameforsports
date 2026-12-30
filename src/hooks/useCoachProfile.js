import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

// One team's row from coach_profiles (staff) or coach_public (fans), kept for the
// page load. Men's only. coach_profiles is filtered by row-level security: a login
// that may not read a school's profile gets no row back, the same as "none yet".
const _cache = new Map();
supabase.auth.onAuthStateChange(event => { if (event === "SIGNED_OUT") _cache.clear(); });

function useTeamRow(key, query) {
  const [state, setState] = useState({ key: null, row: null, failed: false });
  useEffect(() => {
    if (!key) return;
    let live = true;
    (async () => {
      let row = _cache.get(key), failed = false;
      if (row === undefined) {
        const { data, error } = await query();
        if (error) { console.warn("coach profile:", error.message); failed = true; }
        row = data?.[0] ?? null;
        if (!error) _cache.set(key, row);
      }
      if (live) setState({ key, row, failed });
    })();
    return () => { live = false; };
  }, [key]);
  const loaded = !key || state.key === key;
  return { row: loaded && key ? state.row : null, loading: !loaded, failed: loaded && !!key && state.failed };
}

/** { profile, loading, failed }. team can be any spelling a login uses (coach_profiles.team_names). */
export function useCoachProfile(team, enabled = true) {
  const { row, ...rest } = useTeamRow(enabled && team ? `staff:${team}` : null, () => supabase
    .from("coach_profiles").select("team, profile, updated_at").contains("team_names", [team]).limit(1)
    // The Roster Builder waits for this, so a busy database must not hold it up.
    .abortSignal(AbortSignal.timeout(6000)));
  return { profile: row?.profile ?? null, updatedAt: row?.updated_at ?? null, ...rest };
}

/** { page: { team, coach, stats }, loading, failed }: the numbers any visitor may see. */
export function useCoachPublic(team) {
  const { row, ...rest } = useTeamRow(team ? `fan:${team}` : null, () => supabase
    .from("coach_public").select("team, coach, stats").contains("stats", { names: [team] }).limit(1));
  return { page: row, ...rest };
}

let _names = null;   // one download per page load

/** { team: head coach } under every spelling of the team, for searching teams by coach. {} until loaded. */
export function useCoachNames(enabled = true) {
  const [names, setNames] = useState({});
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    _names ??= supabase.from("coach_public").select("coach, names:stats->names").then(({ data, error }) => {
      if (error) { console.warn("coach names:", error.message); _names = null; return {}; }
      return Object.fromEntries(data.flatMap(r => (r.names ?? []).map(team => [team, r.coach])));
    });
    _names.then(n => { if (live) setNames(n); });
    return () => { live = false; };
  }, [enabled]);
  return names;
}
