import { useMemo } from "react";
import { fitFor, fitPct, openMinutes, openingPct, worthToYou } from "@/lib/coachFit";
import { valueForTeamBudget } from "@/lib/nilBudget";
import { LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { metricBucketFor } from "@/lib/positions";

/**
 * The roster as the Sandbox sees it, and what a player is worth to this program. Shared with Player
 * Finder so both show the same Program Value. `profile` is the coach profile, or null while it loads.
 */
export function useSandboxRoster(board, profile) {
  const { returningPlayers, state } = board;
  const { settings, retentionById, roster } = state;
  // A player's type comes from the profile. One without an entry (too few minutes, a freshman)
  // still counts at their position, as a role player.
  const describe = p => {
    const read = fitFor(profile, p.id);
    return { ...p, ...(read ?? { fit: null, bucket: metricBucketFor(p), family: "Role", minutes: 0, proj: null }), hasType: !!read };
  };
  const mine = useMemo(() => returningPlayers.map(describe).sort((a, b) => b.minutes - a.minutes), [returningPlayers, profile]);
  const added = useMemo(() => roster.map(r => board.byId(r.id)).filter(Boolean).map(describe), [roster, state.board, profile]);
  const statusOf = p => retentionById[p.id] || "returning";
  const isLeaving = p => LEAVING_RETENTION_STATUSES.has(statusOf(p));
  const opening = openMinutes(mine.filter(isLeaving), added);
  const startingPrice = p => valueForTeamBudget(p, settings.nilTotal, settings.maxPct) ?? p.nilValuation ?? 0;
  /** Program Value of a described player: the builder's starting offer, moved for fit and for opening minutes. */
  const programValue = p => worthToYou(startingPrice(p), profile ? fitPct(profile, p) : 0, openingPct(opening[p.bucket]));
  return { describe, mine, added, statusOf, isLeaving, startingPrice, programValue };
}
