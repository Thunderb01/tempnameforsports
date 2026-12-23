import { useState } from "react";
import { letterGrade, gradeColor } from "@/lib/display";
import { ADJ_SCORING_LABEL, scoringKey } from "@/lib/skillMetrics";

// Shared 5-axis BTP skill pentagon. Used by the player card (one player's stats)
// and the Roster Strength view (a roster-aggregated profile). `stats` is keyed
// by sei/ath/ris/dds/cdi, each 0–100. `accent` themes the polygon/fill.
//
// `gradeFor(key, val) => label` decides the letter grade. The player card
// passes a percentile-within-position grader (src/lib/metricGrades.js);
// without it the raw score is graded directly (letterGrade), which is what
// the roster-aggregated profile still uses. The bar length and number always
// show the raw score; only the letter and its color follow `gradeFor`.
export const PENTAGON_METRICS = [
  { key: "sei", label: "Scoring Efficiency", desc: "Powered by TS% and FGA for volume." },
  { key: "ath", label: "Athleticism",        desc: "Advanced metrics across lateral, vertical, and contact." },
  { key: "ris", label: "Rim Impact",         desc: "Driven by BLK%, DRB%, ORB%, and rim FG%." },
  { key: "dds", label: "Defending",          desc: "Driven by BLK%, STL%, DRB%, and FC/40." },
  { key: "cdi", label: "Playmaking",         desc: "Driven by AST%, TO%, and positional weighting." },
];

// The player card (`shotProfile`) swaps the scoring side for Adjusted Scoring
// Efficiency when the season has it, and that row opens a shot profile. The
// shot metrics never change the chart's shape: it stays five-sided.
const ADJ_METRICS = [
  { key: "adjusted_sei", label: ADJ_SCORING_LABEL, desc: "Scoring Efficiency, moved up or down by up to 10% for how hard the player's shots are." },
  ...PENTAGON_METRICS.slice(1),
];
const SHOT_PROFILE = [
  { key: "shot_creation",   label: "Shot Creation",   desc: "Share of made shots that were unassisted." },
  { key: "shot_difficulty", label: "Shot Difficulty", desc: "How hard and self-made the shots are, times how many self-made baskets a game." },
];

function MetricLabel({ label, desc, width, children }) {
  const show = display => e => { const tip = e.currentTarget.querySelector(".metric-tip"); if (tip) tip.style.display = display; };
  return (
    <div style={{ width, fontSize: 12, color: "rgba(255,255,255,.6)", flexShrink: 0, position: "relative", cursor: "inherit", whiteSpace: "nowrap" }}
      onMouseEnter={show("block")} onMouseLeave={show("none")}>
      {label}{children}
      <div className="metric-tip" style={{
        display: "none", position: "absolute", left: 0, bottom: "calc(100% + 6px)",
        background: "#1e2d45", border: "1px solid rgba(255,255,255,.35)",
        borderRadius: 6, padding: "8px 11px", fontSize: 11, lineHeight: 1.6,
        width: 220, whiteSpace: "normal", wordBreak: "break-word",
        color: "#fff", zIndex: 10,
        boxShadow: "0 4px 20px rgba(0,0,0,.9)", pointerEvents: "none",
      }}>
        <div style={{ fontWeight: 700, marginBottom: 4, color: "#fff" }}>{label}</div>
        <div style={{ opacity: .85 }}>{desc}</div>
      </div>
    </div>
  );
}

export function SkillProfile({ stats, accent = "#5b9cf6", gradeFor, shotProfile = false }) {
  const [shotsOpen, setShotsOpen] = useState(false);
  const adjusted   = shotProfile && scoringKey(stats) === "adjusted_sei";
  const metrics    = adjusted ? ADJ_METRICS : PENTAGON_METRICS;
  const labelWidth = adjusted ? 152 : 90;
  const cx = 100, cy = 98, r = 58;
  const n = 5;
  const angles = Array.from({ length: n }, (_, i) => (i * 2 * Math.PI / n) - Math.PI / 2);

  function polygonPoints(scale) {
    return angles.map(a => `${cx + scale * r * Math.cos(a)},${cy + scale * r * Math.sin(a)}`).join(" ");
  }

  const playerPoints = angles.map((a, i) => {
    const val = stats?.[metrics[i].key];
    const scale = val != null ? Math.min(Math.max(val / 100, 0), 1) : 0;
    return `${cx + scale * r * Math.cos(a)},${cy + scale * r * Math.sin(a)}`;
  }).join(" ");

  function row({ key, label, desc }, width, chevron = null) {
    const val = stats?.[key];
    const grade = val == null ? "—" : gradeFor ? gradeFor(key, val) : letterGrade(val);
    const pct = val != null ? Math.min(Math.max(val / 100, 0), 1) * 100 : 0;
    const color = gradeColor(grade);
    return (
      <div key={key} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
        <MetricLabel label={label} desc={desc} width={width}>{chevron}</MetricLabel>
        <div style={{ flex: 1, height: 6, background: "rgba(255,255,255,.08)", borderRadius: 3, overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: 3, transition: "width .4s ease" }} />
        </div>
        <div style={{ width: 32, fontSize: 11, opacity: .5, textAlign: "left", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{val != null ? Math.round(val) : "—"}</div>
        <div style={{ width: 32, fontSize: 12, fontWeight: 700, color, textAlign: "left", flexShrink: 0 }}>{grade}</div>
      </div>
    );
  }

  // accent color → translucent fill
  const fill = `${accent}40`;

  return (
    <div style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
      {/* Pentagon */}
      <svg width="200" height="196" viewBox="0 0 200 196" style={{ flexShrink: 0 }}>
        {[0.25, 0.5, 0.75, 1].map(s => (
          <polygon key={s} points={polygonPoints(s)} fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="1" />
        ))}
        <polygon points={polygonPoints(0.5)} fill="none" stroke="rgba(255,255,255,.2)" strokeWidth="1" strokeDasharray="3 3" />
        {angles.map((a, i) => (
          <line key={i} x1={cx} y1={cy} x2={cx + r * Math.cos(a)} y2={cy + r * Math.sin(a)} stroke="rgba(255,255,255,.1)" strokeWidth="1" />
        ))}
        <polygon points={playerPoints} fill={fill} stroke={accent} strokeWidth="2" />
        {angles.map((a, i) => {
          const lr = r + 22;
          const x = cx + lr * Math.cos(a);
          const y = cy + lr * Math.sin(a);
          return (
            <text key={i} x={x} y={y} textAnchor="middle" dominantBaseline="middle"
              fill="rgba(255,255,255,.5)" fontSize="9" fontWeight="500">
              {metrics[i].label}
            </text>
          );
        })}
      </svg>

      {/* Bars + grades */}
      <div style={{ flex: 1, minWidth: 160, display: "flex", flexDirection: "column", gap: 10 }}>
        {metrics.map(m => m.key !== "adjusted_sei" ? row(m, labelWidth) : (
          <div key={m.key}>
            <button type="button" aria-expanded={shotsOpen} onClick={() => setShotsOpen(o => !o)}
              style={{ display: "block", width: "100%", padding: 0, border: 0, background: "none", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" }}>
              {row(m, labelWidth, <span aria-hidden="true" style={{ marginLeft: 6, fontSize: 10 }}>{shotsOpen ? "▲" : "▼"}</span>)}
            </button>
            {shotsOpen && (
              <div style={{ margin: "10px 0 2px", paddingLeft: 12, borderLeft: `2px solid ${accent}80`, display: "flex", flexDirection: "column", gap: 10 }}>
                {SHOT_PROFILE.map(sm => row(sm, labelWidth - 14))}
                <div style={{ fontSize: 11, opacity: .5, lineHeight: 1.5 }}>
                  Shot type, not shot quality: a low grade means teammates set up the shots.
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
