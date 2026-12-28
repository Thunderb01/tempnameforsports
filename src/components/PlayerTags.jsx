import { ELITE_COLOR, splitArchetype } from "@/lib/archetypeDisplay";
import { splitTags } from "@/lib/tagDisplay";

function TagList({ title, items, columns, grow }) {
  return (
    <div style={{ flex: `${grow} 1 ${grow * 220}px`, minWidth: 0 }}>
      <h4>{title}</h4>
      <ul style={{
        listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "9px 24px",
        gridTemplateColumns: columns ? "repeat(auto-fill, minmax(210px, 1fr))" : "1fr",
      }}>
        {items.map(({ tag, text }) => {
          const { elite, base } = splitArchetype(tag);
          return (
            <li key={tag}>
              <div style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.25 }}>
                {elite && <span style={{ color: ELITE_COLOR }}>Elite </span>}{base}
              </div>
              {text && <div style={{ marginTop: 1, fontSize: 12, lineHeight: 1.35, color: "rgba(255,255,255,.6)" }}>{text}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// The player card's tags, each with what it takes to earn it.
// tags null = not rated (renders nothing unless `emptyText`); [] = none earned.
export function PlayerTags({ tags, emptyText = null }) {
  const { strengths, limitations } = splitTags(tags);
  if (!strengths.length && !limitations.length) {
    const text = tags ? "No tags earned this season" : emptyText;
    return text && <div className="modal-section"><h4>Strengths</h4><div className="modal-sub">{text}</div></div>;
  }
  return (
    <div className="modal-section" style={{ display: "flex", flexWrap: "wrap", gap: "14px 24px" }}>
      {strengths.length > 0 && <TagList title="Strengths" items={strengths} columns grow={2} />}
      {limitations.length > 0 && <TagList title="Limitations" items={limitations} grow={1} />}
    </div>
  );
}
