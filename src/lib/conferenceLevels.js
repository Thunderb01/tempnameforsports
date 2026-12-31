// Conference levels (HM / MM+ / MM / LM) as one-click groups in the conference
// and team filters. Which conference is at which level comes from
// nilTierForConference(), so moving one in nil_budget_tiers.json moves it here.
// Pure module: tested by scripts/test-nil-budget.mjs.
import { nilTierForConference } from "./nilBudget.js";

const LEVELS = [
  { tier: "HM",  label: "HM",  title: "High major" },
  { tier: "HMM", label: "MM+", title: "Mid major+" },
  { tier: "MM",  label: "MM",  title: "Mid major" },
  { tier: "LM",  label: "LM",  title: "Low major" },
];

/**
 * [[value, conference code]] → the levels present, each with the values in it.
 * value is whatever the checklist holds: a conference code or a team name.
 */
export function levelGroups(pairs) {
  return LEVELS
    .map(({ tier, label, title }) => ({
      label, title, values: pairs.filter(([, conf]) => conf && nilTierForConference(conf) === tier).map(([v]) => v),
    }))
    .filter(g => g.values.length > 0);
}

export const conferenceLevelGroups = confs => levelGroups(confs.map(c => [c, c]));

/** Ticks the whole group, or unticks it when every value is already ticked. */
export function toggleGroup(selected, group) {
  const inGroup = new Set(group.values);
  const others = selected.filter(v => !inGroup.has(v));
  const allTicked = selected.length - others.length === group.values.length;
  return allTicked ? others : [...others, ...group.values];
}

/** Splits a selection into fully ticked groups and the values left over. */
export function splitByGroup(selected, groups = []) {
  const set = new Set(selected);
  const full = groups.filter(g => g.values.every(v => set.has(v)));
  const covered = new Set(full.flatMap(g => g.values));
  return { full, rest: selected.filter(v => !covered.has(v)) };
}
