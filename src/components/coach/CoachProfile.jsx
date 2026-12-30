import { Fragment, useState } from "react";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { Confidence, Locked, Note, Signed, Table, Tile, tone } from "@/components/coach/parts";
import {
  BUCKETS, BUCKET_PLURAL, FAMILY_PLURAL, SKILLS, TRAITS,
  blueprints, againstExpected, clearGains, heldUp, seasonLabel as season, signed, skillValue, typeName,
} from "@/lib/coachFit";

// The staff view of one coach (coach_profiles.profile, built by coach_profiles.py).
const TABS = [["types", "Player types"], ["skills", "Skills"], ["eight", "Top eight"], ["develop", "Development"], ["misses", "Misses"]];
const VIEWS = { types: Types, skills: Skills, eight: TopEight, develop: Development, misses: Misses };

export function CoachProfile({ profile: p, tab, onTab }) {
  const View = VIEWS[tab] ?? Types;
  const current = VIEWS[tab] ? tab : "types";
  return (
    <>
      <Confidence profile={p} />
      <div className="coach-tabs" role="tablist" aria-label="Coach profile">
        {TABS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={key === current} onClick={() => onTab(key)}>{label}</button>
        ))}
      </div>
      <View profile={p} />
    </>
  );
}

export const jobsLine = p => p.jobs.map(j =>
  `${j.t} ${j.r.toLowerCase()} ${season(j.a)}${j.b > j.a ? ` to ${season(j.b)}` : ""}`).join("; ") || "No earlier college seasons on file";

function PositionPicker({ value, onChange }) {
  return (
    <div className="coach-buttons" role="group" aria-label="Position">
      {["All", ...BUCKETS].map(b => (
        <button key={b} className="btn btn-ghost" aria-pressed={value === b} onClick={() => onChange(b)}>
          {b === "All" ? "All" : BUCKET_PLURAL[b]}
        </button>
      ))}
    </div>
  );
}

const fitWord = f => (f >= 75 ? "Strong" : f >= 58 ? "Good" : f >= 42 ? "Average" : "Weak");

function Types({ profile: p }) {
  const [position, setPosition] = useState("All");
  const shown = p.types.filter(t => position === "All" || t.b === position);
  const ready = p.types.length > 0 && p.conf !== "None";
  return (
    <>
      {ready ? (
        <>
          <p>How well each type has worked for this coach: how much they play and how they perform. Recent seasons count
            more. Only types with three or more players are shown.</p>
          <PositionPicker value={position} onChange={setPosition} />
          <div className="coach-grid two">
            {shown.map(t => <TypePanel key={t.b + t.f} type={t} />)}
          </div>
          {!shown.length && <p>No type has three or more players here yet.</p>}
        </>
      ) : (
        <Locked title="Which types work best">Opens once three or more players of a type have played for this coach.</Locked>
      )}
      {p.thin && <Rotation rows={p.rot} />}
    </>
  );
}

function TypePanel({ type: t }) {
  return (
    <div className="coach-panel">
      <div className="coach-split"><h3>{typeName(t.b, t.f, true)}</h3><b>{fitWord(t.fit)} fit</b></div>
      <div className="coach-bar" title="Fit score. The line marks 50, the average."><i style={{ width: `${t.fit}%` }} /><b /></div>
      <dl className="coach-facts">
        <dt>Share of {BUCKET_PLURAL[t.b].toLowerCase()}' minutes</dt><dd>{t.use}% (usual {t.norm}%)</dd>
        <dt>Rating against the same type elsewhere</dt><dd className={tone(t.perf)}>{signed(t.perf)}</dd>
        <dt>Misses</dt><dd>{t.dud} of {t.n} seasons</dd>
      </dl>
      <details>
        <summary>Players and archetypes</summary>
        <p className="coach-muted">{t.arch.map(([name, n]) => `${name} (${n})`).join(", ")}</p>
        {t.ex.map(([name, s, team, label, ppg, job]) => (
          <div className="coach-row" key={name + s}>
            <span>{name} <span className="coach-muted">{team} {season(s)}{job === "A" ? ", as assistant" : ""}</span>
              <ArchetypeLabel label={label} /></span>
            <span className="nowrap">{ppg} PPG</span>
          </div>
        ))}
      </details>
    </div>
  );
}

function Rotation({ rows }) {
  const groups = new Map();
  for (const r of rows) {
    const key = typeName(r[1], r[2], true);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const minutes = l => l.reduce((s, r) => s + r[4], 0);
  return (
    <>
      <h2>This season's rotation</h2>
      <div className="coach-grid three">
        {[...groups].sort((a, b) => minutes(b[1]) - minutes(a[1])).map(([name, list]) => (
          <div className="coach-panel" key={name}>
            <h3>{name}</h3>
            <p className="coach-muted">{minutes(list)} minutes a game</p>
            {list.map(([player, , , label, min]) => (
              <div className="coach-row" key={player}><span>{player}<ArchetypeLabel label={label} /></span><span className="nowrap">{min} min</span></div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

function Skills({ profile: p }) {
  return (
    <>
      <p>What this coach's players do more or less of than other {p.lvl} players of the same quality at the position.
        Points are percentile points, and zero is typical.</p>
      <div className="coach-grid two">
        {BUCKETS.filter(b => p.skills[b]).map(b => (
          <div className="coach-panel" key={b}>
            <h3>{BUCKET_PLURAL[b]}</h3>
            {p.skills[b].map((v, i) => [TRAITS[i], v]).sort((x, y) => y[1] - x[1]).map(([name, v]) => (
              <div className="coach-diverge" key={name}>
                <span>{name}</span>
                <span className="track"><i className={v < 0 ? "less" : ""} style={{ width: `${Math.min(50, Math.abs(v) / 30 * 50)}%` }} /></span>
                <span>{signed(v)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

function EightPanel({ eight: q }) {
  return (
    <div className="coach-panel">
      <div className="coach-split"><h3>{q.t} {season(q.s)}</h3><Signed value={q.vs} /></div>
      <p className="coach-muted">{q.rec}, ranked {q.rk}{q.j === "Assistant" ? ", as assistant" : ""}</p>
      {q.e.map(([name, bucket, family, label, min], i) => (
        <Fragment key={name}>
          {i === 5 && <h4>Bench</h4>}
          <div className="coach-row">
            <span>{name}<br /><span className="coach-muted">{label}</span></span>
            <span className="end">{typeName(bucket, family)}<br /><span className="coach-muted">{min == null ? "" : `${min} min`}</span></span>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Mix({ title, rows, names, mix }) {
  return (
    <div className="coach-panel">
      <h3>{title}</h3>
      <Table head={[[""], [`Best ${mix.n} seasons`, "end"], [`Other ${mix.m}`, "end"]]}>
        {rows.filter(r => r[1] || r[2]).map(([key, best, other]) => (
          <tr key={key}><td>{names[key]}</td><td className="end"><b>{best.toFixed(1)}</b></td><td className="end">{other.toFixed(1)}</td></tr>
        ))}
      </Table>
    </div>
  );
}

const roleCounts = eight => {
  const n = {};
  eight.e.forEach(e => { n[e[2]] = (n[e[2]] ?? 0) + 1; });
  return Object.entries(n).sort((a, b) => b[1] - a[1])
    .map(([f, k]) => `${k} ${(k === 1 ? FAMILY_PLURAL[f].replace(/s$/, "") : FAMILY_PLURAL[f]).toLowerCase()}`).join(", ");
};

function TopEight({ profile: p }) {
  if (!p.t8.length) {
    return <Locked title="Best top eights">Opens after the first full season. Until then, the Roster Builder's sandbox uses
      successful teams at your level.</Locked>;
  }
  const best = blueprints(p).filter(q => q.own);
  return (
    <>
      <p>The eight players with the most minutes each season, the role each one played, and how the team did. The number is
        points per 100 possessions against what the program's recent years predicted.</p>
      {best.length > 0 && (
        <>
          <h2>Best top eights</h2>
          <p className="coach-muted">These are the role mixes the sandbox compares your roster with. Recent seasons get a small edge.</p>
          <div className="coach-grid three">{best.map(q => <EightPanel key={q.t + q.s} eight={q} />)}</div>
        </>
      )}
      {p.mix ? (
        <>
          <h2>What the best seasons had more of</h2>
          <p className="coach-muted">Average number of each in the top eight.</p>
          <div className="coach-grid two">
            <Mix title="Player types" rows={p.mix.f} names={FAMILY_PLURAL} mix={p.mix} />
            <Mix title="Positions" rows={p.mix.b} names={BUCKET_PLURAL} mix={p.mix} />
          </div>
        </>
      ) : <Locked title="Best seasons against the rest">Opens at six seasons on file.</Locked>}
      <h2>Every season</h2>
      <Table head={[["Season"], ["Roles in the top eight", "wide"], ["Record", "end"], ["Against expected", "end"]]}>
        {p.t8.map(q => (
          <tr key={q.t + q.s}>
            <td><b>{season(q.s)}</b><div className="coach-muted">{q.t}{q.j === "Assistant" ? ", assistant" : ""}</div></td>
            <td className="wide">{roleCounts(q)}</td>
            <td className="end">{q.rec}</td>
            <td className="end"><Signed value={q.vs} /></td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function PlayerChanges({ rows }) {
  return (
    <Table head={[["Player"], ["Archetype", "wide"], ["Impact (BPM)", "end"], ["Minutes", "end"], ["Against expected", "end"]]}>
      {rows.map(x => (
        <tr key={x.n + x.s}>
          <td><b>{x.n}</b><div className="coach-muted">{x.t} {season(x.s)}{x.frm ? `, from ${x.frm}` : ""}</div></td>
          <td className="wide"><ArchetypeLabel label={x.a} /></td>
          <td className="end">{signed(x.b0, 1)} to {signed(x.b1, 1)}</td>
          <td className="end">{x.m0} to {x.m1}</td>
          <td className="end">{x.r == null ? <b>Lost spot</b> : <Signed value={x.r} />}</td>
        </tr>
      ))}
    </Table>
  );
}

const groupName = g => (g.k === "fam" ? FAMILY_PLURAL[g.n] : g.n + (g.k === "arch" ? "s" : ""));

function Development({ profile: p }) {
  const [index, setIndex] = useState(0);
  if (!p.skd.length) {
    return <Locked title="Development">Opens once four players have two seasons to compare, with the second one under this coach.</Locked>;
  }
  const g = p.skd[index] ?? p.skd[0];
  const who = g.k === "all" ? "players" : groupName(g).toLowerCase();
  const names = rows => rows.slice(0, 3).map(([i]) => SKILLS[i].label.toLowerCase()).join(", ");
  const gains = names(clearGains(g)), held = names(heldUp(g));
  const options = kind => p.skd.map((x, i) => x.k === kind && <option key={i} value={i}>{groupName(x)} ({x.c})</option>);
  return (
    <>
      <p>Each skill the season before, what similar players around the country did next (expected), and what this coach's
        players did (actual). Players coming off a good season usually slip a little, so an average can drop and still beat
        expected. Pick a type to see those players only. The type is what they were the season before.</p>
      <label className="coach-pick">
        <span className="coach-muted">Player type</span>
        <select className="input" value={index} onChange={e => setIndex(Number(e.target.value))}>
          {options("all")}
          <optgroup label="Broad types">{options("fam")}</optgroup>
          <optgroup label="Archetypes">{options("arch")}</optgroup>
        </select>
      </label>
      {gains.length
        ? <Note title={`What ${who} got better at:`}>{gains}.</Note>
        : !held && <Note title="No clear gains">for {who} beyond what similar players did elsewhere.</Note>}
      {held && <Note title="Held up better than expected:">{held}. The average didn't rise, but similar players elsewhere dropped more.</Note>}
      <Table head={[["Skill"], ["Before", "end"], ["Expected", "end"], ["Actual", "end"], ["Beat expected", "end wide"]]}>
        {g.s.map(([i, , n, beat, before, after, examples, expected]) => {
          const { label, show, per40 } = SKILLS[i], better = againstExpected(i, after, expected);
          const visible = examples.filter(x => show(x[3]) !== show(x[4]));
          return (
            <tr key={i}>
              <td><b>{label}</b>{per40 && <span className="coach-muted"> per 40 minutes</span>}
                {visible.length > 0 && (
                  <details key={index}><summary>Biggest gains</summary>
                    {visible.map(([name, s, type, from, to]) => (
                      <p key={name + s}>{name}, {season(s)} <span className="coach-muted">({type})</span><br />
                        {show(from)} to <b className="coach-up">{show(to)}</b></p>
                    ))}
                  </details>
                )}</td>
              <td className="end">{skillValue(i, before)}</td>
              <td className="end">{skillValue(i, expected)}</td>
              <td className="end"><b className={["coach-down", "", "coach-up"][better + 1]}>{skillValue(i, after)}</b></td>
              <td className="end wide">{beat} of {n}</td>
            </tr>
          );
        })}
      </Table>
      <p className="coach-muted">Green is better than expected, red is worse. Fewer turnovers and fouls are better. The skills that beat
        expected most, next to other players at the position, come first. Shooting, finishing and steals carry over best from year to year. Passing, usage and
        threes attempted carry over least. Some of any gain can come from the system or the program.</p>
      {p.dev && (
        <>
          <h2>Overall impact</h2>
          <p>How players did next to what their previous season predicted. Zero means exactly as expected.</p>
          <div className="coach-grid three">
            <Tile value={<Signed value={p.dev.avg} />}>Average against expected, {p.dev.n} player seasons</Tile>
          </div>
          {p.dev.up.length > 0 && <><h2>Biggest jumps</h2><PlayerChanges rows={p.dev.up} /></>}
        </>
      )}
    </>
  );
}

function Misses({ profile: p }) {
  const d = p.dev;
  if (!d) return <Locked title="Misses">Opens once players have two seasons to compare, with the second one under this coach.</Locked>;
  return (
    <>
      <p>Healthy players who did much worse than their last season predicted, or lost their place in the rotation. Injured
        players and short seasons don't count.</p>
      <div className="coach-grid three"><Tile value={`${d.dud}%`}>{d.nd} of {d.all} player seasons. All coaches: {d.dudn}%.</Tile></div>
      {d.down.length ? <><h2>Largest misses</h2><PlayerChanges rows={d.down} /></> : <p>None on file.</p>}
    </>
  );
}
