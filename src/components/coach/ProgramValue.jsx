import { Popup } from "@/components/coach/Popup";
import { money } from "@/lib/display";
import { BUCKET_PLURAL, PROGRAM_VALUE, lastName, pointsAdded, signed, typeName } from "@/lib/coachFit";

const round = v => (v >= 1e5 ? Math.round(v / 1e4) * 1e4 : Math.round(v / 1e3) * 1e3);
const list = names => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

const AS = { "Head coach": "a head coach", Assistant: "an assistant" };

/** What the head coach's record says about a player who plays like this. */
function History({ player, history }) {
  const { coach, seasons, jobs, thin, fit, done, names } = history, who = lastName(coach);
  const record = [seasons > 0 && `${seasons} season${seasons === 1 ? "" : "s"} as ${jobs.map(j => AS[j] ?? j.toLowerCase()).join(" and ")}`, thin && "this season so far"].filter(Boolean).join(" and ");
  const type = typeName(player.bucket, player.family, true);
  return (
    <>
      <h4>Fit with {coach}</h4>
      <p>{fit == null ? `Not enough history yet to say how this player fits ${who}.`
        : `Based on ${who}'s ${record}, this player ${fit >= 60 ? `suits ${who}'s style better than ${Math.min(99, fit)}% of ${BUCKET_PLURAL[player.bucket].toLowerCase()}.`
          : fit >= 40 ? `is an average fit for the players ${who} has worked with.` : `plays differently from the players ${who} has leaned on.`}`}
        {fit != null && done > 0 && ` ${type} have done better than usual on ${who}'s teams.`}{fit != null && done < 0 && ` ${type} haven't done as well as usual on ${who}'s teams.`}</p>
      {names.length > 0 && <p className="coach-muted">Past players of that type: {list(names)}.</p>}
    </>
  );
}

/**
 * Market price beside Program Value, which opens why the two differ: the coach's record with this style and the projected
 * impact. Never the formula, the rates or the weights (the owner's rule). `worth` = programValue() from useSandboxRoster, or
 * null when unknown. `role` = the spot the player would fill, or nothing.
 */
export function ProgramValue({ player, worth, role }) {
  const { name, nilValuation: market, proj, moved = 0 } = player;
  if (!worth) return <div className="coach-muted"><b>{money(market)}</b> on the market</div>;
  const margin = worth.value - market, close = Math.abs(margin) < market * 0.05, points = pointsAdded(worth), minutes = Math.round(worth.minutes);
  const holder = role?.was && role.id !== player.id && (role.id ? role.proj : role.bpm) != null ? { name: lastName(role.was), impact: role.id ? role.proj : role.bpm } : null;
  return (
    <Popup className="coach-muted coach-worth" title={`${PROGRAM_VALUE} for ${name}`} label={`${name}: ${money(market)} on the market, ${money(worth.value)} ${PROGRAM_VALUE}. Show why`}
      button={<><b>{money(market)}</b> on the market, <u><b className={worth.value > market * 1.1 ? "coach-up" : ""}>{money(worth.value)}</b> {PROGRAM_VALUE}</u></>}>
      <div className="coach-split"><h3>{name}</h3><b className="coach-big">{money(worth.value)}</b></div>
      <p>{close ? <>Worth <b>about the market price</b> to your program ({money(market)}).</>
        : <>Worth <b className={margin > 0 ? "coach-up" : "coach-open"}>about {money(round(Math.abs(margin)))} {margin > 0 ? "more" : "less"}</b> to your program than the market price of {money(market)}.</>}</p>

      {worth.history && <History player={player} history={worth.history} />}

      <h4>Projected impact</h4>
      <table className="coach-versus-table">
        <thead><tr><td /><th scope="col">{lastName(name)}</th>{holder && <th scope="col">{holder.name}</th>}</tr></thead>
        <tbody><tr><th scope="row">Points per 100 possessions</th><td>{signed(proj, 1)}</td>{holder && <td>{signed(holder.impact, 1)}</td>}</tr></tbody>
      </table>
      {holder && !role.id && <p className="coach-muted">{holder.name}'s is from that season.</p>}
      <p>{points >= 0.1 ? `In this role, ${minutes} minutes a game, that's about ${points.toFixed(1)} points a game better than a deep-bench player at your level.`
        : "That's about the same as a deep-bench player at your level."}</p>
      {moved < 0 && <p className="coach-muted">Includes a little off for coming down from a stronger level.</p>}
      {worth.capped && <p className="coach-muted">Held to the most your settings allow for one player.</p>}
    </Popup>
  );
}
