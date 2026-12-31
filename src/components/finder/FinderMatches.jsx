import { useEffect, useMemo, useState } from "react";
import { money, overallFor } from "@/lib/display";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { ProjectedLevel } from "@/components/ProjectedLevel";
import { conferenceLevelGroups } from "@/lib/conferenceLevels";
import { MultiSelectFilter } from "@/components/Filters";
import { FinderActions } from "@/components/finder/FinderActions";
import { projectedLevelFor } from "@/lib/projectedLevel";
import { valueCeilingFor } from "@/lib/nilBudget";
import { ProductionScore } from "@/components/coach/ProductionScore";
import { ProgramValue } from "@/components/coach/ProgramValue";
import { PRODUCTION, PROGRAM_VALUE, isRealistic, lastName, productionScore } from "@/lib/coachFit";
import { useNilVisible } from "@/hooks/useNilVisible";
import { SKILL_TRAITS, STYLE_TRAITS, closestPlayers, fitReason, levelAtLeast, parsePrice, seasonsLeft } from "@/lib/playerMatch";

const SHOWN = 8, OURS = "ours";
const fitColor = f => (f >= 80 ? "#4ade80" : f >= 75 ? "#8fbcfa" : "#f5a623");
export { lastName };
export const score = v => (v == null ? "—" : Math.round(v));

/** The player being matched. target = { name, meta, archetype, box, profile, note } */
export function TargetCard({ target }) {
  return (
    <div className="finder-target">
      <div className="finder-target-name">{target.name}</div>
      <div className="finder-muted">{target.meta}</div>
      <ArchetypeLabel label={target.archetype} style={{ marginTop: 10 }} />
      <div className="finder-muted">{target.box}</div>
      {target.profile && (
        <div className="finder-bars">
          {SKILL_TRAITS.map(t => (
            <div key={t.key} className="finder-bar">
              <span>{t.label}</span>
              <span className="track"><i style={{ width: `${target.profile.pct[t.key] ?? 0}%` }} /></span>
              <b>{score(target.profile.pct[t.key])}</b>
            </div>
          ))}
        </div>
      )}
      <div className="finder-muted small">{target.note}</div>
    </div>
  );
}

/** Two players side by side: bars for the five skills, a small table for style. */
export function Comparison({ target, player, profile }) {
  const rows = [...STYLE_TRAITS].reverse().filter(t => target.profile.raw[t.key] != null && profile.raw[t.key] != null);
  return (
    <div className="finder-compare">
      <div>
        <div className="finder-legend">
          <span><i style={{ background: "#f2f4f8" }} />{target.name}{target.season ? ` ${target.season}` : ""}</span>
          <span><i style={{ background: "#5b9cf6" }} />{player.name}</span>
        </div>
        {SKILL_TRAITS.map(t => (
          <div key={t.key} className="finder-bar double">
            <span>{t.label}</span>
            <span>
              <i style={{ width: `${target.profile.pct[t.key] ?? 0}%`, background: "#f2f4f8" }} />
              <i style={{ width: `${profile.pct[t.key] ?? 0}%`, background: "#5b9cf6" }} />
            </span>
            <span>{score(target.profile.pct[t.key])}<br /><b>{score(profile.pct[t.key])}</b></span>
          </div>
        ))}
      </div>
      {rows.length > 0 && <table>
        <thead><tr><th scope="col">Style</th><th scope="col">{lastName(target.name)}</th><th scope="col" style={{ color: "#8fbcfa" }}>{lastName(player.name)}</th></tr></thead>
        <tbody>
          {rows.map(t => (
            <tr key={t.key}><th scope="row">{t.label}</th><td>{t.format(target.profile.raw[t.key])}</td><td><b>{t.format(profile.raw[t.key])}</b></td></tr>
          ))}
        </tbody>
      </table>}
    </div>
  );
}

function useWide() {
  const query = "(min-width: 1180px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query), sync = () => setWide(m.matches);
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, []);
  return wide;
}

/** Type any amount. Applies on a pause in typing, so half a number never empties the list. */
export function MaxPrice({ value, onChange }) {
  const [text, setText] = useState(value == null ? "" : money(value));
  const parsed = parsePrice(text), bad = Number.isNaN(parsed);
  useEffect(() => {
    if (bad) return;
    const t = setTimeout(() => onChange(parsed), 600);
    return () => clearTimeout(t);
  }, [parsed]);
  const tidy = () => { if (!bad) { onChange(parsed); setText(parsed == null ? "" : money(parsed)); } };
  return (
    <label><span className="finder-label">Max market value</span>
      <input className="input" type="text" inputMode="decimal" autoComplete="off" placeholder="No limit" value={text} aria-invalid={bad}
        onChange={e => setText(e.target.value)} onBlur={tidy} onKeyDown={e => { if (e.key === "Enter") tidy(); }} />
      {bad && <span className="finder-muted small">Try 750,000, 750k or 1.5m</span>}
    </label>
  );
}

/**
 * Who could replace `target`, with filters and a side-by-side comparison. `role` is set once the coach has a profile:
 * { held: the target's job as a Sandbox role, level, max: the price to start at, describe(player), valueOf(described) }. Players are then scored and
 * ordered like in the Sandbox, on the production score. Without one (women's), on how alike they are.
 */
export function FinderMatches({ board, pool, profiles, rowsById, target, replacing, addLabel, onAdd, role, sport, onOpenPlayer }) {
  const [nilVisible] = useNilVisible();
  const wide = useWide();
  const valueCeiling = valueCeilingFor({ sport });
  const hasLevels = sport !== "womens";
  const [level, setLevel] = useState(role ? OURS : "");
  const [typed, setTyped] = useState();   // undefined = still the starting price
  const maxPrice = typed === undefined ? role?.max ?? null : typed;   // null = no limit
  const [bestFirst, setBestFirst] = useState(true);
  const scored = !!role?.held;
  const [confs, setConfs] = useState([]);            // [] = any
  const [canReturn, setCanReturn] = useState(true);
  const [openId, setOpenId] = useState(null);
  useEffect(() => { setOpenId(null); }, [target.key]);

  const ranked = useMemo(() => closestPlayers(target.profile, pool, profiles), [target.profile, pool, profiles]);
  const confList = useMemo(() => [...new Set(pool.map(p => p.conf).filter(Boolean))].sort(), [pool]);
  const confLevels = useMemo(() => conferenceLevelGroups(confList), [confList]);
  const matches = ranked.filter(({ player: p }) =>
    (!confs.length || confs.includes(p.conf)) &&
    (!canReturn || seasonsLeft(p, rowsById.get(p.id)?.eligibility_years) !== 1)
    && (!hasLevels || (level === OURS ? isRealistic(p, role.level) : levelAtLeast(p.projectedLevel, level)))
    && (!nilVisible || maxPrice == null || (p.nilValuation ?? 0) <= maxPrice));
  // Sorting keeps the closest first among equal scores.
  const known = role ? matches.map(m => ({ ...m, read: role.describe(m.player) })) : matches;
  const rows = (scored && bestFirst ? known.map(m => ({ ...m, score: productionScore(m.read, role.held).score })).sort((a, b) => b.score - a.score) : known).slice(0, SHOWN);
  // The side panel always shows someone; inline comparisons only open when asked.
  const shown = rows.find(r => r.player.id === openId) ?? (wide ? rows[0] : null);

  return (
    <>
      <section className="finder-main">
        <div className="finder-filters">
          {hasLevels && (
            <label><span className="finder-label">Projected level</span>
              <select className="input" value={level} onChange={e => setLevel(e.target.value)}>
                {role && <option value={OURS}>Realistic for your team</option>}<option value="">Any level</option><option value="MM">MM or higher</option><option value="MM+">MM+ or higher</option><option value="HM">HM only</option>
              </select>
            </label>
          )}
          <div className="finder-field"><span className="finder-label">Conference</span>
            <MultiSelectFilter label="conferences" options={confList} quickGroups={confLevels} value={confs} onChange={setConfs} width="100%" /></div>
          {nilVisible && <MaxPrice key={role?.max} value={maxPrice} onChange={v => { if (v !== maxPrice) setTyped(v); }} />}
          {scored && (
            <label><span className="finder-label">Order</span>
              <select className="input" value={bestFirst ? "best" : "close"} onChange={e => setBestFirst(e.target.value === "best")}>
                <option value="best">Best score</option><option value="close">Most similar style</option>
              </select>
            </label>
          )}
          <label className="finder-check"><input type="checkbox" checked={canReturn} onChange={e => setCanReturn(e.target.checked)} />Can play next season</label>
        </div>
        <h2 className="finder-h2">{scored && bestFirst ? "Best replacements for" : "Closest to"} {target.name}{target.season ? `, ${target.season}` : ""}</h2>
        {rows.length === 0 && <p className="finder-muted">No one fits these filters. Try {nilVisible ? "a higher price, " : ""}any level or any conference.</p>}
        <div className="finder-list">
          {rows.map(({ player: p, fit, read }) => {
            const open = shown?.player.id === p.id, profile = profiles.get(p.id), overall = overallFor(p, valueCeiling);
            return (
              <article key={p.id} className={"finder-card" + (open ? " open" : "")}>
                <div className="finder-row">
                  {scored ? <ProductionScore player={read} role={role.held} /> : <div className="finder-fit" style={{ color: fitColor(Math.round(fit)) }}><b>{Math.round(fit)}</b><span>alike</span></div>}
                  <div className="finder-who">
                    <button type="button" className="finder-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
                    <div className="finder-muted">{[p.team, p.year, p.height].filter(Boolean).join(", ")}</div>
                    <ArchetypeLabel label={p.archetype} style={{ marginTop: 4 }} />
                  </div>
                  <div className="finder-value">
                    <ProjectedLevel value={projectedLevelFor(p, { sport })} player={p} valueCeiling={valueCeiling} emptyText="No projection yet" />
                    <div className="finder-muted">{[overall != null && `${overall} OVR`, nilVisible && !role && p.nilValuation > 0 && money(p.nilValuation)].filter(Boolean).join(", ")}</div>
                    {role && nilVisible && p.nilValuation > 0 && <ProgramValue player={read} worth={role.valueOf(read)} />}
                  </div>
                </div>
                <div className="finder-why">{fitReason(target.profile, profile)}</div>
                <FinderActions board={board} player={p} replacing={replacing} addLabel={addLabel} onAdd={onAdd}>
                  <button type="button" className="btn btn-ghost finder-btn" aria-pressed={wide ? open : undefined} aria-expanded={wide ? undefined : open}
                    onClick={() => setOpenId(!wide && open ? null : p.id)}>{open ? (wide ? "Comparing" : "Hide comparison") : "Compare"}</button>
                </FinderActions>
                {open && !wide && <Comparison target={target} player={p} profile={profile} />}
              </article>
            );
          })}
        </div>
        <p className="finder-muted small">{scored
          ? `The ${PRODUCTION.toLowerCase()} is a percentage of ${target.name}, the same one the Sandbox uses. Press it to see how it's made up${nilVisible ? `, or a ${PROGRAM_VALUE} to see what it takes into account` : ""}.`
          : "Alike: 100 is identical, 50 is an average pair at the same position."} Everyone not on your team is included, in the portal or not, unless they've committed elsewhere.</p>
      </section>
      {wide && shown && (
        <aside className="finder-panel" aria-label="Comparison">
          <h2 className="finder-h2">Side by side</h2>
          <Comparison target={target} player={shown.player} profile={profiles.get(shown.player.id)} />
        </aside>
      )}
    </>
  );
}
