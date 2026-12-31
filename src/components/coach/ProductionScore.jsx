import { useRef } from "react";
import {
  PRODUCTION, PRODUCTION_ROLE, PRODUCTION_LEVEL, ENOUGH_ROLE, NEED_SCORE, lastName, productionScore, signed, skillMatch, typeName, wantedRole,
} from "@/lib/coachFit";
import { overallFor } from "@/lib/display";

// 85% is where past replacements, and whole lineups, came out as good about half the time.
export const productionTone = score => (score >= 85 ? "coach-up" : score >= NEED_SCORE ? "" : "coach-open");
const CLOSE = 0.15;   // production this near the holder's reads as level with it

/**
 * A player's production score for a role, as a % of the player who held it. Pressing it opens the two parts it's made of.
 * `player` is a described player (useSandboxRoster); `note` is one more line to show, such as what they'd do for the lineup.
 */
export function ProductionScore({ player, role: wanted, note, small = false }) {
  const box = useRef(null);
  const role = wantedRole(player, wanted), s = productionScore(player, wanted), who = role.was ? lastName(role.was) : null;
  const skill = skillMatch(player, role), minutes = Math.round(role.minutes || 0), of = who ? `of ${who}` : "of the role";
  const same = player.bucket === role.bucket && (role.family === "Role" || player.family === role.family);
  const close = e => { e.stopPropagation(); box.current.close(); };
  return (
    <>
      <button type="button" className={`coach-production${small ? " small" : ""}`} aria-label={`${player.name}: ${PRODUCTION.toLowerCase()} ${s.score}% ${of}. Show how it's made up`}
        onClick={() => box.current.showModal()}>
        <b className={productionTone(s.score)}>{s.score}%</b>{!small && <span>{of}</span>}
      </button>
      <dialog className="coach-dialog" ref={box} aria-label={`${PRODUCTION} for ${player.name}`} onClick={e => { if (e.target === box.current) box.current.close(); }}>
        <div>
          <div className="coach-split"><h3>{player.name}</h3><b className={`coach-big ${productionTone(s.score)}`}>{s.score}%</b></div>
          <p className="coach-muted">{PRODUCTION}. 100% does {who ? `${role.was}'s job` : "this job"} as well as {who ? `${who} ${role.id ? "does" : "did"}` : "the player who had it"}. It can go up to 120%.</p>

          {s.level != null && <>
            <div className="coach-split"><h4>How good they are</h4><b>{s.level} of {PRODUCTION_LEVEL}</b></div>
            <div className="coach-meter"><i style={{ width: `${Math.min(100, 100 * s.level / PRODUCTION_LEVEL)}%` }} /></div>
            {s.gap == null ? <p>Too few minutes to judge, so this part counts as 0.</p> : <>
              <table className="coach-versus-table">
                <thead><tr><td /><th scope="col">{lastName(player.name)}</th>{who && <th scope="col">{who}</th>}</tr></thead>
                <tbody>
                  <tr><th scope="row">Overall</th><td>{overallFor(player) ?? "–"}</td>{who && <td>{role.ovr ?? "–"}</td>}</tr>
                  <tr><th scope="row">BPM</th><td>{signed(player.bpm, 1)}</td>{who && <td>{signed(role.bpm, 1)}</td>}</tr>
                </tbody>
              </table>
              <p>{Math.abs(s.gap) < CLOSE ? "Level with" : s.gap > 0 ? "Better than" : "Short of"} {who ?? "the player who had it"} once both count equally and
                {" "}{role.id ? "both are" : `${lastName(player.name)} is`} projected to next season.{role.here != null && ` ${who} is read at your level, since that season was at a different one.`}</p>
              {player.moved < 0 && <p className="coach-muted">Includes a little off for coming down from a stronger level.</p>}</>}
          </>}

          <div className="coach-split"><h4>Fits the role</h4><b>{s.fits} of {s.level == null ? 100 : PRODUCTION_ROLE}</b></div>
          <div className="coach-meter"><i style={{ width: `${100 * s.fits / (s.level == null ? 100 : PRODUCTION_ROLE)}%` }} /></div>
          <p>Covers {Math.round(100 * s.covers)}% of the role. Covering {100 * ENOUGH_ROLE}% earns full marks.</p>
          <ul className="coach-muted">
            <li>Plays {Math.round(player.minutes || 0)} minutes now; the role plays {minutes}.</li>
            {skill != null && <li>Skills are {Math.round(100 * skill)}% of the way to {who ? `${who}'s` : "the role's"}.</li>}
            <li>{same ? "Same position and type." : `A different job: ${typeName(player.bucket, player.family).toLowerCase()}, where the role is ${typeName(role.bucket, role.family).toLowerCase()}.`}</li>
          </ul>
          {note && <p>{note}</p>}
          {player.fit != null && <p className="coach-muted">Style fit is {player.fit} out of 100: how closely they play to what has worked for this coach. It isn't part of this score.</p>}
          <button type="button" className="btn btn-ghost coach-wide" onClick={close}>Close</button>
        </div>
      </dialog>
    </>
  );
}
