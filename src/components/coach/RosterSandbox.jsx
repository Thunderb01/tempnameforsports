import { useEffect, useMemo, useState } from "react";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { Confidence, Note } from "@/components/coach/parts";
import { RoleCompare } from "@/components/coach/RoleCompare";
import { useNilVisible } from "@/hooks/useNilVisible";
import { money } from "@/lib/display";
import { valueForTeamBudget } from "@/lib/nilBudget";
import { LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { metricBucketFor } from "@/lib/positions";
import { track } from "@/lib/track";
import {
  BUCKETS, FAMILIES, FAMILY_PLURAL, NEED, blueprints, fillRoles, fitFor, fitPct, isRealistic,
  openMinutes, openingPct, placeShortlist, roleScore, rolesOf, seasonLabel, suggestFor, typeName, worthToYou,
} from "@/lib/coachFit";

const CHOICES = [["returning", "Staying"], ["undecided", "Unsure"], ["entering_portal", "Leaving"]];

const tone = score => (score >= 75 ? "coach-up" : score >= 100 * NEED ? "" : "coach-open");

/**
 * The Roster Builder's Sandbox: who's staying, a past top eight to aim for, which of its
 * roles are open or thinly covered, and players who fill them. A role is covered as far as the
 * player in it matches whoever held it that season (roleScore in coachFit.js). Everything a coach changes here lives in the
 * shared roster state (`board`), so Build and View Roster show the same roster. Only the
 * chosen top eight and any edited roles are kept in this component.
 */
export function RosterSandbox({ board, team, profile, midseason, onOpenPlayer }) {
  const [nilVisible] = useNilVisible();
  const [picked, setPicked] = useState(null);
  const [custom, setCustom] = useState(null);   // roles edited by hand
  const [resetting, setResetting] = useState(false);
  const { returningPlayers, state, calc } = board;
  const { settings, retentionById, roster } = state;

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
  const available = candidates.filter(p =>
    !board.inRoster(p.id) && !board.inShort(p.id) && startingPrice(p) <= calc.maxPerPlayer);
  // Shortlisted players always show, whatever their level or price: the coach picked them.
  const shortlisted = useMemo(() => {
    const here = new Set(returningPlayers.map(p => p.id));
    return state.shortlistIds.filter(id => !here.has(id)).map(board.byId).filter(Boolean).map(describe);
  }, [state.shortlistIds, state.board, state.intlPlayers, returningPlayers, profile]);

  function startingPrice(p) { return valueForTeamBudget(p, settings.nilTotal, settings.maxPct) ?? p.nilValuation ?? 0; }
  const worth = p => worthToYou(startingPrice(p), fitPct(profile, p), openingPct(opening[p.bucket]));

  const plans = blueprints(profile).map(q => ({ ...q, roles: rolesOf(q), ...fillRoles(next, rolesOf(q)) }));
  const closest = plans.reduce((best, q, i) => (q.percent > plans[best].percent ? i : best), 0);
  // Start on the closest lineup, then stay there: it shouldn't jump as players are moved.
  const ready = mine.length > 0 && plans.length > 0 && mine.every(p => retentionById[p.id]);
  useEffect(() => { if (ready && picked == null) setPicked(closest); }, [ready, picked, closest]);
  const index = picked ?? closest;
  const plan = plans[index];
  if (!plan) return <p className="coach-muted">There aren't enough past seasons to compare with yet.</p>;
  const roles = custom ?? plan.roles;
  const { filled, scores, percent } = custom ? fillRoles(next, custom) : plan;
  const open = roles.map((role, i) => ({ ...role, i, have: scores[i] / 100 })).filter(role => role.have < NEED);
  const suggestions = suggestFor(open, available);
  const listed = placeShortlist(open, shortlisted);
  const spare = next.filter(p => !filled.includes(p));

  function add(p) {
    track("roster_add", { player_id: p.id, from: "sandbox" });
    const offer = worth(p);
    board.addToRoster(p.id);
    board.updateOffer(p.id, offer);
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
  const editRole = (i, change) => setCustom(roles.map((r, k) =>
    (k === i ? { bucket: r.bucket, family: r.family, minutes: r.minutes, ...change } : r)));
  function reset() {
    board.reset(team, { rosterOnly: true });
    setPicked(null); setCustom(null); setResetting(false);
  }
  const compare = (p, role) => role?.pct && p.pct?.length > 0 && (
    <details><summary>Compare with {role.was}</summary><RoleCompare player={p} role={role} plan={plan} /></details>
  );

  function row(p, role, isListed = false) {
    const after = fillRoles([...next, p], roles).percent;
    const notes = isListed ? cautions(p) : [];
    return (
      <div className="coach-item" key={p.id}><div className="coach-row">
        <span>
          <button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
          {isListed && <span className="coach-listed">On your shortlist</span>}
          <div className="coach-muted">{[p.team, p.year, p.fit != null && `style fit ${p.fit}`, nilVisible && `${money(worth(p))} to you`].filter(Boolean).join(", ")}</div>
          <ArchetypeLabel label={p.archetype} />
          {role && <div className="coach-muted"><b className={tone(100 * roleScore(p, role))}>{Math.round(100 * roleScore(p, role))}%</b> of {role.was ? `${role.was}'s role` : "this role"}
            {after > percent ? `, taking you from ${percent}% to ${after}% covered` : ""}</div>}
          {notes.length > 0 && <div className="coach-muted coach-open">{notes.join(". ")}</div>}
        </span>
        <span className="coach-actions">
          <button className="btn btn-ghost" onClick={() => add(p)} aria-label={`Add ${p.name}`}>Add</button>
          {isListed
            ? <button className="btn btn-ghost" onClick={() => board.removeFromShortlist(p.id)} aria-label={`Take ${p.name} off your shortlist`}>Remove</button>
            : <button className="btn btn-ghost" onClick={() => { track("shortlist_add", { player_id: p.id, from: "sandbox" }); board.addToShortlist(p.id); }}
                aria-label={`Shortlist ${p.name}`}>Shortlist</button>}
        </span>
      </div>{compare(p, role)}</div>
    );
  }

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
      {resetting && <p className="coach-muted">This puts back everyone's original status, removes players you added, and clears your chosen top eight. Your shortlist stays.</p>}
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
            onClick={() => { setPicked(i); setCustom(null); }}>
            <b>{q.t} {seasonLabel(q.s)}</b>
            <span className="coach-muted">{q.rec}, ranked {q.rk}</span>
            <span className="coach-big">{q.percent}%</span>
            <span className="coach-muted">covered by your roster</span>
          </button>
        ))}
      </div>

      <h2>3. Roles to fill</h2>
      <div className="coach-buttons">
        <button className="btn btn-ghost" onClick={() => setCustom(custom ? null : roles)}>{custom ? "Reset roles" : "Change the roles"}</button>
      </div>
      <div className="coach-grid two">
        <section className="coach-panel">
          <div className="coach-split"><h3>{custom ? "Your own top eight" : `${plan.t} ${seasonLabel(plan.s)}`}</h3><b>{percent}% covered</b></div>
          {roles.map((role, i) => (
            <div key={i}>
              {(i === 0 || i === 5) && <h4>{i ? "Bench" : "Most minutes"}</h4>}
              <div className="coach-item"><div className="coach-row">
                {custom ? (
                  <span className="coach-role-edit">
                    <select className="input" aria-label={`Position for role ${i + 1}`} value={role.bucket}
                      onChange={e => editRole(i, { bucket: e.target.value })}>{BUCKETS.map(b => <option key={b}>{b}</option>)}</select>
                    <select className="input" aria-label={`Type for role ${i + 1}`} value={role.family}
                      onChange={e => editRole(i, { family: e.target.value })}>
                      {FAMILIES.map(f => <option key={f} value={f}>{FAMILY_PLURAL[f].replace(/s$/, "")}</option>)}</select>
                  </span>
                ) : <span><b>{typeName(role.bucket, role.family)}</b><br /><span className="coach-muted">Was {role.was}</span></span>}
                <span className="end">{filled[i]
                  ? <><b>{filled[i].name}</b><br /><b className={tone(scores[i])}>{scores[i]}%</b></>
                  : <b className="coach-open">Open</b>}</span>
              </div>
              {filled[i] && compare(filled[i], role)}</div>
            </div>
          ))}
          {spare.length > 0 && <p className="coach-muted">Also on the roster: {spare.map(p => p.name).join(", ")}</p>}
        </section>
        <section className="coach-panel">
          <h3>{open.length ? "Players for open and thin roles" : "Every role is covered"}</h3>
          {open.length > 0 && !state.board.length && <p className="coach-muted">Loading players…</p>}
          {open.map((role, k) => (
            <div key={role.i}>
              <h4>{typeName(role.bucket, role.family)}{role.i > 4 ? ", bench" : ""}{filled[role.i] ? ` (now ${filled[role.i].name}, ${scores[role.i]}%)` : ""}</h4>
              {listed.byRole[k].map(p => row(p, role, true))}
              {suggestions[k].map(p => row(p, role))}
              {state.board.length > 0 && !suggestions[k].length && !listed.byRole[k].length && <p className="coach-muted">No realistic match at your level right now.</p>}
            </div>
          ))}
          {listed.other.length > 0 && <><h4>{open.length ? "Shortlisted, but no open role matches" : "On your shortlist"}</h4>{listed.other.map(p => row(p, null, true))}</>}
          {added.length > 0 && <><h4>Added</h4>{added.map(p => (
            <div className="coach-row" key={p.id}><button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
              <button className="btn btn-ghost" onClick={() => board.removeFromRoster(p.id)} aria-label={`Remove ${p.name}`}>Remove</button></div>
          ))}</>}
        </section>
      </div>
      <p className="coach-muted">Role scores use the minutes a player gets today, so someone who barely plays covers little of a role until their minutes grow.
        {" "}Style fit runs from 1 to 100 and compares playing style, not talent.
        {nilVisible && ` "To you" is your builder's starting offer, moved up to 8% for fit and up to 12% for minutes you marked as opening.`}
        {" "}In past seasons, teams that covered more of a coach's best lineup did better, mostly because they had more talent. Treat
        this as a guide.</p>
    </div>
  );
}
