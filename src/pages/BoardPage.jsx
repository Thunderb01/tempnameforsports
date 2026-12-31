import { useState, useEffect, useMemo, useRef } from "react";
import { SiteHeader }      from "@/components/SiteHeader";
import { PlayerModal }     from "@/components/PlayerModal";
import { ArchetypeLabel }  from "@/components/ArchetypeLabel";
import { TeamAutocomplete } from "@/components/TeamAutocomplete";
import { useAuth }         from "@/hooks/useAuth";
import { useAdminTeam }    from "@/hooks/useAdminTeam";
import { useRosterBoard }  from "@/hooks/useRosterBoard";
import { useWomensRosterBoard } from "@/hooks/useWomensRosterBoard";
import { supabase }        from "@/lib/supabase";
import { getTeamConference, getCanonicalTeamName, seasonTeamConferences } from "@/lib/teamLookup";
import { useTeamLogos } from "@/hooks/useTeamLogos";
import { money, nilValue, nilRange, overallFor, overallColor } from "@/lib/display";
import { hasNil, valueCeilingFor, scaleLegacyDollars, nilFieldsFromRow } from "@/lib/nilBudget";
import { skillValue, skillAverage, scoringLabelFor, hasShotProfile, SHOT_PROFILE_METRICS } from "@/lib/skillMetrics";
import { useNilVisible } from "@/hooks/useNilVisible";
import { conferenceLevelGroups, levelGroups, splitByGroup, toggleGroup } from "@/lib/conferenceLevels";
import { MultiSelectFilter, FilterChips, FilterField, formatHeight, playerHeightInches } from "@/components/Filters";
import { NLSearch } from "@/components/NLSearch";
// The Full Board presents the coarse Guard/Wing/Big grouping; the five-position
// detail (PG/SG/SF/PF/C) shows in the player modal.
import { LEGACY_BUCKETS, legacyBucketFor } from "@/lib/positions";
import { normalizeYear } from "@/lib/yearLookup";
import { levelFieldsFromRow, projectedLevelFor, levelOptions, matchesLevel } from "@/lib/projectedLevel";
import { ProjectedLevel } from "@/components/ProjectedLevel";
import { BoardFreshness } from "@/components/BoardFreshness";
import { traitFieldsFromRow, tagOptions, archetypeOptions, matchesTags, matchesArchetypes } from "@/lib/traitFilters";

// Display-only: the team CSV mixes "Murray State" and "Jackson St.", so the
// Team filter shows every school in the short "St." form for consistency.
// "NC State" is the school's actual name, so it's left alone. The filter
// value stays the canonical name from getCanonicalTeamName().
function shortTeamLabel(team) {
  if (/^N\.?C\.? State$/i.test(team)) return team;
  return team.replace(/\bState\b/g, "St.");
}

// The BTP metrics, in display order. `short` is the compact label used
// on table headers and the card-view metric line.
const METRICS = [
  { key: "sei", label: "Scoring Efficiency", short: "SEI"  },
  { key: "ath", label: "Athleticism",        short: "ATH"  },
  { key: "ris", label: "Rim Impact",         short: "RIM"  },
  { key: "dds", label: "Defending",          short: "DEF"  },
  { key: "cdi", label: "Playmaking",         short: "PLAY" },
  // Only offered where the board has them (hasShotProfile): men's live season.
  ...SHOT_PROFILE_METRICS.map(m => ({ ...m, shotProfile: true })),
];
const metricNum = v => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

// label → getter(player). `text: true` columns sort A→Z on first click;
// everything else sorts high→low first. `sortValue` (optional) returns the
// raw number to sort by when the displayed value is formatted.
// Box-score stats: table columns and Sort by options.
const STATS = [
  { key: "ppg",     label: "PPG",     title: "Points per game" },
  { key: "rpg",     label: "RPG",     title: "Rebounds per game" },
  { key: "apg",     label: "APG",     title: "Assists per game" },
  { key: "usg",     label: "USG%",    title: "Usage rate" },
  { key: "ast_tov", label: "AST/TOV", title: "Assist-to-turnover ratio" },
  { key: "fg_pct",  label: "FG%",     title: "Field goal %" },
  { key: "3p_pct",  label: "3P%",     title: "Three-point %" },
  { key: "ft_pct",  label: "FT%",     title: "Free throw %" },
];
const fmtStat = v => { const n = metricNum(v); return n == null ? null : n.toFixed(1); };

// Every table column is also a Sort by option, listed under its `group`.
const COLS = [
  { label: "Player",    title: "Name",     group: "Player", get: p => p.name, text: true },
  { label: "Team",      title: "Team",     group: "Player", get: p => p.team, text: true },
  { label: "Pos",       title: "Position", group: "Player", get: p => legacyBucketFor(p), text: true },
  { label: "Yr",        title: "Year",     group: "Player", get: p => normalizeYear(p.year) || "—", text: true },
  { label: "Ht",        title: "Height",   group: "Player", get: p => p.height   || "—", sortValue: p => playerHeightInches(p.height) },
  { label: "Hometown",  title: "Hometown", group: "Player", get: p => p.hometown || "—", text: true },
  ...METRICS.map(m => ({
    label: m.short, title: m.label, group: "Beyond the Portal Metrics", metric: m.key, shotProfile: m.shotProfile,
    get: p => { const v = skillValue(p.stats, m.key); return v == null ? "—" : Math.round(v); },
    sortValue: p => skillValue(p.stats, m.key),
  })),
  ...STATS.map(st => ({
    label: st.label, title: st.title, group: "Stats", stat: st.key,
    get: p => fmtStat(p.stats?.[st.key]) ?? "—",
    sortValue: p => metricNum(p.stats?.[st.key]),
  })),
  // `ceiling` = per-player dollar cap this board's values were computed under
  // (women's / pre-revamp archive seasons are on the legacy scale).
  { label: "OVR",       title: "Overall rating",  group: "Value", get: (p, ceiling) => overallFor(p, ceiling) ?? "—", fromNil: true },
  { label: "Mkt Low",   title: "NIL market low",  group: "Value", get: p => nilValue(p.marketLow),  sortValue: p => p.marketLow  || null, nilOnly: true, fromNil: true },
  { label: "Mkt High",  title: "NIL market high", group: "Value", get: p => nilValue(p.marketHigh), sortValue: p => p.marketHigh || null, nilOnly: true, fromNil: true },
  { label: "To Team",   title: "Transferring to", group: "Player", get: p => p._toTeam || "—", text: true },
];
const SORT_GROUPS = ["Player", "Beyond the Portal Metrics", "Stats", "Value"];
// Default board order when nothing is picked in Sort by: NIL valuation,
// high to low. Not offered in the dropdown (nor are the Mkt columns).
const DEFAULT_SORT_COL = {
  label: "__default", title: "NIL valuation",
  sortValue: p => (p.nilValuation > 0 ? p.nilValuation : (p.marketHigh > 0 ? p.marketHigh : null)),
};
// Women's has no NIL values, so its default order is the average skill score.
const SKILL_SORT_COL = { label: "__default", title: "Average skill score", sortValue: p => skillAverage(p.stats) };
// Height dropdown choices, 5'0" to 7'6" (low end covers the women's board).
const HEIGHT_OPTIONS = Array.from({ length: 7 * 12 + 6 - 5 * 12 + 1 }, (_, i) => 5 * 12 + i);

// A row from season_board_archive/w_season_board_archive, mapped into the
// same shape loadPortalBoard() produces from vw_players/vw_w_players so the
// rest of this file (filters, sort, cards, table) doesn't need to know
// whether it's looking at the live board or an archived season.
function mapArchiveRow(row, sport) {
  return {
    id:                 row.player_id || row.id,
    source:             "archive",
    name:               row.name,
    team:               row.team,
    conf:               row.conference ?? null,
    pos:                row.primary_position,
    positions:          row.positions ?? null,
    year:               row.year,
    height:             row.height   ?? null,
    hometown:           row.hometown ?? null,
    espn_id:            row.espn_id  ?? null,
    ...nilFieldsFromRow(row, sport),
    ...levelFieldsFromRow(row),
    archetype:          row.archetype  ?? null,
    archetypes:         row.archetypes ?? null,
    ...traitFieldsFromRow(row),
    player_status:      row.player_status      ?? null,
    transfer_status:    row.transfer_status    ?? null,
    transfer_from_team: row.transfer_from_team ?? null,
    transfer_to_team:   row.transfer_to_team   ?? null,
    stats: {
      ppg: row.ppg, rpg: row.rpg, apg: row.apg, usg: row.usg, ast_tov: row.ast_tov,
      fg_pct: row.fg_pct, "3p_pct": row["3p_pct"], ft_pct: row.ft_pct,
      sei: row.sei, ath: row.ath, ris: row.ris, dds: row.dds, cdi: row.cdi,
    },
  };
}

// Archive rows can carry several labels; a live row carries one.
const archetypeLabels = p => (p.archetypes?.length ? p.archetypes : [p.archetype].filter(Boolean));

async function loadArchiveBoard(table, season, sport) {
  const PAGE = 1000;
  let from = 0, all = [];
  for (;;) {
    const { data, error } = await supabase
      .from(table).select("*").eq("season_year", season)
      .order("name").range(from, from + PAGE - 1);
    if (error) { console.error(`${table} fetch:`, error); break; }
    all = all.concat(data || []);
    if (!data || data.length < PAGE) break;
    from += PAGE;
  }
  return all.map(row => mapArchiveRow(row, sport));
}

// `season` switches the page into a read-only archive mode (Time Machine):
// players load from season_board_archive instead of the live vw_players,
// and every roster-builder affordance (Shortlist/Roster buttons, the admin
// team-switcher, status editing in the modal) is hidden — there's no
// roster being built against a past season. `title` lets a wrapper like
// HistoricalPage rename the h1 without forking this file.
export function BoardPage({ sport = "men", season = null, title = "Full Board", headerExtra = null }) {
  const isWomens = sport === "women";
  const showNil = hasNil(sport); // OVR comes from NIL too
  const defaultSort = showNil ? DEFAULT_SORT_COL : SKILL_SORT_COL;
  const archiveMode = season != null;
  const valueCeiling = valueCeilingFor({ sport, season });
  const levelOf = p => projectedLevelFor(p, { sport, season });
  const useBoardHook = isWomens ? useWomensRosterBoard : useRosterBoard;

  const { profile, user } = useAuth();
  const userId = user?.id || "";
  const { isAdmin, activeTeam, selectedTeam, setSelectedTeam, allTeams } = useAdminTeam(profile);
  const board = useBoardHook(activeTeam, userId);
  const teamLogos = useTeamLogos();

  const [archiveRows,  setArchiveRows]  = useState([]);
  const [loading,      setLoading]     = useState(true);
  const [searchInput,  setSearchInput] = useState("");
  const [search,       setSearch]      = useState("");

  const [teamFilter,    setTeamFilter]    = useState([]);

  // Debounce text inputs so the filter doesn't rerun on every keystroke
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  const [posFilter,    setPosFilter]   = useState([]);
  const [yearFilter,   setYearFilter]  = useState([]);
  const [heightMin,    setHeightMin]   = useState(null);
  const [heightMax,    setHeightMax]   = useState(null);
  const [stateFilter,  setStateFilter] = useState("all");
  const [levelFilter,     setLevelFilter]     = useState([]);
  const [archetypeFilter, setArchetypeFilter] = useState([]);
  const [eliteOnly,       setEliteOnly]       = useState(false);
  const [tagFilter,       setTagFilter]       = useState([]);
  const [tagMatch,        setTagMatch]        = useState("all"); // "all" | "any"
  const [viewMode,     setViewMode]    = useState("cards"); // "cards" | "table"
  // null = default order: NIL valuation, high to low. It isn't a Sort by
  // option itself; picking "Default" in the dropdown returns to it.
  const [sortKey,   setSortKey]   = useState(null);
  const [sortDir,   setSortDir]   = useState("desc");
  const [modal,     setModal]     = useState(null);
  const [page,        setPage]        = useState(0);
  const [portalOnly,        setPortalOnly]        = useState(false);
  const [includeCommitted,  setIncludeCommitted]  = useState(false);
  const [includeUnevaluated, setIncludeUnevaluated] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Collapsed by default on phones (the full filter grid otherwise pushes
  // every player below the fold before you've seen one result); expanded by
  // default everywhere else. Only read on mount — doesn't track live resize.
  const [filtersOpen, setFiltersOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 640);
  // Mobile-only (see .sticky-subbar's media query): once the Filters panel
  // has scrolled out from under the sticky header, show a compact search +
  // active-count bar there instead, so filtering doesn't mean scrolling all
  // the way back to the top first.
  const filtersPanelRef = useRef(null);
  const [showStickyFilters, setShowStickyFilters] = useState(false);
  useEffect(() => {
    function onScroll() {
      const el = filtersPanelRef.current;
      if (!el) return;
      // 60px ≈ the sticky header's own height — close enough without
      // measuring it directly, since this only gates a convenience bar.
      setShowStickyFilters(el.getBoundingClientRect().bottom < 60);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const [confFilter,  setConfFilter]  = useState([]);
  const [nilVisible] = useNilVisible();
  // The scoring column shows Adjusted Scoring Efficiency where rows have it.
  const scoringLabel = scoringLabelFor(archiveMode ? null : board.state.board);
  const showShotProfile = !archiveMode && hasShotProfile(board.state.board);
  const allCols = useMemo(() => COLS
    .filter(c => (showShotProfile || !c.shotProfile) && (showNil || !c.fromNil))
    .map(c => (c.metric === "sei" ? { ...c, title: scoringLabel } : c)), [scoringLabel, showShotProfile, showNil]);
  const cols = useMemo(() => allCols.filter(c => nilVisible || !c.nilOnly), [allCols, nilVisible]);
  // Board players only carry these four classes. A stray redshirt code from
  // a manual admin edit ("RS Fr") still matches its base class.
  const YEAR_OPTIONS = ["Fr", "So", "Jr", "Sr"];
  // MAAC became Metro in 2027 and most of the WAC became the UAC. The old
  // codes stay for the 2026 Time Machine; the dropdown only offers
  // conferences that have players on the board being viewed.
  const allConferences = [
    "A10", "ACC", "AE", "ASun", "Amer",
    "B10", "B12", "BE", "BSky", "BSth", "BW",
    "CAA", "CUSA",
    "Horz",
    "Ivy",
    "MAAC", "MAC", "MEAC", "MVC", "MWC", "Metro",
    "NEC",
    "OVC",
    "P12",
    "Pat",
    "SB", "SC", "SEC", "SWAC", "Slnd", "Sum",
    "UAC",
    "WAC", "WCC",
  ];

  // lo/hi are typical-range suggestions shown as input placeholders (not
  // enforced bounds) — a starting point for players unfamiliar with the
  // metric's scale, same idea as showing a default in a dropdown.
  const ADVC_FIELDS = [
    { key: "sei",        label: scoringLabel, src: "metric", lo: 0,  hi: 100 },
    { key: "ath",        label: "Athleticism",        src: "metric", lo: 0,  hi: 100 },
    { key: "ris",        label: "Rim Impact",         src: "metric", lo: 0,  hi: 100 },
    { key: "dds",        label: "Defending",          src: "metric", lo: 0,  hi: 100 },
    { key: "cdi",        label: "Playmaking",         src: "metric", lo: 0,  hi: 100 },
    // Always in the list so the filter state has their keys; the panel hides
    // them when the board has no shot-profile data.
    ...SHOT_PROFILE_METRICS.map(m => ({ key: m.key, label: m.label, src: "metric", lo: 0, hi: 100, shotProfile: true })),
    { key: "usg",        label: "USG%",                     src: "stat",   lo: 10,  hi: 35      },
    { key: "ppg",        label: "PPG",                      src: "stat",   lo: 0,   hi: 30      },
    { key: "rpg",        label: "RPG",                      src: "stat",   lo: 0,   hi: 15      },
    { key: "apg",        label: "APG",                      src: "stat",   lo: 0,   hi: 10      },
    { key: "ast_tov",    label: "AST/TOV",                  src: "stat",   lo: 0,   hi: 4       },
    { key: "fg_pct",     label: "FG%",                      src: "stat",   lo: 30,  hi: 65      },
    { key: "3p_pct",     label: "3P%",                      src: "stat",   lo: 20,  hi: 50      },
    { key: "ft_pct",     label: "FT%",                      src: "stat",   lo: 40,  hi: 100     },
    { key: "marketLow",  label: "NIL Market Low ($)",       src: "player", lo: 0,   hi: scaleLegacyDollars(500000,  valueCeiling) },
    { key: "marketHigh", label: "NIL Market High ($)",      src: "player", lo: 0,   hi: scaleLegacyDollars(2000000, valueCeiling) },
  ];
  const emptyAdvc = () => Object.fromEntries(ADVC_FIELDS.map(f => [f.key, { min: "", max: "" }]));
  // Short suggestion text for the Min/Max placeholders — the narrow NIL
  // columns can't fit "500000" without clipping, so abbreviate.
  function suggestPlaceholder(n) {
    if (n >= 1_000_000) return `${n / 1_000_000}M`;
    if (n >= 1_000) return `${n / 1_000}k`;
    return String(n);
  }
  const [advcFilters, setAdvcFilters] = useState(emptyAdvc);

  function setAdvc(key, side, val) {
    setAdvcFilters(prev => ({ ...prev, [key]: { ...prev[key], [side]: val } }));
  }
  // All min/max ranges live in the Advanced Filters panel, in three groups.
  const RANGE_GROUPS = [
    { title: "Beyond the Portal Metrics", hint: "0–100", fields: ADVC_FIELDS.filter(f => f.src === "metric" && (showShotProfile || !f.shotProfile)) },
    { title: "Stats",                     fields: ADVC_FIELDS.filter(f => f.src === "stat") },
    { title: "NIL",                       fields: ADVC_FIELDS.filter(f => f.src === "player"), nil: true },
  ];
  const rangeActive = k => advcFilters[k].min !== "" || advcFilters[k].max !== "";
  const advcActive = ADVC_FIELDS.some(f => rangeActive(f.key));
  const resetFields = fields => setAdvcFilters(prev => {
    const next = { ...prev };
    fields.forEach(f => { next[f.key] = { min: "", max: "" }; });
    return next;
  });

  const PAGE_SIZE = 50;

  const players = archiveMode ? archiveRows : board.state.board;
  // Live board: the team's conference today. Archived season: the conference
  // it played in that season, since schools move (Northern Illinois was MAC
  // in 2026 and is Horz from 2027).
  const conferenceOf = useMemo(() => {
    const season = archiveMode ? seasonTeamConferences(players) : null;
    return p => season?.get(getCanonicalTeamName(p.team)) ?? getTeamConference(p.team) ?? p.conf;
  }, [players, archiveMode]);
  const conferences = useMemo(() => {
    const present = new Set(players.map(conferenceOf));
    return players.length ? allConferences.filter(c => present.has(c)) : allConferences;
  }, [players, conferenceOf]);
  const confLevels = useMemo(() => conferenceLevelGroups(conferences), [conferences]);

  // Portal availability/destination now live inline on each board row
  // (transfer_status/transfer_from_team/transfer_to_team, added onto
  // vw_players/vw_w_players) — no separate portal_transfers query needed.
  // player_status === "transferring" is required alongside transfer_status:
  // transfer_status can be stale/leftover for a player who has since
  // declared, graduated, or otherwise moved off "transferring".
  const availableIds = useMemo(
    () => new Set(players.filter(p => p.player_status === "transferring" && p.transfer_status === "uncommitted").map(p => p.id)),
    [players]
  );
  const allPortalIds = useMemo(
    () => new Set(players.filter(p => p.player_status === "transferring" && p.transfer_status && p.transfer_status !== "withdrawn").map(p => p.id)),
    [players]
  );
  const portalInfo = useMemo(() => {
    const info = {};
    players.forEach(p => {
      if (p.player_status === "transferring" && p.transfer_status && p.transfer_status !== "withdrawn") {
        info[p.id] = { from_team: p.transfer_from_team, to_team: p.transfer_to_team };
      }
    });
    return info;
  }, [players]);

  // ── Load board ────────────────────────────────────────────────────────────────
  useEffect(() => {
    setLoading(true);

    if (archiveMode) {
      const table = isWomens ? "w_season_board_archive" : "season_board_archive";
      loadArchiveBoard(table, season, sport).then(rows => {
        setArchiveRows(rows);
        setLoading(false);
      });
    } else {
      board.loadPortalBoard().then(() => setLoading(false));
    }
  }, [isWomens, archiveMode, season]);

  // ── Tags ────────────────────────────────────────────────────────────────────
  // ── State/region → search terms ─────────────────────────────────────────────
  const STATE_OPTIONS = [
    { label: "Alabama",        terms: ["AL", "Alabama"] },
    { label: "Alaska",         terms: ["AK", "Alaska"] },
    { label: "Arizona",        terms: ["AZ", "Arizona"] },
    { label: "Arkansas",       terms: ["AR", "Arkansas"] },
    { label: "California",     terms: ["CA", "California"] },
    { label: "Colorado",       terms: ["CO", "Colorado"] },
    { label: "Connecticut",    terms: ["CT", "Connecticut"] },
    { label: "Delaware",       terms: ["DE", "Delaware"] },
    { label: "Florida",        terms: ["FL", "Florida"] },
    { label: "Georgia",        terms: ["GA", "Georgia"] },
    { label: "Hawaii",         terms: ["HI", "Hawaii"] },
    { label: "Idaho",          terms: ["ID", "Idaho"] },
    { label: "Illinois",       terms: ["IL", "Illinois"] },
    { label: "Indiana",        terms: ["IN", "Indiana"] },
    { label: "Iowa",           terms: ["IA", "Iowa"] },
    { label: "Kansas",         terms: ["KS", "Kansas"] },
    { label: "Kentucky",       terms: ["KY", "Kentucky"] },
    { label: "Louisiana",      terms: ["LA", "Louisiana"] },
    { label: "Maine",          terms: ["ME", "Maine"] },
    { label: "Maryland",       terms: ["MD", "Maryland"] },
    { label: "Massachusetts",  terms: ["MA", "Massachusetts"] },
    { label: "Michigan",       terms: ["MI", "Michigan"] },
    { label: "Minnesota",      terms: ["MN", "Minnesota"] },
    { label: "Mississippi",    terms: ["MS", "Mississippi"] },
    { label: "Missouri",       terms: ["MO", "Missouri"] },
    { label: "Montana",        terms: ["MT", "Montana"] },
    { label: "Nebraska",       terms: ["NE", "Nebraska"] },
    { label: "Nevada",         terms: ["NV", "Nevada"] },
    { label: "New Hampshire",  terms: ["NH", "New Hampshire"] },
    { label: "New Jersey",     terms: ["NJ", "New Jersey"] },
    { label: "New Mexico",     terms: ["NM", "New Mexico"] },
    { label: "New York",       terms: ["NY", "New York"] },
    { label: "North Carolina", terms: ["NC", "North Carolina"] },
    { label: "North Dakota",   terms: ["ND", "North Dakota"] },
    { label: "Ohio",           terms: ["OH", "Ohio"] },
    { label: "Oklahoma",       terms: ["OK", "Oklahoma"] },
    { label: "Oregon",         terms: ["OR", "Oregon"] },
    { label: "Pennsylvania",   terms: ["PA", "Pennsylvania"] },
    { label: "Rhode Island",   terms: ["RI", "Rhode Island"] },
    { label: "South Carolina", terms: ["SC", "South Carolina"] },
    { label: "South Dakota",   terms: ["SD", "South Dakota"] },
    { label: "Tennessee",      terms: ["TN", "Tennessee"] },
    { label: "Texas",          terms: ["TX", "Texas"] },
    { label: "Utah",           terms: ["UT", "Utah"] },
    { label: "Vermont",        terms: ["VT", "Vermont"] },
    { label: "Virginia",       terms: ["VA", "Virginia"] },
    { label: "Washington",     terms: ["WA", "Washington"] },
    { label: "West Virginia",  terms: ["WV", "West Virginia"] },
    { label: "Wisconsin",      terms: ["WI", "Wisconsin"] },
    { label: "Wyoming",        terms: ["WY", "Wyoming"] },
    { label: "Washington D.C.",terms: ["D.C.", "Washington DC", "Washington, DC"] },
    // International
    { label: "Australia",      terms: ["Australia"] },
    { label: "Bahamas",        terms: ["Bahamas"] },
    { label: "Cameroon",       terms: ["Cameroon"] },
    { label: "Canada",         terms: ["Canada"] },
    { label: "Congo / DRC",    terms: ["Congo", "Kinshasa"] },
    { label: "France",         terms: ["France"] },
    { label: "Germany",        terms: ["Germany"] },
    { label: "Ghana",          terms: ["Ghana"] },
    { label: "Guinea",         terms: ["Guinea"] },
    { label: "Lithuania",      terms: ["Lithuania"] },
    { label: "Mali",           terms: ["Mali"] },
    { label: "Nigeria",        terms: ["Nigeria"] },
    { label: "Senegal",        terms: ["Senegal"] },
    { label: "Serbia",         terms: ["Serbia"] },
    { label: "South Sudan",    terms: ["South Sudan"] },
    { label: "Spain",          terms: ["Spain"] },
    { label: "United Kingdom", terms: ["England", "United Kingdom", "UK"] },
  ];

  function matchesState(hometown, terms) {
    if (!hometown) return false;
    return terms.some(t => hometown.includes(t));
  }

  // Team options: every team on the current board, canonicalized so
  // "Murray State" / "Murray St." collapse to one entry, grouped under their
  // conference. Narrowed to the selected conference(s) when a conference
  // filter is active.
  const teamConfs = useMemo(() => {
    const byTeam = new Map();
    players.forEach(p => {
      if (!p.team) return;
      const team = getCanonicalTeamName(p.team);
      if (!byTeam.has(team)) byTeam.set(team, conferenceOf(p) ?? null);
    });
    return [...byTeam];
  }, [players, conferenceOf]);
  const teamLevels = useMemo(() => levelGroups(teamConfs), [teamConfs]);
  const teamOptions = useMemo(() => {
    const cmp = (a, b) => a.localeCompare(b, "en", { sensitivity: "base" });
    return teamConfs
      .map(([team, conf]) => [team, conf || "Other"])
      // keep already-selected teams visible so they can still be unticked
      .filter(([team, conf]) => !confFilter.length || confFilter.includes(conf) || teamFilter.includes(team))
      .sort(([ta, ca], [tb, cb]) => cmp(ca, cb) || cmp(ta, tb))
      .map(([team, conf]) => ({ value: team, label: shortTeamLabel(team), group: conf }));
  }, [teamConfs, confFilter, teamFilter]);
  // With a conference picked, only offer the levels its teams are at.
  const teamLevelBoxes = useMemo(() => {
    const listed = new Set(teamOptions.map(o => o.value));
    return teamLevels.filter(g => g.values.some(t => listed.has(t)));
  }, [teamLevels, teamOptions]);

  // Built from the players on the board, so each filter hides itself where
  // there's no data (women's, older Time Machine seasons).
  const levelOpts     = useMemo(() => levelOptions(players, { sport, season }), [players, sport, season]);
  const archetypeOpts = useMemo(() => archetypeOptions(players), [players]);
  const tagOpts       = useMemo(() => tagOptions(players), [players]);

  // Reset to page 0 whenever filters or sort change
  useEffect(() => setPage(0), [search, teamFilter, posFilter, yearFilter, heightMin, heightMax, stateFilter, levelFilter, archetypeFilter, eliteOnly, tagFilter, tagMatch, confFilter, sortKey, sortDir, portalOnly, includeCommitted, includeUnevaluated, advcFilters]);

  // ── Filter ──────────────────────────────────────────────────────────────────
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const teamSet = teamFilter.length ? new Set(teamFilter) : null;
    const stateTerms = stateFilter !== "all"
      ? STATE_OPTIONS.find(o => o.label === stateFilter)?.terms ?? []
      : null;

    return players.filter(p => {
      if (q && !(p.name || "").toLowerCase().includes(q)) return false;
      if (teamSet && !teamSet.has(getCanonicalTeamName(p.team))) return false;
      if (posFilter.length  && !posFilter.includes(legacyBucketFor(p))) return false;
      if (yearFilter.length && !yearFilter.includes((normalizeYear(p.year) || "").replace(/^RS /, ""))) return false;
      if (heightMin != null || heightMax != null) {
        const inches = playerHeightInches(p.height);
        if (inches == null) return false;
        if (heightMin != null && inches < heightMin) return false;
        if (heightMax != null && inches > heightMax) return false;
      }
      if (confFilter.length) {
        const pConf = conferenceOf(p);
        if (!confFilter.includes(pConf)) return false;
      }
      if (stateTerms && !matchesState(p.hometown || "", stateTerms)) return false;
      if (!matchesLevel(p, levelFilter, { sport, season })) return false;
      if (!matchesArchetypes(p, archetypeFilter, eliteOnly)) return false;
      if (!matchesTags(p, tagFilter, tagMatch)) return false;
      if (!includeUnevaluated && (showNil ? !(p.marketHigh > 0) : skillAverage(p.stats) == null)) return false;
      if (portalOnly) {
        const portalSet = includeCommitted ? allPortalIds : availableIds;
        if (!portalSet.has(p.id)) return false;
      }
      for (const f of ADVC_FIELDS) {
        const val = f.src === "player" ? p[f.key] : f.src === "metric" ? skillValue(p.stats, f.key) : p.stats?.[f.key];
        const { min, max } = advcFilters[f.key];
        if (min !== "" && (val == null || Number(val) < Number(min))) return false;
        if (max !== "" && (val == null || Number(val) > Number(max))) return false;
      }
      return true;
    });
  }, [players, search, teamFilter, posFilter, yearFilter, heightMin, heightMax, confFilter, stateFilter, levelFilter, archetypeFilter, eliteOnly, tagFilter, tagMatch, portalOnly, includeCommitted, includeUnevaluated, advcFilters, availableIds, allPortalIds, conferenceOf, sport, season]);

  // ── Sort (separate so filter changes don't re-sort and vice versa) ──────────
  const sorted = useMemo(() => {
    const col = sortKey ? allCols.find(c => c.label === sortKey) : defaultSort;
    if (!col) return filtered;
    // Players with no value for the sort column always go to the bottom,
    // whichever direction — otherwise "—" rows sort to the top of high→low.
    const keyOf = raw => {
      // Same row shape the table renders, so "To Team" sorts on the real destination.
      const p = { ...raw, _toTeam: portalInfo[raw.id]?.to_team || null };
      if (col.sortValue) return col.sortValue(p);
      const v = col.get(p, valueCeiling);
      if (v == null || v === "—" || v === "") return null;
      if (col.text) return String(v);
      const n = parseFloat(String(v).replace(/[%,$—]/g, ""));
      return Number.isNaN(n) ? String(v) : n;
    };
    const keyed = filtered.map(p => [keyOf(p), p]);
    const dir = sortKey ? sortDir : "desc";
    keyed.sort(([av], [bv]) => {
      if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
      const cmp = typeof av === "number" && typeof bv === "number"
        ? av - bv
        : String(av).localeCompare(String(bv));
      return dir === "asc" ? cmp : -cmp;
    });
    return keyed.map(([, p]) => p);
  }, [filtered, sortKey, sortDir, valueCeiling, portalInfo]);

  // ── Roster state helpers (delegated to shared useRosterBoard hook) ──────────
  function inRoster(id)    { return board.inRoster(id); }
  function inShortlist(id) { return board.inShort(id); }

  function addToRoster(id) {
    // board.addToRoster uses byId which only knows board state from the hook's load.
    // Since BoardPage loads its own players list, we seed the board state first if needed.
    board.addToRoster(id);
  }

  function addToShortlist(id) {
    board.addToShortlist(id);
  }

  function setStatus(id, key) {
    board.setStatus(id, key);
  }

  // ── Sort handler ─────────────────────────────────────────────────────────────
  // Clicking a new column starts high→low for numbers (best first) and A→Z
  // for text; clicking the same column again flips direction.
  function handleSort(label) {
    if (sortKey === label) {
      setSortDir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(label);
      setSortDir(allCols.find(c => c.label === label)?.text ? "asc" : "desc");
    }
  }

  // Applies the nl-search edge function's parsed output onto the existing
  // filter state — never trust the LLM's strings blindly, intersect against
  // the real option lists before setting anything.
  function applyAiFilters(f) {
    if (Array.isArray(f.positions)) {
      setPosFilter(f.positions.filter(p => LEGACY_BUCKETS.includes(p)));
    }
    if (Array.isArray(f.years)) {
      setYearFilter(f.years.filter(y => YEAR_OPTIONS.includes(y)));
    }
    if (Array.isArray(f.conferences)) {
      setConfFilter(f.conferences.filter(c => conferences.includes(c)));
    }
    if (f.heightMinInches != null) setHeightMin(f.heightMinInches);
    if (f.heightMaxInches != null) setHeightMax(f.heightMaxInches);
    if (f.portalOnly != null) setPortalOnly(f.portalOnly);
    if (f.stats) {
      setAdvcFilters(prev => {
        const next = { ...prev };
        for (const field of ADVC_FIELDS) {
          const r = f.stats[field.key];
          if (r && (r.min != null || r.max != null)) {
            next[field.key] = { min: r.min ?? "", max: r.max ?? "" };
          }
        }
        return next;
      });
    }
  }

  // Reused by both the FilterChips row and the collapsed-panel summary count.
  // A fully ticked level is one chip, not one per conference or team.
  const confPicked = splitByGroup(confFilter, confLevels), teamPicked = splitByGroup(teamFilter, teamLevels);
  const filterChips = [
    ...posFilter.map(p => ({ label: `Pos: ${p}`,  onClear: () => setPosFilter(posFilter.filter(x => x !== p)) })),
    ...yearFilter.map(y => ({ label: `Yr: ${y}`,  onClear: () => setYearFilter(yearFilter.filter(x => x !== y)) })),
    ...confPicked.full.map(g => ({ label: `Conf: ${g.label}`, onClear: () => setConfFilter(toggleGroup(confFilter, g)) })),
    ...confPicked.rest.map(c => ({ label: `Conf: ${c}`, onClear: () => setConfFilter(confFilter.filter(x => x !== c)) })),
    ...teamPicked.full.map(g => ({ label: `Teams: ${g.label}`, onClear: () => setTeamFilter(toggleGroup(teamFilter, g)) })),
    ...teamPicked.rest.map(t => ({ label: `Team: ${shortTeamLabel(t)}`, onClear: () => setTeamFilter(teamFilter.filter(x => x !== t)) })),
    ...levelFilter.map(l => ({ label: `Level: ${l}`, onClear: () => setLevelFilter(levelFilter.filter(x => x !== l)) })),
    ...archetypeFilter.map(a => ({ label: a, onClear: () => setArchetypeFilter(archetypeFilter.filter(x => x !== a)) })),
    ...(eliteOnly ? [{ label: "Elite archetypes", onClear: () => setEliteOnly(false) }] : []),
    ...tagFilter.map(t => ({ label: `Tag: ${t}`, onClear: () => setTagFilter(tagFilter.filter(x => x !== t)) })),
    ...ADVC_FIELDS.filter(f => rangeActive(f.key)).map(f => {
      const { min, max } = advcFilters[f.key];
      const range = min !== "" && max !== "" ? `${min}–${max}` : min !== "" ? `≥ ${min}` : `≤ ${max}`;
      return { label: `${f.label}: ${range}`, onClear: () => resetFields([f]) };
    }),
    ...(heightMin != null ? [{ label: `Ht ≥ ${formatHeight(heightMin)}`, onClear: () => setHeightMin(null) }] : []),
    ...(heightMax != null ? [{ label: `Ht ≤ ${formatHeight(heightMax)}`, onClear: () => setHeightMax(null) }] : []),
    ...(stateFilter !== "all" ? [{ label: `Loc: ${stateFilter}`, onClear: () => setStateFilter("all") }] : []),
  ];
  // name/portal checkboxes don't have their own chip, but should still count
  // toward "N active" so the collapsed summary is honest.
  const activeFilterCount = filterChips.length
    + (searchInput.trim() ? 1 : 0)
    + (portalOnly ? 1 : 0) + (includeUnevaluated ? 1 : 0);

  function clearAllFilters() {
    setSearchInput("");
    setPosFilter([]); setYearFilter([]); setConfFilter([]); setTeamFilter([]);
    setHeightMin(null); setHeightMax(null); setStateFilter("all");
    setLevelFilter([]); setArchetypeFilter([]); setEliteOnly(false); setTagFilter([]); setTagMatch("all");
    setPortalOnly(false); setIncludeUnevaluated(false);
    setAdvcFilters(emptyAdvc());
  }

  const sortCol = allCols.find(c => c.label === sortKey);
  function pickSort(label) {
    if (!label) { setSortKey(null); setSortDir("desc"); return; }
    setSortKey(label);
    setSortDir(allCols.find(c => c.label === label)?.text ? "asc" : "desc");
  }

  // Height min/max as dropdowns. A min above the max (or vice versa) just
  // matches nobody, same as typing it did — no need to block it.
  function heightSelect(value, onChange, anyLabel) {
    return (
      <select className="input" style={{
        width: "100%", minWidth: 0,
        ...(value != null ? { background: "rgba(91,156,246,.10)", borderColor: "rgba(91,156,246,.45)", color: "#5b9cf6" } : {}),
      }} value={value ?? ""} onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))}>
        <option value="">{anyLabel}</option>
        {HEIGHT_OPTIONS.map(h => <option key={h} value={h}>{formatHeight(h)}"</option>)}
      </select>
    );
  }

  // Min/max number pair for one ADVC_FIELDS entry (Advanced panel).
  function renderRangeField(f) {
    const activeStyle = side => advcFilters[f.key][side] !== ""
      ? { background: "rgba(91,156,246,.10)", borderColor: "rgba(91,156,246,.45)" } : {};
    return (
      <FilterField key={f.key} label={f.label}>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <input className="input" type="number" placeholder={suggestPlaceholder(f.lo)}
            style={{ width: "100%", minWidth: 0, fontSize: 13, ...activeStyle("min") }}
            value={advcFilters[f.key].min}
            onChange={e => setAdvc(f.key, "min", e.target.value)} />
          <span style={{ opacity: .35 }}>–</span>
          <input className="input" type="number" placeholder={suggestPlaceholder(f.hi)}
            style={{ width: "100%", minWidth: 0, fontSize: 13, ...activeStyle("max") }}
            value={advcFilters[f.key].max}
            onChange={e => setAdvc(f.key, "max", e.target.value)} />
        </div>
      </FilterField>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <>
      <SiteHeader stickyExtra={showStickyFilters && (
        <div className="sticky-subbar">
          <input className="input" type="search" placeholder="Player name…" style={{ flex: 1 }}
            value={searchInput} onChange={e => setSearchInput(e.target.value)} />
          <button type="button" className="btn btn-ghost" style={{ fontSize: 12, padding: "3px 10px", flexShrink: 0 }}
            onClick={() => {
              setFiltersOpen(true);
              filtersPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}>
            Filters{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
          </button>
        </div>
      )} />
      <div className="app-shell">
        <div className="app-top">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
            <h1 style={{ margin: 0 }}>{title}</h1>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {headerExtra}
              {isAdmin && !archiveMode && (
                <TeamAutocomplete
                  value={selectedTeam}
                  onChange={setSelectedTeam}
                  teams={allTeams}
                  placeholder="Select team…"
                />
              )}
              <button className="btn btn-ghost" style={{ position: "relative" }}
                onClick={() => setShowAdvanced(v => !v)}>
                Advanced Filters
                {advcActive && <span style={{ position: "absolute", top: 4, right: 4, width: 7, height: 7, borderRadius: "50%", background: "var(--accent, #6c8ebf)" }} />}
              </button>
              <button className="btn btn-ghost" onClick={() => setViewMode(v => v === "cards" ? "table" : "cards")}>
                {viewMode === "cards" ? "Table View" : "Card View"}
              </button>
            </div>
          </div>

          {/* AI-powered natural-language search — disabled for now until the
              nl-search edge function is reliable; re-enable by uncommenting. */}
          {/* <NLSearch onApply={applyAiFilters} /> */}

          {/* Filters */}
          <div ref={filtersPanelRef} style={{
            background: "var(--panel)", border: "1px solid var(--border)",
            borderRadius: 10, padding: "16px 20px", marginBottom: 14,
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: filtersOpen ? 14 : 0, gap: 10 }}>
              <button type="button" onClick={() => setFiltersOpen(o => !o)} style={{
                display: "flex", alignItems: "center", gap: 8, background: "none", border: "none",
                padding: 0, cursor: "pointer", color: "inherit", flex: 1, minWidth: 0, textAlign: "left",
              }}>
                <span style={{ fontSize: 11, opacity: .5, transform: filtersOpen ? "rotate(90deg)" : "none", transition: "transform .15s", flexShrink: 0 }}>▸</span>
                <span style={{ fontWeight: 700, fontSize: 13, textTransform: "uppercase", letterSpacing: ".06em", opacity: .7 }}>
                  Filters
                </span>
                {activeFilterCount > 0 && (
                  <span style={{
                    fontSize: 11, fontWeight: 700, padding: "1px 7px", borderRadius: 10,
                    background: "rgba(91,156,246,.18)", color: "#5b9cf6", flexShrink: 0,
                  }}>
                    {activeFilterCount} active
                  </span>
                )}
              </button>
              {activeFilterCount > 0 && (
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: "3px 10px", flexShrink: 0 }}
                  onClick={clearAllFilters}>
                  ↺ Reset
                </button>
              )}
            </div>

            {filtersOpen && (<>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "14px 16px", marginBottom: 14 }}>
              <FilterField label="Player">
                <input className="input" type="search" placeholder="Player name…" style={{ width: "100%" }}
                  value={searchInput} onChange={e => setSearchInput(e.target.value)} />
              </FilterField>
              <FilterField label="Conference">
                <MultiSelectFilter label="confs" options={conferences} value={confFilter} onChange={setConfFilter} width="100%" quickGroups={confLevels} />
              </FilterField>
              <FilterField label="Team">
                <MultiSelectFilter label="teams" options={teamOptions} value={teamFilter} onChange={setTeamFilter} width="100%" quickGroups={teamLevelBoxes} searchable />
              </FilterField>
              <FilterField label="Position">
                <MultiSelectFilter label="positions" options={LEGACY_BUCKETS} value={posFilter} onChange={setPosFilter} width="100%" />
              </FilterField>
              <FilterField label="Year">
                <MultiSelectFilter label="years" options={YEAR_OPTIONS} value={yearFilter} onChange={setYearFilter} width="100%" />
              </FilterField>
              <FilterField label="Height">
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  {heightSelect(heightMin, setHeightMin, "Min")}
                  <span style={{ opacity: .35 }}>–</span>
                  {heightSelect(heightMax, setHeightMax, "Max")}
                </div>
              </FilterField>
              <FilterField label="Home state">
                <select className="input" style={{ width: "100%" }} value={stateFilter} onChange={e => setStateFilter(e.target.value)}>
                  <option value="all">All locations</option>
                  {STATE_OPTIONS.map(o => <option key={o.label} value={o.label}>{o.label}</option>)}
                </select>
              </FilterField>
              {levelOpts.length > 0 && (
                <FilterField label="Projected level">
                  <MultiSelectFilter label="levels" options={levelOpts} value={levelFilter} onChange={setLevelFilter} width="100%" />
                </FilterField>
              )}
              {archetypeOpts.length > 0 && (
                <FilterField label="Archetype">
                  <MultiSelectFilter label="archetypes" options={archetypeOpts} value={archetypeFilter} onChange={setArchetypeFilter} width="100%" searchable />
                </FilterField>
              )}
              {tagOpts.length > 0 && (
                <FilterField label="Player traits">
                  <div style={{ display: "flex", gap: 4 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <MultiSelectFilter label="traits" options={tagOpts} value={tagFilter} onChange={setTagFilter} width="100%" searchable />
                    </div>
                    {tagFilter.length > 1 && (
                      <button type="button" className="btn btn-ghost" style={{ padding: "6px 7px", flexShrink: 0, fontSize: 11, whiteSpace: "nowrap" }}
                        title={tagMatch === "all" ? "Showing players with every selected trait (click for any)" : "Showing players with at least one selected trait (click for all)"}
                        onClick={() => setTagMatch(m => (m === "all" ? "any" : "all"))}>
                        {tagMatch === "all" ? "Has all" : "Has any"}
                      </button>
                    )}
                  </div>
                </FilterField>
              )}
              <FilterField label="Sort by">
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <select className="input" style={{ flex: 1, minWidth: 0 }}
                    value={sortKey || ""} onChange={e => pickSort(e.target.value)}>
                    <option value="">Default</option>
                    {SORT_GROUPS.map(g => {
                      // NIL columns aren't Sort by options, but one picked from a
                      // table header still has to show here as the current sort.
                      const opts = allCols.filter(c => c.group === g && (!c.nilOnly || c.label === sortKey));
                      return opts.length ? (
                        <optgroup key={g} label={g}>
                          {opts.map(c => <option key={c.label} value={c.label}>{c.title}</option>)}
                        </optgroup>
                      ) : null;
                    })}
                  </select>
                  <button type="button" className="btn btn-ghost" style={{ padding: "6px 9px", flexShrink: 0 }}
                    disabled={!sortKey}
                    title={!sortKey ? `Default order: ${defaultSort.title}, high to low` : sortCol?.text
                      ? (sortDir === "asc" ? "A → Z (click to flip)" : "Z → A (click to flip)")
                      : (sortDir === "desc" ? "High → Low (click to flip)" : "Low → High (click to flip)")}
                    onClick={() => setSortDir(d => (d === "asc" ? "desc" : "asc"))}>
                    {sortDir === "desc" ? "↓" : "↑"}
                  </button>
                </div>
              </FilterField>
            </div>

            <div style={{
              display: "flex", flexWrap: "wrap", gap: "10px 24px", alignItems: "center",
              paddingTop: 12, borderTop: "1px solid rgba(255,255,255,.06)",
            }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, opacity: .7, cursor: "pointer", userSelect: "none" }}>
                <input type="checkbox" checked={portalOnly} onChange={e => setPortalOnly(e.target.checked)} />
                Available in portal
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, opacity: portalOnly ? .7 : .3, cursor: portalOnly ? "pointer" : "default", userSelect: "none", paddingLeft: 10, borderLeft: "2px solid rgba(255,255,255,.1)" }}>
                <input type="checkbox" checked={includeCommitted} disabled={!portalOnly} onChange={e => setIncludeCommitted(e.target.checked)} />
                + already committed
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, opacity: .7, cursor: "pointer", userSelect: "none" }}>
                <input type="checkbox" checked={includeUnevaluated} onChange={e => setIncludeUnevaluated(e.target.checked)} />
                Show unevaluated
              </label>
              {archetypeOpts.length > 0 && (
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, opacity: .7, cursor: "pointer", userSelect: "none" }}>
                  <input type="checkbox" checked={eliteOnly} onChange={e => setEliteOnly(e.target.checked)} />
                  Elite archetypes only
                </label>
              )}
            </div>

            <FilterChips items={filterChips} onClearAll={clearAllFilters} />
            </>)}
          </div>

          {/* Advanced filter panel */}
          {showAdvanced && (
            <div style={{
              background: "var(--panel)", border: "1px solid var(--border)",
              borderRadius: 10, padding: "16px 20px", marginBottom: 14,
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <span style={{ fontWeight: 700, fontSize: 13, textTransform: "uppercase", letterSpacing: ".06em", opacity: .7 }}>
                  Advanced Filters
                </span>
                <button className="btn btn-ghost" style={{ fontSize: 12, padding: "3px 10px" }}
                  onClick={() => setAdvcFilters(emptyAdvc())}>
                  ↺ Reset
                </button>
              </div>
              {RANGE_GROUPS.filter(g => !g.nil || (nilVisible && showNil)).map((g, i) => (
                <div key={g.title} style={{ marginTop: i ? 16 : 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, opacity: .7, marginBottom: 10 }}>
                    {g.title}{g.hint && <span style={{ fontWeight: 400, opacity: .6 }}> · {g.hint}</span>}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "14px 16px" }}>
                    {g.fields.map(f => renderRangeField(f))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
            <div style={{ fontSize: 12, opacity: .45 }}>
              {loading ? "Loading…" : `${sorted.length} of ${players.length} players`}
              {!loading && sortCol && ` · sorted by ${sortCol.title}, ${sortCol.text
                ? (sortDir === "asc" ? "A → Z" : "Z → A")
                : (sortDir === "desc" ? "high → low" : "low → high")}`}
              {viewMode === "table" && !loading && " · click a header to sort"}
            </div>
            {!archiveMode && <BoardFreshness status={board.boardStatus} updatedAt={board.boardUpdatedAt} onRefresh={board.loadPortalBoard} />}
          </div>

        </div>

        {/* Card view */}
        {viewMode === "cards" && !loading && (
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {sorted.length === 0
              ? <div className="empty">No players match your filters.</div>
              : sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(p => {
                  return (
                    <div key={p.id} className="row row-click"
                      style={{ background: "var(--panel)", borderRadius: 8, marginBottom: 2 }}
                      onClick={e => { if (!e.target.closest("button,select")) setModal(p); }}>
                      <div className="row-main">
                        <div className="row-title">{p.name}</div>
                        <div className="row-sub">
                          {[p.team, legacyBucketFor(p), normalizeYear(p.year), p.height, p.hometown].filter(Boolean).join(" · ")}
                        </div>
                        {portalInfo[p.id] && (() => {
                          const { from_team, to_team } = portalInfo[p.id];
                          const fromLogo = teamLogos[from_team];
                          const toLogo   = to_team ? teamLogos[to_team] : null;
                          const circleStyle = { width: 32, height: 32, borderRadius: "50%", background: "rgba(255,255,255,.07)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden" };
                          const imgStyle = { width: "70%", height: "70%", objectFit: "contain" };
                          return (
                            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 5 }}>
                              {fromLogo
                                ? <div style={circleStyle}><img src={fromLogo} alt={from_team} style={imgStyle} onError={e => { e.target.style.display = "none"; }} /></div>
                                : <div style={{ ...circleStyle, fontSize: 10, opacity: .35 }}>?</div>
                              }
                              <span style={{ fontSize: 11, opacity: .35 }}>{from_team || "?"}</span>
                              <span style={{ fontSize: 11, opacity: .3, margin: "0 2px" }}>→</span>
                              {toLogo
                                ? <div style={circleStyle}><img src={toLogo} alt={to_team} style={imgStyle} onError={e => { e.target.style.display = "none"; }} /></div>
                                : <div style={{ ...circleStyle, fontSize: 10, opacity: .35 }}>?</div>
                              }
                              {to_team
                                ? <span style={{ fontSize: 11, fontWeight: 600, color: "#5b9cf6" }}>{to_team}</span>
                                : <span style={{ fontSize: 11, opacity: .3 }}>Undecided</span>
                              }
                            </div>
                          );
                        })()}
                        {showNil && <div className="row-sub">
                          <span style={{ fontWeight: 700, color: overallColor(overallFor(p, valueCeiling)) }}>
                            {overallFor(p, valueCeiling) != null ? `${overallFor(p, valueCeiling)} OVR` : "Unrated"}
                          </span>
                          {nilVisible && (p.marketLow > 0 || p.marketHigh > 0) && (
                            <span style={{ opacity: .6 }}>{"  ·  "}{nilRange(p.marketLow, p.marketHigh)}</span>
                          )}
                        </div>}
                        {(() => {
                          const s = p.stats || {};
                          const st = v => v != null && String(v) !== "NaN" ? Number(v).toFixed(1) : null;
                          const line = [
                            st(s.usg)  && `USG ${st(s.usg)}`,
                            st(s.ppg)  && `PPG ${st(s.ppg)}`,
                            st(s.rpg)  && `RPG ${st(s.rpg)}`,
                            st(s.apg)  && `APG ${st(s.apg)}`,
                          ].filter(Boolean).join("  ·  ");
                          return line ? <div className="row-sub" style={{ opacity: .75 }}>{line}</div> : null;
                        })()}
                        {archetypeLabels(p).map(name => (
                          <ArchetypeLabel key={name} label={name} style={{ marginTop: 7 }} />
                        ))}
                        {!levelOf(p) && <ProjectedLevel value={null} player={p} valueCeiling={valueCeiling} style={{ marginTop: 6 }} />}
                      </div>
                      {levelOf(p)?.level && (
                        <div className="row-level">
                          <div className="row-sub" style={{ marginBottom: 4 }}>Projected level</div>
                          <ProjectedLevel value={levelOf(p)} />
                        </div>
                      )}
                      {!archiveMode && (
                        <div className="row-actions">
                          <button className="btn btn-ghost"
                            disabled={inShortlist(p.id) || inRoster(p.id)}
                            onClick={e => { e.stopPropagation(); addToShortlist(p.id); }}>
                            Shortlist
                          </button>
                          <button className="btn btn-primary"
                            disabled={inRoster(p.id)}
                            onClick={e => { e.stopPropagation(); addToRoster(p.id); }}>
                            Roster
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
            }
          </div>
        )}

        {/* Table view */}
        {viewMode === "table" && !loading && (
          <div style={{ overflowX: "auto" }}>
            {sorted.length === 0
              ? <div className="empty">No players match your filters.</div>
              : (
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      {!archiveMode && <th style={thStyle}>Action</th>}
                      {cols.map(col => (
                        <th key={col.label} title={col.title} style={{ ...thStyle, cursor: "pointer", userSelect: "none" }}
                          onClick={() => handleSort(col.label)}>
                          {col.label}{" "}
                          <span style={{ opacity: sortKey === col.label ? 1 : 0.25 }}>
                            {sortKey === col.label && sortDir === "desc" ? "▼" : "▲"}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(p => {
                      const row = { ...p, _toTeam: portalInfo[p.id]?.to_team || "—" };
                      return (
                        <tr key={p.id} className="row-click"
                          onClick={e => { if (!e.target.closest("button,select")) setModal(p); }}
                          style={{ borderBottom: "1px solid var(--border)" }}>
                          {!archiveMode && (
                            <td style={tdStyle}>
                              <button className="btn btn-primary" style={{ fontSize: 11, padding: "3px 8px" }}
                                disabled={inRoster(p.id)}
                                onClick={e => { e.stopPropagation(); addToRoster(p.id); }}>
                                Roster
                              </button>{" "}
                              <button className="btn btn-ghost" style={{ fontSize: 11, padding: "3px 8px" }}
                                disabled={inShortlist(p.id) || inRoster(p.id)}
                                onClick={e => { e.stopPropagation(); addToShortlist(p.id); }}>
                                Shortlist
                              </button>
                            </td>
                          )}
                          {cols.map(col => (
                            <td key={col.label} style={tdStyle}>{col.get(row, valueCeiling)}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            }
          </div>
        )}

        {/* ── Pagination ── */}
        {!loading && sorted.length > PAGE_SIZE && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, marginTop: 20 }}>
            <button className="btn btn-ghost" disabled={page === 0} onClick={() => setPage(p => p - 1)}>
              ← Prev
            </button>
            <span style={{ fontSize: 13, opacity: .55 }}>
              Page {page + 1} of {Math.ceil(sorted.length / PAGE_SIZE)}
            </span>
            <button className="btn btn-ghost" disabled={(page + 1) * PAGE_SIZE >= sorted.length} onClick={() => setPage(p => p + 1)}>
              Next →
            </button>
          </div>
        )}

        {/* ── Disclaimer ── */}
        <div style={{ marginTop: 24, textAlign: "center", fontSize: 11, opacity: .4 }}>
          This is a Demo, all valuations are dynamic and subject to change.
        </div>
      </div>

      {modal && (
        <PlayerModal
          player={modal}
          {...(isWomens ? { sport: "womens" } : {})}
          {...(archiveMode ? { season } : {})}
          {...(archiveMode ? {} : { status: board.state.statusById?.[modal.id], onStatus: setStatus })}
          onClose={() => setModal(null)}
        />
      )}
    </>
  );
}

const thStyle = {
  padding: "10px 12px",
  textAlign: "left",
  background: "rgba(0,0,0,.6)",
  backdropFilter: "blur(6px)",
  position: "sticky",
  top: 0,
  whiteSpace: "nowrap",
  borderBottom: "1px solid var(--border)",
  fontWeight: 500,
  fontSize: 12,
};

const tdStyle = {
  padding: "8px 12px",
  whiteSpace: "nowrap",
  verticalAlign: "middle",
};
