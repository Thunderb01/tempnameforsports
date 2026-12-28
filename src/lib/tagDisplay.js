// How player tags read on the player card: what each one takes to earn, and
// whether it's a strength or a limitation. The rules themselves are in
// player_tags.py; scripts/test-trait-filters.mjs checks that every tag is here
// and that the cutoffs in the text match those rules.
// "above average" = above the average for the player's position group.
export const TAG_INFO = {
  "Primary Playmaker":     { text: "Playmaking 50%+ above average, over 20% usage" },
  "Secondary Playmaker":   { text: "Playmaking 30-50% above average, over 18% usage" },
  "Ball Dominant":         { text: "Over 24% usage" },
  "High-IQ Passer":        { text: "Over 2 assists per turnover, playmaking 30%+ above average" },
  "Non-Passer":            { text: "Playmaking 10%+ below average", limit: true },
  "Turnover-Prone":        { text: "Over 3 turnovers a game, under 1 assist per turnover", limit: true },
  "Low-Mistake Handler":   { text: "Few turnovers for their usage, 1.5+ assists per turnover" },
  "Paint Touch Creator":   { text: "Guard with rim impact 10%+ above average" },

  "Non-Shooter":           { text: "Under 1 three attempted a game", limit: true },
  "Shooter":               { text: "35-40% from three on 2+ attempts a game" },
  "Elite Shooter":         { text: "40%+ from three on 2+ attempts a game" },
  "Volume Scorer":         { text: "Over 24% usage, scoring efficiency 20%+ above average" },
  "Efficient Scorer":      { text: "Scoring efficiency 30%+ above average" },
  "Low-Efficiency Scorer": { text: "Scoring efficiency below average on over 22% usage", limit: true },
  "Low-USG Finisher":      { text: "Scoring efficiency 10%+ above average on under 20% usage" },

  "Shot Maker":            { text: "Shot creation 20-50% above average" },
  "Elite Shot Maker":      { text: "Shot creation 50%+ above average" },
  "Tough-Shot Specialist": { text: "Shot creation 50%+ above average, scoring efficiency less than 25% above" },
  "Limited Self-Creation": { text: "Shot creation 5%+ below average", limit: true },

  "Slasher":               { text: "Guard or wing with rim impact 20%+ above average" },
  "Elite Rim Pressure":    { text: "Rim impact 20%+ above average, under 30% of rim makes assisted" },
  "Elite Rim Finisher":    { text: "65%+ shooting at the rim" },
  "Offensive Glass Threat": { text: "Over 4 offensive rebounds per 40" },
  "Rim Protector":         { text: "Over 1.5 blocks per 40" },
  "Interior Force":        { text: "Rim impact 40%+ above average" },

  "Disruptive Defender":   { text: "Defense 30%+ above average" },
  "Elite Disruptor":       { text: "Defense 50%+ above average" },
  "Stocks Monster":        { text: "3+ steals and blocks per 40" },
  "Steals Playmaker":      { text: "2+ steals per 40" },
  "Defensive Glass Cleaner": { text: "Over 7 defensive rebounds per 40, over 40% of minutes" },
  "Foul-Prone Defender":   { text: "4.5+ fouls per 40", limit: true },
};

/** Tags for the card, in stored order: { strengths, limitations } of { tag, text }.
 *  A tag with no entry above still shows, without a description. */
export function splitTags(tags) {
  const out = { strengths: [], limitations: [] };
  for (const tag of tags ?? []) {
    // Always earned together with Elite Disruptor, which says more.
    if (tag === "Disruptive Defender" && tags.includes("Elite Disruptor")) continue;
    const { text = null, limit = false } = TAG_INFO[tag] ?? {};
    out[limit ? "limitations" : "strengths"].push({ tag, text });
  }
  return out;
}
