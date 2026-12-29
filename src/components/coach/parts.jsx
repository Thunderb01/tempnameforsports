import { signed } from "@/lib/coachFit";

export const tone = v => (v > 0 ? "coach-up" : v < 0 ? "coach-down" : "");
export const Signed = ({ value, places = 1, suffix = "" }) =>
  <b className={tone(value)}>{signed(value, places)}{value == null ? "" : suffix}</b>;

export function Note({ title, children, warn = false }) {
  return <div className={"coach-note" + (warn ? " warn" : "")} role="note"><b>{title}</b> {children}</div>;
}

/** A section that needs past seasons this coach doesn't have yet. */
export const Locked = ({ title, children }) =>
  <div className="coach-panel locked"><h3>{title}</h3><p>{children}</p></div>;

export function Tile({ value, children }) {
  return <div className="coach-panel"><div className="coach-big">{value}</div><div className="coach-muted">{children}</div></div>;
}

export const Table = ({ head, children }) => (
  <div className="coach-table"><table>
    <thead><tr>{head.map(([label, cls], i) => <th key={i} className={cls}>{label}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>
);

/** How much the page rests on, in the coach's own words. */
export function Confidence({ profile: p }) {
  const assistant = p.jobs.some(j => j.r === "Assistant")
    ? " An assistant season counts as 0.75 of a head coaching season." : "";
  if (p.conf === "None") {
    return <Note warn title="Based on this season only.">No earlier Division I seasons are on file, so fit comes from this
      season's rotation. Parts that need past seasons are locked.</Note>;
  }
  if (p.thin) {
    return <Note warn title={`Based on ${p.eff} past season${p.eff === 1 ? "" : "s"} plus this one.`}>This season's rotation
      fills in while history builds up.{assistant}</Note>;
  }
  return <Note title={`${p.conf} confidence.`}>Built from {p.eff} seasons of rosters.{assistant}</Note>;
}
