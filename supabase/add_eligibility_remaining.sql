-- ============================================================
-- players.eligibility_remaining — seasons of eligibility left after the
-- current one, under the 5-year rule. Filled by compute_eligibility_remaining.py.
-- Run in the Supabase SQL Editor. Safe to re-run (idempotent).
--
-- Only set for players whose FIRST season in our Torvik data (2009-present)
-- has them listed as a freshman. Everyone else (JUCO/non-D1/international
-- arrivals, rows with no torvik_pid) stays NULL = unknown.
--
-- Deliberately a NEW column, not the existing eligibility_years: that one is
-- class-based (Sr = 1) and the roster builder treats eligibility_years = 1 as
-- "graduating" (useRosterBoard.js). Writing the 5-year numbers into it would
-- silently change who the roster builder marks as leaving.
--
-- Not added to vw_players: nothing on the site reads it yet. Exposing it later
-- (e.g. as a Sort by option) means recreating the view and bumping
-- sessionBoardVer (CLAUDE.md "State that's local vs. shared").
-- ============================================================

alter table public.players add column if not exists eligibility_remaining integer;

comment on column public.players.eligibility_remaining is
  'Seasons left after the current one (5 seasons total; every season with a game in the Torvik data counts, the current season always counts). NULL unless the player''s first season in our data was as a freshman. Set by compute_eligibility_remaining.py.';
