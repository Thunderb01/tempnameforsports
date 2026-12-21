-- ============================================================
-- OVR by high-major-equivalent value (option B, 2026-12-15).
--
-- players.nil_ovr_value = what the player's NIL performance score and
-- boosts would be worth on the HIGH-MAJOR curve, times their tier's
-- ovr_level_factor (data/nil_budget_tiers.json: HM 1.0, HMM 0.85, MM 0.70,
-- LM 0.55). OVR (overallFor in src/lib/display.js) is rated on this instead
-- of the player's own tier's dollar ceiling, so a mid-major star is no
-- longer capped at ~87. HM rows equal nil_rating_value, so HM OVRs don't
-- move. Dollars, tier labels and team scores are unaffected.
--
-- Written by torvik_metrics.py (probes players + vw_players for it and
-- skips it until both exist; the site keeps rating OVR on nil_rating_value
-- until then). Men's only. Safe to run more than once.
-- ============================================================

alter table public.players add column if not exists nil_ovr_value numeric;
alter table public.season_board_archive add column if not exists nil_ovr_value numeric;

-- ============================================================
-- MANUAL STEP -- expose it on vw_players, same procedure as
-- add_nil_rating_value.sql: copy the live definition
-- (select pg_get_viewdef('vw_players', true);), append
--     , p.nil_ovr_value
-- as the LAST item in the SELECT list, CREATE OR REPLACE VIEW, then
--     notify pgrst, 'reload schema';
-- ============================================================
