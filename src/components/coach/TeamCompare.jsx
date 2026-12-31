import { useMemo, useState } from "react";
import {
  SKILL_LABELS, pairUp, pastTeam, rankAmong, roleImpact, seasonLabel, signed,
} from "@/lib/coachFit";

const AROUND = 4;   // teams shown either side of yours in the national list

/**
 * Step 4 of the Sandbox: the lineup being built (`yours`) beside one of the school's past teams (`ours`), the
 * roster today, one of the coach's best seasons, or any current team. `picked` is shared with the cards in
 * step 2. Starts on last season's team when rebuilding, else on today's roster. Overall strength is points per 100 possessions against an average team.
 */
export function TeamCompare({ board, conf, profile, plan, custom, roles, filled, teams, yours, ours, picked, onPick }) {
  const own = teams.find(t => t.players.some(p => board.returningPlayers.some(r => r.id === p.id))) ?? null;
  const others = teams.filter(t => t !== own);
  const past = useMemo(() => profile.t8.filter(q => q.m != null).sort((a, b) => a.rk - b.rk).slice(0, 5), [profile]);
  const id = q => `past:${q.t}|${q.s}`;
  const planId = !custom && plan.m != null ? `past:${plan.t}|${plan.s}` : null;
  const best = (planId ? [plan, ...past.filter(q => id(q) !== planId)] : past).filter(q => !ours.some(o => id(o) === id(q)));
  const seasons = [...ours, ...best];
  const [country, setCountry] = useState(false);

  if (!teams.length) return null;   // a profile saved before projections existed
  const first = plan.now && ours.length ? id(ours[0]) : own ? "today" : seasons.length ? `past:${seasons[0].t}|${seasons[0].s}` : others[0] && `team:${others[0].team}`;
  const known = picked === "today" ? own : picked?.startsWith("past:") ? seasons.some(q => `past:${q.t}|${q.s}` === picked)
    : others.some(t => `team:${t.team}` === picked);
  const choice = known ? picked : first;
  if (!choice || !filled.some(Boolean)) return <><h2>4. How your team compares</h2><p className="coach-muted">Fill a role to compare your team.</p></>;

  const inConf = teams.filter(t => t.conf === conf);
  const season = choice.startsWith("past:") ? seasons.find(q => `past:${q.t}|${q.s}` === choice) : null;
  const them = season ? pastTeam(season) : choice === "today" ? own : others.find(t => `team:${t.team}` === choice);
  const label = season ? `${season.t} ${seasonLabel(season.s)}` : choice === "today" ? "Your roster today" : them.team;
  const open = filled.filter(p => !p).length;
  const pairs = (choice === planId ? roles.map((r, i) => ({ them: r, you: filled[i] })) : pairUp(filled.filter(Boolean), them.players))
    .map(x => ({ ...x, gap: x.you?.proj != null && roleImpact(x.them) != null ? x.you.proj - roleImpact(x.them) : null }));
  const widest = Math.max(4, ...pairs.map(x => Math.abs(x.gap ?? 0)));
  const nationally = s => rankAmong(s, others);
  const table = [...(country ? others : inConf.filter(t => t !== own)).map(t => ({ name: t.team, strength: t.strength })),
    { name: "Your Sandbox", strength: yours.strength, you: true }, ...(own ? [{ name: "Your roster today", strength: own.strength, today: true }] : [])]
    .sort((a, b) => b.strength - a.strength);
  let place = 0;
  for (const t of table) t.place = t.today ? null : ++place;   // your team is ranked once, as the Sandbox
  const at = table.findIndex(t => t.you), from = Math.max(0, Math.min(at - AROUND, table.length - 2 * AROUND - 1));
  const shown = country ? table.filter((t, i) => t.today || (i >= from && i <= from + 2 * AROUND)) : table;
  const top = table[0].strength, bottom = table[table.length - 1].strength;

  return (
    <>
      <h2>4. How your team compares</h2>
      <label className="coach-pick"><span className="coach-muted">Compare with</span>
        <select className="input" value={choice} onChange={e => onPick(e.target.value)}>
          {own && <option value="today">Your roster today</option>}
          {[["Your past teams", ours], ["Past lineups to aim for", best]].map(([label, list]) => list.length > 0 && <optgroup key={label} label={label}>
            {list.map(q => <option key={id(q)} value={id(q)}>{q.t} {seasonLabel(q.s)} ({q.rec}, ranked {q.rk})</option>)}</optgroup>)}
          <optgroup label={`${conf ?? "Conference"} this season`}>
            {others.filter(t => t.conf === conf).map(t => <option key={t.team} value={`team:${t.team}`}>{t.team}</option>)}</optgroup>
          <optgroup label="Rest of the country">
            {others.filter(t => t.conf !== conf).sort((a, b) => a.team.localeCompare(b.team)).map(t => <option key={t.team} value={`team:${t.team}`}>{t.team}</option>)}</optgroup>
        </select></label>
      <div className="coach-grid two">
        <div className="coach-stack">
          <section className="coach-panel finder" aria-label="Overall and skills">
            <h3>Overall</h3>
            <div className="coach-versus">
              <div><span className="coach-muted">Your Sandbox</span><b className="coach-big">{signed(yours.strength, 1)}</b>
                <span className="coach-muted">{open ? `${open} open role${open > 1 ? "s" : ""}` : `about ${nationally(yours.strength)} nationally`}</span></div>
              <div><span className="coach-muted">{label}</span><b className="coach-big">{signed(them.strength, 1)}</b>
                <span className="coach-muted">{season ? `finished ${season.rk}` : `about ${nationally(them.strength)}`} nationally</span></div>
              <div><span className="coach-muted">Difference</span><b className={`coach-big ${yours.strength >= them.strength ? "coach-up" : "coach-down"}`}>{signed(yours.strength - them.strength, 1)}</b></div>
            </div>
            <p className="coach-muted">Points per 100 possessions against an average team.{open > 0 && " Open roles count as a typical bench player in your conference."}</p>
            <h3>Skills</h3>
            <div className="finder-legend"><span><i style={{ background: "#f2f4f8" }} />{label}</span><span><i style={{ background: "#5b9cf6" }} />Your Sandbox</span></div>
            {SKILL_LABELS.map((name, i) => {
              const a = them.skills[i], b = yours.skills[i];
              return (
                <div className="finder-bar double coach-skill" key={name}>
                  <span>{name}</span>
                  <span><i style={{ width: `${a ?? 0}%`, background: "#f2f4f8" }} /><i style={{ width: `${b ?? 0}%`, background: "#5b9cf6" }} /></span>
                  <span>{a == null ? "–" : Math.round(a)}<br /><b>{b == null ? "–" : Math.round(b)}</b></span>
                  <b>{a == null || b == null ? "–" : signed(Math.round(b) - Math.round(a))}</b>
                </div>
              );
            })}
            <p className="coach-muted">Average percentile at their position, weighted by minutes.</p>
          </section>

          <section className="coach-panel" aria-label="Where you'd rank">
            <div className="coach-split"><h3>Where you'd rank</h3>
              <div className="coach-choice slim" role="group" aria-label="Rank against">
                <button aria-pressed={!country} onClick={() => setCountry(false)}>{conf ?? "Conference"}</button>
                <button aria-pressed={country} onClick={() => setCountry(true)}>Country</button>
              </div></div>
            {shown.map(t => (
              <div className={`coach-rank${t.you ? " you" : t.today ? " today" : ""}`} key={t.name}>
                <span>{t.place ?? ""}</span><span>{t.name}</span>
                <span className="track"><i style={{ width: `${4 + 96 * (t.strength - bottom) / (top - bottom || 1)}%` }} /></span>
                <b>{signed(t.strength, 1)}</b>
              </div>
            ))}
            <p className="coach-muted">Other teams are their eight most-used players this season.</p>
          </section>
        </div>
        <section className="coach-panel" aria-label="Player by player">
          <h3>Player by player</h3>
          <p className="coach-muted">Projected impact of your player, less {season ? "what theirs did that season" : "the projected impact of theirs"}{them.players.some(p => p.here != null) && ", level-adjusted"}.</p>
          {pairs.map((x, i) => (
            <div className="coach-duel" key={i}>
              <span><b>{x.you?.name ?? "Open"}</b><span className="coach-muted">{x.you && x.you.id === x.them.id ? "Same player" : `for ${x.them.was ?? x.them.name}`}</span></span>
              <span className="track">{x.gap != null && <i className={x.gap < 0 ? "less" : ""} style={{ width: `${50 * Math.abs(x.gap) / widest}%` }} />}</span>
              <b>{x.gap == null ? "–" : signed(x.gap, 1)}</b>
            </div>
          ))}
        </section>
      </div>
      <p className="coach-muted">Every number here for a current player is a projection of next season from this one and the last. In past seasons
        the typical miss was 2.4 points for a player and 5 for a team. Past teams show what they really did.</p>
    </>
  );
}
