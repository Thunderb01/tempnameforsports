import { ArchetypeLabel } from "@/components/ArchetypeLabel";
import { Note, Tile } from "@/components/coach/parts";
import { seasonLabel as season } from "@/lib/coachFit";

// The coach page any login may see (coach_public.stats). Prices are ranges, made in
// coach_profiles.py: the exact ones never leave it.
export function CoachPublic({ stats: f }) {
  if (!f.seasons) {
    return <Note warn title="No college head coaching seasons on file yet.">
      {f.asst?.length ? `Assistant at ${f.asst.join(", ")}. ` : ""}Numbers appear after the first season.</Note>;
  }
  const [bestTeam, bestSeason, bestRank, bestRecord] = f.best;
  const who = x => <span><b>{x.n}</b><br /><span className="coach-muted">{x.t} {season(x.s)}{x.p != null ? `, ${x.p} PPG` : ""}</span></span>;
  return (
    <>
      <div className="coach-grid four">
        <Tile value={`${f.w}-${f.l}`}>Record over {f.seasons} season{f.seasons === 1 ? "" : "s"} on file</Tile>
        <Tile value={f.ac}>All-conference level players coached</Tile>
        <Tile value={f.tr ?? "–"}>Average price of transfers brought in ({f.trn})</Tile>
        <Tile value={f.gr ?? "–"}>Average price of seniors in their final season ({f.grn})</Tile>
      </div>
      <p className="coach-muted">Past prices are shown in today's market. Best season: {bestTeam} {season(bestSeason)}, {bestRecord}, ranked {bestRank}.</p>
      <div className="coach-grid two">
        <section><h2>All-time team</h2><div className="coach-panel">
          {f.five.map(x => <div className="coach-row" key={x.b}><span><b>{x.n}</b><ArchetypeLabel label={x.a} /></span>
            <span className="end coach-muted">{x.b}<br />{x.t} {season(x.s)}</span></div>)}
        </div></section>
        <section><h2>Most valuable players</h2><div className="coach-panel">
          {f.top.map(x => <div className="coach-row" key={x.n + x.s}>{who(x)}<b className="nowrap">{x.v}</b></div>)}
        </div></section>
        {f.jump.length > 0 && <section><h2>Biggest glow-ups</h2><div className="coach-panel">
          {f.jump.map(x => <div className="coach-row" key={x.n + x.s}>{who(x)}<span className="end nowrap">{x.v0}<br />to <b className="coach-up">{x.v1}</b></span></div>)}
        </div></section>}
        <section><h2>Favorite archetypes</h2><div className="coach-panel">
          {f.arch.map(([name, n]) => <div className="coach-row" key={name}><b>{name}</b><span className="coach-muted">{n} player season{n === 1 ? "" : "s"}</span></div>)}
        </div></section>
      </div>
    </>
  );
}
