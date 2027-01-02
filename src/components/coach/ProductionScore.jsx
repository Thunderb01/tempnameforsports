import { Popup } from "@/components/coach/Popup";
import {
  NEED_SCORE, PRODUCTION, PRODUCTION_LEVEL, PRODUCTION_ROLE, PRODUCTION_STYLE, PROGRAM_VALUE, lastName, productionScore, signed, styleDifferences, typeName, wantedRole,
} from "@/lib/coachFit";
import { overallFor } from "@/lib/display";

// Past replacements at 85% and up matched or beat the player they replaced about three times in four.
export const productionTone = score => (score >= 85 ? "coach-up" : score >= NEED_SCORE ? "" : "coach-open");
const CLOSE = 0.15;   // production this near the holder's reads as level with it

function Part({ title, points, of, children }) {
  const share = Math.round(100 * points / of);
  return (
    <>
      <div className="coach-split"><h4>{title}</h4><b>{share}%</b></div>
      <div className="coach-meter"><i style={{ width: `${Math.min(100, share)}%` }} /></div>
      {children}
    </>
  );
}

/**
 * A player's production score for a role, as a % of the player who held it. Pressing it opens the three parts it's made of,
 * without how much each counts (the owner's rule: explain why, not the formula).
 * `player` is a described player (useSandboxRoster); `note` is one more line to show, such as what they'd do for the lineup.
 */
export function ProductionScore({ player, role: wanted, note, small = false }) {
  const role = wantedRole(player, wanted), s = productionScore(player, wanted), who = role.was ? lastName(role.was) : null;
  const of = who ? `of ${who}` : "of the role", them = who ?? "the player who had it", me = lastName(player.name);
  // Without the role's production the other two parts fill the whole score.
  const full = s.level == null ? 100 / (PRODUCTION_STYLE + PRODUCTION_ROLE) : 1;
  const same = player.bucket === role.bucket && (role.family === "Role" || player.family === role.family), differ = styleDifferences(player, role);
  return (
    <Popup className={`coach-production${small ? " small" : ""}`} title={`${PRODUCTION} for ${player.name}`}
      label={`${player.name}: ${PRODUCTION.toLowerCase()} ${s.score}% ${of}. Show why`}
      button={<><b className={productionTone(s.score)}>{s.score}%</b>{!small && <span>{of}</span>}</>}>
      <div className="coach-split"><h3>{player.name}</h3><b className={`coach-big ${productionTone(s.score)}`}>{s.score}%</b></div>
      <p className="coach-muted">{PRODUCTION}. 100% is as good as {them}, plays the same way and does the whole job. It can go up to 120%.</p>

      {s.level != null && <Part title="How good they are" points={s.level} of={PRODUCTION_LEVEL}>
        {s.gap == null ? <p>Too few minutes to judge, so this part counts as 0.</p> : <>
          <table className="coach-versus-table">
            <thead><tr><td /><th scope="col">{me}</th>{who && <th scope="col">{who}</th>}</tr></thead>
            <tbody>
              <tr><th scope="row">Overall</th><td>{overallFor(player) ?? "–"}</td>{who && <td>{role.ovr ?? "–"}</td>}</tr>
              <tr><th scope="row">BPM</th><td>{signed(player.bpm, 1)}</td>{who && <td>{signed(role.bpm, 1)}</td>}</tr>
            </tbody>
          </table>
          <p>{Math.abs(s.gap) < CLOSE ? "Level with" : s.gap > 0 ? "Better than" : "Short of"} {them} once {role.id ? "both are" : `${me} is`} projected to next season.{role.here != null && ` ${who} is read at your level, since that season was at a different one.`}</p>
          {player.moved < 0 && <p className="coach-muted">Includes a little off for coming down from a stronger level.</p>}</>}
      </Part>}

      <Part title={`Plays like ${who ?? "the role"}`} points={s.style} of={full * PRODUCTION_STYLE}>
        <p>{same ? `${typeName(player.bucket, player.family)}, like the role.` : `${typeName(player.bucket, player.family)}, where the role is ${typeName(role.bucket, role.family).toLowerCase()}.`}
          {differ.length > 0 && ` Biggest differences: ${differ.join(", ")}.`}</p>
      </Part>

      <Part title="Handles the job" points={s.fits} of={full * PRODUCTION_ROLE}>
        <p>Plays {Math.round(player.minutes || 0)} minutes now; the role plays {Math.round(role.minutes || 0)}. Also counts position and the skills the role needs.</p>
      </Part>
      {note && <p>{note}</p>}
      {player.fit != null && <p className="coach-muted">How well they suit your coach is separate. It's in their {PROGRAM_VALUE}.</p>}
    </Popup>
  );
}
