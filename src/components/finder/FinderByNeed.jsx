import { useState } from "react";
import { track } from "@/lib/track";
import { nilRange, gradeColorFromVal as gradeColor } from "@/lib/display";
import { POSITIONS, positionsFor, positionLabel } from "@/lib/positions";
import { skillValue, scoringLabelFor, hasShotProfile, SHOT_PROFILE_METRICS } from "@/lib/skillMetrics";
import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { FinderActions } from "@/components/finder/FinderActions";

const METRICS = [
  { key: "sei", label: "Scoring Efficiency" },
  { key: "dds", label: "Defending" },
  { key: "cdi", label: "Playmaking" },
  { key: "ath", label: "Athleticism" },
  { key: "ris", label: "Rim Impact" },
];
const PRIORITIES = ["Off", "Low", "Med", "High"];

/** Search by skill priorities, position and budget. `pool` is everyone you could add. */
export function FinderByNeed({ board, pool, onOpenPlayer }) {
  const scoringLabel = scoringLabelFor(board.state.board);
  const metrics = hasShotProfile(board.state.board) ? [...METRICS, ...SHOT_PROFILE_METRICS] : METRICS;
  const [pos, setPos] = useState("All");
  // null = follow the roster's own budget, which can load after this does.
  const [typedMax, setMaxNil] = useState(null);
  const maxNil = typedMax ?? board.state.settings.nilTotal ?? 3000000;
  const [priorities, setPriorities] = useState({ sei: 2, dds: 1, cdi: 1, ath: 1, ris: 1, shot_creation: 0, shot_difficulty: 0 });
  const [results, setResults] = useState(null);

  function find() {
    const total = Object.values(priorities).reduce((s, v) => s + v, 0) || 1;
    const top = pool
      .filter(p => (pos === "All" || positionsFor(p).includes(pos)) && p.marketLow <= maxNil)
      .map(p => ({ p, score: metrics.reduce((s, m) => s + priorities[m.key] * (skillValue(p.stats, m.key) ?? 0), 0) / total }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map(r => r.p);
    track("finder_search", { mode: "need", pos_filter: pos, max_nil: maxNil, priorities, result_count: top.length });
    setResults(top);
  }

  return (
    <div className="finder-cols">
      <section className="finder-side">
        <div>
          <div className="finder-label">Position</div>
          <div className="finder-chips">
            {["All", ...POSITIONS].map(v => (
              <button key={v} type="button" className="finder-chip" aria-pressed={pos === v} onClick={() => setPos(v)}>{v}</button>
            ))}
          </div>
        </div>
        <div>
          <label className="finder-label" htmlFor="finder-max">Max NIL offer</label>
          <input id="finder-max" className="input" type="number" step={50000} value={maxNil} onChange={e => setMaxNil(Number(e.target.value))} />
        </div>
        <div>
          <div className="finder-label">Skill priorities</div>
          {metrics.map(({ key, label }) => (
            <div key={key} className="finder-priority">
              <span id={`finder-pri-${key}`}>{key === "sei" ? scoringLabel : label}</span>
              <div className="finder-chips" role="group" aria-labelledby={`finder-pri-${key}`}>
                {PRIORITIES.map((name, v) => (
                  <button key={v} type="button" className="finder-chip small" aria-pressed={priorities[key] === v}
                    onClick={() => setPriorities(p => ({ ...p, [key]: v }))}>{name}</button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <button type="button" className="btn btn-primary finder-btn" onClick={find}>Find players</button>
      </section>

      <section className="finder-main">
        {results === null && <p className="finder-muted">Set what you need, then press Find players.</p>}
        {results?.length === 0 && <p className="finder-muted">No one fits. Try a higher offer or another position.</p>}
        {results?.length > 0 && <h2 className="finder-h2">Top {results.length} for this need</h2>}
        <div className="finder-list">
          {results?.map((p, i) => (
            <article key={p.id} className="finder-card">
              <div className="finder-row">
                <div className="finder-rank">{i + 1}</div>
                <div className="finder-who">
                  <button type="button" className="finder-name" onClick={() => onOpenPlayer(p)}>{p.name}</button>
                  <div className="finder-muted">{[p.team, positionLabel(p), p.year].filter(Boolean).join(", ")}</div>
                  <ArchetypeLabel label={p.archetype} style={{ marginTop: 4 }} />
                </div>
                <div className="finder-muted">{nilRange(p.marketLow, p.marketHigh)}</div>
              </div>
              <div className="finder-scores">
                {metrics.map(m => {
                  const v = skillValue(p.stats, m.key);
                  return (
                    <div key={m.key}>
                      <span className="finder-muted">{m.label.replace(/^Shot /, "").split(" ")[0]}</span>
                      <b style={{ color: gradeColor(v) }}>{v != null ? Math.round(v) : "—"}</b>
                    </div>
                  );
                })}
              </div>
              <FinderActions board={board} player={p} />
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
