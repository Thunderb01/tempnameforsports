import { MetricSidebar, SLOT_COLORS, STAT_ROWS } from "@/components/PlayerComparison";
import { METRICS, STATS, seasonLabel } from "@/lib/coachFit";

const byKey = (keys, values) => Object.fromEntries(keys.map((k, i) => [k, values?.[i] ?? null]));
const ROWS = [{ label: "Minutes", get: p => p.minutes, fmt: v => Number(v).toFixed(0) }, ...STAT_ROWS];

/**
 * A player beside the one who held the role: this season against that one. Same look as Compare
 * Players, with the five metrics as percentiles at their position, so seasons can be compared.
 */
export function RoleCompare({ player, role, plan }) {
  const short = name => name.replace(/,? (Jr|Sr|II|III|IV)\.?$/, "");
  const pair = [
    { id: "now", name: short(player.name), minutes: player.minutes, stats: { ...player.stats, adjusted_sei: null, ...byKey(METRICS, player.pct) } },
    { id: "then", name: short(role.was), minutes: role.minutes, stats: { ...byKey(STATS, role.stats), ...byKey(METRICS, role.pct) } },
  ];
  return (
    <div className="coach-compare">
      <div className="coach-table"><table>
        <thead><tr><th>Per game</th>{pair.map((p, i) => (
          <th key={p.id} className="end" style={{ color: SLOT_COLORS[i] }}>{p.name}
            <div className="coach-muted">{i ? `${plan.t} ${seasonLabel(plan.s)}` : `${player.team}, now`}</div></th>
        ))}</tr></thead>
        <tbody>{ROWS.map(r => {
          const values = pair.map(r.get).map(v => (v == null ? null : Number(v)));
          return (
            <tr key={r.label}><td>{r.label}</td>{values.map((v, i) => (
              <td key={i} className={"end " + (v != null && values[1 - i] != null && v > values[1 - i] ? "coach-up" : "")}>{v == null ? "–" : r.fmt(v)}</td>
            ))}</tr>
          );
        })}</tbody>
      </table></div>
      <div>
        <MetricSidebar players={pair} slotIds={["now", "then"]} gradeIndex={null} />
        <p className="coach-muted">Percentile at their position that season.</p>
      </div>
    </div>
  );
}
