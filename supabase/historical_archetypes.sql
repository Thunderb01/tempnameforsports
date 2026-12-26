-- ============================================================
-- Play-by-play shot data + archetypes for past seasons (Time Machine).
-- Run once in: Supabase dashboard -> SQL Editor. Safe to re-run.
--
-- Only adds empty columns to historical_stats. archetype_past_seasons.py fills
-- them. 2026 lives in season_board_archive, which already has its columns.
-- ============================================================

alter table public.historical_stats
  -- Share of made shots that were assisted (0-1). Null = no makes there.
  add column if not exists assisted_pct_rim   numeric,
  add column if not exists assisted_pct_mid   numeric,
  add column if not exists assisted_pct_three numeric,
  add column if not exists shot_difficulty    numeric,
  -- Same meaning as on player_stats (archetypes_v2.sql).
  add column if not exists archetype          text,     -- label, incl. "Elite "
  add column if not exists archetype_base     text,     -- never prefixed
  add column if not exists archetype_elite    boolean,
  add column if not exists archetype_group    text,     -- guard | wing | forward | big
  add column if not exists archetype_inputs   jsonb;    -- what the label was decided from

create index if not exists historical_stats_year_archetype_idx
  on public.historical_stats (year, archetype_base);

notify pgrst, 'reload schema';
