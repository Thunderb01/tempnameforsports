import { archetypeFromRow } from "@/lib/archetypeDisplay";
import { useState, useEffect, useCallback, useMemo, useSyncExternalStore } from "react";
import { supabase } from "@/lib/supabase";
import { money } from "@/lib/display";
import {
  POSITIONS, DEFAULT_STARTER_COUNTS, expandPosition,
  assignToPositions, computeOptimalLineup, slotWeight,
} from "@/lib/positions";
import { getCanonicalTeamName, getTeamConference } from "@/lib/teamLookup";
import { PLAYER_STATUS_TO_RETENTION, LEAVING_RETENTION_STATUSES } from "@/lib/playerStatus";
import { MAX_PLAYER_SHARE, HM_RATING_CEILING, LEGACY_PLAYER_CEILING, valueForTeamBudget, teamBudgetForConference, currentTeamBudget, nilFieldsFromRow, ratingDollars } from "@/lib/nilBudget";
import { levelFieldsFromRow } from "@/lib/projectedLevel";
import { traitFieldsFromRow } from "@/lib/traitFilters";
import { shotMetricsFromRow } from "@/lib/skillMetrics";
import { readBoard, writeBoard, deleteBoard, onClearSavedBoards } from "@/lib/boardStore";
import { STATUS_COLUMNS, isFresh, loadPages, mergeStatuses } from "@/lib/boardLoad";

// Roster-builder localStorage state shape (settings/roster/statusById/
// retentionById/nilById/removedIncomings/intlPlayers) is identical across
// sports and hasn't changed in this migration, so it stays one shared version.
const STORAGE_VERSION = 15; // bump this whenever the state shape changes

/** View rows as the player objects every page uses, commits already moved to their new team. */
function playersFromRows(rows, sport) {
  const players = rows.map(row => ({
    id:             row.id,
    source:         row.source ?? "program",
    name:           row.name,
    team:           row.current_team,
    // The view's conference column is empty for current-season rows, so the
    // team table is the source; it also picks up realignment immediately.
    conf:           getTeamConference(row.current_team) ?? row.conference ?? null,
    pos:            row.primary_position,
    positions:      row.positions ?? null,
    year:           row.year,
    height:            row.height            ?? null,
    hometown:          row.hometown          ?? null,
    espn_id:           row.espn_id           ?? null,
    eligibility_years: row.eligibility_years ?? null,
    ...nilFieldsFromRow(row, sport),
    ...levelFieldsFromRow(row),
    archetype:         archetypeFromRow(row),
    ...traitFieldsFromRow(row),
    player_status:      row.player_status      ?? null,
    transfer_status:    row.transfer_status    ?? null,
    transfer_from_team: row.transfer_from_team ?? null,
    transfer_to_team:   row.transfer_to_team   ?? null,
    stats: {
      ppg:         row.ppg,
      rpg:         row.rpg,
      apg:         row.apg,
      usg:         row.usg,
      ast_tov:     row.ast_tov,
      fg_pct:      row.fg_pct,
      "3p_pct":    row["3p_pct"],
      ft_pct:      row.ft_pct,
      sei:         row.sei,
      ath:         row.ath,
      ris:         row.ris,
      dds:         row.dds,
      cdi:         row.cdi,
      ...shotMetricsFromRow(row),
      calendar_year: row.calendar_year,
    },
    // Multi-season blend (see CLAUDE.md's "Overall (multi-season) rating")
    // -- a separate number from the current-season `stats` above, computed
    // by torvik_metrics.py/torvik_metrics_w.py and stored on players/
    // w_players directly. null on any row the pipeline hasn't recomputed
    // since the *_overall columns were added.
    overall: {
      sei: row.sei_overall,
      ath: row.ath_overall,
      ris: row.ris_overall,
      dds: row.dds_overall,
      cdi: row.cdi_overall,
    },
    nilValuationOverall: row.nil_valuation_overall ?? null,
  }));

  // Reassign committed transfers to their destination team for scoring
  // purposes. Without this, a player committed to Texas but still shown
  // under his old school counts toward the old school's roster strength,
  // not Texas's — so every team's static score systematically misses
  // their incoming class. player_status/transfer_status/transfer_to_team
  // are now inline on the row itself (vw_players/vw_w_players were
  // extended to expose them) — no second portal_transfers query needed.
  players.forEach(p => {
    // Require player_status === "transferring" too — transfer_status can
    // be stale/leftover for a player who has since declared, graduated,
    // or otherwise moved off "transferring" (e.g. a bulk backfill that
    // only guarded player_status against clobbering, not transfer_status).
    if (p.player_status === "transferring" && p.transfer_status === "committed" && p.transfer_to_team) {
      p._original_team = p.team;
      p._original_conf = p.conf;
      p.team           = p.transfer_to_team;
      p._committed_to  = p.transfer_to_team;
      // Conference must follow the new team — otherwise the card shows the
      // destination school next to the old school's conference.
      p.conf           = getTeamConference(p.transfer_to_team) ?? null;
    }
  });
  return players;
}

/**
 * Factory producing one fully independent roster-board hook per sport.
 * Was two 900-line byte-for-byte-identical files (useRosterBoard.js /
 * useWomensRosterBoard.js, differing only in table/storage-key names) —
 * merged here since CLAUDE.md's men's/women's fork exists for scoring
 * divergence, not for hooks with zero business-logic difference.
 *
 * Each call creates its own closure-scoped module caches (_list,
 * _rosterCache, _incomingCache) so the men's and women's instances never
 * share state, exactly as the two separate files never did.
 */
export function createRosterBoardHook(cfg) {
  // Per-player dollar ceiling this sport's valuations are computed under
  // (see valueCeilingFor in src/lib/nilBudget.js).
  const MARKET_SCORE_SCALE = LEGACY_PLAYER_CEILING / (cfg.valueCeiling ?? LEGACY_PLAYER_CEILING);

  // ── The player list ───────────────────────────────────────────────────────
  // One copy per sport, shared by every page. Stats and prices come from the copy
  // saved in the browser for up to a day (boardStore.js); portal status is checked
  // on every visit, because that's what coaches need to be current.
  let _list = { players: [], status: "idle", updatedAt: null };   // status: idle | loading | loaded | failed
  let _loading = null;   // the load in flight, if any
  let _epoch = 0;        // goes up when the list is thrown away, so a slower load can't bring it back
  const _subscribers = new Set();

  function setList(patch) {
    _list = { ..._list, ...patch };
    _subscribers.forEach(fn => fn());
  }
  const subscribe = fn => { _subscribers.add(fn); return () => _subscribers.delete(fn); };
  const useBoardList = () => useSyncExternalStore(subscribe, () => _list);

  async function download(epoch) {
    const rows = await loadPages((from, to) => supabase
      .from(cfg.vwPlayersTable).select("*").order("name").order("id").range(from, to));
    if (epoch !== _epoch) return;
    const ts = Date.now();
    setList({ players: playersFromRows(rows, cfg.sport), status: "loaded", updatedAt: ts });
    if (rows.length) writeBoard(cfg.sessionBoardKey, { rows, ts, v: cfg.sessionBoardVer });
  }

  // Runs after the saved list is already on screen, so a slow check never holds it up.
  async function refreshStatuses(rows, epoch) {
    try {
      const statuses = await loadPages((from, to) => supabase
        .from(cfg.vwPlayersTable).select(["id", ...STATUS_COLUMNS].join(","))
        .not("player_status", "is", null).order("id").range(from, to), { parallel: 1 });
      if (epoch !== _epoch) return;
      const merged = mergeStatuses(rows, statuses);
      if (merged.unknown) await download(epoch);   // someone new was added since the list was saved
      else if (merged.changed) setList({ players: playersFromRows(merged.rows, cfg.sport) });
    } catch (err) { console.error("portal status check:", err); }   // the saved statuses stay
  }

  /** Loads the list if it isn't already. fresh = skip the saved copy. Resolves true if there's a list to show. */
  async function loadBoard({ fresh = false } = {}) {
    if (_loading) {   // pages ask again when the team or user resolves: share the answer
      await _loading;
      if (!fresh) return _list.status === "loaded";
    }
    if (_list.status === "loaded" && !fresh) return true;
    _loading ??= (async () => {
      const epoch = _epoch, had = _list;
      setList({ status: "loading" });
      try {
        const saved = fresh ? null : await readBoard(cfg.sessionBoardKey);
        if (epoch !== _epoch) return;
        if (isFresh(saved, cfg.sessionBoardVer)) {
          setList({ players: playersFromRows(saved.rows, cfg.sport), status: "loaded", updatedAt: saved.ts });
          refreshStatuses(saved.rows, epoch);
        } else await download(epoch);
      } catch (err) {
        console.error("players fetch:", err);
        if (epoch === _epoch) setList({ ...had, status: "failed" });   // a failed refresh keeps the old list
      }
    })().finally(() => { _loading = null; });
    await _loading;
    return _list.status === "loaded";
  }

  // Admin writes that change what's on the board must call this, or the admin's
  // own browser keeps showing its saved copy.
  function clearBoardCache() {
    _epoch++;
    setList({ players: [], status: "idle", updatedAt: null });
    return deleteBoard(cfg.sessionBoardKey);
  }
  onClearSavedBoards(() => { _epoch++; setList({ players: [], status: "idle", updatedAt: null }); });

  const _rosterCache   = {}; // keyed by teamName
  const _incomingCache = {}; // keyed by teamName

  // Each (user, team) pair gets its own slot so switching teams loads the right
  // roster and edits to one team don't bleed into another.
  function storageKey(team, userId) {
    const u = userId || "anon";
    const t = (team || "no_team").replace(/[^a-zA-Z0-9]/g, "_");
    return `${cfg.storageKeyPrefix}_v${STORAGE_VERSION}_${u}_${t}`;
  }

  // One-time cleanup of older single-key-per-user blobs (they conflated teams).
  function purgeOldUserKey(userId) {
    if (!userId) return;
    const old = `${cfg.storageKeyPrefix}_${userId}`;
    if (localStorage.getItem(old)) localStorage.removeItem(old);
  }

  function loadLocal(team, userId) {
    try {
      cfg.legacyKeys.forEach(k => localStorage.removeItem(k));
      purgeOldUserKey(userId);
      const key = storageKey(team, userId);
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed._version !== STORAGE_VERSION) {
        localStorage.removeItem(key); // stale schema — discard
        return null;
      }
      // Builds saved on the retired $20M high-major default move to today's.
      if (cfg.migrateNilBudget && parsed.settings) {
        parsed.settings = { ...parsed.settings, nilTotal: cfg.migrateNilBudget(parsed.settings.nilTotal, team) };
      }
      return { ...parsed, board: [] };
    } catch { return null; }
  }

  function saveLocal(state, team, userId) {
    localStorage.setItem(
      storageKey(team, userId),
      JSON.stringify({ ...state, _team: team, _version: STORAGE_VERSION }),
    );
  }

  function defaultState(team = "") {
    return {
      settings: { program: team, scholarships: 15, nilTotal: cfg.defaultNilBudget?.(team) ?? 4500000, maxPct: MAX_PLAYER_SHARE },
      board:            [],
      shortlistIds:     [],
      roster:           [],   // [{ id, nilOffer, source? }]    source: "portal" (default) | "intl"
      statusById:       {},
      retentionById:    {},
      nilById:          {},   // returning player NIL valuations { [playerId]: number }
      nilAutoById:      {},   // the auto-filled value in nilById, so un-edited ones follow the latest prices
      removedIncomings: [],   // incoming-transfer IDs the user explicitly removed (auto-add will skip)
      sandbox:          {},   // the Sandbox's choices: { plan ("now" or none = rebuilding), spots, role, custom, lineups: { [plan]: [playerId|null] }, wants: { [plan]: { [holder id or place]: archetypes } }, pending }
      intlPlayers:      {},   // cached international_players objects keyed by id (so they survive reloads without a fetch)
    };
  }

  // Map an international_players row to the same shape the rest of the app uses,
  // while preserving the original intl-specific fields so the IntlPlayerModal can
  // render directly from this object without a refetch.
  //
  // BTP metric mapping rationale: translation_grade is the overall composite, so
  // it feeds sei (the dominant slot at 50% weight). Direct intl metrics fill the
  // slots they best correspond to. For slots without a direct proxy (ath, ris),
  // we default to 50 (median) NOT to translation_grade — copying TG into every
  // slot was inflating intl player scores ~70% above what they should be.
  function mapIntlPlayer(p) {
    const m  = p.metrics || {};
    const tg = m.translation_grade ?? 0;
    return {
      id:               p.id,
      source:           "intl",
      name:             p.name,
      team:             p.league,            // league shown where "team" usually goes
      conf:             null,
      // International rows already store the five-position vocabulary, so keep
      // it verbatim rather than collapsing to a three-bucket label as before.
      pos:              p.primary_position ?? null,
      positions:        expandPosition(p.primary_position),
      year:             p.recruiting_class ? `'${String(p.recruiting_class).slice(-2)}` : "Intl",
      height:           p.height           ?? null,
      hometown:         p.country_of_origin ?? null,
      espn_id:          null,
      eligibility_years: null,
      marketLow:        0,
      marketHigh:       0,
      nilValuation:     0,
      archetype:        null,
      player_status:    null,
      competition_tier: p.competition_tier  ?? null,
      stats: {
        sei: tg,                                                // primary scoring projection
        ath: 50,                                                // no intl proxy → assume median
        ris: m.winning_impact      ?? 50,                       // closest intl analog
        dds: m.defensive_score     ?? 50,                       // direct match
        cdi: m.offensive_footprint ?? 50,                       // creation / usage proxy
      },
      // ── Fields preserved verbatim from the international_players row so the
      //    IntlPlayerModal can render off this object directly.
      league:            p.league,
      primary_position:  p.primary_position,
      age:               p.age,
      country_of_origin: p.country_of_origin,
      recruiting_class:  p.recruiting_class,
      profile_url:       p.profile_url,
      metrics:           m,
      scouting_notes:    p.scouting_notes,
      film_url:          p.film_url,
      agent_name:        p.agent_name,
      agent_contact:     p.agent_contact,
      player_status:     p.player_status,
      committed_team:    p.committed_team,
      us_interest_level: p.us_interest_level,
      projected_tier:    p.projected_tier,
    };
  }

  /**
   * All roster-builder state in one hook.
   * Components just call the returned actions — no state management needed inline.
   */
  function useBoard(team, userId) {
    const [build, _setState] = useState(() => {
      const saved = loadLocal(team, userId);
      return saved ?? defaultState(team);
    });
    const list  = useBoardList();
    const state = useMemo(() => ({ ...build, board: list.players }), [build, list.players]);

    // When team or userId resolves (e.g. auth finishes) OR the team changes,
    // reload that team's saved roster — or fully reset to defaults if none.
    // Previously this only patched `settings.program`, which left the prior
    // team's roster, retention, intl cache, etc. in memory after switching.
    useEffect(() => {
      if (!team && !userId) return;
      const saved = loadLocal(team, userId);
      _setState(saved ?? defaultState(team));
      // Clear the non-state caches that don't belong to the new team. They'll
      // refill when loadReturningRoster / loadCustomPlayers run for the new team.
      setReturningPlayers([]);
      setIncomingTransfers([]);
      setCustomPlayers([]);
    }, [team, userId]);

    function setState(updater) {
      _setState(prev => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        saveLocal(next, team, userId);
        return next;
      });
    }

    // ── Returning roster ────────────────────────────────────────────────────────

    const [returningPlayers,  setReturningPlayers]  = useState([]);
    const [incomingTransfers, setIncomingTransfers] = useState([]);

    const loadReturningRoster = useCallback(async (teamName) => {
      if (!teamName) return;

      // Use cached players if available, otherwise fetch
      let returning;
      if (_rosterCache[teamName]) {
        returning = _rosterCache[teamName];
        setReturningPlayers(returning);
      } else {
        const { data: teamData, error: teamError } = await supabase
          .from(cfg.teamPlayersTable)
          .select("player_id")
          .eq("team", teamName);

        if (teamError) { console.error("team_players fetch:", teamError); return; }
        const ids = (teamData || []).map(r => r.player_id);
        if (ids.length === 0) {
          _rosterCache[teamName] = [];
          setReturningPlayers([]);
          return;
        }

        const { data, error } = await supabase
          .from(cfg.vwPlayersTable)
          .select("*")
          .in("id", ids);

        if (error) { console.error("vw_players roster fetch:", error); return; }

        returning = (data || [])
          .map(row => ({
            ...row,
            team:              row.current_team,
            conf:              getTeamConference(row.current_team) ?? row.conference ?? null,
            pos:               row.primary_position,
            espn_id:           row.espn_id           ?? null,
            eligibility_years: row.eligibility_years ?? null,
            ...nilFieldsFromRow(row, cfg.sport),
            ...levelFieldsFromRow(row),
            archetype: archetypeFromRow(row),
            stats: {
              ppg: row.ppg, rpg: row.rpg, apg: row.apg, usg: row.usg,
              ast_tov: row.ast_tov, fg_pct: row.fg_pct, "3p_pct": row["3p_pct"],
              ft_pct: row.ft_pct, sei: row.sei, ath: row.ath,
              ris: row.ris, dds: row.dds, cdi: row.cdi,
              ...shotMetricsFromRow(row),
              calendar_year: row.calendar_year,
            },
            overall: {
              sei: row.sei_overall, ath: row.ath_overall, ris: row.ris_overall,
              dds: row.dds_overall, cdi: row.cdi_overall,
            },
            nilValuationOverall: row.nil_valuation_overall ?? null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));

        _rosterCache[teamName] = returning;
        setReturningPlayers(returning);
      }

      const returningIdSet = new Set(returning.map(p => p.id));

      // Incoming transfers: players committed to this team, not already on
      // it. transfer_status/transfer_to_team now live inline on
      // vw_players/vw_w_players, so one query gets both the id list AND full
      // player data — previously this was two separate round-trips (ids from
      // portal_transfers, then a join back to vw_players for full data).
      let incomingMapped = [];
      if (_incomingCache[teamName]) {
        incomingMapped = _incomingCache[teamName];
        setIncomingTransfers(incomingMapped);
      } else {
        const { data: incomingFull } = await supabase
          .from(cfg.vwPlayersTable)
          .select("*")
          .eq("player_status", "transferring")
          .eq("transfer_status", "committed")
          .ilike("transfer_to_team", teamName);

        incomingMapped = (incomingFull || [])
          .filter(row => !returningIdSet.has(row.id))
          .map(row => ({
            id:             row.id,
            name:           row.name,
            team:           row.current_team,
            conf:           getTeamConference(row.current_team) ?? row.conference ?? null,
            pos:            row.primary_position,
            positions:      row.positions ?? null,
            year:           row.year,
            height:         row.height   ?? null,
            hometown:       row.hometown ?? null,
            espn_id:        row.espn_id  ?? null,
            ...nilFieldsFromRow(row, cfg.sport),
            ...levelFieldsFromRow(row),
            archetype:      archetypeFromRow(row),
            stats: {
              ppg: row.ppg, rpg: row.rpg, apg: row.apg, usg: row.usg,
              sei: row.sei, ath: row.ath, ris: row.ris, dds: row.dds, cdi: row.cdi,
              ...shotMetricsFromRow(row),
            },
            overall: {
              sei: row.sei_overall, ath: row.ath_overall, ris: row.ris_overall,
              dds: row.dds_overall, cdi: row.cdi_overall,
            },
            nilValuationOverall: row.nil_valuation_overall ?? null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        _incomingCache[teamName] = incomingMapped;
        setIncomingTransfers(incomingMapped);
      }

      // Auto-add incoming transfers to the roster. They're already committed to this
      // team, so requiring a manual "+ Roster" click was redundant. We respect
      // `removedIncomings` so a user-driven removal sticks across reloads.
      if (incomingMapped.length > 0) {
        setState(s => {
          const existing = new Set(s.roster.map(r => r.id));
          const removed  = new Set(s.removedIncomings || []);
          const toAdd    = incomingMapped
            .filter(p => !existing.has(p.id) && !removed.has(p.id))
            .map(p => ({ id: p.id, nilOffer: 0 }));
          if (toAdd.length === 0) return s;
          return { ...s, roster: [...toAdd, ...s.roster] };
        });
      }

      // ── International players committed to this team ───────────────────────
      // Mirrors the portal-transfer auto-add above: any international_players row
      // with player_status in ("committed", "signed") AND committed_team matching
      // this team gets auto-added to the roster as a source="intl" entry.
      try {
        const { data: intlCommitted } = await supabase
          .from(cfg.internationalPlayersTable)
          .select("*")
          .ilike("committed_team", teamName)
          .in("player_status", ["committed", "signed"]);

        const mappedIntl = (intlCommitted || []).map(mapIntlPlayer);
        if (mappedIntl.length > 0) {
          setState(s => {
            const existing = new Set(s.roster.map(r => r.id));
            const removed  = new Set(s.removedIncomings || []);
            const toAdd    = mappedIntl.filter(p => !existing.has(p.id) && !removed.has(p.id));
            if (toAdd.length === 0) return s;
            const newIntlCache = { ...(s.intlPlayers || {}) };
            toAdd.forEach(p => { newIntlCache[p.id] = p; });
            return {
              ...s,
              intlPlayers: newIntlCache,
              roster: [
                ...toAdd.map(p => ({ id: p.id, nilOffer: 0, source: "intl" })),
                ...s.roster,
              ],
            };
          });
        }
      } catch (e) {
        console.warn("intl committed-roster fetch failed:", e);
      }

      // Map player_id → portal retention bucket, derived from the inline
      // transfer_status already present on each returning player's row:
      //   uncommitted = still in portal looking
      //   committed   = already committed to a new school (show as transferred)
      const portalRetentionMap = {};
      returning.forEach(p => {
        if (p.player_status === "transferring" && p.transfer_status && p.transfer_status !== "withdrawn") {
          portalRetentionMap[p.id] = p.transfer_status === "committed" ? "transferred" : "entering_portal";
        }
      });

      // Admin-set player_status → retention value mapping (also inline now)
      const adminStatusMap = {};
      returning.forEach(p => {
        const mapped = PLAYER_STATUS_TO_RETENTION[p.player_status];
        if (mapped) adminStatusMap[p.id] = mapped;
      });

      // Fallback label list for players whose eligibility_years isn't set yet
      const GRADUATING_LABELS = ["Sr", "RS Sr", "Grad", "5th Year", "Senior", "RS Senior", "Graduate", "SR", "GR"];
      setState(s => {
        const portalRetention  = {};  // always overrides saved state
        const defaultRetention = {};  // only fills missing entries
        const autoNil = {};
        returning.forEach(p => {
          if (portalRetentionMap[p.id]) {
            portalRetention[p.id] = portalRetentionMap[p.id]; // always wins
          } else if (!s.retentionById[p.id]) {
            // eligibility_years === 1 is authoritative; fall back to label matching
            const isGraduating = p.eligibility_years === 1
              || (!p.eligibility_years && GRADUATING_LABELS.includes(p.year));
            defaultRetention[p.id] = adminStatusMap[p.id] ?? (isGraduating ? "graduating" : "returning");
          }
          // Fill blanks, and refresh any value nobody has edited since it was
          // auto-filled, so a pipeline run reaches existing builds too.
          // Builds from before nilAutoById existed don't record which values
          // were auto-filled: those were exact dollars (632316), typed ones are
          // round, so a value that isn't a multiple of $1,000 counts as auto.
          const saved = s.nilById[p.id];
          const untouched = !saved || (s.nilAutoById ? saved === s.nilAutoById[p.id] : saved % 1000 !== 0);
          if (untouched && p.nilValuation > 0) {
            // Priced against this team's own budget when the player has a
            // stored budget share; otherwise their pipeline valuation.
            autoNil[p.id] = valueForTeamBudget(p, s.settings.nilTotal, s.settings.maxPct)
              ?? Math.round(p.nilValuation);
          }
        });
        return {
          ...s,
          retentionById: { ...defaultRetention, ...s.retentionById, ...portalRetention },
          nilById:       { ...s.nilById, ...autoNil },
          nilAutoById:   { ...(s.nilAutoById || {}), ...autoNil },
        };
      });
    }, []);

    // ── Freshman impact tiers (admin-defined; effect = BTP score per freshman) ──
    const [freshmanTiers, setFreshmanTiers] = useState([]);
    useEffect(() => {
      supabase.from(cfg.freshmanTiersTable).select("name, effect, color, sort").order("sort")
        .then(({ data, error }) => { if (!error) setFreshmanTiers(data || []); });
    }, []);

    // ── Official team freshmen (superadmin-added; global, per team) ─────────────
    const [allTeamFreshmenRaw, setAllTeamFreshmenRaw] = useState([]);
    useEffect(() => {
      supabase.from(cfg.teamFreshmenTable).select("id, team, name, pos, tier, recruiting_class, sei, ath, ris, dds, cdi, nil_valuation")
        .then(({ data, error }) => { if (!error) setAllTeamFreshmenRaw(data || []); });
    }, []);

    // Resolve each to a scoreable pseudo-player. If a superadmin gave BTP metrics,
    // they score like a real player (stats + NIL drive btpPlayerScore); otherwise
    // the tier's flat effect is used. NIL valuation is carried for display either way.
    const allTeamFreshmen = useMemo(() => {
      const effectByName = Object.fromEntries(freshmanTiers.map(t => [t.name, Number(t.effect) || 0]));
      return allTeamFreshmenRaw
        .map(f => {
          const hasMetrics = ["sei", "ath", "ris", "dds", "cdi"].some(k => f[k] != null);
          const nil = f.nil_valuation || 0;
          const base = { id: f.id, name: f.name, pos: f.pos, team: f.team, source: "domestic",
                         _isTeamFreshman: true, freshman_tier: f.tier,
                         nilValuation: nil, marketLow: nil, marketHigh: nil };
          if (hasMetrics) {
            return { ...base, stats: { sei: f.sei, ath: f.ath, ris: f.ris, dds: f.dds, cdi: f.cdi } };
          }
          if (f.tier && effectByName[f.tier] != null) return { ...base, _freshmanEffect: effectByName[f.tier] };
          return null;  // no metrics and no resolvable tier → not scoreable
        })
        .filter(Boolean);
    }, [allTeamFreshmenRaw, freshmanTiers]);

    // Subset for the team currently being built (auto-included on the roster).
    const teamFreshmen = useMemo(() => {
      if (!team) return [];
      const canon = getCanonicalTeamName(team);
      return allTeamFreshmen.filter(f => getCanonicalTeamName(f.team) === canon);
    }, [allTeamFreshmen, team]);

    // ── Custom players (freshmen / redshirts) ──────────────────────────────────

    const [customPlayers, setCustomPlayers] = useState([]);

    const loadCustomPlayers = useCallback(async (teamName, uid) => {
      if (!teamName || !uid) return;
      const { data, error } = await supabase
        .from(cfg.customRosterPlayersTable)
        .select("*")
        .eq("team", teamName)
        .eq("user_id", uid)
        .order("created_at");
      if (error) { console.error("custom_roster_players fetch:", error); return; }
      setCustomPlayers(data || []);
    }, []);

    async function addCustomPlayer({ name, nil_offer = 0, pos = "", year_label = "FR", freshman_tier = null }, teamName, uid) {
      if (!name.trim() || !teamName || !uid) return;
      const { data, error } = await supabase
        .from(cfg.customRosterPlayersTable)
        .insert({ name: name.trim(), nil_offer: Number(nil_offer) || 0, pos, year_label, freshman_tier: freshman_tier || null, team: teamName, user_id: uid })
        .select()
        .single();
      if (error) { console.error("add custom player:", error); return; }
      setCustomPlayers(prev => [...prev, data]);
    }

    async function removeCustomPlayer(id) {
      const { error } = await supabase.from(cfg.customRosterPlayersTable).delete().eq("id", id);
      if (error) { console.error("remove custom player:", error); return; }
      setCustomPlayers(prev => prev.filter(p => p.id !== id));
    }

    // Updates local state immediately (fast), call persistCustomPlayerNil onBlur to save to DB
    function updateCustomPlayerNil(id, nil_offer) {
      const val = Math.max(0, Number(nil_offer) || 0);
      setCustomPlayers(prev => prev.map(p => p.id === id ? { ...p, nil_offer: val } : p));
    }

    async function persistCustomPlayerNil(id, nil_offer) {
      const val = Math.max(0, Number(nil_offer) || 0);
      const { error } = await supabase.from(cfg.customRosterPlayersTable).update({ nil_offer: val }).eq("id", id);
      if (error) console.error("persist custom player nil:", error);
    }

    // ── Board actions ───────────────────────────────────────────────────────────

    const _boardById = useMemo(() => new Map(state.board.map(p => [p.id, p])), [state.board]);
    const _intlById  = useMemo(() => new Map(Object.values(state.intlPlayers || {}).map(p => [p.id, p])), [state.intlPlayers]);
    const _rosterIds = useMemo(() => new Set(state.roster.map(r => r.id)), [state.roster]);
    const _shortIds  = useMemo(() => new Set(state.shortlistIds), [state.shortlistIds]);

    const byId     = (id) => _boardById.get(id) ?? _intlById.get(id) ?? null;
    const inRoster = (id) => _rosterIds.has(id);
    const inShort  = (id) => _shortIds.has(id);

    function addToShortlist(id) {
      if (!byId(id) || inShort(id) || inRoster(id)) return;
      setState(s => ({ ...s, shortlistIds: [id, ...s.shortlistIds] }));
    }

    function removeFromShortlist(id) {
      setState(s => ({ ...s, shortlistIds: s.shortlistIds.filter(x => x !== id) }));
    }

    // Starting offer for a newly rostered player: their share of a budget ×
    // THIS team's projected NIL spend (settings.nilTotal), so the same player
    // prices differently for a $15M high-major than a $4.5M low-major. Falls
    // back to the midpoint of their own market range when no share is stored.
    function defaultOffer(p, settings) {
      return valueForTeamBudget(p, settings.nilTotal, settings.maxPct)
        ?? Math.round(((p.marketLow || 0) + (p.marketHigh || 0)) / 2);
    }

    function addToRoster(id) {
      const p = byId(id);
      if (!p || inRoster(id)) return;
      setState(s => ({
        ...s,
        shortlistIds: s.shortlistIds.filter(x => x !== id),
        roster: [{ id, nilOffer: defaultOffer(p, s.settings), source: "portal" }, ...s.roster],
      }));
    }

    /**
     * Add an international player to the roster.
     * Caches the mapped player object in state so it survives reloads without
     * another Supabase fetch.
     */
    function addIntlToRoster(intlRow, nilOffer = 0) {
      if (!intlRow || !intlRow.id || inRoster(intlRow.id)) return;
      const mapped = mapIntlPlayer(intlRow);
      setState(s => ({
        ...s,
        intlPlayers: { ...(s.intlPlayers || {}), [mapped.id]: mapped },
        roster: [{ id: mapped.id, nilOffer: Math.max(0, Number(nilOffer) || 0), source: "intl" }, ...s.roster],
      }));
    }

    function removeFromRoster(id) {
      const isIncoming = incomingTransfers.some(p => p.id === id);
      setState(s => {
        // If this id was an auto-added incoming-transfer OR an auto-added committed
        // international player, record the removal so loadReturningRoster doesn't
        // re-add it on the next page load.
        const entry      = s.roster.find(r => r.id === id);
        const wasIntlAutoAdd = entry?.source === "intl" && !!(s.intlPlayers && s.intlPlayers[id]);
        const shouldPersistRemoval = isIncoming || wasIntlAutoAdd;

        const next = {
          ...s,
          roster: s.roster.filter(r => r.id !== id),
          removedIncomings: shouldPersistRemoval && !(s.removedIncomings || []).includes(id)
            ? [...(s.removedIncomings || []), id]
            : (s.removedIncomings || []),
        };
        // Clean up intl cache when an intl entry is removed
        if (s.intlPlayers && s.intlPlayers[id]) {
          const { [id]: _, ...rest } = s.intlPlayers;
          next.intlPlayers = rest;
        }
        return next;
      });
    }

    function updateOffer(id, nilOffer) {
      setState(s => ({
        ...s,
        roster: s.roster.map(r => r.id === id ? { ...r, nilOffer: Math.max(0, Number(nilOffer)) } : r),
      }));
    }

    function setStatus(id, statusKey) {
      setState(s => {
        const next = { ...s, statusById: { ...s.statusById, [id]: statusKey } };
        if (statusKey === "signed"  && !inRoster(id)) { addToRoster(id); }
        if (statusKey === "passed") {
          next.shortlistIds = next.shortlistIds.filter(x => x !== id);
          next.roster       = next.roster.filter(r => r.id !== id);
        }
        return next;
      });
    }

    function setRetention(id, value) {
      setState(s => ({ ...s, retentionById: { ...s.retentionById, [id]: value } }));
    }

    function updateReturningNil(id, nilValue) {
      setState(s => ({
        ...s,
        nilById: { ...s.nilById, [id]: Math.max(0, Number(nilValue) || 0) },
      }));
    }

    // Restores a saved roster into live state: portal adds + retention statuses
    function loadFromSaved(savedPlayers) {
      const roster        = [];
      const retentionById = {};
      const nilById       = {};
      const statusById    = {};
      const shortlistIds  = [];
      savedPlayers.forEach(p => {
        if (p._status)      statusById[p.id] = p._status;
        if (p._shortlisted) shortlistIds.push(p.id);
        if (p._typeKey === "transfer") {
          roster.push({ id: p.id, nilOffer: p.nilOffer || 0 });
        } else if (p._typeKey === "shortlisted") {
          // shortlisted-only portal players — already added to shortlistIds above
        } else {
          retentionById[p.id] = p._typeKey;
          if (p.nilOffer) nilById[p.id] = p.nilOffer;
        }
      });
      // Empty nilAutoById: a loaded build keeps the prices it was saved with.
      setState(s => ({ ...s, roster, retentionById, nilById, nilAutoById: {}, statusById, shortlistIds }));
    }

    function setSandbox(change) {
      setState(s => ({ ...s, sandbox: { ...s.sandbox, ...change } }));
    }

    function commitSettings(settings) {
      setState(s => ({ ...s, settings }));
    }

    // The Sandbox resets the roster only: the shortlist stays, and committed players it removed come back.
    function reset(teamName, { rosterOnly = false } = {}) {
      setState(s => ({
        ...s,
        ...(rosterOnly ? { removedIncomings: [], sandbox: {} } : { shortlistIds: [] }),
        roster:        [],
        statusById:    {},
        retentionById: {},
      }));
      if (teamName) loadReturningRoster(teamName);
    }

    // ── Calc ────────────────────────────────────────────────────────────────────

    const calc = useMemo(() => {
      const { settings, roster, retentionById, nilById } = state;
      const isGraduating = p => retentionById[p.id] === "graduating";
      const committedReturning = returningPlayers.filter(
        p => !isGraduating(p) && (retentionById[p.id] || "returning") === "returning"
      ).length;
      const customNil          = customPlayers.reduce((sum, p) => sum + (p.nil_offer || 0), 0);
      const incomingNotRostered = incomingTransfers.filter(p => !_rosterIds.has(p.id)).length;
      const totalRoster        = roster.length + committedReturning + customPlayers.length + incomingNotRostered;
      const activeReturning    = returningPlayers.filter(p => !isGraduating(p) && (retentionById[p.id] || "returning") === "returning");
      const returningNil       = activeReturning.reduce((sum, p) => sum + (nilById[p.id] || 0), 0);
      const nilCommitted       = roster.reduce((sum, r) => sum + (r.nilOffer || 0), 0) + returningNil + customNil;
      const nilRemaining       = settings.nilTotal - nilCommitted;
      const scholarshipsRemaining = settings.scholarships - totalRoster;
      const maxPerPlayer       = settings.nilTotal * settings.maxPct;

      // All returners not definitively leaving — includes undecided/portal/returning.
      // LEAVING_RETENTION_STATUSES (shared with AppPage's CMP_LEAVING_STATUSES via
      // src/lib/playerStatus.js) covers both raw player_status values and their
      // retention-mapped forms, keeping the user's pool and the every-team
      // baseline filtering on equivalent sets.
      const activeRosterReturners = returningPlayers.filter(p => !LEAVING_RETENTION_STATUSES.has(retentionById[p.id] || "returning"));

      // Resolve a roster entry against the portal board first, then the intl cache.
      const lookupRosterPlayer = (r) => _boardById.get(r.id) ?? _intlById.get(r.id) ?? null;

      const rosterPlayers      = [
        ...activeReturning,
        ...roster.map(lookupRosterPlayer).filter(Boolean),
        ...incomingTransfers.filter(p => !_rosterIds.has(p.id)),
      ];
      const projectedLow       = rosterPlayers.reduce((sum, p) => sum + (p.marketLow  || 0), 0);
      const projectedHigh      = rosterPlayers.reduce((sum, p) => sum + (p.marketHigh || 0), 0);

      // BTP Roster Score — matches RosterStrengthPanel's static-team scoring:
      // auto-optimal lineup per roster (≥1 per filled position, greedy fill to
      // 5), 1.00 weight for starter slots, 0.20 for the next 3 off the bench,
      // 0.04 for depth. International players excluded.
      //
      // slotWeight / assignToPositions / computeOptimalLineup now come from
      // @/lib/positions — this file used to carry its own copies that had to be
      // kept in sync with AppPage's by hand.
      // Players whose most recent stats are from a prior season (didn't play enough this year)
      // but had meaningful minutes that year get an 80% NIL discount to reflect uncertainty.
      const CURRENT_STATS_YEAR = 2025;  // most recently completed season's calendar_year
      const MIN_PPG_MEANINGFUL  = 5;    // PPG threshold for "meaningful minutes" in prior year
      function isPriorYearEval(p) {
        const s = p.stats || {};
        const cy = s.calendar_year || 0;
        return cy > 0 && cy < CURRENT_STATS_YEAR && (s.ppg ?? 0) >= MIN_PPG_MEANINGFUL;
      }
      function btpPlayerScore(p) {
        // Incoming freshmen score by their admin-defined impact-tier effect.
        if (p._freshmanEffect != null) return p._freshmanEffect;
        const s = p.stats || {};
        const sei    = (s.sei || 0) * 15000;
        const ath    = (s.ath || 0) * 5000;
        const ris    = (s.ris || 0) * 4000;
        const dds    = (s.dds || 0) * 4000;
        const cdi    = (s.cdi || 0) * 4000;
        // Normalized back to the legacy $3M-cap dollar scale so the budget-tier
        // revamp (which doubled high-major dollar values) doesn't silently
        // double market's weight against the BTP metrics in the roster score.
        // Rating scale, not price: the NIL premium ramp compresses mid-tier
        // prices, and that must not shrink market's share of a team score.
        const market = ratingDollars(p, p.marketHigh) * MARKET_SCORE_SCALE * (isPriorYearEval(p) ? 0.8 : 1.0);
        return sei * 0.50 + market * 0.15 + ath * 0.13 + ris * 0.08 + dds * 0.08 + cdi * 0.06;
      }
      // Incoming freshmen tagged with an impact tier become scoreable pseudo-players.
      const freshmanEffectByName = Object.fromEntries(freshmanTiers.map(t => [t.name, Number(t.effect) || 0]));
      const freshmanPool = customPlayers
        .filter(p => p.freshman_tier && freshmanEffectByName[p.freshman_tier] != null)
        .map(p => ({ id: p.id, name: p.name, pos: p.pos, source: "domestic",
                     _freshmanEffect: freshmanEffectByName[p.freshman_tier] }));

      // Build the scoring pool, then dedupe by id so no player is ever counted
      // twice through slot weights — accidental overlap between activeReturners
      // and state.roster (or any other source) would otherwise inflate the
      // weighted contribution.
      const _seen = new Set();
      const scoringPool = [
        ...activeRosterReturners.map(p => ({ ...p, _priorYearEval: isPriorYearEval(p) })),
        ...roster.map(r => { const p = lookupRosterPlayer(r); return p ? { ...p, _priorYearEval: isPriorYearEval(p) } : null; }).filter(Boolean),
        ...incomingTransfers.filter(p => !_rosterIds.has(p.id)).map(p => ({ ...p, _priorYearEval: isPriorYearEval(p) })),
        ...freshmanPool,
        ...teamFreshmen,   // official, superadmin-added freshmen for this team
      ].filter(p => {
        if (!p?.id || _seen.has(p.id)) return false;
        _seen.add(p.id);
        return true;
      });
      // Assign each player to exactly one position (multi-position players are
      // eligible for several but occupy one), then weight by rank within it.
      const byPos = assignToPositions(scoringPool, DEFAULT_STARTER_COUNTS, btpPlayerScore);
      const sortedScoresByPos = {};
      for (const pos of POSITIONS) {
        sortedScoresByPos[pos] = byPos[pos].map(btpPlayerScore).sort((a, b) => b - a);
      }
      const optimalLineup = computeOptimalLineup(byPos, btpPlayerScore);
      let rosterScore = 0;
      for (const pos of POSITIONS) {
        const n = optimalLineup[pos] ?? 0;
        sortedScoresByPos[pos].forEach((s, i) => { rosterScore += s * slotWeight(i, n); });
      }

      const warnings           = [];

      if (scholarshipsRemaining < 0)
        warnings.push(`Over scholarships by ${Math.abs(scholarshipsRemaining)}.`);
      if (nilRemaining < 0)
        warnings.push(`Over NIL budget by ${money(Math.abs(nilRemaining))}.`);
      roster.forEach(r => {
        if (r.nilOffer > maxPerPlayer) {
          const p = _boardById.get(r.id);
          warnings.push(`${p?.name ?? r.id} exceeds max/player (${money(maxPerPlayer)}).`);
        }
      });

      return { totalRoster, nilCommitted, nilRemaining, scholarshipsRemaining, maxPerPlayer, projectedLow, projectedHigh, rosterScore, scoringPool, warnings };
    }, [state, returningPlayers, incomingTransfers, customPlayers, freshmanTiers, teamFreshmen, _boardById, _intlById, _rosterIds]);

    return {
      state,
      returningPlayers,
      incomingTransfers,
      customPlayers,
      freshmanTiers,
      teamFreshmen,
      allTeamFreshmen,
      calc,
      boardStatus: list.status,
      boardUpdatedAt: list.updatedAt,
      loadPortalBoard: loadBoard,
      loadReturningRoster,
      loadCustomPlayers,
      byId, inRoster, inShort,
      addToShortlist, removeFromShortlist,
      addToRoster, addIntlToRoster, removeFromRoster,
      updateOffer, setStatus, setRetention, updateReturningNil, loadFromSaved, commitSettings, setSandbox, reset,
      addCustomPlayer, removeCustomPlayer, updateCustomPlayerNil, persistCustomPlayerNil,
    };
  }

  return { useBoard, useBoardList, loadBoard, clearBoardCache };
}

const MENS_CONFIG = {
  vwPlayersTable:             "vw_players",
  teamPlayersTable:           "team_players",
  internationalPlayersTable:  "international_players",
  freshmanTiersTable:         "freshman_tiers",
  teamFreshmenTable:          "team_freshmen",
  customRosterPlayersTable:   "custom_roster_players",
  storageKeyPrefix:           "bp_roster_builder",
  legacyKeys:                 ["bp_roster_builder_v1", "bp_roster_builder"],
  sessionBoardKey:            "bp_board_cache",
  valueCeiling:               HM_RATING_CEILING,
  // New roster builds start at the team's conference-tier budget.
  defaultNilBudget:           team => team ? teamBudgetForConference(getTeamConference(team)) : null,
  migrateNilBudget:           (saved, team) => currentTeamBudget(saved, getTeamConference(team)),
  sessionBoardVer:            47, // 7→8: board rows carry player_status/transfer_* inline instead of a second portal_transfers query. 8→9: added transfer_from_team (its absence blanked the from-team logo). 9→10: force one clean refetch so sessions cached before admin-write invalidation existed don't keep showing players whose status has since changed. 10→11: repair_positions_from_prior_role ran against the live players table (fixing rows stuck at positions=["SF"]), a server-side write the cache has no other way to find out about -- force one more clean refetch so already-cached sessions pick up the corrected positions instead of waiting out the 4h TTL. 11→12: same story for the current_team-on-transfer fix. 12→13: the pos_bucket fix, same story. 13→14: torvik_metrics.py was actually re-run with the pos_bucket fix in place, writing the real corrected ratings. 14→15: repair_departed_on_board flipped on_board=false for departed players directly against Supabase -- same story, no other invalidation path for a direct pipeline/repair write. 15→16: run_season_pipeline.py (2026-11-08) -- data refresh, no other invalidation path. 16→17: run_season_pipeline.py (2026-11-08) -- data refresh, no other invalidation path. 17→18: run_season_pipeline.py (2026-11-12) -- data refresh, no other invalidation path. 18→19: run_season_pipeline.py (2026-11-13) -- data refresh, no other invalidation path. 19→20: run_season_pipeline.py (2026-11-13) -- data refresh, no other invalidation path. 20→21: run_season_pipeline.py (2026-11-13) -- data refresh, no other invalidation path. 21→22: added overall/nilValuationOverall to the per-player shape (multi-season rating blend) -- cached sessions need the new fields, not just a data refresh. 22→23: run_season_pipeline.py (2026-11-13) -- data refresh, no other invalidation path. 23→24: run_season_pipeline.py (2026-11-17) -- data refresh, no other invalidation path. 24→25: run_season_pipeline.py (2026-11-23) -- data refresh, no other invalidation path. 25→26: run_season_pipeline.py (2026-11-30) -- data refresh, no other invalidation path. 26→27: run_season_pipeline.py (2026-12-03) -- data refresh, no other invalidation path. 27→28: run_season_pipeline.py (2026-12-07) -- data refresh, no other invalidation path. 28→29: added nilCapShare (budget-tier NIL revamp) to the per-player shape. 29→30: run_season_pipeline.py (2026-12-10 and 2026-12-15, two runs merged into one bump) -- data refresh; also forces sessions cached on legacy-scale NIL values to refetch now that vw_players exposes nil_cap_share. 30→31: added nilRatingValue (NIL premium ramp: uncompressed value for OVR / projected tier / team-score market) to the per-player shape. 31→32: apply_premium_ramp.py (2026-12-15) wrote the compressed NIL prices + nil_rating_value directly to Supabase -- data refresh, no other invalidation path. 32→33: added nilOvrValue (OVR by high-major-equivalent value, option B) to the per-player shape. 33→34: torvik_metrics.py (2026-12-16) re-run with the pid-keyed, current-season merge and NaN fixes -- data refresh, no other invalidation path. 34→35: run_season_pipeline.py (2026-12-22) -- data refresh, no other invalidation path. 35→36: run_season_pipeline.py (2026-12-23) -- data refresh, no other invalidation path. 36→37: run_season_pipeline.py (2026-12-23) -- data refresh, no other invalidation path. 37→38: added adjusted_sei/shot_creation/shot_difficulty to stats. Also 37→38: conf now comes from the team table (2026-27 realignment, 39 teams) instead of the empty view column. 38→39: both of those shipped as 38 in separate PRs. 39→40: torvik_metrics.py (2026-12-23, $15M cap + off-ball shooter bonus) -- data refresh, no other invalidation path. 40→41: added tags/archetypeBase/archetypeElite/archetypeGroup (Full Board filters). 41→42: archetype is now filled, from the view's archetype_base + archetype_elite. 42→43: run_season_pipeline.py (2026-12-25) -- data refresh, no other invalidation path. 43→44: added projectedLevel/projectedLevelCeiling to the per-player shape. 44→45: 30 same-name player mix-ups repaired directly in Supabase (2026-12-27) -- height, headshot, name and overall ratings changed, no other invalidation path. 45→46: assign_archetypes.py (2026-12-28) saved the narrower All-Around Star, wider Elite and rare-passer labels -- data refresh, no other invalidation path. 46→47: run_season_pipeline.py (2026-12-30) -- data refresh, no other invalidation path.
};

const _mens = createRosterBoardHook(MENS_CONFIG);
export const useRosterBoard  = _mens.useBoard;
export const useBoardList    = _mens.useBoardList;
export const loadBoard       = _mens.loadBoard;
export const clearBoardCache = _mens.clearBoardCache;
