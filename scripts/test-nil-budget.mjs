// Tests for src/lib/nilBudget.js -- run via `npm run test:nil-budget` (part of `npm run build`).
import {
  MAX_PLAYER_SHARE, NIL_TIERS, nilTierForConference, teamBudgetForConference,
  playerCeilingForConference, HM_RATING_CEILING, LEGACY_PLAYER_CEILING,
  valueCeilingFor, scaleLegacyDollars, valueForTeamBudget, ceilingForPlayer,
  ratingScaleFor, ratingDollars, ovrScaleFor, nilFieldsFromRow, currentTeamBudget,
} from "../src/lib/nilBudget.js";
import { conferenceLevelGroups, levelGroups, splitByGroup, toggleGroup } from "../src/lib/conferenceLevels.js";
import { overallFor, overallRating, projectedTier, projectedTierFor } from "../src/lib/display.js";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  const ok = a === e;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got ${a}\n        want ${e}`}`);
}

console.log("── tiers ──");
check("max share", MAX_PLAYER_SHARE, 0.30);
check("HM budget",  NIL_TIERS.HM.team_budget,  15_000_000);
check("HMM budget", NIL_TIERS.HMM.team_budget, 12_000_000);
check("MM budget",  NIL_TIERS.MM.team_budget,   8_000_000);
check("LM budget",  NIL_TIERS.LM.team_budget,   4_500_000);
check("SEC -> HM", nilTierForConference("SEC"), "HM");
check("WCC -> HMM", nilTierForConference("WCC"), "HMM");
check("Amer -> HMM", nilTierForConference("Amer"), "HMM");
check("P12 -> HMM", nilTierForConference("P12"), "HMM");
check("MVC -> MM", nilTierForConference("MVC"), "MM");
check("SWAC -> LM", nilTierForConference("SWAC"), "LM");
check("unknown -> LM", nilTierForConference("???"), "LM");
check("null -> LM", nilTierForConference(null), "LM");
check("trims", nilTierForConference(" B10 "), "HM");
check("budget B12", teamBudgetForConference("B12"), 15_000_000);
check("HM player ceiling", playerCeilingForConference("ACC"), 4_500_000);
check("LM player ceiling", playerCeilingForConference("NEC"), 1_350_000);

console.log("── conference levels in filters ──");
const levels = conferenceLevelGroups(["A10", "ACC", "B10", "MVC", "NEC", "SEC"]);
check("levels in order", levels.map(g => g.label), ["HM", "MM+", "MM", "LM"]);
check("HM conferences", levels[0].values, ["ACC", "B10", "SEC"]);
check("empty levels hidden", conferenceLevelGroups(["ACC"]).map(g => g.label), ["HM"]);
check("teams go by conference, unknown left out", levelGroups([["Duke", "ACC"], ["Drake", "MVC"], ["X", null]]).map(g => g.values), [["Duke"], ["Drake"]]);
check("tick adds the rest, no repeats", toggleGroup(["NEC", "ACC"], levels[0]), ["NEC", "ACC", "B10", "SEC"]);
check("untick keeps the others", toggleGroup(["NEC", "ACC", "B10", "SEC"], levels[0]), ["NEC"]);
check("full level split out", (s => [s.full.map(g => g.label), s.rest])(splitByGroup(["ACC", "B10", "SEC", "A10", "ZZ"], levels)), [["HM", "MM+"], ["ZZ"]]);
check("partial level isn't full", splitByGroup(["ACC"], levels).full, []);

console.log("── display scale ──");
check("HM_RATING_CEILING", HM_RATING_CEILING, 6_000_000);
check("men current", valueCeilingFor({ sport: "men" }), HM_RATING_CEILING);
check("default", valueCeilingFor(), HM_RATING_CEILING);
check("women", valueCeilingFor({ sport: "women" }), LEGACY_PLAYER_CEILING);
check("womens", valueCeilingFor({ sport: "womens" }), LEGACY_PLAYER_CEILING);
check("men 2026 archive", valueCeilingFor({ sport: "men", season: 2026 }), LEGACY_PLAYER_CEILING);
check("men 2027 archive", valueCeilingFor({ sport: "men", season: 2027 }), HM_RATING_CEILING);
check("scale 2M to men", scaleLegacyDollars(2_000_000), 4_000_000);
check("scale 2M legacy", scaleLegacyDollars(2_000_000, LEGACY_PLAYER_CEILING), 2_000_000);

console.log("── valueForTeamBudget ──");
check("share x budget", valueForTeamBudget({ nilCapShare: 0.1 }, 20_000_000), 2_000_000);
check("same player, LM budget", valueForTeamBudget({ nilCapShare: 0.1 }, 4_500_000), 450_000);
check("capped at max share", valueForTeamBudget({ nilCapShare: 0.5 }, 10_000_000), 3_000_000);
check("custom max share", valueForTeamBudget({ nilCapShare: 0.25 }, 10_000_000, 0.2), 2_000_000);
check("no share -> null", valueForTeamBudget({}, 20_000_000), null);
check("null share -> null", valueForTeamBudget({ nilCapShare: null }, 20_000_000), null);
check("zero share -> null", valueForTeamBudget({ nilCapShare: 0 }, 20_000_000), null);
check("no budget -> null", valueForTeamBudget({ nilCapShare: 0.1 }, 0), null);

// Per-row scale (2026-12-09 regression: OVR on the live board maxed at 86
// because legacy-scale values were rated against the $6M HM ceiling).
check("no share -> legacy ceiling", ceilingForPlayer({ nilCapShare: null }), LEGACY_PLAYER_CEILING);
check("raw row, no share -> legacy ceiling", ceilingForPlayer({ nil_valuation: 1 }), LEGACY_PLAYER_CEILING);
check("share present -> HM ceiling", ceilingForPlayer({ nilCapShare: 0.2 }), HM_RATING_CEILING);
check("archive row trusts season ceiling", ceilingForPlayer({ source: "archive" }, HM_RATING_CEILING), HM_RATING_CEILING);
check("legacy ceiling passes through", ceilingForPlayer({ nilCapShare: 0.2 }, LEGACY_PLAYER_CEILING), LEGACY_PLAYER_CEILING);
const legacyTop = { marketHigh: 2_670_000, nilCapShare: null };
check("legacy-scale top player keeps pre-revamp OVR (97, not 86)", overallFor(legacyTop), 97);
check("legacy $3M -> 99", overallFor({ marketHigh: 3_000_000, nilCapShare: null }), 99);
check("revamp-scale $6M -> 99", overallFor({ marketHigh: 6_000_000, nilCapShare: 0.3 }), 99);
check("revamp-scale $3M -> 88", overallFor({ marketHigh: 3_000_000, nilCapShare: 0.15 }), 88);
check("legacy tier unchanged", projectedTier(2_100_000, ceilingForPlayer({ nilCapShare: null })), "HM All-American / Pre-Draft");

// NIL premium ramp (2026-12-15): prices are compressed outside the top tier,
// ratings read nil_rating_value so OVR / tier labels don't move.
console.log("── rating scale (premium ramp) ──");
check("no rating value -> 1", ratingScaleFor({ nilValuation: 1_000_000 }), 1);
check("null rating value -> 1", ratingScaleFor({ nilValuation: 1_000_000, nilRatingValue: null }), 1);
check("no price -> 1", ratingScaleFor({ nilValuation: 0, nilRatingValue: 2_000_000 }), 1);
check("compressed x2 -> 2", ratingScaleFor({ nilValuation: 1_000_000, nilRatingValue: 2_000_000 }), 2);
check("snake_case row", ratingScaleFor({ nil_valuation: 500_000, nil_rating_value: 750_000 }), 1.5);
check("LM raised -> <1", ratingScaleFor({ nilValuation: 1_000_000, nilRatingValue: 750_000 }), 0.75);
check("ratingDollars", ratingDollars({ nilValuation: 1_000_000, nilRatingValue: 2_000_000 }, 1_200_000), 2_400_000);
check("ratingDollars null amount", ratingDollars({ nilValuation: 1, nilRatingValue: 2 }, null), 0);
// Nolan Winter (live 2027 row): $2.10M price/$2.47M high today = 85 OVR.
// Compressed to $1.05M with the rating value kept, OVR must still be 85.
const winterToday = { nilValuation: 2_102_748, marketHigh: 2_470_000, nilCapShare: 0.105 };
const winterRamp  = { nilValuation: 1_051_374, marketHigh: 1_235_000, nilCapShare: 0.0526, nilRatingValue: 2_102_748 };
check("OVR unchanged by compression", overallFor(winterRamp), overallFor(winterToday));
check("OVR today = 85", overallFor(winterToday), 85);
check("tier label unchanged by compression", projectedTierFor(winterRamp), projectedTierFor(winterToday));
check("tier label today", projectedTierFor(winterToday), "HM Starter / MM All-Conference");
check("projectedTierFor legacy row", projectedTierFor({ nilValuation: 2_100_000, nilCapShare: null }), "HM All-American / Pre-Draft");
check("projectedTierFor null", projectedTierFor(null), null);
check("top player (no compression) unchanged", overallFor({ marketHigh: 6_000_000, nilValuation: 5_100_000, nilRatingValue: 5_100_000, nilCapShare: 0.3 }), 99);

// OVR by high-major-equivalent value (option B, 2026-12-15).
console.log("── OVR scale (option B) ──");
check("ovr scale: no ovr value -> rating scale", ovrScaleFor({ nilValuation: 1_000_000, nilRatingValue: 2_000_000 }), 2);
check("ovr scale: nothing -> 1", ovrScaleFor({ nilValuation: 1_000_000 }), 1);
check("ovr scale: ovr / price", ovrScaleFor({ nilValuation: 1_000_000, nilRatingValue: 1_500_000, nilOvrValue: 2_500_000 }), 2.5);
check("ovr scale: snake_case", ovrScaleFor({ nil_valuation: 500_000, nil_ovr_value: 1_000_000 }), 2);
// Jake Hall (HMM, live 2027): price $1.038M, high $1.220M, rating $1.468M -> 81 today.
const jake = { nilValuation: 1_038_333, marketHigh: 1_220_041, nilCapShare: 0.0865, nilRatingValue: 1_467_596 };
check("Jake Hall today 81", overallFor(jake), 81);
check("Jake Hall with OVR value 86", overallFor({ ...jake, nilOvrValue: 2_216_000 }), 86);
// HM: ovr value == rating value, so OVR identical.
check("HM OVR unchanged", overallFor({ ...winterRamp, nilOvrValue: winterRamp.nilRatingValue }), overallFor(winterRamp));
check("tier label ignores OVR value", projectedTierFor({ ...jake, nilOvrValue: 5_000_000 }), projectedTierFor(jake));

// Time Machine re-valued in today's market (2026-12-15): a past-season
// archive/historical row with nil_rating_value is on the HM scale; one
// without it (not re-valued yet, or women's) keeps the season's scale.
console.log("── Time Machine scale ──");
const legacyCeil2015 = valueCeilingFor({ season: 2015 });
check("historical re-valued -> HM ceiling", ceilingForPlayer({ source: "archive", nilRatingValue: 1_800_000 }, legacyCeil2015), HM_RATING_CEILING);
check("historical not re-valued -> legacy", ceilingForPlayer({ source: "archive", nilRatingValue: null }, legacyCeil2015), LEGACY_PLAYER_CEILING);
check("snake_case archive rating -> HM", ceilingForPlayer({ source: "archive", nil_rating_value: 1 }, LEGACY_PLAYER_CEILING), HM_RATING_CEILING);
check("zero rating stays legacy", ceilingForPlayer({ source: "archive", nilRatingValue: 0 }, LEGACY_PLAYER_CEILING), LEGACY_PLAYER_CEILING);
check("women's archive stays legacy", ceilingForPlayer({ source: "archive" }, valueCeilingFor({ sport: "women", season: 2026 })), LEGACY_PLAYER_CEILING);
// Same player, legacy vs today: $1.5M high on $3M ~= $3M high on $6M.
check("re-valued OVR on today's scale",
  overallFor({ source: "archive", marketHigh: 3_000_000, nilValuation: 900_000, nilRatingValue: 1_800_000 }, legacyCeil2015),
  overallRating(6_000_000, HM_RATING_CEILING));
// Re-valued rows also carry nil_ovr_value: OVR reads it, on the HM scale.
check("re-valued OVR uses ovr value",
  overallFor({ source: "archive", marketHigh: 1_000_000, nilValuation: 1_000_000, nilRatingValue: 1_200_000, nilOvrValue: 3_000_000 }, legacyCeil2015),
  overallRating(3_000_000, HM_RATING_CEILING));
check("un-re-valued OVR unchanged", overallFor({ source: "archive", marketHigh: 1_500_000, nilValuation: 1_300_000 }, legacyCeil2015), overallRating(1_500_000, LEGACY_PLAYER_CEILING));

console.log("── $15M max: saved builds + shared row mapper ──");
check("saved $20M HM build -> $15M", currentTeamBudget(20_000_000, "SEC"), 15_000_000);
check("typed-in budget kept", currentTeamBudget(9_000_000, "SEC"), 9_000_000);
check("$20M typed at another level kept", currentTeamBudget(20_000_000, "MWC"), 20_000_000);
const row15 = { open_market_low: 868_000, open_market_high: 1_238_000, nil_valuation: 1_053_000, nil_cap_share: 0.0702, nil_rating_value: 2_060_000, nil_ovr_value: 2_060_000 };
check("mapper carries every NIL field", Object.values(nilFieldsFromRow(row15)), [868_000, 1_238_000, 1_053_000, 0.0702, 2_060_000, 2_060_000]);
check("mapped row and raw row give the same OVR", overallFor(nilFieldsFromRow(row15)), overallFor(row15));
check("HM price = share x $15M", valueForTeamBudget(nilFieldsFromRow(row15), 15_000_000), 1_053_000);

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log("\nall nilBudget tests passed");
