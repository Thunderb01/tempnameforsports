-- ============================================================
-- Lets Player Finder match players from archived seasons (2026 on).
-- Run once in: Supabase dashboard -> SQL Editor. Safe to re-run.
--
-- Adds one empty column and two indexes. Fill the column with:
--   python archetype_past_seasons.py --year 2026 --write
-- historical_stats (2010-2025) already has this column.
-- ============================================================

alter table public.season_board_archive
  add column if not exists archetype_inputs jsonb;   -- same meaning as on player_stats

create index if not exists season_board_archive_torvik_pid_idx
  on public.season_board_archive (torvik_pid);

-- Player Finder, player cards and the pipeline all read player_stats one season
-- at a time, ordered by id. Without this Postgres walks every season to do it.
create index if not exists player_stats_season_id_idx
  on public.player_stats (calendar_year, id);

notify pgrst, 'reload schema';
