import { useMemo } from "react";
import { fitFor, fitPct, impactPrices, prodStepDown, stepDown, styleHistory, typicalPrices, valueToProgram } from "@/lib/coachFit";
import { nilTierForConference, teamBudgetForConference } from "@/lib/nilBudget";
import { LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { metricBucketFor } from "@/lib/positions";
import { getTeamConference } from "@/lib/teamLookup";

/**
 * The roster as the Sandbox sees it, and what a player is worth to this program. Shared with Player
 * Finder so both show the same Program Value. `profile` is the coach profile, or null while it loads.
 */
export function useSandboxRoster(board, team, profile) {
  const { returningPlayers, state } = board;
  const { settings, retentionById, roster } = state;
  // A player's type comes from the profile. One without an entry (too few minutes, a freshman)
  // still counts at their position, as a role player. `moved` = what coming down a level takes off their impact.
  const conf = getTeamConference(team);
  const describe = p => {
    const read = fitFor(profile, p.id);
    const move = [nilTierForConference(p.conf), nilTierForConference(conf)], moved = read?.proj == null ? 0 : stepDown(...move);
    return { ...p, ...(read ?? { fit: null, bucket: metricBucketFor(p), family: "Role", minutes: 0, proj: null }), hasType: !!read, moved, ...(moved && { proj: read.proj + moved, prod: read.prod == null ? null : read.prod + prodStepDown(...move) }) };
  };
  const mine = useMemo(() => returningPlayers.map(describe).sort((a, b) => b.minutes - a.minutes), [returningPlayers, profile, conf]);
  const added = useMemo(() => roster.map(r => board.byId(r.id)).filter(Boolean).map(describe), [roster, state.board, profile, conf]);
  const statusOf = p => retentionById[p.id] || "returning";
  const isLeaving = p => LEAVING_RETENTION_STATUSES.has(statusOf(p));

  const prices = useMemo(() => impactPrices(state.board.map(p => {
    const read = fitFor(profile, p.id);
    return { tier: nilTierForConference(p.conf), proj: read?.proj, minutes: read?.minutes, price: p.nilValuation };
  })), [state.board, profile]);
  // What this conference pays a starter and a bench player: where a price search starts.
  const typical = useMemo(() => typicalPrices(state.board.filter(p => p.conf === conf)
    .map(p => ({ team: p.team, minutes: fitFor(profile, p.id)?.minutes, price: p.nilValuation }))), [state.board, profile, conf]);
  const withHistory = (p, worth) => worth && { ...worth, history: styleHistory(profile, p) };
  /** Program Value of a described player over a role's minutes, with its steps (valueToProgram) and `history` (styleHistory). Null when unknown. */
  const programValue = (p, minutes) => withHistory(p, valueToProgram({
    proj: p.proj, minutes: minutes ?? p.minutes, fit: fitPct(profile, p), level: prices[nilTierForConference(conf)],
    scale: settings.nilTotal / teamBudgetForConference(conf), cap: settings.nilTotal * settings.maxPct,
  }));
  return { describe, mine, added, statusOf, isLeaving, programValue, typical };
}
