import { useEffect, useMemo, useState } from "react";
import { getCanonicalTeamName } from "@/lib/teamLookup";
import { indexNames, searchNames, seasonLabel } from "@/lib/playerMatch";
import { loadFinderNames } from "@/hooks/useFinderData";

/** Search box over every player since 2010, then a chip per season. One season is matched at a time. */
export function PastPlayerPicker({ team, pid, seasons, season, onPick, onSeason }) {
  const [names, setNames] = useState(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => { load(); }, []);
  function load() {
    setFailed(false);
    loadFinderNames().then(setNames, err => { console.error("finder names:", err); setFailed(true); });
  }

  const index = useMemo(() => {
    const own = team && getCanonicalTeamName(team);
    return names ? indexNames(names, t => !!own && getCanonicalTeamName(t) === own) : [];
  }, [names, team]);
  const hits = useMemo(() => searchNames(index, query), [index, query]);
  const listing = query.trim() || !pid;

  function pick(p) { setQuery(""); onPick(p.pid); }

  return (
    <>
      <form onSubmit={e => { e.preventDefault(); if (query.trim() && hits[0]) pick(hits[0]); }}>
        <label className="finder-label" htmlFor="finder-past">Past player</label>
        <input id="finder-past" className="input" type="search" autoComplete="off" value={query}
          placeholder="Search any player since 2010" onChange={e => setQuery(e.target.value)} />
        {failed && <p className="finder-muted">The player list didn't load. <button type="button" className="finder-link" onClick={load}>Try again</button></p>}
        {!names && !failed && listing && <p className="finder-muted">Loading the player list…</p>}
        {names && listing && (
          <>
            {!query.trim() && <div className="finder-muted" style={{ marginTop: 10 }}>{hits.length ? `Recent ${team} players` : "Type a name to search."}</div>}
            <ul className="finder-hits">
              {hits.map(p => (
                <li key={p.pid}>
                  <button type="button" onClick={() => pick(p)}>
                    <b>{p.name}</b>
                    <span className="finder-muted">{p.teams.join(", ")}, {p.first === p.last ? seasonLabel(p.last) : `${p.first - 1} to ${p.last}`}</span>
                  </button>
                </li>
              ))}
            </ul>
            {query.trim() && hits.length === 0 && <p className="finder-muted">No player by that name with a season of 20% or more of the minutes.</p>}
          </>
        )}
      </form>
      {seasons?.length > 0 && (
        <div>
          <div className="finder-label">Which season</div>
          <div className="finder-chips">
            {seasons.map(s => (
              <button key={s.year} type="button" className="finder-chip tall" aria-pressed={s.year === season} onClick={() => onSeason(s.year)}>
                <b>{seasonLabel(s.year)}</b>
                <span className="finder-muted">{s.ppg != null ? `${Number(s.ppg).toFixed(1)} ppg` : s.team}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
