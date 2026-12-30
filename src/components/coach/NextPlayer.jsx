import { useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { FinderMatches, TargetCard } from "@/components/finder/FinderMatches";
import { useFinderGroup, useRoleSeason } from "@/hooks/useFinderData";
import { liveProfiles, seasonLabel } from "@/lib/playerMatch";

/** "Find the next..." from Find a Player, opened on the player who held a Sandbox role. Adding someone puts them in it. */
export function NextPlayer({ role, plan, board, pool, onAdd, onOpenPlayer, onClose }) {
  const past = useRoleSeason(role.was, plan.t, plan.s);
  const season = past?.season;
  const players = board.state.board;
  const year = useMemo(() => players.reduce((y, p) => Math.max(y, p.stats?.calendar_year || 0), 0), [players]);
  const { rows, failed, retry } = useFinderGroup({ sport: "mens", year, group: season?.archetype_group });
  const profiles = useMemo(() => (rows && players.length ? liveProfiles(players, rows) : null), [rows, players]);
  const others = useMemo(() => pool.filter(p => rows?.get(p.id)?.torvik_pid !== past?.pid), [pool, rows, past]);
  const target = useMemo(() => season && {
    key: `${past.pid}-${season.year}`, name: season.name, season: seasonLabel(season.year), archetype: season.archetype, profile: season.profile,
    meta: [season.team, seasonLabel(season.year), season.height].filter(Boolean).join(", "),
    box: [[season.ppg, "ppg"], [season.rpg, "rpg"], [season.apg, "apg"]].filter(([v]) => v != null).map(([v, l]) => `${Number(v).toFixed(1)} ${l}`).join(", "),
    note: "Percentiles at the position that season, scored with today's formulas.",
  }, [season]);

  const close = useRef(null);
  useEffect(() => {
    const back = document.activeElement;
    close.current?.focus();
    return () => back?.focus?.();
  }, []);
  // A player card opened from here sits on top, so Escape closes that one first.
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape" && document.querySelectorAll(".modal").length === 1) onClose(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <>
      <div className="modal-backdrop" onClick={onClose} />
      <div className="modal coach-next" role="dialog" aria-modal="true" aria-labelledby="coach-next-title">
        <div className="modal-card finder">
          <div className="modal-head">
            <h3 className="modal-title" id="coach-next-title">Find the next {role.was}</h3>
            <button ref={close} type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          </div>
          {!past ? <p className="finder-muted">Loading {role.was}…</p>
            : !season ? <p className="finder-muted">{role.was}'s {seasonLabel(plan.s)} season can't be matched. The player list beside the role still works.</p>
            : (
              <>
                <Link className="finder-link" to={`/finder?mode=past&past=${past.pid}&season=${season.year}`}>Open in Find a Player</Link>
                <div className={"finder-cols" + (profiles ? " with-panel" : "")}>
                  <section className="finder-side"><TargetCard target={target} /></section>
                  {profiles
                    ? <FinderMatches board={{ ...board, addToRoster: onAdd }} pool={others} profiles={profiles} rowsById={rows} target={target}
                        addLabel="Add to this role" sport="mens" onOpenPlayer={onOpenPlayer} />
                    : <p className="finder-muted">{failed ? <>This season's players didn't load. <button type="button" className="finder-link" onClick={retry}>Try again</button></> : "Loading this season's players…"}</p>}
                </div>
              </>
            )}
        </div>
      </div>
    </>
  );
}
