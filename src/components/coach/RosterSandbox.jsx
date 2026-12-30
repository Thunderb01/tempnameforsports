import { useMemo, useState } from "react";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { Confidence, Note } from "@/components/coach/parts";
import { useNilVisible } from "@/hooks/useNilVisible";
import { money } from "@/lib/display";
import { valueForTeamBudget } from "@/lib/nilBudget";
import { LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { metricBucketFor } from "@/lib/positions";
import { track } from "@/lib/track";
import {
  BUCKETS, FAMILIES, FAMILY_PLURAL, blueprints, fillRoles, fitFor, fitPct, isRealistic,
  openMinutes, openingPct, placeShortlist, rolesOf, seasonLabel, suggestFor, typeName, worthToYou,
} from "@/lib/coachFit";

const CHOICES = [["returning", "Staying"], ["undecided", "Unsure"], ["entering_portal", "Leaving"]];

/**
 * The Roster Builder's Sandbox: who's staying, a past top eight to aim for, which of its
 * roles are open, and players who fill them. Everything a coach changes here lives in the
 * shared roster state (`board`), so Build and View Roster show the same roster. Only the
 * chosen top eight and any edited roles are kept in this component.
 */
export function RosterSandbox({ board, profile, midseason, onOpenPlayer }) {
  const [nilVisible] = useNilVisible();
  const [picked, setPicked] = useState(null);
  const [custom, setCustom] = useState(null);   // roles edited by hand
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
  const index = picked ?? closest;
  const plan = plans[index];
  if (!plan) return <p className="coach-muted">There aren't enough past seasons to compare with yet.</p>;
  const roles = custom ?? plan.roles;
  const { filled, percent } = custom ? fillRoles(next, custom) : plan;
  const open = roles.map((role, i) => ({ ...role, i })).filter(({ i }) => !filled[i]);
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
  const editRole = (i, change) => setCustom(roles.map((r, k) => (k === i ? { ...r, ...change } : r)));

  function row(p, isListed = false) {
    const after = isListed ? fillRoles([...next, p], roles).percent : 0;
    const notes = isListed ? cautions(p) : [];
    return (
      <div className="coach-row" key={p.id}>
        <span>
          <button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
          {isListed && <span className="coach-listed">On your shortlist</span>}
          <div className="coach-muted">{[p.team, p.year, p.fit != null && `fit ${p.fit}`, nilVisible && `${money(worth(p))} to you`].filter(Boolean).join(", ")}</div>
          <ArchetypeLabel label={p.archetype} />
          {after > percent && <div className="coach-muted">Would take you from {percent}% to {after}% covered</div>}
          {notes.length > 0 && <div className="coach-muted coach-open">{notes.join(". ")}</div>}
          {(p.why?.length > 0 || p.similar) && (
            <details><summary>Why this player</summary>
              {p.why.length > 0 && <p>{p.why.map((w, i) => (i ? w.toLowerCase() : w)).join(", ")}, like this coach's players.</p>}
              {p.similar && <p>Most like {p.similar.name}, {p.similar.team} {seasonLabel(p.similar.season)} ({p.similar.archetype}).</p>}
            </details>
          )}
        </span>
        <span className="coach-actions">
          <button className="btn btn-ghost" onClick={() => add(p)} aria-label={`Add ${p.name}`}>Add</button>
          {isListed
            ? <button className="btn btn-ghost" onClick={() => board.removeFromShortlist(p.id)} aria-label={`Take ${p.name} off your shortlist`}>Remove</button>
            : <button className="btn btn-ghost" onClick={() => { track("shortlist_add", { player_id: p.id, from: "sandbox" }); board.addToShortlist(p.id); }}
                aria-label={`Shortlist ${p.name}`}>Shortlist</button>}
        </span>
      </div>
    );
  }

  return (
    <div className="coach">
      {profile.conf !== "High" && <Confidence profile={profile} />}
      <p>Set who's staying and leaving, choose a top eight to aim for, and see which roles are still open.</p>
      {midseason && (
        <Note warn title="It's midseason.">Suggested players are on other teams right now and may never enter the transfer portal.</Note>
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
        {" "}The percentage is how much of that mix your roster already covers.</p>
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
              <div className="coach-row">
                {custom ? (
                  <span className="coach-role-edit">
                    <select className="input" aria-label={`Position for role ${i + 1}`} value={role.bucket}
                      onChange={e => editRole(i, { bucket: e.target.value })}>{BUCKETS.map(b => <option key={b}>{b}</option>)}</select>
                    <select className="input" aria-label={`Type for role ${i + 1}`} value={role.family}
                      onChange={e => editRole(i, { family: e.target.value })}>
                      {FAMILIES.map(f => <option key={f} value={f}>{FAMILY_PLURAL[f].replace(/s$/, "")}</option>)}</select>
                  </span>
                ) : <span><b>{typeName(role.bucket, role.family)}</b><br /><span className="coach-muted">Was {role.was}</span></span>}
                <b className={"end " + (filled[i] ? "coach-up" : "coach-open")}>{filled[i]?.name ?? "Open"}</b>
              </div>
            </div>
          ))}
          {spare.length > 0 && <p className="coach-muted">Also on the roster: {spare.map(p => p.name).join(", ")}</p>}
        </section>
        <section className="coach-panel">
          <h3>{open.length ? "Players who fit the open roles" : "Every role is covered"}</h3>
          {open.length > 0 && !state.board.length && <p className="coach-muted">Loading players…</p>}
          {open.map((role, k) => (
            <div key={role.i}>
              <h4>{typeName(role.bucket, role.family)}{role.i > 4 ? ", bench" : ""}</h4>
              {listed.byRole[k].map(p => row(p, true))}
              {suggestions[k].map(p => row(p))}
              {state.board.length > 0 && !suggestions[k].length && !listed.byRole[k].length && <p className="coach-muted">No realistic match at your level right now.</p>}
            </div>
          ))}
          {listed.other.length > 0 && <><h4>{open.length ? "Shortlisted, but no open role matches" : "On your shortlist"}</h4>{listed.other.map(p => row(p, true))}</>}
          {added.length > 0 && <><h4>Added</h4>{added.map(p => (
            <div className="coach-row" key={p.id}><button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
              <button className="btn btn-ghost" onClick={() => board.removeFromRoster(p.id)} aria-label={`Remove ${p.name}`}>Remove</button></div>
          ))}</>}
        </section>
      </div>
      <p className="coach-muted">Fit runs from 1 to 100 and compares playing style, not talent.
        {nilVisible && ` "To you" is your builder's starting offer, moved up to 8% for fit and up to 12% for minutes you marked as opening.`}
        {" "}Teams that came closer to their coach's best past mixes did about 0.8 points per 100 possessions better than expected, so
        treat this as a guide.</p>
    </div>
  );
}
