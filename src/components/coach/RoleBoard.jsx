import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { ProgramValue } from "@/components/coach/ProgramValue";
import { RoleCompare } from "@/components/coach/RoleCompare";
import { MultiSelectFilter } from "@/components/Filters";
import { MaxPrice, lastName } from "@/components/finder/FinderMatches";
import { useRoleSeason } from "@/hooks/useFinderData";
import { useNilVisible } from "@/hooks/useNilVisible";
import {
  BUCKETS, FAMILIES, FAMILY_PLURAL, NEED, beatChance, impactNote, playersForRole, roleScore, scoreLineup, roleImpact, seasonLabel, signed, typeName,
} from "@/lib/coachFit";

const STEP = 5;
const tone = score => (score >= 75 ? "coach-up" : score >= 100 * NEED ? "" : "coach-open");
const fold = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.'’]/g, "").toLowerCase();

/**
 * Step 3 of the Sandbox: eight roles, the coach's players under them, and a search for whichever
 * role is chosen. Players are placed by dragging them onto a role, or by choosing the role and then
 * pressing Place (drag doesn't exist on phones). `lineup` = { filled, scores, percent } for `roles`.
 * Prices searched here are market prices; Program Value is shown beside them, never filtered on.
 * `typical` is what the team's conference pays a starter and a bench player.
 * `onPlace(role index, player or null)` also adds players who aren't on the roster yet.
 */
export function RoleBoard({ board, plan, roles, custom, lineup, byHand, mine, addedIds, candidates, shortlisted, find, sub, programValue, cautions,
  typical, maxPrice, conf, chosen, onChoose, onPlace, onAutomatic, onEditRole, onEditRoles, onShortlist, onOpenPlayer }) {
  const { filled, scores, percent } = lineup;
  const [nilVisible] = useNilVisible();
  const [query, setQuery] = useState("");
  const [anyType, setAnyType] = useState(false);
  const [upgrades, setUpgrades] = useState(false);     // only players likely to beat the one who held the role
  const [limit, setLimit] = useState(STEP);
  const [wholeList, setWholeList] = useState(false);
  const [comparing, setComparing] = useState(null);   // player id, compared with the chosen role
  const [confs, setConfs] = useState([]);              // [] = any conference
  const [ceilings, setCeilings] = useState({});        // role index -> typed price, null = no limit
  const [dragged, setDragged] = useState(null);
  const [over, setOver] = useState(null);
  const held = useRef(null);   // the dragged player, readable before the next render

  const firstOpen = scores.findIndex(s => s < 100 * NEED);
  const at = chosen ?? Math.max(0, firstOpen);
  const role = roles[at], holder = filled[at];
  function choose(i) { if (i !== at) { setComparing(null); setLimit(STEP); } onChoose(i); }
  function place(p, i = at) { setComparing(null); setDragged(null); setOver(null); onPlace(i, p); }

  const words = fold(query).split(/\s+/).filter(Boolean);
  const search = words.length > 0;
  // A starter's role allows a starter's price, a bench role less. Without prices showing, only the builder's own cap applies.
  const startsAt = at < 5 ? typical.starter : typical.bench;
  const ceiling = !nilVisible ? maxPrice : at in ceilings ? ceilings[at] : startsAt;
  const confList = useMemo(() => [...new Set(candidates.map(p => p.conf).filter(Boolean))].sort(), [candidates]);
  const suggested = playersForRole(role, candidates.filter(p =>
    (ceiling == null || (p.nilValuation ?? 0) <= ceiling) && (!confs.length || confs.includes(p.conf)) && (!upgrades || custom || beatChance(p, role) >= 50)), anyType);
  const past = useRoleSeason(custom || plan.now ? null : role.was, plan.t, plan.s);
  const found = useMemo(() => (search
    ? find(name => { const parts = fold(name).split(/\s+/); return words.every(w => parts.some(x => x.startsWith(w))); })
      .sort((a, b) => roleScore(b, role) - roleScore(a, role)) : []), [query, role, find]);
  const listed = [...shortlisted].sort((a, b) => roleScore(b, role) - roleScore(a, role));
  const results = search ? found : suggested;
  const bench = [...mine].sort((a, b) => roleScore(b, role) - roleScore(a, role) || b.minutes - a.minutes);

  const drag = p => ({
    draggable: true,
    onDragStart: e => {
      e.dataTransfer.setData("text/plain", p.name);   // Firefox won't drag without it
      e.dataTransfer.effectAllowed = "move";
      held.current = p;
      setTimeout(() => setDragged(p), 0);              // changing the page during dragstart cancels it in Chrome
    },
    onDragEnd: () => { held.current = null; setDragged(null); setOver(null); },
  });
  const drop = (key, onDrop) => ({
    onDragEnter: e => { if (held.current) { e.preventDefault(); if (over !== key) setOver(key); } },
    onDragOver: e => { if (held.current) { e.preventDefault(); if (over !== key) setOver(key); } },
    onDragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); },
    onDrop: e => { e.preventDefault(); if (held.current) onDrop(held.current); held.current = null; setDragged(null); setOver(null); },
  });
  // Scroll the page when a player is held near its top or bottom, so any role is within reach.
  useEffect(() => {
    if (!dragged) return;
    const onDragOver = e => { const y = e.clientY; if (y < 170) window.scrollBy(0, -14); else if (y > window.innerHeight - 90) window.scrollBy(0, 14); };
    window.addEventListener("dragover", onDragOver);
    return () => window.removeEventListener("dragover", onDragOver);
  }, [dragged]);
  const heldBy = r => (plan.now ? `${r.was}'s spot` : `Was ${r.was}`);
  const lower = s => s.replace(/^Was/, "was");
  const finderSearch = { role: at, ...(nilVisible && ceiling != null && { max: ceiling }), for: typeName(role.bucket, role.family).toLowerCase() };
  const pctOf = (p, r) => Math.round(100 * roleScore(p, r));
  const canCompare = p => !custom && role.pct && p.pct?.length > 0;
  const compareButton = p => canCompare(p) && (
    <button type="button" className="btn btn-ghost" aria-expanded={comparing === p.id} aria-label={`Compare ${p.name} with ${role.was}`}
      onClick={() => setComparing(comparing === p.id ? null : p.id)}>{comparing === p.id ? "Hide" : "Compare"}</button>
  );
  const comparison = p => comparing === p.id && canCompare(p) && <RoleCompare key={`${p.id}${at}`} player={p} role={role} plan={plan} board={board} />;

  function row(p, isListed = false) {
    const score = pctOf(p, role), after = scoreLineup(filled.map((x, i) => (i === at ? p : x)), roles).percent;
    const notes = cautions(p), chance = beatChance(p, role);
    return (
      <div className="coach-item coach-drag" key={p.id} {...drag(p)}>
        <div className="coach-row">
          <span>
            <button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
            {isListed && <span className="coach-listed">On your shortlist</span>}
            <div className="coach-muted">{sub(p)}</div>
            {nilVisible && p.nilValuation > 0 && <ProgramValue market={p.nilValuation} worth={programValue(p, role.minutes)} proj={p.proj} fit={p.fit} moved={p.moved} />}
            <ArchetypeLabel label={p.archetype} />
            {chance != null && <div className="coach-muted">Projected impact {signed(p.proj, 1)}, {impactNote(role, lastName(role.was))}</div>}
            {after > percent && <div className="coach-muted">Takes you from {percent}% to {after}% {plan.now && !custom ? "of today's roster" : "covered"}</div>}
            {notes.length > 0 && <div className="coach-muted coach-open">{notes.join(". ")}</div>}
          </span>
          <span className="coach-scores">
            <span className="coach-score"><b className={tone(score)}>{score}%</b><span className="coach-muted">of role</span></span>
            {chance != null && <span className="coach-score"><b className={chance >= 50 ? "coach-up" : ""}>{chance}%</b><span className="coach-muted">to outperform {lastName(role.was)}</span></span>}
          </span>
        </div>
        <div className="coach-buttons tight">
          <button className="btn btn-ghost" onClick={() => place(p)} aria-label={`Add ${p.name} to this role`}>Add to role</button>
          <button className="btn btn-ghost" onClick={() => onShortlist(p, !isListed)} aria-label={`${isListed ? "Take" : "Put"} ${p.name} ${isListed ? "off" : "on"} your shortlist`}>
            {isListed ? "Remove" : "Shortlist"}</button>
          {compareButton(p)}
        </div>
        {comparison(p)}
      </div>
    );
  }
  const isShort = new Set(shortlisted.map(p => p.id));
  const shownListed = wholeList ? listed : listed.filter(p => roleScore(p, role) >= 0.5).slice(0, 3);
  const loading = !board.state.board.length;

  return (
    <>
      <p className="coach-muted">Drag a player onto a role, or choose a role and press Place.</p>
      <div className="coach-buttons">
        <button className="btn btn-ghost" onClick={onEditRoles}>{custom ? "Reset roles" : "Change the roles"}</button>
        {byHand && <button className="btn btn-ghost" onClick={() => { setComparing(null); onAutomatic(); }}>Fill in the best lineup for me</button>}
      </div>
      <div className="coach-grid two">
        <section className="coach-panel">
          <div className="coach-split"><h3>{custom ? "Your own top eight" : plan.now ? "Your top eight" : `${plan.t} ${seasonLabel(plan.s)}`}</h3><b>{percent}% {plan.now && !custom ? "of today's roster" : "covered"}</b></div>
          {roles.map((r, i) => (
            <div key={i}>
              {(i === 0 || i === 5) && <h4>{i ? "Bench" : "Most minutes"}</h4>}
              <div className={`coach-slot${i === at ? " on" : ""}${over === i ? " over" : ""}`} {...drop(i, p => place(p, i))}>
                {custom ? (
                  <span className="coach-role-edit">
                    <select className="input" aria-label={`Position for role ${i + 1}`} value={r.bucket} onFocus={() => choose(i)}
                      onChange={e => onEditRole(i, { bucket: e.target.value })}>{BUCKETS.map(b => <option key={b}>{b}</option>)}</select>
                    <select className="input" aria-label={`Type for role ${i + 1}`} value={r.family} onFocus={() => choose(i)}
                      onChange={e => onEditRole(i, { family: e.target.value })}>
                      {FAMILIES.map(f => <option key={f} value={f}>{FAMILY_PLURAL[f].replace(/s$/, "")}</option>)}</select>
                  </span>
                ) : (
                  <button type="button" className="coach-slot-role" aria-pressed={i === at} onClick={() => choose(i)}>
                    <b>{typeName(r.bucket, r.family)}</b>
                    <span className="coach-muted">{dragged ? `${dragged.name} would cover ${pctOf(dragged, r)}%` : `${heldBy(r)}, ${Math.round(r.minutes)} min`}</span>
                  </button>
                )}
                {filled[i] ? (
                  <span className="coach-chip coach-drag" {...drag(filled[i])}>
                    <button className="coach-name" onClick={() => onOpenPlayer(filled[i])}>{filled[i].name}</button>
                    <b className={tone(scores[i])}>{scores[i]}%</b>
                    <button className="coach-x" onClick={() => place(null, i)} aria-label={`Take ${filled[i].name} out of this role`}>×</button>
                  </span>
                ) : <span className="coach-chip empty"><b className="coach-open">Open</b></span>}
              </div>
            </div>
          ))}

          <div className={`coach-bench${over === "bench" ? " over" : ""}`}
            {...drop("bench", p => { const i = filled.findIndex(x => x?.id === p.id); if (i >= 0) place(null, i); })}>
            <h3>Your players</h3>
            <p className="coach-muted">Percentages are for the chosen role: {typeName(role.bucket, role.family).toLowerCase()}{custom ? "" : ` (${lower(heldBy(role))})`}.</p>
            <div className="coach-cards">
              {bench.map(p => {
                const i = filled.findIndex(x => x?.id === p.id), score = pctOf(p, role);
                return (
                  <div className={"coach-card coach-drag" + (i >= 0 ? " used" : "")} key={p.id} {...drag(p)}>
                    <div className="coach-split"><button className="coach-name" onClick={() => onOpenPlayer(p)}>{p.name}</button><b className={tone(score)}>{score}%</b></div>
                    <div className="coach-muted">{typeName(p.bucket, p.family)}{p.minutes ? `, ${p.minutes} min` : ""}</div>
                    <div className="coach-card-actions">
                      {i === at ? <span className="coach-muted">In this role</span>
                        : <button className="finder-link" onClick={() => place(p)} aria-label={`Place ${p.name} in this role`}>Place</button>}
                      {canCompare(p) && <button className="finder-link" aria-expanded={comparing === p.id} aria-label={`Compare ${p.name} with ${role.was}`}
                        onClick={() => setComparing(comparing === p.id ? null : p.id)}>{comparing === p.id ? "Hide" : "Compare"}</button>}
                      {addedIds.has(p.id) && <button className="finder-link" onClick={() => board.removeFromRoster(p.id)} aria-label={`Remove ${p.name} from the roster`}>Remove</button>}
                    </div>
                  </div>
                );
              })}
            </div>
            {bench.filter(p => p.id === comparing).map(comparison)}
            {bench.length === 0 && <p className="coach-muted">No one is marked as staying.</p>}
          </div>
        </section>

        <section className="coach-panel" aria-label="Find a player for this role">
          <h3>Find a player for a role</h3>
          <label className="coach-field"><span className="coach-muted">Role</span>
            <select className="input" value={at} onChange={e => choose(Number(e.target.value))}>
              {roles.map((r, i) => <option key={i} value={i}>{typeName(r.bucket, r.family)}{r.was ? `, ${lower(heldBy(r))}` : ""} ({filled[i] ? `${scores[i]}% covered` : "open"})</option>)}
            </select></label>
          {plan.now && !custom && (
            <Link className="btn btn-ghost coach-wide" onClick={() => onChoose(at)}
              to={`/finder?${new URLSearchParams({ mode: "current", replace: role.id, ...finderSearch })}`}>
              Find someone like {role.was}</Link>
          )}
          {past?.season && (
            <Link className="btn btn-ghost coach-wide" onClick={() => onChoose(at)}
              to={`/finder?${new URLSearchParams({ mode: "past", past: past.pid, season: plan.s, ...finderSearch })}`}>
              Find the next {role.was}</Link>
          )}
          {past && !past.season && <p className="coach-muted">{role.was}'s {seasonLabel(plan.s)} season isn't in Player Finder.</p>}
          <label className="coach-field"><span className="coach-muted">Search by name</span>
            <input className="input" type="search" autoComplete="off" placeholder="Any player in the country" value={query}
              onChange={e => { setQuery(e.target.value); setLimit(STEP); }} /></label>
          {!search && (
            <div className="finder coach-filters">
              {nilVisible && <MaxPrice key={`${at} ${startsAt}`} value={ceiling} onChange={v => { if (v !== ceiling) setCeilings(c => ({ ...c, [at]: v })); }} />}
              <div className="finder-field"><span className="finder-label">Conference</span>
                <MultiSelectFilter label="conferences" options={confList} value={confs} onChange={v => { setConfs(v); setLimit(STEP); }} width="100%" /></div>
            </div>
          )}
          {!search && <p className="coach-muted">{!nilVisible ? "Turn on Show NIL $ to filter by price."
            : startsAt != null && `Starts at what three in four ${conf} ${at < 5 ? "starters" : "bench players"} cost less than. Type any amount, or clear it for no limit.`}</p>}
          {!search && <label className="coach-check"><input type="checkbox" checked={anyType} onChange={e => { setAnyType(e.target.checked); setLimit(STEP); }} />
            Include other types and nearby positions</label>}
          {!search && !custom && roleImpact(role) != null && <label className="coach-check"><input type="checkbox" checked={upgrades} onChange={e => { setUpgrades(e.target.checked); setLimit(STEP); }} />
            Only players likely to outperform {role.was}</label>}
          {loading ? <p className="coach-muted">Loading players…</p> : (
            <>
              {!search && listed.length > 0 && (
                <>
                  <h4>Your shortlist</h4>
                  {shownListed.map(p => row(p, true))}
                  {!wholeList && !shownListed.length && <p className="coach-muted">No one on your shortlist covers half of this role.</p>}
                  {(wholeList || listed.length > shownListed.length) && <button className="finder-link" onClick={() => setWholeList(!wholeList)}>
                    {wholeList ? "Show only good matches" : `Show all ${listed.length} on your shortlist`}</button>}
                </>
              )}
              <h4>{search ? "Matching names" : "Suggested for this role"}</h4>
              {results.slice(0, limit).map(p => row(p, isShort.has(p.id)))}
              {!results.length && <p className="coach-muted">{search ? "No one by that name outside your roster." : `No realistic match with these filters. Try ${nilVisible ? "a higher price, " : ""}${upgrades && !custom ? "players who aren't an upgrade, " : ""}other conferences or other types.`}</p>}
              {results.length > limit && <button className="btn btn-ghost coach-wide" onClick={() => setLimit(limit + 10)}>Show more</button>}
            </>
          )}
        </section>
      </div>
    </>
  );
}
