import { createRosterBoardHook } from "./useRosterBoard";

const WOMENS_CONFIG = {
  sport:                      "women",
  vwPlayersTable:             "vw_w_players",
  teamPlayersTable:           "w_team_players",
  internationalPlayersTable:  "w_international_players",
  freshmanTiersTable:         "w_freshman_tiers",
  teamFreshmenTable:          "w_team_freshmen",
  customRosterPlayersTable:   "w_custom_roster_players",
  storageKeyPrefix:           "bp_w_roster_builder",
  legacyKeys:                 [],
  sessionBoardKey:            "bp_w_board_cache",
  sessionBoardVer:            23, // 20→21: tags/archetype fields in the shared shape, always empty for women's (men's 40→41). 19→20: conf from the team table (37→38). 18→19: see useRosterBoard.js MENS_CONFIG comment (32→33: added nilOvrValue to the per-player shape; always null for women's, but the shared factory's shape changed). 17→18: nilRatingValue (30→31). 16→17: overall/nilValuationOverall (21→22). 21→22: run_season_pipeline.py (2026-12-30) -- data refresh, no other invalidation path. 22→23: women's ratings adjusted for level of competition, ESPN position groups and archetypes saved (2026-12-30) -- data refresh, no other invalidation path.
};

const _womens = createRosterBoardHook(WOMENS_CONFIG);
export const useWomensRosterBoard = _womens.useBoard;
export const useBoardList         = _womens.useBoardList;
export const loadBoard            = _womens.loadBoard;
export const clearBoardCache      = _womens.clearBoardCache;
