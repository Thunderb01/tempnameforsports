# Beyond the Portal — Codebase Notes

Short, high-leverage rules for working in this repo. Read me before adding
features. Updated as new conventions land.

## Remind the owner (asked for 2026-12-30)

At the start of every new thread, mention any item here that isn't done, in one
line. Don't start one unless asked. Delete an item once it's finished.

- **Player improvement study.** How players improve depending on usage, minutes and
  archetype. It decides how expected minutes should work in the Sandbox, which was
  left out until then (role scores use today's minutes). It gets its own thread.
  **Role-based pricing waits for it too** (star, starter, rotation, bench; owner's idea: $8-10M
  budgets for MM+ and MM, a star near 20%). Market prices stay as they are until then. Program Value already
  uses the role's minutes and next-season projection, so better projections improve it directly.

---

## Alias / lookup-table rules

Wherever a feature looks up a value by a name that users or DB columns spell
in inconsistent ways, **go through the canonical helper** — never index the
raw lookup table directly. The repo has a CI check (`npm run check:lookups`)
that fails the build if a callsite skips the helper.

| Domain | Helper | Backing data |
|---|---|---|
| Team → conference        | `getTeamConference(team)` from `@/lib/teamLookup`     | `data/team_conferences.csv` (single source of truth, imported via Vite `?raw`) |
| Team name canonicalization | `getCanonicalTeamName(team)` from `@/lib/teamLookup` | Same CSV + `EXPLICIT_ALIASES` map in `teamLookup.js`                       |
| Conference → NIL budget tier | `teamBudgetForConference(getTeamConference(team))` / `valueForTeamBudget(player, budget)` from `@/lib/nilBudget` | `data/nil_budget_tiers.json` (shared with `torvik_metrics.py`, imported via JSON import attributes) |
| Player name matching (Python pipeline) | `norm_name(name)` / `match_player(...)` from `match_utils` | `FIRST_NAME_ALIASES` dict + fuzzy fallback (rapidfuzz, else `difflib`) in `match_utils.py` |

Why this matters: `vw_players.current_team` carries strings like
`"Murray State"` while the JSON keys it as `"Murray St."`, and stale player
metadata can leak `"UC Santa Barbara (2 Yrs)"` into supposedly clean fields.
The helper normalizes (trailing parens, `Saint`/`St.`, `State`/`St.`, periods,
case) and resolves an `EXPLICIT_ALIASES` map for cases regex can't handle
(Loyola Chicago vs Loyola (IL), Miami FL vs Miami OH, UNC vs North Carolina,
UConn vs Connecticut, BYU, etc.).

Same story on the player-name side: `players`/`w_players` get fed from Bart
Torvik, ESPN, Sports-Reference scrapes, and manual portal entry, and those
sources spell the same person differently — nicknames (`"Cam Smith"` vs
`"Cameron Smith"`), apostrophes (`"O'Brien"`), suffixes. Every script that
matches or dedupes players by name must go through `match_utils.norm_name()` /
`match_utils.match_player()` rather than comparing raw strings — it handles
suffix-stripping, apostrophe-merging, and a conservative nickname table
(`FIRST_NAME_ALIASES`) before falling back to fuzzy matching. Known exception:
`scraper_to_supabase.py`'s nightly upsert still keys off a DB-level
`UNIQUE (name, current_team, source)` constraint with no normalization —
flagged, not yet fixed, since changing it means either a schema migration or
rewriting the upsert as select-then-insert-or-update.

**Live player rows get their conference from the team table, not the view
(2026-12-23).** `vw_players.conference` is null on every 2027 row (the
pipeline doesn't write `player_stats.conference`), so every live mapping
sets `conf` with `getTeamConference(team) ?? row.conference`. To move a
school, edit `data/team_conferences.csv` and bump both `sessionBoardVer`s.
Valuations don't read that file: `torvik_metrics.py` uses the Torvik CSV's
own `conf`. Archived seasons keep the conference stored for that season
(`seasonTeamConferences()` in
`teamLookup.js`; the men's archive stores league names like "Big Ten", not
codes, so compare through `conferenceCode()`): Northern Illinois is Horz from
2027 but MAC in the 2026 Time Machine. All 39 teams that differed from
`data/torvik_2027.csv` were updated together; after a rollover, compare the
two files again. New codes for 2027: `Metro` (the renamed MAAC) and `UAC`
(most of the old WAC), both Low Major by default in `nil_budget_tiers.json`.
A new code also has to be added to the conference lists in `BoardPage.jsx`
and `supabase/functions/nl-search/index.ts`.

**When you add a new feature that touches a name-keyed lookup:**

1. If a normalizer for that field already exists, use it.
2. If not, add one in `src/lib/` (`xxxLookup.js`) with the same shape:
   - One `normalize<Thing>Name(s)` function.
   - One `getXxx(name)` lookup that tries exact match → normalized → alias.
   - A pre-built index built once at module load.
3. Add a rule to `scripts/check-lookups.mjs` so the build catches anyone
   bypassing the helper later.
4. Update this table.

**`torvik_metrics.py`/`torvik_metrics_w.py` now match players by
`torvik_pid` ONLY — no name/team fallback, by explicit decision
(2026-11-13).** Two different real people can share a name:
`match_player()`'s old "exact name, any team, only if unique by name"
fallback step had no `torvik_pid` context at all, and merged Trent Perry
(UCLA, Torvik pid 126582, Jr) and Trent Perry (Kansas, pid 145270, Fr) —
two different real freshman/transfer-portal prospects, confirmed directly
in `data/torvik_2027.csv` — into one `players` row. A narrower guard
(reject a name-match only when it conflicts with a different *known*
pid) was tried first and worked, but the call was made to go further and
remove name-matching from this path entirely: `pid_lookup` (torvik_pid →
player_id) is now the only way a CSV row resolves to an existing player.
`build_lookup`/`match_player` (`match_utils.py`) are both still imported
and used elsewhere (`import_portal.py`) — only these two files' own match
site changed; `match_utils.py` itself wasn't touched, since its other
caller has no pid to give it anyway.

**Known, accepted consequence: any existing `players`/`w_players` row with
no `torvik_pid` on file is no longer findable at all, and the next
pipeline run creates a brand-new duplicate for that player instead of
updating their real row.** Neither `scraper_to_supabase.py` nor
`import_portal.py` ever sets `torvik_pid` on creation, so this isn't
theoretical — it's every player who was ever added through either of
those paths and hasn't since been through a *successful* Torvik-CSV
match (which used to backfill `torvik_pid` onto their row regardless of
whether the match came from `pid_lookup` or the name fallback; that
backfill path is gone along with the fallback that fed it). Confirmed by
test: seeding a legacy no-pid row for a genuinely unique name and running
the real CSV created a second, duplicate row instead of updating the
first. No backfill pass was run before this shipped — current on-board
players are likely covered already from recent pipeline runs (the
backfill-while-name-matching era), but anyone who isn't will duplicate on
their next match. If that turns out to matter in practice, the fix is a
one-time repair pass (name-match once, write `torvik_pid` only, touch
nothing else) run before trusting pid-only matching for that player going
forward — not attempted here, by request.

**The pid-only policy extends past the two pipeline files — any script that
merges or deletes a `players`/`w_players` row must identify that row by
`torvik_pid`, never by name, full stop (2026-11-24).** Auditing every
script that still touched `match_utils`/name+team matching after the
pid-only switch above turned up `merge_duplicate_players.py`: it paired up
a `source=portal` row and a `source=program` row purely by normalised
`(name, team)` and then *permanently deleted* one of them. Unlike the
read/match-only cases elsewhere, this one actually destroys data on a
name collision — the same failure class as the Trent Perry merge, but
irreversible. Removed entirely, by request — there's no pid-based version
of this specific merge that could exist, since neither a portal row
(`import_portal.py`) nor a program row (`scraper_to_supabase.py`) is ever
given a `torvik_pid` in the first place, so "match these two by pid" isn't
an option for that particular pairing.

**Leftover same-name merges were repaired by hand (2026-12-27), all
classes checked.** 30 players (17 freshmen like Ethan Brown and Trent Perry,
6 sophomores, 4 juniors, 3 seniors) sat on another player's `players` row,
with that player's past seasons, height, `espn_id` and sometimes name (Chase
Konieczny showed as J.R., EJ King as DarKaun, Casey Jones as RJ). Fixed in
Supabase only: the other player's `player_stats` and `season_board_archive`
rows moved to that player's own row by `torvik_pid` (created with
`on_board = false` where missing), and height, `espn_id` and the `*_overall`
blends corrected. How to spot one: a past `player_stats` row whose pid isn't
in that season's CSV; find the CSV row it came from (name, school, GP), then
compare hometown and ESPN. A new pid alone isn't proof: Torvik gave some
returning players a second one (Leo Beath, Yaak Yaak). The pipeline never
overwrites a stored height, so a wrong one stays, and feeds NIL, until fixed
by hand. New rows need `source = "program"`; a check constraint rejects
`"torvik"`.

**Headshots and mislabeled seasons, same day (Supabase only).** New rows from
the pipeline get no `espn_id`, so 2,296 on-board players had their ESPN ID
filled from ESPN's team rosters: same team and name, plus height within an
inch or the same hometown. Re-do this after a run that adds players. Also, 93
players who sat out 2025-26 had their 2024-25 stats stored as
`calendar_year` 2026 (an old Sports-Reference import): 31 were relabeled, and
62 that repeated an existing 2025 row were folded into it. 35 more such
2026 rows match no Torvik season and were left alone.

**`merge_transfer_duplicates.py` is the one merge script that's actually
safe, and is the template for any future one.** It groups `players`/
`w_players` purely by `torvik_pid` and only ever merges rows *within* a
group that already shares one — never across different pids, never by
name. (Its docstring explains the canonical-row-selection and
player_stats-repointing logic in detail; not duplicated here.) When
rebuilding duplicate-cleanup tooling, extend this one or copy its
grouping logic — don't resurrect a name+team pairing step.

**The metrics pipelines' Supabase enrichment merge is pid-keyed and
current-season-only too (2026-12-15).** `torvik_metrics.py`/
`torvik_metrics_w.py` join stored `player_stats` (`sb_*` columns) and
`players.height`/`weight` onto the CSV. That join used to be by normalised
name + team, and it fetched every season. Two bugs came out of it:
- A row whose stored name differs from the CSV's (nickname, accent, or a
  sibling's pid on the row, as with Jake/Dax Hall) got no `sb_height`. That
  made its NIL NaN, so the write loop skipped NIL and the row kept a stale
  value. Tyus Thomas showed his brother Dedan's $1.45M valuation for weeks.
- The merge kept the first row per name, usually the OLDEST season. So
  5,089 of 5,106 returning players had 2027 CDI/RIS/ATH/SEI computed from
  2026 or 2025 Sports-Reference totals, mixed with Torvik fallbacks for
  everyone else.

Now the merge keys on `torvik_pid` and filters `calendar_year = --year`. A
missing stored height falls back to the CSV's `ht`, then to the neutral 0.5,
so W can't go NaN on height. Don't reintroduce a name join or drop the
season filter.

Fixing the season exposed a NaN bug: 2027 `player_stats` rows have no
Sports-Reference per-40 or total columns at all. RIS's free-throw term had
no per-row fallback, so it went NaN, and `clamp()` turned NaN into **100**
(`max(0, min(100, nan))`). The minutes shrink then made RIS mostly a
function of minutes played. This already hit every player without stored
totals (new players) before the season fix. Three changes followed:
- `clamp()` now returns None for NaN, so a missing input is treated as
  unknown.
- RIS falls back per player to Torvik's `ftr` (FTA per 100 FGA). That's the
  same unit as the stored FTA/FGA; FT% is not.
- ATH's DRB percentile falls back per player to the Torvik DRB% percentile.

Any new formula that reads an `sb_*` column needs a per-row fallback, not
just a column-exists check.

**DDS uses stops per 40, not Torvik's season total (2026-12-23, by request).**
`compute_dds` (both files) read `df["stops"]` raw, but that column is a season
total, so DDS mostly ranked playing time (corr 0.78 with `Min_per` among
rotation players; Momcilovic and Koch were 89th-percentile "defenders" on
minutes alone). It's now `stops / (mp × GP) × 40`, as the spec says (corr
0.12). On the 2027 CSV, about half of players move 10+ DDS points, and median
NIL moves 7% (total −2%). Other metrics are unchanged. Stored values change on
the next pipeline run. `historical_stats` keeps its old DDS unless
re-imported.

**Still name-matching, by necessity, not touched by the pass above:**
`import_portal.py`/`mark_portal_players.py` (portal-announcement text has
no `torvik_pid` to key off at all — an unavoidable limitation, not an
oversight) and the cosmetic-field-only scripts (`torvik_update_players.py`,
`espn_id_lookup.py`, `link_finder.py` — worst case is a wrong height/
hometown/headshot, not a merged or deleted identity). Correction to the
"lower stakes" characterization this entry originally had for
`import_portal.py`: it's the one real exception — see below, it doesn't
merge/delete a row, but it does *overwrite* one (`player_status`,
`transfer_status`, `transfer_to_team`, `on_board`), which is exactly as
bad as a merge when the match is wrong.

**`match_player()`'s own "last_name" fallback step confirmed, in
production, that it merged two different real people — siblings on the
same roster (2026-12-02).** `import_portal.py` is the only remaining
caller of `match_player()` (everything else above either stopped calling
it or never did). That function had a 5th matching step: "last token of
the normalised name matches exactly, same team, only if unique" — meant
to handle a suffix like "Jr." that the exact/fuzzy steps already strip,
but it only ever compared the LAST token, never the first name at all. So
when a portal entry came in for one brother (e.g. "Elijah Johnson") and
only the OTHER brother ("... Johnson", same team, same real surname, a
genuinely different person) already had a `players` row, this step saw
exactly one "Johnson" on that team and called it a match — silently
writing Elijah's transfer status/destination onto his brother's row.
Removed the step entirely, not narrowed — unlike step 3 (fuzzy, which
compares the FULL name, so two different first names score low and don't
collide), there's no safe version of "match by surname alone." Verified:
`python match_utils.py`'s self-test now includes exactly this case
(two different people, same surname + team) and confirms it returns no
match, where it previously would have.

---

## State that's local vs. shared

- `useRosterBoard` is the single source of truth for the user's roster build
  (roster, retention, NIL offers, intl cache, settings). State persists per
  `(user, team)` in localStorage; switching teams reloads that team's blob
  cleanly. Don't add component-local copies of roster state.
- The player list (`board.state.board`; `useBoardList()` + `loadBoard()` on pages
  without a roster) is one shared copy per sport, saved in the browser for 24 hours
  (`src/lib/boardStore.js`, IndexedDB; 2026-12-28, by request). It outgrew
  sessionStorage's ~5 MB limit, so every refresh was downloading it again. Bump
  `sessionBoardVer` when the data changes or a view column is added; the raw view
  rows are what's saved. Never fetch the whole view separately on a page.
  - **Portal status is checked on every visit** (`STATUS_COLUMNS`, `mergeStatuses()`
    in `src/lib/boardLoad.js`): one small query, applied after the saved list shows.
    Any other hand edit reaches coaches within a day or by "Refresh players".
  - **Pages download two at a time, with retries. Don't raise `PARALLEL`**: six at
    once timed out on 5 of 6 requests once the database was busy.
  - Signing out clears it. Admin writes to board fields call `clearBoardCache()`.
  - Tests: `scripts/test-board-load.mjs` (in `npm run build`).

---

## Positions (PG/SG/SF/PF/C, multi-position)

`src/lib/positions.js` is the single source of truth. Players carry a
`positions text[]` **eligibility set** — the spots they can credibly play —
derived from Bart Torvik's `role` column, four values of which are inherently
dual (`Combo G`, `Wing G`, `Wing F`, `PF/C`). `primary_position` mirrors
element 0 so single-value display paths keep working.

**A player is eligible at several positions but occupies exactly one.**
`assignToPositions()` enforces this. Never fan a player into multiple buckets:
every scoring path sums all buckets, so a dual-position player counted twice
inflates versatile rosters against specialist ones and silently reorders every
ranking.

Slot weights within a position: `1.00` starters, `0.20` the next 3 off the
bench, `0.04` deeper depth. International players are excluded from scoring.

Use `positionsFor(player)` to read positions (it handles the array, a single
value, and legacy Guard/Wing/Big rows) and `positionLabel(player)` to display
them ("PG/SG"). Reuse `scoreRoster` / `computeOptimalLineup` / `slotWeight`
rather than re-implementing — four divergent copies of the lineup algorithm
previously existed and had to be hand-synced.

`scripts/test-positions.mjs` covers this module and runs as part of
`npm run build`.

**Full Board display bucket is also 4-bucket now** (`LEGACY_BUCKETS` /
`legacyBucketFor()` in this same file): Guard/Wing/Forward/Big, mirroring the
metric peer groups below rather than the old Guard/Wing/Big. `BoardPage.jsx`
(shared men's/women's) is the only consumer. This is a THIRD, independent
bucket system from the five-position eligibility model above and the
backend metric peer groups below — don't conflate the three when changing
one.

Forward requires the **dual** SF+PF eligibility signature (Wing F, or a raw
scraped `"F"` code) — not just a bare single-element SF or PF. An earlier
version of this classified *any* bare SF as Forward (reasoning: "only Wing F
produces a standalone SF primary") and any bare PF-without-C as Forward
(reasoning: "that's the Stretch 4 signature"). Both assumptions were wrong
in practice: a bare `["SF"]` is also exactly what the legacy `"Wing"` bucket
expands to and what `UNKNOWN_POSITION_FALLBACK` produces, and a bare `["PF"]`
(no C) is what most ordinary PF-only bigs carry too, not just Stretch 4 —
Stretch 4 is genuinely indistinguishable from a generic PF-only big in this
five-position data (`torvik_role_to_positions` collapses both the same way).
Since those fallback/legacy/raw-code paths produce single-element lists by
construction, treating bare SF/PF as Forward dumped nearly the entire board
into Forward. Fixed by requiring the eligibility set to contain *both* SF
and PF before calling it Forward; a bare SF falls back to Wing and a bare
PF-without-C falls back to Big, same as the old 3-bucket behavior — Stretch
4 stays coarsely bucketed as Big on the board (a known, accepted imprecision)
rather than guessing.

### Player tags: `player_tags.py` (rules) + `assign_player_tags.py` (runner)

31 tags from the owner's `btp_tags_breakdown.csv`, stored per season in
`player_stats.tags` (`text[]`) and exposed on `vw_players` by
`supabase/add_player_tags.sql`. Men's only. Filterable on the Full Board.
- **Metric cutoffs use the sheet's index, not the site's 1-100 scores**: raw
  metric / position average (Guard/Wing/Forward/Big, `Min_per >= 20` pool)
  x 100. So 150 = 50% above average, and no conversion table is needed.
- **SMI = raw Shot Creation on that index**, by the owner's decision. With no
  play-by-play data it is unknown, not "fully unassisted".
- `tags` NULL = under 20% of minutes or never computed; `{}` = none earned.
  A missing input skips the tag, never counts as 0. Slasher excludes Forward.
- The stats behind the tags are stored as `three_pa_pg`, `to_pg`,
  `stl_per40`, `blk_per40`, `orb_per40`, `drb_per40`. **Never fill
  `stl_40`/`blk_40`/`orb_40`/`drb_40` for this**: `torvik_metrics.py` reads
  those for RIS/ATH, so it would change every rating.
- **Full Board filters** live in `src/lib/traitFilters.js`, for tags and
  archetypes. Options come from the players on the board, so a new archetype
  label needs no frontend change. A new or renamed tag must also go in its
  `TAG_CATEGORIES` (the build test compares it with `player_tags.py`).
  Archetypes come from `vw_players.archetype_base/_elite/_group`
  (`supabase/add_archetypes_to_view.sql`). The view has no plain `archetype`
  column; build the label with `archetypeFromRow()` (`archetypeDisplay.js`).
- **Coaches see these as "Traits"** (2026-12-28, by request); code and columns say tags.
- **HM / MM+ / MM / LM boxes** (2026-12-31, by request) sit on top of the conference
  checklists (Full Board, Player Finder, Sandbox) and the Full Board's team one, and tick
  every option at that level. Levels come from `nil_budget_tiers.json` through
  `src/lib/conferenceLevels.js`; pass `quickGroups` to `MultiSelectFilter`.
- **Player card (2026-12-28, by request)**: a "Traits" button beside
  "Advanced", closed by default, opens `PlayerTags.jsx`: the newest season's
  tags as Strengths and Limitations, each with its threshold, because the all-around archetypes don't say what a player does well. Text and the
  strength/limitation split are in `src/lib/tagDisplay.js`; the build test checks
  its cutoffs against `player_tags.py`, so change both together.
- Runs last in `run_season_pipeline.py`; `archive_season.py` archives the
  result. Known: Non-Passer lands on 52% of players (the average is pulled up
  by a few great passers); kept as on the sheet.
- The old `players.playmaker_tags`/`shooting_tags` columns and
  `src/lib/playerTags.js` are superseded. Don't build on either.
- Tests: `python test_player_tags.py` (not part of `npm run build`).

### Metric peer groups: 4-bucket (Guard/Wing/Forward/Big), per the BTP Metrics Spec

`torvik_metrics.py`/`torvik_metrics_w.py`'s `normalise_pos` / `percentrank_by_pos`
group by Guard/Wing/Forward/Big, and every BTP metric (sei/ath/ris/dds/cdi)
**and every NIL valuation** is a percentile computed *within* that group.
**Do not change `normalise_pos` or `percentrank_by_pos` without intending to
revalue the entire database** — every number in the app shifts.

This used to be 3-bucket (Guard/Wing/Big), with `Stretch 4` falling through
to Wing (so those players displayed as PF but were ranked against wings).
The BTP Metrics Spec formalized that as its own 4th bucket — "Forward" is
Barttorvik's `Wing F` and `Stretch 4` roles, checked in `normalise_pos`
*before* the generic Wing branch (since `"wing f"` contains `"wing"` and
would otherwise match it first).

Adding a 4th bucket touches every `pos_bucket`-keyed structure in both
files, not just `normalise_pos` — audit for these before changing the
bucket set again:
- `_BUCKET_TO_POSITIONS` (five-position fallback for role-less players)
- `compute_cdi`'s `pos_mult` — a plain `.map()` with **no fallback**; an
  unmapped bucket silently produces NaN (blank CDI) for every player in it.
  This is the one that actually breaks, not just drifts, if you add a
  bucket and forget it.
- `compute_ath`'s four weight dicts (`EXPLOSION_W`/`MOBILITY_W`/`CONTACT_W`/
  `COMPONENT_W`) — these use `.get(bucket, X["Wing"])`, so a forgotten
  bucket degrades to Wing's weights rather than breaking. Forward's entries
  today are the Wing/Big midpoint, a placeholder (ATH isn't covered by the
  spec's Forward split yet).
- NIL valuation's `pos_boost` — `.map()` with `.fillna(1.0)`, so a
  forgotten bucket silently gets a neutral boost rather than breaking.
- **`compute_nil_valuation`'s own internal weight/raw-score formulas were
  the one real casualty, confirmed in production 2026-11-13** — see
  "Every Forward player showed Unrated" below. Unlike `pos_boost`, these
  had no fallback at all.

**Every Forward player showed "Unrated" (NIL = exactly $0) until fixed
2026-11-13 — 569 of 4179 real players in production, not an edge case.**
Traced from a player card showing "Unrated" despite having real sei/ath/
cdi/dds/ris grades — the skill-profile radar (those five BTP metrics) and
the "Overall"/NIL badge are two *different* numbers (`overallFor()` in
`src/lib/display.js` reads `nil_valuation`/`open_market_high`, not
cdi/dds/sei/ath/ris), so a player can have real grades and still show
Unrated if NIL specifically is broken. Root cause: `compute_nil_valuation`
in both files predates the Forward bucket and was never fully updated for
it — `GUARD_WEIGHTS`/`WING_WEIGHTS`/`BIG_WEIGHTS` plus the `w(key)` lookup
that reads them only checked `_pos == "Guard"/"Wing"/"Big"`; on a Forward
row none of the three match, so `w(key)` returned `0` for every key,
zeroing `stat_scores`/`scout_scores`/`btp_scores` → `total_score (W)` → a
flat `$0` `base_nil` for every single Forward player, regardless of their
actual stats. The same `(_pos==Guard)*(...) + (_pos==Wing)*(...) +
(_pos==Big)*(...)` pattern (no Forward term) was *also* missing from six
more places in the same function — `_nil_def_raw`, `_nil_iq_raw`,
`_nil_motor_raw`, `_nil_defv_raw`, `_nil_lateral_raw`, `_nil_size_raw` (hard
zero, same bug) and the `pts_clipped`/`tpa_pg_clipped`/`tp_pct_clipped`
position-bound `.where()` chains (milder — Forward rows were left fully
unclipped rather than zeroed, since none of the three conditions matched).
Fixed by adding an explicit `FORWARD_WEIGHTS` dict and a Forward branch to
every one of these, each using the Wing/Big midpoint — the same convention
already established for `compute_ath`'s weight dicts and `compute_cdi`'s
`pos_mult` for this exact bucket. Verified end-to-end against the real
`data/trank_data_2027.csv`: 0 players with a null/zero NIL after the fix,
down from all 569 Forward-bucket players before it. If you ever add a 5th
bucket, audit `compute_nil_valuation` itself line-by-line in addition to
the three bullets above — it has the most `pos_bucket`-keyed branches of
any function in either file, and none of them have a safe fallback.

**`pos_bucket` itself must never default straight to one bucket when the
CSV's `role` column is blank.** `df["pos_bucket"] = df["role"].apply(normalise_pos)`
used to do exactly that: `normalise_pos("")` falls through every keyword
check to its own `"Wing"` default, so a precursor CSV with `role` blank for
every row (e.g. `data/trank_data_2027.csv` — blank for all 3260 rows, since
it's seeded from last season's stats before this season's role has been
computed) put **every player in the same bucket**. Every percentile-based
metric and NIL are computed *within* `pos_bucket`, so this wasn't a display
bug — it silently compared guards against centers for every metric, on every
pipeline run against that CSV, until caught. Fixed: `main()` now tries
`_bucket_from_positions(positions)` first, keyed by `torvik_pid` against the
player's already-known `positions` array (from a prior real-role run) —
`normalise_pos`'s `"Wing"` default is only reached when a player has no role
*and* no stored positions either (true last resort, not the common case).
`_bucket_from_positions` mirrors `src/lib/positions.js`'s `legacyBucketFor()`
exactly (same dual-SF+PF-required-for-Forward reasoning — see that file's
docstring) and lives right next to `normalise_pos` in both files.

The five-position model (`torvik_role_to_positions` / `src/lib/positions.js`)
is unrelated to this and wasn't touched — `Wing F` still maps to `["SF", "PF"]`
and `Stretch 4` to `["PF"]` for display/lineup purposes, same as always.

**Minutes cutoff is 20%** (`Min_per >= 20`) for *who counts as the reference
population* — not, as of 2026-11-13, for who gets a rating at all. See
"Shrinkage toward the position average" below: every player gets real
cdi/dds/sei/ath/ris/NIL now, qualified or not.

### Shrinkage toward the position average — every player gets a rating, not just qualified ones

Confirmed 2026-11-12/13: real teams were missing players from the board, and
separately, a low-minutes player's `cdi`/`dds`/`sei`/`ath`/`ris`/NIL used to
come back `None` outright (the `Min_per >= 20%` cutoff gated metrics
entirely, not just display). By request: every player now gets a real
rating, but a small sample's noise still can't swing it the way it would if
their raw stats were trusted outright or let into the comparison pool.

**The mechanism**: `percentrank_by_pos()` (both files) takes an optional
`reference_mask` — when given, the COMPARISON population for every
percentile is restricted to that mask (the qualified pool) regardless of
which rows are being ranked. A low-minutes player's own noisy value can
never distort anyone else's percentile and never becomes part of the
population itself — the same integrity guarantee the old hard cutoff gave,
just without blanking the player's own result. Threaded through every
`percentrank_by_pos` call in `compute_cdi`/`dds`/`sei`/`shot_difficulty`/
`adjusted_sei`/`shot_creation`/`ath`/`ris`/`nil_valuation` (11 internal calls
inside `compute_nil_valuation` alone) in both files.
`compute_dds`'s `pos_avg_drtg` and `compute_shot_difficulty`'s
`pos_avg_difficulty` (population aggregates, not percentiles, computed via
groupby) get the equivalent treatment: computed from the qualified subset
only, then mapped back onto every row including the ones excluded from
computing it.

**Then `shrink_toward_average(raw_score, mp, max_mp, pct=0.25)`** blends
that percentile toward 50 (the position average) by `weight = mp / (mp +
0.25*max_mp)`, where `mp` is the Torvik CSV's own total-minutes-played
column and `max_mp` is the season-high across the current run. A player at
the season-high minutes gets ~80% weight on their own number; a player with
none of the season's minutes yet gets ~0%, i.e. pure average. Scaling the
stabilization point off `max_mp` (not a fixed minutes floor) means this
adapts to how far into the season the data actually is — a fixed threshold
would unfairly shrink everyone, starters included, in the season's first
few weeks, when nobody has played many total minutes yet. 25% was chosen so
a player at roughly a quarter of the season leader's minutes already gets a
50/50 blend with the position average.

Applied in `main()` uniformly to every player, qualified or not — a
qualified player's own minutes are already close to `max_mp`, so this
barely moves their number; this is also why the qualified/low-minutes split
and the old "basic stats only, no metrics" write loop are gone entirely —
one unified write loop now handles everyone. NIL inherits the shrinkage
through its five biggest inputs (it reads `df["_cdi"]` etc., already shrunk
by the time `compute_nil_valuation` runs); NIL's own minor internal
sub-scores (def/iq/motor/size/lateral/versatility) still rank against the
qualified reference so they can't be corrupted by a low-minutes player's
presence, but aren't individually re-shrunk given their small combined
weight next to the five that already are.

**A real index-alignment bug surfaced building this**: `qualified_mask`
must be computed AFTER the Supabase merges and the `reset_index` that
follows them, not before — `df.merge()` always returns a fresh `0..N-1`
index, and a mask built against the pre-merge index would silently
misalign (pandas aligns boolean Series by label, not position) the moment
`df`'s index changed under it. If you ever see a `reference_mask` or
similar boolean Series produce nonsensical results after a `merge()`,
check this first.

### Metric letter grades are percentile-within-position, not raw-score cutoffs

Added 2026-12-07. A direct consequence of the shrinkage above:
`weight = mp / (mp + 0.25*max_mp)` is at most 0.8 (the season's minutes
leader), so a displayed metric can never exceed `50 + 0.8*50 = 90`. The old
`letterGrade(val)` scale (A+ ≥ 95, A ≥ 90) made A+ impossible and A nearly
so. Changing the shrinkage would revalue every metric, so the grades were
fixed on the display side instead:

- `src/lib/metricGrades.js` (pure, tested by `scripts/test-metric-grades.mjs`
  in `npm run build`) ranks a displayed score within its **Guard/Wing/
  Forward/Big peer group** (`legacyBucketFor()`) using a mid-rank percentile,
  then grades that percentile on the **same** `letterGrade()` scale (A+ = top
  5%, …, F below the 20th). A pool smaller than `MIN_PEER_POOL` (25) falls
  back to grading the raw score.
- **The number shown is still the raw metric**, and so is the bar length.
  Only the letter (and its color) is percentile-based, so a 78 can show A+.
- `src/hooks/useMetricGrades.js` loads populations for `PlayerModal`, cached
  once per page load: a past season ranks against that season's
  `player_stats`/`w_player_stats` rows, "Overall" ranks against other
  `*_overall` blends on the view, and inline-only stats (`calendar_year`
  null) rank against the current view. `PlayerComparison` builds its index
  straight from `allPlayers`.
- **The live season's pool is on-board players only** (fixed 2026-12-22,
  `inSeasonGradePool()`). The newest `calendar_year` in `player_stats` is
  treated as the live season, and its pool drops rows whose player has
  `on_board = false`. 2027 had 2,024 such rows out of 7,204, about 1,186 of
  them never shrunk (CDI up to 99.9), left over from an earlier run. They
  held the top grades out of reach: only 2% of on-board grades were A+
  instead of the scale's 5%. A past season keeps every row, since departed
  players really played that season. The stale rows themselves are still in
  `player_stats`; deleting them is a separate, undecided step.
- **`letterGrade()` itself is unchanged and still correct for inputs that are
  already uniform percentiles**: AppPage/womens AppPage team grades (from rank)
  and the roster-aggregated `SkillProfile` (no `gradeFor` prop) keep using it
  directly. Any new UI that letter-grades a BTP metric for a *player* should
  go through `metricGrade()`/`graderFor()`, not `letterGrade(val)`.
- Not changed: raw-value cell *colors* in `PlayerFinder` (`gradeColorFromVal`)
  and Time Machine's legacy `historical_stats` table (pre-2026, computed
  before shrinkage existed, so already true percentiles).
- **Scope is the live board only (narrowed 2026-12-09, by request).**
  `percentileGradeSeason()` decides: the Time Machine (`PlayerModal`'s
  `season` prop set) and any season before `FIRST_SHRUNK_SEASON` (2027) keep
  the original raw `letterGrade()`. The first version also percentile-graded
  those, and a pre-shrinkage 70 (a real 70th percentile) showed as an "A"
  once ranked against a compressed pool. A raw 70 must never read as an A
  outside the live board's shrunk seasons.

- **Grading group = the group the metric was scored in** (`metricBucketFor()`
  in `positions.js`, 2026-12-23), not the board's display bucket. Wing G
  (`["SG","SF"]`) displays as Guard but is scored as Wing, and Stretch 4
  (`["PF"]`) displays as Big but is scored as Forward; about 1,400 players were
  graded against the wrong group. `legacyBucketFor()` is still the display one.

### Adjusted Scoring Efficiency on the site (2026-12-23)

`src/lib/skillMetrics.js` decides which scoring number is shown. Rows
with `adjusted_sei` (2027 on, women's too since 2026-12-30) show it as "Adj. Scoring Efficiency" on the player
card, Full Board, Player Finder and Compare; past seasons, the Time Machine
and the career blend keep the original. On the card that row opens a
shot profile (Shot Creation, Shot Difficulty); the chart stays five-sided. The
board pages need `supabase/add_adjusted_scoring_to_view.sql` (run 2026-12-23).
Shot Creation and Shot Difficulty are also Full Board filters, sorts and columns,
hidden where a board has no data
(`hasShotProfile()`: women's, Time Machine). **Display only**: NIL, OVR and roster/team
scores still use `sei`, by decision.

### Overall (multi-season) rating — a proven track record carries weight

By request (2026-11-13): a returning player's displayed rating blends their
current season with however many prior seasons they have on record, so a
proven track record counts for something beyond this year's sample —
distinct from, and on top of, the within-season shrinkage above.

**Storage**: `player_stats`/`w_player_stats` already keep one row per
`(player_id, calendar_year)` with that season's own `cdi`/`dds`/`sei`/`ath`/
`ris` — those stay exactly as they are, never touched by this. The blend
goes into six new columns on `players`/`w_players` instead
(`cdi_overall`/`dds_overall`/`sei_overall`/`ath_overall`/`ris_overall`/
`nil_valuation_overall` — `supabase/add_overall_ratings.sql`, exposed on
`vw_players`/`vw_w_players` by `supabase/extend_players_views_overall.sql`,
which must run after it). NIL had no per-season history to blend from at
all — `player_stats`/`w_player_stats` never stored `nil_valuation`, only
`players.nil_valuation`, overwritten every run — so
`add_overall_ratings.sql` also adds a plain `nil_valuation` column to
`player_stats`/`w_player_stats`, and both metrics files now write that
every run (`stats_patch["nil_valuation"] = nil`) so `nil_valuation_overall`
has something real to draw on going forward. It has nothing to draw on
retroactively for seasons before this column existed, beyond whatever
`season_board_archive`/`w_season_board_archive` happened to capture for an
already-archived season.

**Weights** (`OVERALL_RATING_WEIGHTS` in both metrics files), current season
first, by explicit request — the bulk of the rating always stays on *this*
season rather than shrinking as career length grows the way an earlier
draft of this did:

| Seasons on record | Weights |
|---|---|
| 1 | 100% |
| 2 | 70 / 30 |
| 3 | 70 / 20 / 10 |
| 4+ | 70 / 15 / 10 / 5 |

Capped at 4 total seasons — a 5th-year player's oldest season is dropped
from the blend, not folded into a 5th tier nobody specified.

**`compute_overall_rating(values)`** (both files, identical, pure function)
takes `values[0]` = this season, `values[1:]` = prior seasons most-recent-
first, slices to 4, drops any `None` (a gap year, a stat not tracked yet)
and renormalizes the remaining weights to sum to 1 rather than letting a
missing value silently depress the result toward 0, and returns `None` only
if every value including the current season is missing.

**`_history_by_player`** (built once per `main()` run, from the same bulk
`player_stats`/`w_player_stats` fetch already used for `stats_lookup` — not
a second, per-player query, which would be an N+1 problem against 4000+
players) maps `player_id → {calendar_year: {cdi, dds, sei, ath, ris,
nil_valuation}}`. In the write loop, `_prior_years` excludes the row for
`args.year` itself (so re-running the current season's CSV twice doesn't
count this run's own write as history) and takes the 3 most recent of
whatever remains. Each `_overall` value is computed from the already-shrunk
current-season value plus those prior stored values, and only written into
`player_patch`/`stats_patch` when not `None` — same "only write what you
actually computed" convention as every other optional field in this loop.
`nil_valuation_overall` is gated behind the same `nil is not None and not
args.skip_nil` check the rest of NIL already uses.

**Only CDI was actually blended until 2026-12-23.** The history query
selected just `cdi`, so `dds`/`sei`/`ath`/`ris`/`nil_valuation_overall`
fell back to the current season alone for every returning player (all 3,069
on the 2027 board). The query now selects `OVERALL_HISTORY_COLUMNS` (both
files), the same tuple the blend reads, so the two can't drift apart.
`nil_valuation_overall` still equals the current season: no prior season has
a stored `player_stats.nil_valuation` yet.

**Known accepted imprecision**: a season's stored `cdi`/`dds`/etc. was
computed under whatever formula version was live that season — blending a
prior season's number with this season's under the current formula mixes
two slightly different measuring sticks. Not fixed here; revisit only if it
turns out to matter in practice, same as other known-imprecision calls
elsewhere in this file (e.g. Stretch 4 staying bucketed as Big).

**Frontend: the player card shows this as a toggle, not a second page.** The
"Beyond the Portal Skill Profile" radar in `PlayerModal.jsx` already toggled
between seasons (`profileIdx`, one button per `player_stats` row); an
"Overall" button was added to that same row (`profileIdx = "overall"`
sentinel) rendering `player.overall` — the pentagon component
(`SkillProfile`) doesn't care which season/blend it's fed, so no new chart
code was needed, just a new data source for the same one. Only shown when
at least one of `player.overall.{sei,ath,ris,dds,cdi}` is non-null
(`hasOverallProfile`) — a player the pipeline hasn't recomputed since these
columns existed just doesn't get the button, same "degrade, don't error"
convention as everything else optional in this component. This is a
*different* number from the market-value "Overall"/OVR badge at the top of
the card (`overallFor()` in `src/lib/display.js`, reading `nil_valuation`/
`open_market_high`) — don't conflate the two "overall"s when touching
either.

`player.overall` (`{sei, ath, ris, dds, cdi}`) and `player.nilValuationOverall`
are populated in `useRosterBoard.js`'s three `vw_players`/`vw_w_players`-
row-mapping blocks (main board, returning roster, incoming transfers) from
the `*_overall` columns `extend_players_views_overall.sql` exposes on the
view — straight passthrough, `select("*")` already picks them up. Adding a
field to the per-player shape required bumping `sessionBoardVer` (see
"State that's local vs. shared" above) in both `MENS_CONFIG` and
`WOMENS_CONFIG` so already-cached sessions refetch and pick up the new
field instead of rendering `undefined` until the saved list expires. Not
wired into `team_freshmen`-sourced or `custom_roster_players`-sourced
player objects (different tables, no `*_overall` columns, and freshmen in
particular rarely have the multi-season history for this to say anything
useful yet) — the button simply doesn't render for those, which is the
correct degrade, not a gap to backfill.

### Shot Difficulty, Adjusted SEI, Shot Creation — the assisted-share data source

The missing input was "assisted share of makes" per shot zone (rim/mid/
three) — not in the standard Torvik CSV, confirmed by checking all 67
columns. It comes from a *separate* Barttorvik endpoint:
`https://barttorvik.com/{year}_pbp_playerstat_array.json?csv=1` — an array
of 15-element arrays, no field names:
`[torvik_pid, name, school, rim_made, rim_missed, rim_assisted, mid_made,
mid_missed, mid_assisted, three_made, three_missed, three_assisted,
dunk_made, dunk_missed, dunk_assisted]`. The leading integer is confirmed
(cross-referenced against a real CSV) to be the same `torvik_pid` already
stored on `players`/`w_players` — match directly on it, no fuzzy name/team
matching needed.

Barttorvik tracks dunks as a category **separate** from rim (confirmed:
dunk/rim counts don't overlap in this data), but the spec's "rim" bucket is
explicitly "includes dunks" (see "Dunks are counted twice in the rim
bucket on purpose" under Archetypes v2 below: the non-overlap claim here
turned out to be wrong, but the double weighting is intended) —
`import_pbp_shot_assists.py` sums
`dunk_made/missed/assisted` into the rim numbers before computing
`assisted_pct_rim`; `torvik_metrics.py`'s `_shot_bucket_attempts()` sums the
CSV's `rimmade+rimmiss` and `dunksmiss+dunksmade` the same way, so both
sides agree on what "rim" means.

**Pipeline order: `import_pbp_shot_assists.py` runs first, `torvik_metrics.py`
second — one pass each, not a two-pass dance.** `import_pbp_shot_assists.py`
matches by `torvik_pid` and either `UPDATE`s an existing `player_stats`/
`w_player_stats` row (if one exists for that `calendar_year`) or `INSERT`s a
sparse one (`player_id`, `calendar_year`, `name`, `school`, and the three
`assisted_pct_*` columns — nothing else) when it doesn't. `torvik_metrics.py`
then finds that row (sparse or full) via its own `(player_id, calendar_year)`
lookup and `UPDATE`s it with cdi/dds/sei/etc — a Supabase `.update()` only
touches the keys in its own patch, so the `assisted_pct_*` values already
there are untouched, and this single `torvik_metrics.py` run picks them up
and computes Shot Difficulty/Adjusted SEI/Shot Creation correctly:

```bash
python import_pbp_shot_assists.py --season <year> --json <pbp file>
python torvik_metrics.py --csv <csv> --year <year>
```

**`run_season_pipeline.py` runs this full sequence (plus `--repair-departed-on-board`
and `team_players` resync) in one command instead of by hand** — the actual
recurring failure mode across several seasons of doing this manually wasn't
any one script being wrong, it was a step skipped, run out of order, or the
frontend `sessionBoardVer` bump forgotten (see "State that's local vs.
shared" above). It wraps the existing scripts as subprocesses rather than
reimplementing them, stops immediately on the first failing step, and
auto-bumps `sessionBoardVer` as its last step so that's never the forgotten
part again:

```bash
python run_season_pipeline.py --year <year> --csv <csv> --pbp-json <pbp file> --dry-run
python run_season_pipeline.py --year <year> --csv <csv> --pbp-json <pbp file>
```

`--fetch` downloads the trank CSV live via `torvik_to_csv.py`
(`barttorvik.com/getadvstats.php`) instead of requiring `--csv`. Confirmed
2026-11-11: barttorvik.com 403s requests from GitHub-hosted Actions runner
IPs (cloud/datacenter ASNs are a common anti-bot target) — `torvik_to_csv.py`
already sends a browser-like `User-Agent`, so this is IP-range blocking, not
a fixable header/code issue. That means `--fetch` run from an ordinary
residential connection (your own machine) isn't subject to it — still worth
a `--fetch --dry-run` once to confirm before trusting it for a real run.
`--fetch` is men's only; for women's see "Women's 2026-27 board" below.

**Automation decision (2026-11-11): manual-but-streamlined, not scheduled.**
A GitHub Actions workflow automating this on a schedule was built, then
abandoned after the IP-blocking discovery above — a GitHub-hosted runner
can't do the live fetch at all, and a self-hosted runner (the workaround)
was decided against as more infra than it's worth right now. Instead,
`run_season_pipeline.py` itself got the safety/convenience features that
workflow would have had, so a manual run is as close to one-command as it
gets:
- **Every run validates the CSV's shape** — row count, `pid` non-null rate,
  `Min_per` distribution — before anything writes to Supabase, whether the
  CSV came from `--fetch` or `--csv` (`validate_csv_shape()`). This is the
  guard that would have caught the two incidents below (a CSV whose columns
  silently ended up misaligned without crashing) before either reached
  production — now it protects every run, not just an automated one.
- **`.env.local` support** (`python-dotenv`, optional — falls back to
  whatever's already in your shell if not installed) means `SUPABASE_URL`/
  `SUPABASE_SERVICE_KEY` don't need re-exporting every new terminal session —
  same `.env.local` file the frontend's `VITE_SUPABASE_*` vars already live
  in, so there's one env file for the repo, not two; see `.env.example`.
- **`--git-push`** commits the refreshed CSV + diagnostic files +
  `sessionBoardVer` bump and pushes once the run succeeds, so publishing is
  part of the same command instead of a separate manual step.
- Putting it together: `python run_season_pipeline.py --year <year> --fetch
  --git-push` is the whole refresh, end to end, one command, entirely on
  your own machine — no GitHub Actions involved at all.

**Barttorvik's trank CSV exports have NO header row — confirmed against a
real production `KeyError: 'player_name'` crash (2026-11-08), not a guess.**
Every trank CSV barttorvik.com hands out — `getadvstats.php?csv=1` fetched
live, or the same file downloaded by hand — starts straight with row data,
no `player_name,team,conf,...` line first. Plain `pd.read_csv()` silently
promotes the first player's row to column names, so every
`df["player_name"]`-style lookup downstream throws `KeyError`, right after
the row count prints (easy to mistake for a late failure when it's actually
read-time). `torvik_metrics.py`/`torvik_metrics_w.py` and `torvik_to_csv.py`
guard against this: `TRANK_BASE_COLUMNS` holds the known 67-column schema,
extended with `unk_N` placeholders for trailing columns past that (Barttorvik's
column count has moved — 67/68/78 observed across different exports).
`read_trank_csv(path)` (both metrics files, used at every CSV-from-disk read
site) and `parse_trank_response(text)` (`torvik_to_csv.py`, used on the live
HTTP body so `--fetch` always produces an already-headered file) check the
first row/line for a literal `player_name` first column and only apply the
schema when it's missing. Any new code path that reads a trank CSV — from
disk or over HTTP — must go through one of these two functions, never a bare
`pd.read_csv()`, the same way name/team lookups must go through their own
canonical helpers (see the table at the top of this file).

**A header row being present is not enough — it can still be the wrong
length, and that's worse than no header at all.** Confirmed against a second
real production incident (2026-11-08, same day): a pushed `data/trank_data_2027.csv`
had a header naming only the base 67 columns while every data row actually
had 78 fields. `read_trank_csv()`/`parse_trank_response()` correctly saw
`player_name` in the first field and took the "has a header" branch — which
at the time just called plain `pd.read_csv()`. That hits an undocumented
pandas footgun: when a header is *shorter* than the data rows, pandas
silently consumes the extra leading fields as an unnamed index instead of
erroring. Every named column then read 11 positions to the right of where
it actually was — `pid` came back garbage for 4169/4179 rows and `Min_per`
silently read a 0–1 ratio column instead of the real percentage. Unlike the
missing-header case this doesn't crash; it runs clean and corrupts silently.
In production it took out the whole board in one command: `torvik_metrics.py`
found 0 qualified players (nothing cleared `Min_per >= 20` once the column
was wrong), and `--repair-departed-on-board` saw only 10 valid pids in a
2767+-row file, so it reverted ~2464 real `on_board=true` players to `false`
and `team_players` rebuilt itself with 0 rows. Fixed: both functions now
*never* let pandas infer column count from the header row at all — they
always measure a data row's width and pass an explicit `names=` list sized
to that, whether the header is missing, short, or a correct length. Recovery
for an incident like this doesn't need manual DB surgery: once the CSV is
read correctly, a normal `torvik_metrics.py --csv ...` run sets `on_board =
true` for every player it actually matches (see "Season rollover" below), so
re-running the pipeline against the same (now correctly-read) file is the
designed fix, not a one-off patch.

Missing `assisted_pct_*` data (a player the PBP importer never saw, or one
with 0 makes in a bucket) is treated as `0` — "fully unassisted" — per the
spec's own edge-case rule, not an error.

All three formulas (`compute_shot_difficulty`, `compute_adjusted_sei`,
`compute_shot_creation` in both `torvik_metrics.py` and `torvik_metrics_w.py`)
are implemented per spec sections 3-5, verified against real 2025-26 data
(CSV + PBP JSON for that season). Shot Difficulty's clamp bounds (0.9/1.1)
print a diagnostic count of players hitting each limit when the pipeline
runs — spec note: "a large number means the range needs widening." The
spec's "ignore rim for Bigs" Shot Creation variant is explicitly a *test*
variant, not implemented as default behavior.

### NIL budget tiers — the cap is a share of a TEAM budget, not a flat per-player number

`data/nil_budget_tiers.json` is the single source of truth, read by
`torvik_metrics.py` (valuation) and `src/lib/nilBudget.js` (frontend). Four
tiers by conference: HM $15M (was $20M until 2026-12-23, see below) (ACC/B10/B12/SEC/BE), HMM $12M (A10/MWC/WCC/
Amer/P12), MM $8M (MVC/CUSA/SB/MAC/CAA/Horz/WAC/BW/Ivy/SC — a proposed split),
LM $4.5M (everything else). No player is valued above `max_player_share`
(30%) of their tier's budget — this replaced the old flat `$3M × V` cap.
The curve is otherwise unchanged (`ceiling × W³ × blend`, V = the tier's
`competition_factor`), so high-major dollar values exactly doubled.

`players.nil_cap_share` (`supabase/add_nil_cap_share.sql`) = nil_valuation /
tier budget. It's budget-independent: the roster builder prices a player for
*your* team as `share × settings.nilTotal` (default offers, returning-player
NIL), and new roster builds default `nilTotal` to the team's tier budget.
The pipeline probes for the column and skips it if the migration hasn't run.

**Dollar-scale consumers:** OVR (`overallRating`/`overallFor`),
`projectedTier`, PortalRankings `grade()` and the Board's NIL filter ranges
were calibrated to the legacy $3M cap; they now take a `ceiling` and rescale
(`valueCeilingFor({ sport, season })`). Women's (`torvik_metrics_w.py` is
still on the old formula) stays on the legacy scale; men's archived seasons
< 2027 do too until re-valued in today's market (see "Time Machine is valued
in today's market" below). **Live rows pick their scale per row** (`ceilingForPlayer()`): a row
with no `nil_cap_share` hasn't been re-valued since the revamp, so it's still
legacy-scale and is rated against $3M. This PR merged 2026-12-08, after the
last pipeline run, so every live row was legacy while the UI divided by $6M,
and the board's top OVR fell from ~97 to 86. Fixed 2026-12-09; OVR switches to
the $6M scale per row once the pipeline writes `nil_cap_share`. Open gap:
PortalRankings `grade()` and the roster-score `market` normalization still
assume revamp-scale values (their rows don't carry `nil_cap_share`), so they
read half-scale until the pipeline re-runs. Roster-score `market` terms (`useRosterBoard`'s `MARKET_SCORE_SCALE`,
`AppPage`'s `btpPlayerScoreDisplay`) normalize back to the legacy scale so
market's weight against the BTP metrics didn't double. Team-needs/fit
adjustment is deliberately not built yet.

**High-major teams max out at $15M, and ratings have their own budget
(2026-12-23, by request).** HM `team_budget` is $15M, so no HM price passes
$4.5M (30%). Only the top moves: below `w_start` prices come from
`base_player_ceiling` ($3M HM), which was deliberately left alone, as were the
other tiers. OVR, projected tier and team scores are measured on
`rating_team_budget` ($20M) instead (`rating_team_budget()` in
`torvik_metrics.py`, `HM_RATING_CEILING` in `nilBudget.js`), so changing what
teams can spend never moves an OVR. Don't tie the two back together: rows
written before a budget change would be rated on the wrong scale until the next
pipeline run. `currentTeamBudget()` moves roster builds saved on the old $20M
default to $15M; any other saved amount is kept. Time Machine rows keep the $20M
prices until `import_historical.py --nil-only` / `revalue_archive_nil.py` are
re-run.

**Proven elite off-ball shooters get a NIL bonus (2026-12-23, by request).**
W mostly rewards creating, defending and rim play, so an elite catch-and-shoot
player priced like a bench piece (Momcilovic: $0.63M). `off_ball_shooting.py`
decides who qualifies (volume, 75%+ assisted threes, 3P% proven over up to three
seasons) and who is elite; cutoffs are in `nil_budget_tiers.json` ->
`off_ball_shooter`. The bonus is added to **W**, so price and OVR move together:
40% of the gap up to last season's `nil_perf_score` plus up to 0.06 for
strength, fading out between W .65 and .80 so priced-up stars get nothing. 12
players on the 2027 board, 10 of them raised. It only runs in a live pipeline
run (needs stored assisted shares and last season's score), never `--dry-run`,
`--historical` or the Time Machine. Two bigger versions were rejected for
raising everyone (McNeil to $4.3M). Men's only.

**Map NIL columns with `nilFieldsFromRow(row)`** (`src/lib/nilBudget.js`)
wherever a page builds a player object by hand. Pages that listed the fields
themselves left some out, which silently changed that page's OVR.

**Premium ramp: prices compressed outside the top tier, ratings unchanged
(2026-12-15).** The revamp doubled every HM price, but only the top of the
market actually moved; values outside it were right on the old curve. So
`compute_nil_valuation` now prices on a blend (option "B2"): the pre-revamp
**base curve** (`base_player_ceiling` / `base_competition_factor` per tier in
`nil_budget_tiers.json`, same W³ shape) below `premium_ramp.w_start` (0.72),
the full budget-tier value above `w_end` (0.88), smoothstep between. W is the
NIL performance score (`player_stats.nil_perf_score`). LM's base ceiling
($1.8M) is above its budget-tier one ($1.35M), so LM prices go *up* ~33%
(max() keeps them from blending down as W rises; the tier cap still holds).
- **Two numbers per player now.** Price = `nil_valuation`/`open_market_*`/
  `nil_cap_share` (compressed; the roster builder prices with it). Rating =
  `players.nil_rating_value`, the uncompressed budget-tier value
  (`supabase/add_nil_rating_value.sql`, manual view step). **OVR,
  projected-tier labels and team-score market terms must read the rating**,
  via `ratingScaleFor(p)` / `ratingDollars(p, amount)` (`src/lib/nilBudget.js`)
  and `projectedTierFor(p)` (`display.js`) — never `projectedTier(p.nilValuation)`
  directly. One ratio (rating / price) covers low/high/value, since the market
  range is linear in the value. Rows without a rating value get ratio 1.
  The pipeline's own `projected_tier` is computed from the rating too.
- **The pipeline won't compress until the migration has run**: it probes
  `players.nil_rating_value` *and* `vw_players.nil_rating_value`, and if either
  is missing writes the uncompressed values exactly as before. Historical runs
  never compress. Any new rating-like consumer of NIL dollars must go through
  `ratingDollars`, or it will silently drop mid-tier players by ~5–7 OVR.

**OVR is rated on a high-major-equivalent value, not the tier's dollar
ceiling (option B, 2026-12-15).** Rating OVR on `nil_rating_value` capped
every tier below HM (MM could never pass ~87; Jake Hall, 27 PPG at New
Mexico, sat at 81). Now `compute_nil_valuation` also returns `ovr_value` =
what the same W and boosts are worth on the HM curve (HM ceiling and V) ×
the tier's `ovr_level_factor` (HM 1.0 / HMM 0.85 / MM 0.70 / LM 0.55 in
`nil_budget_tiers.json`), stored as `players.nil_ovr_value`
(`supabase/add_nil_ovr_value.sql`, manual view step; pipeline probes
table + view and skips it until both exist). `overallFor` reads it through
`ovrScaleFor(p)` (falls back to `ratingScaleFor`). HM rows' OVR value equals
their rating value, so HM OVRs are unchanged. **Only OVR uses it** —
dollars, projected-tier labels and team-score market terms stay on
price/rating. The level factor exists because W ranks everyone nationally:
without it a Low Major star (W .85) would rate 97, level with the best HM
player.

**Time Machine is valued in today's market (2026-12-15, by request).** Past
players show what they'd be worth now, not the legacy $3M-cap numbers.
`import_historical.py` (historical_stats, 2009–2025) and
`revalue_archive_nil.py` (men's `season_board_archive`, pre-2027 seasons)
both run the live `compute_nil_valuation()` unchanged (tiers + ramp, with
the same `Min_per >= 20` reference pool) and write the compressed price,
`nil_rating_value` and `nil_ovr_value` (OVR basis, see "OVR is rated on a
high-major-equivalent value" above) — the same three numbers a live row
carries. Decisions, all by request:
- **Tier = the conference that season's CSV lists**, not the team's
  conference today. Retired codes map to today's code for the same league
  (`RETIRED_CONF_CODES` in `import_historical.py`: `P10`→`P12`; without it
  every Pac-10 player fell to Low Major). Re-check that map if a new
  season's CSV brings a code the tier file doesn't know.
- **Metrics are not touched or shrunk.** `--nil-only` rewrites only the NIL
  columns of rows already on file and feeds NIL the metrics *stored* on
  those rows, so the price matches the metrics the Time Machine shows even
  where a metric formula changed since the original import.
- **Scale is per row** (`ceilingForPlayer`): an archive/historical row with
  `nil_rating_value` is rated on the $6M HM scale whatever its season; one
  without it (not re-valued yet, women's, archive rows with no
  `torvik_pid`) stays on its season's scale. So deploying the frontend
  before or after running the scripts is safe. The legacy table's OVR
  column sorts by rating (`_ovr`), not price.
- Run order: `supabase/historical.sql` (adds `historical_stats.nil_rating_value`
  and `nil_ovr_value`) and `supabase/add_nil_ovr_value.sql` (adds it to
  `season_board_archive`), then `python import_historical.py --all --nil-only`
  and `python revalue_archive_nil.py --season 2026 --write` (preview without
  `--write` first). Both refuse to write if either column is missing.
- They unpack `compute_nil_valuation`'s return through `apply_nil()` in
  `import_historical.py`; when that function grows another value, update it
  there (a stale 5-value unpack crashed the importer once the function
  returned more).

---

### 2027 season data: what's loaded, and where (last refresh 2026-12-30)

Start here before building archetypes or checking stats.
- **Source files in the repo**, both pulled from Barttorvik on the same day
  and matched by `torvik_pid`:
  - `data/torvik_2027.csv`: advanced stats, 5,227 players, with the header
    added by `parse_trank_response()`. This is the live CSV.
    `data/trank_data_2027.csv` is a stale Nov 8 precursor: never pass it to
    `run_season_pipeline.py`. Its board-cleanup step would take ~950
    current players off the board.
  - `data/2027_pbp_playerstat_array.json`: play-by-play shot data, 4,966
    players. The raw made/missed/assisted counts per zone (rim, mid, three,
    dunk) exist **only in this file**. The database stores just the derived
    percentages.
- **In Supabase**, the 2027 `player_stats` rows have `assisted_pct_rim/_mid/
  _three` from `import_pbp_shot_assists.py`, plus `shot_difficulty`,
  `adjusted_sei` and `shot_creation`, computed from those by
  `torvik_metrics.py` in the same run. So the archetype prerequisite "PBP
  assisted-share data in Supabase" (see Archetypes v2 below) is met for
  2027. The old `archetype_defs` still need clearing before going live.
- **Dec 29: an outdated checkout ran the pipeline on live data.** Old formulas
  came back (DDS from season-total stops, $20M HM budget) and the old
  unordered paging crash left 203 players out of `team_players`. The Dec 30 run
  replaced all of it. Now blocked twice: `stop_if_outdated()` (`repo_guard.py`, below)
  stops the pipeline when main has newer scripts or budgets, and
  `supabase/block_outdated_prices.sql` rejects any men's price on a budget above $15M,
  since an old checkout lacks the first check. **Raising a `team_budget` above $15M means
  changing that SQL first.** Any new script that writes ratings or prices calls the check too.
- **Known gaps in this load:**
  - The CSV is missing one game per pair for Villanova vs Saint Joseph's and
    UNLV vs Washington St. The PBP file has both games, so 32 players are
    one game off between the two files. The export had no date filter, so
    this is Barttorvik-side.
  - 15 CSV players can't be created and stay off the board. Each has an old
    no-`torvik_pid` row from `scraper_to_supabase.py` (source `program`)
    that blocks the insert via `UNIQUE (name, current_team, source)`.
    Examples: Tommy Humphries (St. Thomas), CJ Parker (Old Dominion),
    Howard Eisley Jr. (Michigan). The one-time repair pass described at the
    top of this file would fix them. Not done.
  - 6 PBP players have no `players` row for the same reason and get no
    assisted shares.
  - Final state after the Dec 30 run: 5,212 players on the board, each with
    a 2027 `player_stats` row carrying cdi/shot_difficulty/NIL. 4,389 have
    `assisted_pct_rim`; the rest made no rim shots, so it's null by design.
    No repeated `torvik_pid`, no repeated `(player_id, calendar_year)`, and
    `team_players` has 5,212 rows.
- **Running the pipeline from a Claude Code cloud session** needs the
  `tempnameforsports` environment, which can reach Supabase and has its key.
  The `Default` environment can't. Long runs hit dropped connections
  (`httpx.ReadError`) every few thousand requests. `db_retry.run_query`
  retries those for updates (PATCH) only, since every pipeline update sets
  fixed values on a row by `id` and resending it is harmless. Inserts (POST)
  are not retried on a read error, so a lost response can't duplicate a row.
  Route every write through `run_query` (or `Saver`, below), never a bare `.execute()`, and keep
  any new `.update()` idempotent. (The Dec 22 run predates this and used a
  session-only `sitecustomize.py` patch instead.) If a run still dies
  midway, rerunning it is safe. Tests: `python test_db_retry.py`.
- **Saves go in groups of 100 (`bulk_save.py`, 2026-12-30, by request).** The shot
  data, metrics and archetype scripts made ~25,000 single updates, and waiting for
  each reply took nearly two hours from a cloud session. `Saver` sends about 520
  requests instead, one after another (parallel writers overload the database).
  Replaying the Dec 30 data gave identical rows both ways. **The one-at-a-time method
  is kept as the backup**: used for any group that fails twice, for the rest of a run
  after 3 failed groups, and for everything with `--one-by-one`. A group save is an
  upsert, and Postgres checks required columns before it sees the row exists, so
  `Saver` needs them named: `("name", "source")` for `players`, `("player_id",)` for
  `player_stats`. `torvik_metrics_w.py` still saves one at a time.
  Tests: `python test_bulk_save.py`.
- **Outdated copies are refused** (`repo_guard.py`): `run_season_pipeline.py`, both
  metrics files and `apply_premium_ramp.py --write` stop before writing if `origin/main` has newer pipeline code.
  `--allow-outdated` on the pipeline (or `ALLOW_OUTDATED_CODE=1`) skips it. A copy
  from before this check isn't protected.
- **`player_stats` reads can hit Supabase's statement timeout** (error 57014,
  seen 2026-12-25), mostly the unfiltered season-history lookup at deep
  `.range()` offsets, and more so under parallel load. `run_query` does not
  retry it. In `torvik_metrics.py` a failed assisted-share read or
  `vw_players` probe is caught and the run carries on without that data, so
  search the log for `⚠` before trusting a run. Paging by `id > last id`
  instead of an offset avoided it.
- **`scraper_to_supabase.py --sync-team-players-from-db` paged `players`
  without `ORDER BY`** (fixed 2026-12-22), so Postgres returned a row twice
  and skipped others. The rebuild crashed on a duplicate `(team, player_id)`
  after deleting the table, leaving 181 players off team rosters. **Every
  `.range()` pagination loop must `.order()` on a unique column** (`id`, or
  `name` for `teams`, `key` for `archetype_params`). All loops in the repo's
  Python scripts were fixed the same day; the ones that build an identity
  lookup (`pid_lookup`, the `(player_id, calendar_year)` stats lookup, the
  generic `fetch_all()` helpers) also de-duplicate by id. Supabase was
  checked afterwards: no repeated `torvik_pid` in `players`/`w_players`, no
  repeated `(player_id, calendar_year)` in `player_stats`/`w_player_stats`.

### Player Archetypes v2 (Player Archetype Definitions, Draft v1) — built, NOT live

A rule-based replacement for the old admin-editable `archetype_defs` min/max
ranges. **Not live until (1) the old archetypes are cleared
(`supabase/clear_mens_archetypes.sql`) and (2) the PBP assisted-share data
is in Supabase for the season** — until then run `assign_archetypes.py`
without `--write` to see what it would assign.

- `archetypes.py` — pure engine, no Supabase/pandas: star counts → ordered
  first-match-wins rules per group (Guard / Wing / Forward / Big) → Elite
  modifier. **Forward has its own rules** (2026-12-23, by request; Draft v1
  sent Forward to the Big rules, whose big-man labels didn't fit perimeter
  forwards): a Wing/Big mix plus a Point Forward for playmakers, every label
  ending in "Forward". Inside-Out and Interior are checked before
  Shot-Creating, which otherwise took most high-usage forwards. The cutoffs
  are first drafts. Missing input = unknown, never 0: a rule
  reading it is "not met" (the Excel prototype coerced blanks to 0 — same
  convention as `player_tags.py`). Every cutoff is a param; keys are
  generated from the rule tables (`guard.lead_creator.usg_gt`, …) so
  `DEFAULT_PARAMS` is the single source of defaults and the
  `archetype_params`/`w_archetype_params` tables only hold *overrides*
  (unknown keys raise). Don't hard-code a cutoff anywhere else.
- `assign_archetypes.py` — runner. `INPUT_SOURCES` is the one place that
  says where each spec input lives; change it there when a location is
  confirmed. Composites + usg/ast_to/3P% come from the season's
  `player_stats` row; 3PA/G, BLK/40, rim share and at-rim FG% are derived
  from the Torvik CSV (via `read_trank_csv`, joined on `torvik_pid`). Bucket
  comes from the CSV role → `normalise_pos`, else `players.positions` →
  `_bucket_from_positions` — **with no "Wing" default**: the spec gives an
  unknown position no archetype. Results go on `player_stats` per season
  (`archetype`, `archetype_base`, `archetype_elite`, … from
  `supabase/archetypes_v2.sql`); `--sync-board` also copies to
  `players.archetype` and **refuses while `archetype_defs` has rows**, since
  Admin → Archetypes → Recompute would overwrite it from the old defs.
  Coach-fit grouping (spec section 10) must group on `archetype_base`, not
  the Elite-prefixed `archetype`.
- **Composites are ranked within position before the rules apply (2027 on,
  2026-12-23, by request).** Shrunk metrics top out near 90, so the 90/95
  star cutoffs were unreachable. `archetypes.rank_within_position()` turns
  each composite into a mid-rank percentile within Guard/Wing/Forward/Big
  (pool ≥ `MIN_PEER_POOL` 25, else raw), the same way `metricGrades.js`
  grades card letters. Seasons before `FIRST_SHRUNK_SEASON` (2027) aren't
  re-ranked. `archetype_inputs` stores the ranks the rules read, plus each
  stored metric as `<metric>_score`.
- **All-Around Star has no usage minimum and needs three metrics at 90+
  (2026-12-24, by request).** It was USG 20+ and four. Superstar and Dominant
  keep USG 20+. A star label replaces the style label, by decision. Specialists
  (elite scorers, elite shooters) keep their role label and aren't stars.
  Player tags (`playerTags.js`) will show beside the archetype and be a filter.
- **All-Around Star needs scoring, playmaking and defense all at 90+
  (2026-12-28, by request; replaces the rule above).** "Any three metrics" held
  300 players on the 2027 board and didn't say what they do well; 18 are left.
  The other 282 get their normal archetype, and **three or more metrics at 90+
  now earns the Elite prefix** on any archetype but star and Role ones, besides
  the old route (the archetype's own pair at 95+). The transfer study's "Star"
  family is `count90 >= 3`, not the label, so projected levels don't change.
- **Rare skill first: passing (2026-12-28, by request).** A big, forward or wing
  in the top 5% of their position in assist rate (`ast_rank`, 20%+ of minutes) is
  labelled Hub Big, Point Forward or Playmaking Wing before the scoring and
  rim-protecting rules are read (`_RARE_PASSER`). Interior scorers are common,
  passing bigs aren't. No AST/TO bar, by decision. It reads the actual assist
  rate, not `cdi`. Moves 51 players on the 2027 board. Stars and off-ball shooters
  still come first. The card's "why" reads these rules from `shortcuts` in
  `archetype_rules.json`. Shot-blocking and rebounding guards are rare too but have
  no archetype yet.
- **Rotation archetypes (2026-12-24, by request: everyone playing 10-15+ mpg
  should have one).** Secondary Scoring, Perimeter Stopper / Lockdown Forward,
  Spot-Up Shooter, Two-Way Big, rebounders and others sit just above each
  group's Role rule, so they only catch players the earlier rules miss. Keep
  them last. New inputs `orb_pct`/`drb_pct` come from the Torvik CSV. On the
  2027 preview, unlabelled players at 10+ mpg (5+ games) fell from 1,401 to
  371 of 3,349. Cutoffs are first drafts. By request (2026-12-24): defensive
  labels need more than the Defense score (40%+ of minutes, plus steals, blocks
  or rebounding), Floor Spacer needs 33%+ from three and Scoring 50+. Glue Guy
  (wings and forwards, passing plus rebounding) replaced Glue Forward. Floor
  General is checked before Secondary Scoring Guard. Volume Shooter (4+ threes,
  25%+) is the last rule before Role in every group.
- **The live season classifies on-board players only**, like
  `inSeasonGradePool()`: 2027 skips 2,024 off-board stats rows, which would
  otherwise get labels and distort the ranking. Default CSV is
  `data/torvik_<year>.csv`, falling back to `data/trank_data_<year>.csv`.
- **Shot Difficulty is now rate × volume** (spec section 4): the existing
  rate times bucket-weighted unassisted makes per game, ranked within
  position. `_shot_difficulty_modifier` (Adjusted SEI) intentionally stays
  rate-only. Changing this shifts every stored `shot_difficulty` on the
  next pipeline run.
- **Shot weights changed from the spec (2026-12-23, by request, men's
  only).** An assisted three now loses 50% of its weight instead of 60%, and
  the midrange weight went from 0.6 to 0.8 (equal to rim). The old values
  rated catch-and-shoot threes as easy shots (Momcilovic: 95% of made threes
  assisted, Adjusted SEI 62, now 73). The two go together: the lower three
  penalty alone pushes midrange creators down. 12 variants are compared in
  `exports/shot_difficulty_test.xlsx`. Shot Creation keeps the original
  weights (`SHOT_CREATION_BUCKET_WEIGHT`).
  `torvik_metrics_w.py` kept all the old ones until 2026-12-30. About 40% of rotation players still hit the ±10%
  clamp; ±20% was tested and left out because it cuts assisted finishers
  hard. Live since the 2026-12-23 run, along with the $15M cap and shooter bonus.
- **Dunks are counted twice in the rim bucket on purpose — decided
  2026-12-22, do not "fix".** A check on 2026-12-02 against
  `data/trank_data_2026.csv` showed the CSV's `rimmade`/`rimmade+rimmiss`
  already include dunks (rim + mid attempts == 2PA for 98.6% of players with
  5+ dunk attempts; dunks ≤ rim for 100%), and the PBP JSON's rim counts
  match the CSV's. So `_shot_bucket_attempts` and `import_pbp_shot_assists.py`
  adding dunks on top weights dunks double in the rim bucket. That extra
  weight is intended, by decision of the project owner. The "dunk/rim counts
  don't overlap" wording in the Shot Difficulty section above is factually
  wrong about the data, but the formulas built on it stay as they are.
  `assign_archetypes.derive_csv_stats` uses rim as-is (no dunks added) for
  rim share and at-rim FG%; leave that alone too.
- **Card display: plain bold type, no pills (2026-12-24, owner picked option
  A).** `ArchetypeLabel.jsx` is the only place a label is drawn. Color shows the
  level, not the archetype: "Elite" is lilac, Role labels gray, the rest white.
  `archetype_defs` colors are no longer read. The player card adds a "why" line
  (`archetypeWhy()` in `src/lib/archetypeDisplay.js`) from the `archetype_inputs`
  saved with that exact label. It reads `data/archetype_rules.json`, generated
  from `RULES`: after changing a rule run `python archetypes.py`, or
  `test_archetypes.py` fails. Time Machine cards show the archived season's own
  label, without a "why".
- **Status (2026-12-24): live.** 2027 labels are saved on `player_stats` and
  copied to `players.archetype`/`archetypes` (all 5,180 checked). The Full
  Board and player card read `players`; the roster builder and Player Finder
  read the view through `archetypeFromRow()`. Archetypes are not a pipeline
  step: after every pipeline run, re-run `assign_archetypes.py --write
  --sync-board` and bump `sessionBoardVer`.
- **Past seasons (2010-2026): `archetype_past_seasons.py`** (2026-12-24, by
  request; not `backfill_archetypes.py`, which is the old pre-v2 script). Same
  rules, scoring and within-position ranking as the live board; `--check-live`
  reproduces 99.8% of the saved 2027 labels, so run it after changing a formula.
  Writes labels, assisted shares and Shot Difficulty to `historical_stats`
  (needs `supabase/historical_archetypes.sql`) and labels to
  `season_board_archive` for 2026. The Time Machine's own metrics and NIL aren't
  touched: they're unshrunk and use older formulas, so a card's numbers can
  disagree with the scores behind its label (those are in `archetype_inputs`).
  Players whose pid differs between the CSV and the play-by-play file are linked
  by team and shot totals, never by name. 2009 has no play-by-play, so no labels.
  In 2026, 1,535 archive rows have no `torvik_pid` and stay unlabelled.
  Saved 2026-12-25; the 2026 labels it replaced are in
  `exports/archive_2026_labels_before.csv`. Save one season at a time: four
  parallel writers made Supabase time out. Page `historical_stats` by
  `.order("name").order("id")` within a year (indexed); `id` alone scans all
  81,000 rows and can time out.
- **Off-Ball Shooter** (Guard/Wing) and **Off-Ball Shooting Forward**
  (2026-12-23, by request), checked right after the star labels and shared with
  the NIL bonus through `off_ball_shooting.py`. Input `off_ball_shooter` is
  0/1/2; 2 = proven elite, which gives the Elite prefix. Bigs keep Stretch Big.
- Tests: `python test_off_ball_shooting.py`, `python test_archetypes.py` (includes the spec's Shot Difficulty
  worked example). Python-only, so it is not part of `npm run build`.

### Projected level and ceiling (2026-12-26)

"HM Starter / Ceiling: HM All-Conference" replaces the NIL-based
`projected_tier` pill on live men's players (card, Full Board, Compare). The
model is `transfer_study.py` (what players with this production, level and
archetype did next, 2010 on; results in `exports/transfer_study/`).
`assign_player_levels.py` writes `player_stats.projected_level` and
`projected_level_ceiling` (`supabase/add_projected_level.sql`); it's the last
pipeline step and needs scikit-learn. A failure there doesn't stop the run.
- **Label** = highest level where the player likely (50%) starts; if none, highest
  level where they're likely in the rotation (2026-12-27, by request: it used to
  fall back to the LM role, so a 19-mpg Clemson player showed "LM Rotation").
  After changing a rule, save with `--ignore-saved`. **Ceiling** =
  same at 1 in 3 for Starter, 1 in 5 for All-Conference. Non-starters
  (2026-12-27, by request): anything at 1 in 5, at their label's level or higher,
  so it always reads as a step up. At 1 in 5 for both, 57%
  of players had an HM ceiling. Saved labels move only once 3 points past a line.
- The HMM tier (A-10, MWC, WCC, Amer, new P12) is shown as **"MM+"**, by the owner's
  choice; `SHOWN` in `assign_player_levels.py`. Saved labels hold the shown text,
  so a rename also has to update the saved rows.
- **Starter = 22+ mpg**: about two thirds of players there are top five in
  minutes on their team, at every position. 25 was too strict.
- Site code goes through `projectedLevelFor()` (`src/lib/projectedLevel.js`),
  drawn by `ProjectedLevel.jsx`. Women's, past seasons and rows without the
  column keep the old pill. NULL = under 8 mpg or 5 games. The Full Board filter
  uses `levelOptions()` there; a renamed level also goes in its `LEVEL_GROUPS`.
- Label only: NIL, OVR and team scores don't read it. International players and
  the Transfer Portal page's NIL color still use the old tier.
- Known bias: it learns from players who actually moved, and high majors only
  recruit the better ones, so low-major players' HM chances read high.
- At rollover move `LIVE_YEAR` in `transfer_study.py` and add the season to
  `paths()` in `archetype_past_seasons.py`. It reads the CSV and play-by-play
  file saved in `data/`; `--fetch` doesn't refresh the play-by-play one.
- Archetypes only help as 8 broad **families**, with their own effect when moving
  up. The Pac-10/Pac-12 through 2024 counts as HM here, not today's HMM.
- Tests: `python test_player_levels.py`.

### Player Finder (`/finder`, 2026-12-27)

A tab that replaced Portal Rankings and the hidden Portal Tracker (pages deleted by
request, portal tables kept; old links redirect). Mentions of PortalRankings above
are history. Two searches: Replace a current player, and Find the next... (match a past
season, men's only). "By need" was removed 2026-12-28, by request: with a slider per
skill, everything ends up on High. Max price is a typed amount (`parsePrice()`).
- **Players are scored with the Sandbox's production score** (2026-12-31, by request; the similarity number wasn't accurate
  enough). `usePastRole()` and `pastRole()` turn any past season into a role from the saved row plus the averages in
  `src/data/finderProduction.json` (`build_finder_data.py --production`; re-run after a change to the Overall, production or
  family rules). A season the coach profile already holds uses that row, so both pages agree exactly; for the rest, 13,517
  seasons scored both ways differed by 1 point typically and 8 at most (99%). Starts on players realistic for the team
  and the conference's usual price, as the Sandbox does; without a price limit every list was the same $2M stars. Ties go to the most similar.
  Use `isCommitted()` (`playerStatus.js`) to leave out committed players: last summer's `transfer_status` stays on the row, and
  checking it alone hid 656 players from the Sandbox's suggestions until 2026-12-31.
  Women's, and any login without a coach profile, still see how alike players are.
- **Matching is `src/lib/playerMatch.js`**: 5 skills + 11 style stats, all as
  percentiles within position group and season, equal weight ("Balanced", the only
  option, by request). Read `archetype_inputs`, never the stored metrics: those are
  shrunk from 2027 on and unshrunk before. Skills alone matched badly (a player's own
  next season ranked 96th of ~820, against ~20th with style stats).
- **Past-player search uses static files** from `build_finder_data.py`, because a name
  search on `historical_stats` took 1-9 s or timed out: `public/finder-names.json`
  (names, teams and seasons only; `public/` needs no sign-in, so never put ratings
  there) and `src/data/finderCutoffs.json`. Seasons then load by `torvik_pid`.
  One season is matched at a time. Re-run the script at rollover.
- **The live side loads one position group at a time** (`useFinderGroup`). Loading all
  5,200 players' inputs at once hit the statement timeout.
- 2026 was filled in 2026-12-28 (`archetype_past_seasons.py --year 2026 --write`); the
  1,535 archive rows with no `torvik_pid` can't be matched for that season.
- Own-team players are left out. "+ Roster" asks before marking the replaced player as
  leaving. "Can play next season" uses `players.eligibility_years`, else class.
- Tests: `scripts/test-player-match.mjs` (in `npm run build`).

### Coach profiles (2026-12-29, men's only)

`coach_profiles.py` works out what has worked for each of the 365 head coaches and how
every player on the board fits them. It fills `coach_seasons`, `coach_profiles` (one row
per team, staff only) and `coach_public` (anyone, price ranges only) from
`supabase/coach_pages.sql`. Read by the Coach page (`/coach`) and the Roster
Builder's Sandbox, "Best fit first" and "Fit" line (`src/hooks/useCoachProfile.js`,
`src/lib/coachFit.js`, `src/components/coach/`). **A team with no row gets the builder
exactly as it was.**
- **Trying any coach** (2026-12-30, by request): admins pick a team, or type its coach's name (`useCoachNames()`), on the
  Coach page, Roster Builder and Player Finder. Only superadmins get another school's full profile (row-level security).
- **Not a pipeline step.** Run `python coach_profiles.py --write` (about 5 minutes) last,
  after `assign_archetypes.py` and `assign_player_levels.py`: fits and types are saved per
  player and go stale otherwise. It writes nothing without `--write`.
- **Decisions, all by request:** never tell a coach what their roster is missing; openings
  come only from players they mark as leaving. Fans see ranges, never exact prices. All
  staff see Misses. Assistant seasons count 0.75. Under four seasons on file, this season's
  rotation helps and parts that need history are locked with a note. Suggestions carry the
  "fit, not availability" note unless `transfer_season_active` is on.
- **Fit is style, not talent** (overall quality is removed from each stat first), so it
  moves a price 8% at most. Program Value never touches stored NIL, OVR or team scores, and follows
  the Show NIL $ switch.
- **Program Value = projected impact, not a resized market price** (2026-12-30, by request; `impactPrices()` and
  `valueToProgram()` in `coachFit.js`): points of projected impact above a deep-bench player at the team's level
  (5th percentile) x the role's minutes x what that level pays per point per minute, then fit. The rate makes a
  level's players worth exactly what the market pays for them all together (r = 0.82 per player). It was share x
  budget, so it only showed the gap between two levels' budgets (2.7x for a low-major player at San Francisco).
  Never below the middle market price of the level's deep-bench players, scaled to the budget (it was $0, 2026-12-30).
  Players added from the Sandbox start at market value as the offer. Each amount opens to show its steps.
- **A role is covered by degree, against the player who held it** (2026-12-30, by request;
  `roleScore()` in `coachFit.js`): share of his minutes x (70% metrics, 30% position and type).
  Metrics are percentiles within position and season; only falling short counts. A lineup's % is
  those scores weighted by each role's minutes. Before, a 4-minute big fully covered a role
  just by type. On 3,881 past team-to-lineup comparisons the new % tracks next-season margin
  about twice as well (+1.8 per sd against +0.8), but adds nothing once roster talent is known.
- **Roles are filled by hand or automatically** (2026-12-30, by request; `RoleBoard.jsx`): drag a
  player onto a role, or choose the role and press Place (phones can't drag). Until the coach moves
  someone, `fillRoles()` picks the best lineup; after that `scoreLineup()` scores theirs. Choices live
  in the roster blob (`state.sandbox`: plan, custom roles, a lineup per plan), so they survive a refresh.
- **Search is per role**: the per-login shortlist first (it skips the level and price filters and
  carries a caution instead, `cautions()` in `RosterSandbox.jsx`), then suggestions, or any player by name.
- **Better than the player who held the role** (2026-12-30, by request). `add_projection()` in
  `coach_profiles.py` projects each player's next-season BPM (this season, last season, class, level; short
  seasons count less). It drives Program Value and team strength. Players moving up a level beat it by 0.4 to 2.0, players moving
  down miss by 1 to 2; not adjusted. Suggestions are ordered by production score (below).
- **Roles from another level are read at the coach's own** (2026-12-30, by request: nobody at Murray State could match
  Miller's Creighton players). The holder's production is shifted by the gap between the average player at each level and
  position (coaches see "level-adjusted", the owner's wording); it's the 11th item of a top-eight row, `here`. Always compare through
  `roleProd()`. Players coming down a level lose 0.8 projected impact per level (`stepDown()`; 1,267 past moves, the miss
  was 1.6 from HM to MM). Moving up isn't adjusted. Overall rating was tried instead: within a level it ranks players
  exactly like market price, and predicts transfers worse (0.29 against 0.51).
- **Rebuilding today's roster is the default; aiming for a past lineup is the second choice** (2026-12-31, by request).
  The roles are today's top eight, each held by the player himself, so a spot opens only when a coach marks someone as
  leaving (`todaysRoles()`, `keepSpots()`); step 4 starts on the school's last finished season. `ty` in a profile holds the
  school's last five teams whoever coached them, less the ones in `t8`; without it, a coach new to the school has none to
  compare with. A placed lineup saves its order (`sandbox.spots`), so new minutes don't move anyone.
- **One production score per player and role, as a % of the player who held it** (2026-12-31, by request; `productionScore()` in
  `coachFit.js`): 45 points for being as good, 40 for playing the same way, 15 for handling the job (all 15 at 70% covered), up to 120%.
  "Playing style is paramount" (owner): it used to be 60 and 40 for coverage, which 58% of same-position pairs maxed out, so a three-point
  shooter scored 82% for a slasher's spot (Mackay for Buchanan, now 52; Lino Mark for Geo Baker 87). `styleMatch()` = 60% the 11 style
  stats in `STYLE_TRAITS`, 40% type; different counts in either direction. It picks who'll produce more 61% of the time, against 65% before.
  The percentiles are the last item of fit rows and top-eight rows (`STYLE` in `coach_profiles.py`, same order); profiles saved before
  that use type alone, so re-run `coach_profiles.py --write` after deploying.
- **Pop-ups explain why, never the formula** (2026-12-31, by request: "not sharing the secret sauce"). Program Value's says how much more
  or less than market, what the coach's record says about that style (`styleHistory()`), and projected impact beside the player being
  replaced. No rates, weights, caps or floors in either pop-up.
- **"As good" is half Overall, half BPM** (`prod`, `add_production()` in `coach_profiles.py`), by request, because BPM rewards good
  teammates: among high majors it follows the team's margin at 0.59, Overall at 0.26, and only the mix barely moves when a player changes
  team. A current player's is projected to next season and re-spread to compare with real seasons.
- **Whole lineups are a % too** (`shareOf()`); around 70% was about as good as the team compared with. Team strength in step 4 stays on BPM,
  since there it's the team being measured (r = 0.65 with the change in margin, against 0.56 for the %). **Program Value still uses
  projected BPM.** Fit with the coach isn't in the score:
  it belongs to Program Value (by request). `pairUp()` takes the way to pair as its third argument.
- **Any archetype for any spot** (2026-12-31, by request): suggestions cover every type; choosing archetypes changes what the spot is
  for (`wants`), keeping its minutes and production to match but dropping the likeness to its holder. Replaced "Include other types".
- **Step 4 compares whole teams** (`TeamCompare.jsx`, by request): the Sandbox against today's roster, the
  coach's best seasons and every current team. Strength is points per 100 possessions: projected impact
  through `toStrength()` for current players (r = 0.89 with the next season's margin when minutes are known),
  the real margin for past teams. An open role counts as a typical bench player. It isn't the Roster
  Strength tab's score. Both features hide themselves for profiles saved before the projection existed.
- **Two prices, two jobs (2026-12-30, by request).** Market value (`nil_valuation`) is what everyone should
  be paying; **Program Value** (approved name, `PROGRAM_VALUE` in `coachFit.js`) is what the player would do for
  this team. **Every price search filters on market value** and shows both, so a coach sees the gap. A price above
  what a player really gets is right when they're outplaying expectations. `useSandboxRoster()` works Program Value
  out for the Sandbox and for Player Finder opened from a role, so both show the same amount.
- **Suggestions have a typed max market value and a conference filter.** The price starts at the 75th
  percentile of what the team's conference pays a starter (top five in minutes) or a bench player
  (next three), worked out in the browser by `typicalPrices()`. Never commit the amounts.
- **Comparisons are Player Finder's** (`Comparison`, `FinderMatches`), opening on the six traits the
  past player ranked highest in (`keyTraits()`). "Find the next..." opens Player Finder itself with `?role=`
  (2026-12-30, by request; it was a pop-up); adding someone there returns to the Sandbox in that role. Coach
  profiles carry no `torvik_pid`, so `findPastPid()` looks it up by exact name, team and season in
  `finder-names.json`. That is display only. About 4% aren't found and fall back to the five metrics.
- **The Development table shows before, expected and actual** (2026-12-30, after the owner read "59% to 58%" as no
  development). Expected = what similar players did next; good seasons usually slip, so an average can fall and still beat
  it. It's the last item of each `skd` row, blank on profiles saved before it.
- **Development, skill by skill, repeats but weakly**: earlier and later halves of a coach's
  record correlate 0.08 to 0.36. Weakest for usage, threes attempted, free throws and
  passing. School and system effects aren't separated. Don't put it in NIL.
- Lists in `coachFit.js` are read by position from the rows, so they must match
  `coach_profiles.py`; `scripts/test-coach-fit.mjs` (in `npm run build`) checks it.
  Players are keyed by a shortened `players.id`, since `vw_players` has no `torvik_pid`.
- **This repo is public: never commit coach history or exact prices.** Coach history lives in
  Supabase (`coach_seasons`); past prices are cached in a git-ignored file.
- **Coaching change:** edit `coach_seasons` in Supabase (season = the year it ends; exactly one
  head coach per team in the live year) and re-run. **Rollover:** add the new season's rows
  there and to `data/team_results.csv` (barttorvik.com/<year>_team_results.csv), and delete
  the cached `data/past_player_prices.csv.gz`.

### Eligibility (5-year rule) — written into `players.eligibility_years`

Added 2026-12-18, by request. `compute_eligibility_remaining.py` rewrites the
existing `players.eligibility_years` column ("Elig. Years Left" in Admin) on
the 5-year rule, from the Torvik CSVs (`trank_adv_*` for 2009–2025,
`trank_data_*` for 2026+, the same files `historical_stats` and
`season_board_archive` were built from), matched to `players` by
`torvik_pid` only. Rules, all by request:
- **The column keeps its meaning: seasons left INCLUDING the current one.**
  A current freshman = 5, a player in their last season = 1. The roster
  builder (`useRosterBoard.js`) and `backfill_player_status.py` treat
  `eligibility_years === 1` as graduating, so that logic stays correct.
- **Only players whose first season in our data lists them as "Fr".** Anyone
  else (JUCO/non-D1/international arrivals, rows without a `torvik_pid`) keeps
  their old class-based value from `backfill_eligibility.py` (Fr 4 … Sr 1) or
  NULL. So the column now mixes two scales. 3,088 of 4,179 players in the 2027
  CSV qualified.
- **Seasons actually played count, not seasons elapsed**: a season missing
  from the data (redshirt, injury) is given back. Any appearance counts, even
  ≤ 4 games (no redshirt exemption). The current season always counts. Six or
  more seasons → 1, never 0.
- Torvik's own class labels are only used for the first season. They're
  unreliable after that (Torvik has no Grad label, and some players repeat or
  skip a class), so a "Sr" can have 2–3 seasons left and a "Jr" 1.

**Site effect:** the roster builder's default retention follows this column.
Once written, ~640 2027 Seniors with seasons left default to "returning"
instead of "graduating" (and ~8 Juniors in their last season flip the other
way). Only for players with no saved retention or admin `player_status`.

**Don't re-run `backfill_eligibility.py`** after this: it rewrites every row
from the class label and would put qualifying players back on the 4-year
scale. Written live 2026-12-27 with `--only-blank` (4,500 rows; the 22 values
already there, possibly hand-entered, were kept). It reads `data/torvik_<year>.csv`
first, since 2027's `trank_data_` file is the stale precursor. `vw_players` doesn't
expose the column, so the roster builder still goes by class; Player Finder reads
it from `players`. Values go stale every season: re-run `python
compute_eligibility_remaining.py --year <season> --write` once the new
season's CSV is in (not yet a `run_season_pipeline.py` step). Men's only:
there's one season of women's data. Tests: `python
test_eligibility_remaining.py` (Python-only, not part of `npm run build`).

---

## Men's vs women's basketball — the fork model

The app supports two sports. **They do not share a code path.** Each sport
has its own pages, its own data hook, and its own scoring constants.

| Sport   | Pages                    | Data hook               | Scoring                        | Tables |
|---------|--------------------------|-------------------------|--------------------------------|--------|
| Men's   | `src/pages/*.jsx`        | `useRosterBoard`        | `@/lib/positions` + inlined weights in `AppPage.jsx` | `players`, `vw_players`, … |
| Women's | `src/pages/womens/*.jsx` | `useWomensRosterBoard`  | same shared module             | `w_players`, `vw_w_players`, … |

Note: `src/lib/scoring.js` exports a `WOMENS_SCORING_CONFIG` that **nothing
imports**, and its coefficients have drifted from the live inlined ones. Don't
treat it as a source of truth — it's a leftover.

Several things once forked have since been merged and are now shared, driven by
a `sport` prop or config rather than duplicated files: `useRosterBoard` /
`useWomensRosterBoard` (one factory), `BoardPage`, and `PlayerFinder`.
`AppPage` remains genuinely forked.

Pages currently forked: `AppPage`, `BoardPage`, `ComparePage`, `PlayerFinderPage`, `InternationalPage`. Exports are prefixed `Womens*`. Add new forks to `M_TO_W` in `SiteHeader.jsx` and the routes in `main.jsx`.

Why forked and not toggle-driven:
- Women's NIL valuations and stat weights diverge from men's by design; a
  single shared scorer would need conditional branches everywhere.
- Forking keeps the men's code path verifiably untouched as women's evolves.
- Cost is that bug fixes must be ported across both sides. Track it.

**Rules:**
1. Never have a women's page import from `useRosterBoard`, and never have a
   men's page import from `useWomensRosterBoard`. Cross-imports are a bug.
2. Never have a men's-side file reference a `w_*` table, and vice versa.
   `grep w_players src/` should only show women's-side files.
3. Reusable, sport-agnostic pieces (components in `src/components/`, display
   utilities in `src/lib/display.js`, the team lookup helper, etc.) stay
   shared. If something becomes sport-specific, fork it explicitly.
4. The M/W toggle in `SiteHeader` derives sport from the URL (`/w/*` means
   women's) and navigates between corresponding pages. No global context.
5. Women's localStorage / sessionStorage keys are prefixed `bp_w_` so a user
   switching sports doesn't see cross-pollinated state.

**When you fork a new page:**
1. Copy `src/pages/<Name>.jsx` → `src/pages/womens/<Name>.jsx`, rename the
   export with a `Womens` prefix.
2. Swap any data-hook imports to the women's variant (create one if needed).
3. Swap any scoring imports to `WOMENS_SCORING_CONFIG`.
4. Add a lazy route under `/w/<path>` in `src/main.jsx`.
5. Add the path-pair to `M_TO_W` in `SiteHeader.jsx` so the toggle navigates.

---

## Women's 2026-27 board (2026-12-30)

Starts as a mirror of the men's, by request; expect it to be adjusted later.
- **No NIL, by request, so no OVR either** (OVR and the old tier label are
  computed from NIL). `torvik_metrics_w.py` computes NIL only with `--with-nil`.
  On the site `hasNil(sport)` (`src/lib/nilBudget.js`) decides, and
  `nilFieldsFromRow(row, sport)` blanks the 2026 values still stored in
  `w_players` and the archive. The Full Board's default order is
  `skillAverage()` (`skillMetrics.js`), and that's what "unevaluated" means there.
- **Adj. Scoring Efficiency, Shot Creation and Shot Difficulty are live**, with the
  men's shot weights. The Dec 23 exception that kept women's on the old ones is over.
- **Migration**: `supabase/womens_2027_season.sql` (run 2026-12-30). Uniqueness is
  `(player_id, calendar_year)`; it was `(player_id, year)`, and `year` is the class,
  so anyone listed in the same class twice was rejected. `vw_w_players` now picks the
  newest season (it sorted by class name) and its `calendar_year` is the season, as text.
- **Source files**: `data/trank_ncaaw_2027.csv` and
  `data/2027_ncaaw_pbp_playerstat_array.json`. Barttorvik's `/ncaaw/getadvstats.php`
  returns nothing with `csv=1`; without it, it returns the same rows as JSON.
  The two metrics files' pids are separate spaces: some women's pids equal men's.
- **New players need a `w_players` row before the play-by-play import**, or they get
  no assisted shares until the next run. They were created first by hand this time.
- **Seven returning players got a second Torvik ID** and were relinked by hand (same
  name, height and class progression, plus team or jersey number). Taylor Ross
  (UTSA) and Taylor Ross (Southeastern Louisiana) are different people.
- The save is slow (about 40 players a minute). It was split by team into three
  processes with `--teams`, which only limits what's written, not the comparison pool.
- Headshots: ESPN IDs matched on team and name plus height or hometown.
- Not built for women's yet: traits, projected level.
- **Ratings account for level of competition (2026-12-30, by request; women's
  only; saved the same day).** Each skill's percentile gets a credit for
  conference strength (`LEVEL_WEIGHT`, `adjust_for_level()` in
  `torvik_metrics_w.py`), then is re-ranked within position and shrunk as before.
  - Conference strength, not games played so far: by December high majors have
    mostly played weaker teams, so schedule-to-date shows almost no gap.
  - The size comes from 2025-26 players who changed level. Refit after the season.
  - Shot Creation, raw stats (3P%, usage) and the archetype cutoffs on them are
    not adjusted. Stored past seasons aren't either; `level_adjust_history()`
    credits them only inside the Overall blend, and needs that season's CSV.
  - The same run groups players by ESPN position (`corrected_bucket()`), so ratings,
    grades, shown positions and archetypes now agree.
  - Side effect: 143 star labels (98 before; men 69), because the credit lifts high-major
    players in several skills at once. Raising the women's star cutoffs is undecided.
- **Archetypes (2026-12-30): saved.** Same rules and labels as the
  men's. `supabase/womens_archetypes.sql` was run 2026-12-30. To redo them, run
  `python espn_positions_w.py --year 2027`, the ratings (`torvik_metrics_w.py`), then `python assign_archetypes.py --womens --year 2027 --write
  --sync-board`, then bump the women's `sessionBoardVer`.
  - **Groups use ESPN's listed position.** Barttorvik's roles are built around men's
    sizes: of the rotation women it calls "Wing G", 46% are forwards or centers on
    ESPN, and only 75 came out as Forwards. Anyone it calls a guard or wing whom ESPN
    lists as F/C goes to Forward (944 players).
  - **Women's cutoffs** are `_W_CUTOFFS` in `archetypes.py`: raw stats only, set where
    about the same share clears them as on the men's side; 3P% is 3 points lower
    everywhere (league averages 30.9% and 33.7%). Off-ball shooter: `W_CONFIG` in
    `off_ball_shooting.py`. The site reads `womensRules` in `archetype_rules.json`.

---

## New players: `torvik_metrics.py` creates them now, not just `scraper_to_supabase.py`

Confirmed 2026-11-12: "this season's freshmen aren't showing up on the board"
traced back to `torvik_metrics.py`/`torvik_metrics_w.py` only ever **updating**
an existing `players`/`w_players` row (matched by `torvik_pid` or name+team via
`match_utils`) — any player with no existing row got logged to
`unmatched_players.csv` and silently dropped, no matter how much they played.
The only path that ever created new rows was `scraper_to_supabase.py`, a
*separate* Sports-Reference scrape never wired into `run_season_pipeline.py`.
Real impact at the time: 931 unmatched players across 323 of ~364 D1 teams —
450 Freshman, 205 Junior, 141 Sophomore, 135 Senior. Not exclusively
freshmen (anyone never scraped in shows up this way), but by far the
largest group, since they're the players most likely to be new to the DB.

Fixed, by explicit choice — Torvik as the single source of truth, no second,
differently-spelled source (`scraper_to_supabase.py`'s `source: "program"`
rows use Sports-Reference's own name/team spelling, exactly the cross-source
mismatch risk this avoids): when no match is found, both files now **insert**
a new row directly from the Torvik CSV row (`name`, `current_team`,
`torvik_pid`, `source: "torvik"`, `on_board: true`) and fall through into the
existing matched-player path, which fills in positions/year/height/NIL via
the same `player_patch` `UPDATE` every existing player already gets — no
duplicated field-population logic for new rows. The low-minutes write loop
(separate code path, "no metrics, no NIL") gets its own copy of this since it
never otherwise touches the players table for an existing match either —
there's no later patch to fall through into there.

Creation is gated off (falls back to the old log-and-skip behavior) under
`--skip-team-sync` and `--historical` — neither is a trustworthy signal that
a player is actually on this season's live roster, and creating a new
`on_board=true` row from either would be the exact mistake
`repair_departed_on_board()` exists to undo (see below).

**Weight is intentionally left blank** on newly created rows: confirmed unused
everywhere at the time of this fix — `compute_ath()`'s own comment claims it
reads `_weight_pct`, but the function never actually does, and no frontend
component displays player weight at all. No payoff yet for a second-source
lookup Torvik's CSV can't provide on its own (it has no weight column;
`ht`/height is available and used). Revisit together if weight ever actually
gets wired into a metric or a player card.

**`compute_ath()` in both files had the same underlying bug class**, found
while building an end-to-end test for the fix above: it unconditionally read
`df["sb_drb_40"]` with no column-existence guard, crashing whenever the
Supabase `player_stats` merge returns zero rows — not just under `--dry-run`
(that part was already broken; confirmed separately the same day as a
`KeyError: 'sb_tot_ast'` crash in `compute_cdi()`/`compute_ris()`, same root
cause, same fix). All of these now guard every `sb_*` access and fall back to
the Torvik-only equivalent, matching the pattern `compute_dds()` already used
correctly. Any new formula reading an `sb_*` column must guard it the same
way — the Supabase merge is best-effort, never guaranteed to populate it.

**This created a new duplicate-row bug on the roster builder's "View Roster"
tab, confirmed in production 2026-11-13.** Once `torvik_metrics.py`/
`torvik_metrics_w.py` auto-create a freshman's real `players`/`w_players`
row (the fix above), that player shows up in `board.returningPlayers` with
real stats — but `team_freshmen`/`w_team_freshmen` (the admin-curated
pre-season placeholder table) never gets cleaned up once the real pipeline
catches up to a given freshman, so `AppPage.jsx`'s `rosterPlayers` memo
rendered the *same player twice*: once correctly under "Returning" (or
whatever retention status) with real PPG/RPG/APG/NIL, and again as a
blank, read-only "Official FR" row (`—` stats, `$0` NIL) from the stale
`team_freshmen` entry. Fixed by excluding any `teamFreshmen` entry whose
name already appears in `board.returningPlayers` before building
`officialFresh` — matched by name alone (lowercased, trimmed), not name+team,
since both lists are already scoped to the one team being viewed. Same fix
in both `src/pages/AppPage.jsx` and `src/pages/womens/AppPage.jsx` (this is
a genuinely forked page per the fork-model table above, so the dedup logic
had to be ported, not shared). `team_freshmen`/`w_team_freshmen` rows
themselves are left untouched — an admin still owns clearing those out
manually if they want the placeholder gone entirely; this just stops it
from rendering a second time once a real row exists.

---

## Season rollover: clearing the board vs. the Time Machine archive

There's no season dimension on the live tables — `players`/`w_players` and
`vw_players`/`vw_w_players` are just "current state," continuously
overwritten by the nightly Torvik pipeline. The season-specific state that
needs resetting at rollover is `player_status` (returning/graduating/
transferring/declared/drafted), `portal_transfers`/`w_portal_transfers`, and
`on_board` — a boolean on `players`/`w_players` (`supabase/add_on_board_column.sql`)
that `vw_players`/`vw_w_players` filter on (`supabase/add_on_board_to_views.sql`).
`on_board` is what actually empties the board — clearing `player_status` alone
only resets admin/portal metadata, the row (and everything it shows) still
renders everywhere else that reads the view.

Deliberately a flag, not a delete and not a separate join table: deleting the
row would break `torvik_metrics.py`'s (name, team) matching next season and
lose espn_id/archetype work; a join table (e.g. `season_rosters(player_id,
season_year, on_board)`) would just duplicate what `season_board_archive`
already tracks — two places that can answer "was this player on the board in
season X" is worse than one. A player is on the board or not, right now,
singular — that's a 1:1 attribute of the row, which is what a column is for.
Every write path that creates or updates a `players`/`w_players` row for a
new season (`scraper_to_supabase.py`, `import_portal.py`, `torvik_metrics.py`
/ `torvik_metrics_w.py`, `import_w_torvik.py`) sets `on_board = true` — a
player reappears exactly when the new season's pipeline actually confirms
them, not before. Anyone it never touches (graduated, drafted, left) just
stays off the board, no cleanup step needed.

`archive_season.py` snapshots the live board (stats, archetypes, tags,
transfer status/destination, NIL — everything a board row shows, not just
bare Torvik metrics) into `season_board_archive`/`w_season_board_archive`
(see `supabase/season_board_archive.sql`) before anything gets cleared.
Archiving is always safe to re-run (idempotent upsert). Actually clearing
the live board (`--reset-live`: sets `on_board = false` for everyone, clears
`player_status`, deletes that season's `portal_transfers`) is separate,
explicit, and requires typing the season year to confirm — it is not
reversible from the script itself, the archive it just wrote is the only
copy of what gets cleared.

This is a different table from `historical_stats` (`supabase/historical.sql`)
on purpose: `historical_stats` is a deliberately bare, stats-only archive
with no portal/archetype/tag data, isolated from the live app by design, and
pre-dates all of that being tracked. Don't try to unify them — `season_board_archive`
covers 2026+ (when this mechanism was introduced); `historical_stats` covers
2009–2025 and nothing more will ever be collected for those seasons.

**Time Machine (`HistoricalPage.jsx`) is a thin wrapper, not a parallel
implementation.** For an archived (2026+) season it renders `BoardPage` with
a `season` prop, which switches `BoardPage` into a read-only mode: players
load from the archive table instead of `vw_players`, and every
roster-builder affordance (Shortlist/Roster buttons, the admin
team-switcher, status editing) is hidden. This reuses the real filter/
search/card/table engine instead of hand-duplicating it — don't build a
second copy of that UI here or in any other read-only view; add another
prop to `BoardPage` instead, the same way `season`/`title`/`headerExtra`
were added. Pre-2026 years still render the original bare `historical_stats`
table (`LegacyHistoricalBoard` in the same file) since there's no richer
data to show for them.
