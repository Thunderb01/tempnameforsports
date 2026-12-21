-- ============================================================
-- NIL premium ramp (mid-tier compression, 2026-12-15).
--
-- torvik_metrics.py now prices players on a blend: the pre-revamp base
-- curve for everyone outside the top tier, the full budget-tier value for
-- the top, smoothstep in between (data/nil_budget_tiers.json ->
-- premium_ramp). nil_valuation / open_market_* / nil_cap_share hold that
-- compressed price.
--
-- players.nil_rating_value = the UNCOMPRESSED budget-tier value (what
-- nil_valuation was before the ramp). The frontend uses
-- nil_rating_value / nil_valuation to put OVR, projected-tier labels and
-- team-score market terms back on the scale they had before the ramp, so
-- compressing a mid-tier player's price doesn't also drop their OVR.
-- See ratingScaleFor() in src/lib/nilBudget.js.
--
-- Men's only -- torvik_metrics_w.py has no budget tiers or ramp.
--
-- ORDER MATTERS. Run this, AND the manual view step below, BEFORE the next
-- torvik_metrics.py run. The pipeline probes players.nil_rating_value AND
-- vw_players.nil_rating_value and keeps writing UNCOMPRESSED values (exactly
-- as before) until both exist, so running the pipeline first is safe -- it
-- just doesn't compress anything yet.
-- Safe to run more than once.
-- ============================================================

alter table public.players add column if not exists nil_rating_value numeric;

-- Time Machine: archive the rating value too, so an archived 2027+ season
-- keeps the same OVR it had live. archive_season.py only writes this column
-- when the view row carries it.
alter table public.season_board_archive add column if not exists nil_rating_value numeric;

-- ============================================================
-- MANUAL STEP -- expose it on vw_players.
-- Same procedure as add_nil_cap_share.sql (the live view definition has
-- drifted from the repo copies, so don't recreate it from a repo file):
-- Supabase Studio -> Database -> Views -> vw_players -> copy its current
-- definition, append
--     , p.nil_rating_value
-- as the LAST item in the SELECT list (right before FROM), keep the
-- `WHERE p.on_board = true` filter, and run the CREATE OR REPLACE VIEW.
-- It must go LAST: CREATE OR REPLACE VIEW only allows appending columns
-- (inserting mid-list fails with ERROR 42P16).
-- Then: notify pgrst, 'reload schema';
-- ============================================================
