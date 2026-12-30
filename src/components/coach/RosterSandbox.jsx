import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Confidence, Note } from "@/components/coach/parts";
import { RoleBoard } from "@/components/coach/RoleBoard";
import { useNilVisible } from "@/hooks/useNilVisible";
import { money } from "@/lib/display";
import { valueForTeamBudget } from "@/lib/nilBudget";
import { LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { metricBucketFor } from "@/lib/positions";
import { getTeamConference } from "@/lib/teamLookup";
import { track } from "@/lib/track";
import {
  blueprints, fillRoles, fitFor, fitPct, isRealistic, openMinutes, openingPct, placeIn, rolesOf, scoreLineup,
  seasonLabel, typeName, typicalPrices, worthToYou,
} from "@/lib/coachFit";

const CHOICES = [["returning", "Staying"], ["undecided", "Unsure"], ["entering_portal", "Leaving"]];
const planKey = q => `${q.t}|${q.s}`;

/**
 * The Roster Builder's Sandbox: who's staying, a past top eight to aim for, and who fills each of
 * its roles (RoleBoard). A role is covered as far as the player in it matches whoever held it that
 * season (roleScore in coachFit.js). Everything here lives in the shared roster state (`board`), so
 * Build and View Roster show the same roster and nothing is lost on a refresh. `sandbox.lineups`
 * holds a lineup only once the coach has moved someone; until then roles fill in by themselves.
 */
export function RosterSandbox({ board, team, profile, midseason, onOpenPlayer }) {
  const [nilVisible] = useNilVisible();
  const [opened, setOpened] = useState(null);   // the lineup shown before the coach chooses one
  const [resetting, setResetting] = useState(false);
  const { returningPlayers, state, calc } = board;
  const { settings, retentionById, roster, sandbox = {} } = state;
  const custom = sandbox.custom ?? null;        // roles edited by hand

  // A player's type here comes from the profile. One without an entry (too few minutes, a
  // freshman) still counts at their position, as a role player.
  const describe = p => {
    const read = fitFor(profile, p.id);
    return { ...p, ...(read ?? { fit: null, bucket: metricBucketFor(p), family: "Role", minutes: 0 }), hasType: !!read };
  };
  const mine = useMemo(() => returningPlayers.map(describe).sort((a, b) => b.minutes - a.minutes), [returningPlayers, profile]);
  const added = useMemo(() => roster.map(r => board.byId(r.id)).filter(Boolean).map(describe), [roster, state.board, profile]);
  const statusOf = p => retentionById[p.id] || "returning";
  const isLeaving = p => LEAVING_RETENTION_STATUSES.has(statusOf(p));
  const next = [...mine.filter(p => statusOf(p) === "returning"), ...added];
  const opening = openMinutes(mine.filter(isLeaving), added);

  const candidates = useMemo(() => {
    const here = new Set(returningPlayers.map(p => p.id));
    return state.board.filter(p => !here.has(p.id) && p.transfer_status !== "committed" && isRealistic(p, profile.lvl))
      .map(describe).filter(p => p.hasType && !p.finalSeason);
  }, [state.board, returningPlayers, profile]);
  const available = useMemo(() => candidates.filter(p =>
    !board.inRoster(p.id) && !board.inShort(p.id)), [candidates, roster, state.shortlistIds]);
  const conf = getTeamConference(team);
  const typical = useMemo(() => typicalPrices(state.board.filter(p => p.conf === conf)
    .map(p => ({ team: p.team, minutes: fitFor(profile, p.id)?.minutes, price: p.nilValuation }))), [state.board, profile, conf]);
  // Everyone not on this roster, for searching by name.
  const pool = useMemo(() => {
    const here = new Set(returningPlayers.map(p => p.id));
    return state.board.filter(p => !here.has(p.id) && !board.inRoster(p.id));
  }, [state.board, returningPlayers, roster]);
  const find = useCallback(matches => pool.filter(p => matches(p.name)).map(describe), [pool, profile]);
  // Shortlisted players always show, whatever their level or price: the coach picked them.
  const shortlisted = useMemo(() => {
    const here = new Set(returningPlayers.map(p => p.id));
    return state.shortlistIds.filter(id => !here.has(id)).map(board.byId).filter(Boolean).map(describe);
  }, [state.shortlistIds, state.board, state.intlPlayers, returningPlayers, profile]);

  function startingPrice(p) { return valueForTeamBudget(p, settings.nilTotal, settings.maxPct) ?? p.nilValuation ?? 0; }
  const worth = p => worthToYou(startingPrice(p), fitPct(profile, p), openingPct(opening[p.bucket]));

  // The coach's own placements for a lineup, or null. Players who have since left drop out of them.
  const placed = key => sandbox.lineups?.[key]?.map(id => next.find(p => p.id === id) ?? null);
  const plans = blueprints(profile).map(q => {
    const roles = rolesOf(q), own = placed(planKey(q));
    return { ...q, roles, ...(own ? scoreLineup(own, roles) : fillRoles(next, roles)) };
  });
  const closest = plans.reduce((best, q, i) => (q.percent > plans[best].percent ? i : best), 0);
  // Start on the closest lineup, then stay there: it shouldn't jump as players are moved.
  const ready = mine.length > 0 && plans.length > 0 && mine.every(p => retentionById[p.id]);
  useEffect(() => { if (ready && opened == null) setOpened(closest); }, [ready, opened, closest]);
  const saved = plans.findIndex(q => planKey(q) === sandbox.plan);
  const index = saved >= 0 ? saved : opened ?? closest;
  const plan = plans[index];
  // Someone chosen in Player Finder for a role here: place them once everything has loaded.
  const pending = sandbox.pending, handled = useRef(null);
  const arrived = pending && ready && plan ? state.board.find(p => p.id === pending.id) : null;
  useEffect(() => {
    if (!arrived || handled.current === pending) return;
    handled.current = pending;
    place(pending.role, arrived);
  }, [arrived]);
  if (!plan) return <p className="coach-muted">There aren't enough past seasons to compare with yet.</p>;
  const roles = custom ?? plan.roles, key = custom ? "custom" : planKey(plan), own = placed(key);
  const lineup = !custom ? plan : own ? scoreLineup(own, roles) : fillRoles(next, custom);

  const setLineup = (ids, role = null) => board.setSandbox({ plan: planKey(plan), role, pending: null, lineups: { ...sandbox.lineups, [key]: ids } });
  /** Put a player in a role, adding them to the roster first if they aren't on it. Null empties the role. */
  function place(i, p) {
    if (p && !next.some(x => x.id === p.id)) {
      track("roster_add", { player_id: p.id, from: "sandbox" });
      const offer = worth(describe(p));
      board.addToRoster(p.id);
      board.updateOffer(p.id, offer);
    }
    setLineup(placeIn(lineup.filled.map(x => x?.id ?? null), i, p?.id ?? null), i);
  }
  // What a coach should know before counting on a player they shortlisted.
  const cautions = p => [
    p.transfer_status === "committed" && `Committed to ${p.transfer_to_team || p.team}`,
    p.finalSeason && "In their final season",
    startingPrice(p) > calc.maxPerPlayer && "Over your max price",
    !p.hasType ? "Too few minutes for a fit or type"
      : !isRealistic(p, profile.lvl) && (p.projectedLevel ? `Projected as ${p.projectedLevel}` : "No projected level yet"),
  ].filter(Boolean);
  // A role edited by hand keeps its minutes but no longer belongs to a past player.
  const editRole = (i, change) => board.setSandbox({ custom: roles.map((r, k) =>
    (k === i ? { bucket: r.bucket, family: r.family, minutes: r.minutes, ...change } : r)) });
  const editRoles = () => board.setSandbox(custom ? { custom: null, lineups: { ...sandbox.lineups, custom: undefined } }
    : { plan: planKey(plan), custom: roles, lineups: { ...sandbox.lineups, custom: sandbox.lineups?.[key] } });
  function reset() {
    board.reset(team, { rosterOnly: true });
    setOpened(null); setResetting(false);
  }
  function shortlist(p, on) {
    if (on) track("shortlist_add", { player_id: p.id, from: "sandbox" });
    (on ? board.addToShortlist : board.removeFromShortlist)(p.id);
  }
  const sub = p => [p.team, p.year, p.minutes ? `${p.minutes} min` : null, p.fit != null && `style fit ${p.fit}`, nilVisible && `${money(worth(p))} to you`]
    .filter(Boolean).join(", ");

  return (
    <div className="coach">
      {profile.conf !== "High" && <Confidence profile={profile} />}
      <div className="coach-split">
        <p>Set who's staying and leaving, choose a top eight to aim for, and see which roles are still open.</p>
        {resetting ? (
          <span className="coach-actions" role="group" aria-label="Reset the sandbox?">
            <button className="btn btn-ghost" onClick={reset}>Yes, reset</button>
            <button className="btn btn-ghost" onClick={() => setResetting(false)}>Cancel</button>
          </span>
        ) : <button className="btn btn-ghost nowrap" onClick={() => setResetting(true)}>Reset sandbox</button>}
      </div>
      {resetting && <p className="coach-muted">This puts back everyone's original status, removes players you added, and clears your chosen top eight and where you placed everyone. Your shortlist stays.</p>}
      {midseason && (
        <Note warn title="During the season,">players are suggested based on fit, not availability.</Note>
      )}

      <h2>1. Who's staying</h2>
      {mine.length === 0 && <div className="empty">Loading your roster…</div>}
      <div className="coach-stay">
        {mine.map(p => (
          <div className="coach-panel" key={p.id}>
            <button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
            <div className="coach-muted">{typeName(p.bucket, p.family)}{p.minutes ? `, ${p.minutes} min` : ""}
              {statusOf(p) === "graduating" ? ", graduating" : ""}</div>
            <div className="coach-choice" role="group" aria-label={`Is ${p.name} staying?`}>
              {CHOICES.map(([key, label]) => (
                <button key={key} aria-pressed={key === "entering_portal" ? isLeaving(p) : statusOf(p) === key}
                  onClick={() => { if (!(key === "entering_portal" && isLeaving(p))) board.setRetention(p.id, key); }}>{label}</button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <h2>2. The top eight to aim for</h2>
      <p className="coach-muted">
        {plans.every(q => q.own) ? "This coach's best past seasons."
          : profile.t8.length ? "This coach has few seasons on file, so successful teams at the same level are included."
          : "No past seasons on file, so these are successful teams at the same level."}
        {" "}The percentage is how much of that lineup your roster covers: each role is scored on how your
        player's minutes, metrics, position and type compare with the player who held it.</p>
      <div className="coach-grid four">
        {plans.map((q, i) => (
          <button className="coach-panel coach-plan" key={q.t + q.s} aria-pressed={!custom && i === index}
            onClick={() => board.setSandbox({ plan: planKey(q), role: null, custom: null })}>
            <b>{q.t} {seasonLabel(q.s)}</b>
            <span className="coach-muted">{q.rec}, ranked {q.rk}</span>
            <span className="coach-big">{q.percent}%</span>
            <span className="coach-muted">covered by your roster</span>
          </button>
        ))}
      </div>

      <h2>3. Fill the roles</h2>
      <RoleBoard key={key} board={board} plan={plan} roles={roles} custom={custom} lineup={lineup} byHand={!!own}
        mine={next} addedIds={new Set(added.map(p => p.id))} candidates={available} shortlisted={shortlisted} find={find}
        sub={sub} cautions={cautions} priceOf={worth} typical={typical} maxPrice={calc.maxPerPlayer} conf={conf} chosen={sandbox.role}
        onChoose={role => board.setSandbox({ plan: planKey(plan), role })} onPlace={place} onAutomatic={() => setLineup(undefined)} onEditRole={editRole} onEditRoles={editRoles}
        onShortlist={shortlist} onOpenPlayer={onOpenPlayer} />
      <p className="coach-muted">Role scores use the minutes a player gets today, so someone who barely plays covers little of a role until their minutes grow.
        {" "}Style fit runs from 1 to 100 and compares playing style, not talent.
        {nilVisible && ` "To you" is your builder's starting offer, moved up to 8% for fit and up to 12% for minutes you marked as opening.`}
        {" "}In past seasons, teams that covered more of a coach's best lineup did better, mostly because they had more talent. Treat
        this as a guide.</p>
    </div>
  );
}
