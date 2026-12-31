import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Confidence, Note } from "@/components/coach/parts";
import { RoleBoard } from "@/components/coach/RoleBoard";
import { TeamCompare } from "@/components/coach/TeamCompare";
import { useNilVisible } from "@/hooks/useNilVisible";
import { useSandboxRoster } from "@/hooks/useSandboxRoster";
import { money } from "@/lib/display";
import { getTeamConference } from "@/lib/teamLookup";
import { track } from "@/lib/track";
import {
  PRODUCTION, PROGRAM_VALUE, REBUILD, benchLevel, blueprints, currentTeams, fillProduction, fitFor, isRealistic, keepSpots, lineupTeam, pastTeam, placeIn,
  roleImpact, rolesOf, scoreProduction, seasonLabel, signed, teamSeasons, todaysRoles, typeName, typicalPrices,
} from "@/lib/coachFit";

const CHOICES = [["returning", "Staying"], ["undecided", "Unsure"], ["entering_portal", "Leaving"]];
const planKey = q => (q.now ? REBUILD : `${q.t}|${q.s}`);

/**
 * The Roster Builder's Sandbox: who's staying, what to build, and who fills each role (RoleBoard).
 * By default the roles are today's own top eight (todaysRoles), compared with the school's past teams.
 * The other choice is a past top eight to aim for. Each player in a role gets one production score:
 * how much of it they'd fill and whether they'd outperform whoever held it (productionScore in coachFit.js). Everything here lives in the shared roster state (`board`), so
 * Build and View Roster show the same roster and nothing is lost on a refresh. `sandbox.lineups`
 * holds a lineup only once the coach has moved someone; until then roles fill in by themselves.
 */
export function RosterSandbox({ board, team, profile, midseason, onOpenPlayer }) {
  const [nilVisible] = useNilVisible();
  const [picked, setPicked] = useState(null);   // the team compared with, null = the default
  const [resetting, setResetting] = useState(false);
  const { returningPlayers, state, calc } = board;
  const { retentionById, roster, sandbox = {} } = state;
  const custom = sandbox.custom ?? null;        // roles edited by hand

  const { describe, mine, added, statusOf, isLeaving, programValue } = useSandboxRoster(board, team, profile);
  const next = [...mine.filter(p => statusOf(p) === "returning"), ...added];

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

  const teams = useMemo(() => currentTeams(state.board, profile), [state.board, profile]);
  const ours = useMemo(() => teamSeasons(profile), [profile]);

  // The coach's own placements for a lineup, or null. Players who have since left drop out of them.
  const placed = key => sandbox.lineups?.[key]?.map(id => next.find(p => p.id === id) ?? null);
  // Archetypes chosen for a spot instead of the one its player had, kept with the player (or place) it belongs to.
  const slot = (r, i) => r.id ?? i;
  const wanted = (key, roles) => roles.map((r, i) => ({ ...r, wants: sandbox.wants?.[key]?.[slot(r, i)] }));
  const plans = blueprints(profile).map(q => {
    const roles = wanted(planKey(q), rolesOf(q)), own = placed(planKey(q));
    return { ...q, roles, ...(own ? scoreProduction(own, roles) : fillProduction(next, roles)) };
  });
  const closest = plans.reduce((best, q, i) => (q.percent > plans[best].percent ? i : best), 0);
  const ready = mine.length > 0 && mine.every(p => retentionById[p.id]);
  const building = !sandbox.plan || sandbox.plan === REBUILD || !plans.length;
  const today = wanted(REBUILD, todaysRoles(mine, sandbox.spots));
  // Placements go with the spots they were made for: once one of those players has left the team, start again.
  const ownNow = !sandbox.spots || sandbox.spots.every((id, i) => today[i]?.id === id) ? placed(REBUILD) : null;
  const saved = plans.findIndex(q => planKey(q) === sandbox.plan);
  const index = saved >= 0 ? saved : closest;
  const plan = !building ? plans[index]
    : today.length ? { now: true, t: team, roles: today, ...(ownNow ? scoreProduction(ownNow, today) : keepSpots(next, today)) } : null;
  // Someone chosen in Player Finder for a role here: place them once everything has loaded.
  const pending = sandbox.pending, handled = useRef(null);
  const arrived = pending && ready && plan ? state.board.find(p => p.id === pending.id) : null;
  useEffect(() => {
    if (!arrived || handled.current === pending) return;
    handled.current = pending;
    place(pending.role, arrived);
  }, [arrived]);
  if (!plan) return <div className="empty">{board.boardStatus === "failed" ? "Your roster didn't load. Refresh the page to try again."
    : ready ? "No one on this roster has played enough yet." : "Loading your roster…"}</div>;
  const roles = custom ? wanted("custom", custom) : plan.roles, key = custom ? "custom" : planKey(plan), own = building && !custom ? ownNow : placed(key);
  const lineup = !custom ? plan : own ? scoreProduction(own, roles) : fillProduction(next, roles);

  const inConf = teams.filter(t => t.conf === conf);
  const yours = teams.length ? lineupTeam(lineup.filled, roles, benchLevel(inConf.length ? inConf : teams)) : null;
  const rival = ours.find(q => `past:${planKey(q)}` === picked) ?? ours[0];
  const headline = building && !custom && yours && rival ? `${signed(yours.strength - pastTeam(rival).strength, 1)} against ${seasonLabel(rival.s)}` : undefined;
  const versus = picked ?? (ours[0] && `past:${planKey(ours[0])}`);

  const setLineup = (ids, role = null) => board.setSandbox({ ...(building && !custom && { spots: ids ? roles.map(r => r.id) : null }), plan: planKey(plan), role, pending: null, lineups: { ...sandbox.lineups, [key]: ids } });
  /** Put a player in a role, adding them to the roster first if they aren't on it. Null empties the role. */
  function place(i, p) {
    if (p && !next.some(x => x.id === p.id)) {
      track("roster_add", { player_id: p.id, from: "sandbox" });
      board.addToRoster(p.id);
      board.updateOffer(p.id, Math.round((p.nilValuation ?? 0) / 1000) * 1000);   // what the market pays; Program Value is the most they're worth here
    }
    setLineup(placeIn(lineup.filled.map(x => x?.id ?? null), i, p?.id ?? null), i);
  }
  // What a coach should know before counting on a player they shortlisted.
  const cautions = p => [
    p.transfer_status === "committed" && `Committed to ${p.transfer_to_team || p.team}`,
    p.finalSeason && "In their final season",
    p.nilValuation > calc.maxPerPlayer && "Over your max price",
    !p.hasType ? "Too few minutes for a fit or type"
      : !isRealistic(p, profile.lvl) && (p.projectedLevel ? `Projected as ${p.projectedLevel}` : "No projected level yet"),
  ].filter(Boolean);
  // A role edited by hand keeps its minutes and the impact to beat, but no longer belongs to one player.
  const editRole = (i, change) => board.setSandbox({ custom: roles.map((r, k) =>
    (k === i ? { bucket: r.bucket, family: r.family, minutes: r.minutes, bpm: roleImpact(r), projected: !!(r.id || r.projected), ...change } : r)) });
  const editRoles = () => board.setSandbox(custom ? { custom: null, lineups: { ...sandbox.lineups, custom: undefined } }
    : { plan: planKey(plan), custom: roles.map(({ wants, ...r }) => r), lineups: { ...sandbox.lineups, custom: sandbox.lineups?.[key] }, wants: { ...sandbox.wants, custom: undefined } });
  const want = (i, wants) => board.setSandbox({ plan: planKey(plan), role: i,
    wants: { ...sandbox.wants, [key]: { ...sandbox.wants?.[key], [slot(roles[i], i)]: wants.length ? wants : undefined } } });
  function choose(next) {
    setPicked(null);
    board.setSandbox({ plan: next, role: null, custom: null });
  }
  function reset() {
    board.reset(team, { rosterOnly: true });
    setPicked(null); setResetting(false);
  }
  function shortlist(p, on) {
    if (on) track("shortlist_add", { player_id: p.id, from: "sandbox" });
    (on ? board.addToShortlist : board.removeFromShortlist)(p.id);
  }
  const sub = p => [p.team, p.year, p.minutes ? `${p.minutes} min` : null, ]
    .filter(Boolean).join(", ");

  return (
    <div className="coach">
      {profile.conf !== "High" && <Confidence profile={profile} />}
      <div className="coach-split">
        <p>Set who's staying and leaving, fill the spots that open, and see how your team compares.</p>
        {resetting ? (
          <span className="coach-actions" role="group" aria-label="Reset the sandbox?">
            <button className="btn btn-ghost" onClick={reset}>Yes, reset</button>
            <button className="btn btn-ghost" onClick={() => setResetting(false)}>Cancel</button>
          </span>
        ) : <button className="btn btn-ghost nowrap" onClick={() => setResetting(true)}>Reset sandbox</button>}
      </div>
      {resetting && <p className="coach-muted">This puts back everyone's original status, removes players you added, and clears what you chose to build and where you placed everyone. Your shortlist stays.</p>}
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

      <h2>2. What to build</h2>
      {plans.length > 0 && (
        <div className="coach-choice" role="group" aria-label="What to build">
          <button aria-pressed={building} onClick={() => choose(REBUILD)}>Rebuild your roster</button>
          <button aria-pressed={!building} onClick={() => building && choose(planKey(plans[closest]))}>Aim for a past lineup</button>
        </div>
      )}
      {building ? (
        <>
          <p className="coach-muted">Your top eight today, with a spot open for anyone who's leaving. {ours.length > 0 && yours
            && "Pick one of your past teams to compare with. The number is how many points per 100 possessions better or worse your Sandbox projects."}</p>
          {yours && <div className="coach-grid four">
            {ours.map(q => {
              const key = `past:${planKey(q)}`, gap = yours.strength - pastTeam(q).strength;
              return (
                <button className="coach-panel coach-plan" key={key} aria-pressed={versus === key} onClick={() => setPicked(key)}>
                  <b>{q.t} {seasonLabel(q.s)}</b>
                  <span className="coach-muted">{q.rec}, ranked {q.rk}</span>
                  <span className={`coach-big ${gap >= 0 ? "coach-up" : "coach-down"}`}>{signed(gap, 1)}</span>
                  <span className="coach-muted">your Sandbox against them</span>
                </button>
              );
            })}
          </div>}
        </>
      ) : (<>
      <p className="coach-muted">
        {plans.every(q => q.own) ? "This coach's best past seasons."
          : profile.t8.length ? "This coach has few seasons on file, so successful teams at the same level are included."
          : "No past seasons on file, so these are successful teams at the same level."}
        {" "}The number is your roster's average {PRODUCTION.toLowerCase()} in that lineup's eight roles: how much of each role
        your player would fill, and how likely they are to outperform the player who had it.</p>
      <div className="coach-grid four">
        {plans.map((q, i) => (
          <button className="coach-panel coach-plan" key={q.t + q.s} aria-pressed={!custom && i === index}
            onClick={() => choose(planKey(q))}>
            <b>{q.t} {seasonLabel(q.s)}</b>
            <span className="coach-muted">{q.rec}, ranked {q.rk}</span>
            <span className="coach-big">{q.percent}</span>
            <span className="coach-muted">{PRODUCTION.toLowerCase()}</span>
          </button>
        ))}
      </div>
      </>)}

      <h2>3. Fill the roles</h2>
      <RoleBoard key={key} board={board} plan={plan} roles={roles} custom={custom} lineup={lineup} byHand={!!own}
        mine={next} addedIds={new Set(added.map(p => p.id))} candidates={available} shortlisted={shortlisted} find={find}
        sub={sub} programValue={programValue} cautions={cautions} typical={typical} maxPrice={calc.maxPerPlayer} conf={conf} chosen={sandbox.role} headline={headline} onWant={want}
        onChoose={role => board.setSandbox({ plan: planKey(plan), role })} onPlace={place} onAutomatic={() => setLineup(undefined)} onEditRole={editRole} onEditRoles={editRoles}
        onShortlist={shortlist} onOpenPlayer={onOpenPlayer} />
      <p className="coach-muted">The {PRODUCTION.toLowerCase()} is out of 100: up to 60 points for how likely a player is to outperform the one {building ? "whose spot it is" : "who held the role"}, and up to 40 for filling
        the role. Covering 70% of a role earns all 40, so a better player who does most of the job ranks above a copy who isn't as good.
        {" "}Outperforming is the chance a player's next season has more impact than {building ? "the next season of the one whose spot it is" : "the season of the one who held the role"}.
        {" "}Impact is points per 100 possessions a player adds next to an average one (box plus-minus), projected from this season and last.
        {" "}Role scores use the minutes a player gets today, so someone who barely plays covers little of a role until their minutes grow.
        {nilVisible && ` ${PROGRAM_VALUE} is what teams at your level pay for the impact a player is projected to add over the minutes of the role, moved up to 8% for style fit.`}
        {" "}Treat this as a guide.</p>

      <TeamCompare board={board} conf={conf} profile={profile} plan={plan} custom={custom} roles={roles} filled={lineup.filled}
        teams={teams} yours={yours} ours={ours} picked={picked} onPick={setPicked} />
    </div>
  );
}
