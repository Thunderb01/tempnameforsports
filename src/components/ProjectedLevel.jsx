import { projectedTierFor, tierColor } from "@/lib/display";

// `value` comes from projectedLevelFor(). null draws the old tier pill.
export function ProjectedLevel({ value, player, valueCeiling, size = 14, emptyText = null, style }) {
  const big = size > 16;
  if (!value) {
    if (!(player?.nilValuation > 0)) return null;
    const label = projectedTierFor(player, valueCeiling);
    const color = tierColor(label);
    return (
      <div style={style}>
        <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: 20, fontSize: big ? 12 : 11, fontWeight: 600, background: `${color}22`, color, border: `1px solid ${color}55` }}>
          {label}
        </span>
      </div>
    );
  }
  const muted = { fontSize: big ? 13 : 12, color: "rgba(255,255,255,.6)" };
  if (!value.level) return emptyText ? <div style={{ ...muted, ...style }}>{emptyText}</div> : null;
  return (
    <div style={style}>
      <div style={{ fontSize: size, lineHeight: 1.15, fontWeight: big ? 800 : 700, color: "#fff" }}>{value.level}</div>
      {value.ceiling && <div style={{ ...muted, marginTop: big ? 4 : 2 }}>Ceiling: {value.ceiling}</div>}
    </div>
  );
}
