import { ELITE_COLOR, splitArchetype } from "@/lib/archetypeDisplay";

const WEIGHT = { elite: 700, star: 800, regular: 700, role: 500 };

// An archetype set as plain bold type. `why` adds the short reason under it.
export function ArchetypeLabel({ label, size = 14, why = null, style }) {
  if (!label) return null;
  const { elite, base, level } = splitArchetype(label);
  return (
    <div style={style}>
      <div style={{
        fontSize: size, lineHeight: 1.15, letterSpacing: size > 16 ? "-.01em" : undefined,
        fontWeight: size > 16 && level !== "role" ? 800 : WEIGHT[level],
        color: level === "role" ? "rgba(255,255,255,.6)" : "#fff",
      }}>
        {elite && <span style={{ color: ELITE_COLOR }}>Elite </span>}{base}
      </div>
      {why && <div style={{ marginTop: 4, fontSize: 13, color: "rgba(255,255,255,.6)" }}>{why}</div>}
    </div>
  );
}
