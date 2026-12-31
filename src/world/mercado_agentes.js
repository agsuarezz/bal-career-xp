'use strict';
// Motor determinista de Mercado y Representantes (`mercado_agentes`) — Opción Híbrida A + C:
// - Nivel interno real de clubes (`media_XI`, `notaEquipo` 0..100) desde `nivel_clubes.json` -> `Player.bin` -> fallback de liga
// - Reputación de mercado (~50% OVR elegido, ~30% notaEquipo * factorParticipacion, ~20% rendimiento/hitos)
// - 5 representantes fijos por tramo de OVR (60-69, 70-79, 80-84, 85-89, 90+) + renovación sin penalización
// - Shortlist realista (3-5 clubes) y validador de ofertas FL27 con previsión de rol y excepción filial -> primer equipo

const fs = require('fs');
const path = require('path');
const { leagueTable, matchWinnerSide } = require('../save/blReader');
const { describe: describeFormation } = require('../save/formations');
const { computeClubStrengthFromDb, estimateFl27Overall } = require('../save/gameDb');
const { estimateOverall, ensureXpState, computeXpSummary } = require('./xpProgression');
const { ensureLifeHub, queueSaveEffects } = require('./lifeHub');
const { nationalTeams } = require('./mercato');
const { realTeam } = require('./competitions');
const { classifyLeague, getTransferWindowStatus } = require('./transferInterest');

const DEFAULT_AGENTS_PATH = path.join(__dirname, '..', '..', 'data', 'representantes.json');
const DEFAULT_LEAGUES_PATH = path.join(__dirname, '..', '..', 'data', 'ligas_afinidad.json');
const DEFAULT_CLUB_LEVELS_PATH = path.join(__dirname, '..', '..', 'data', 'nivel_clubes.json');
const TIER_ORDER = ['60-69', '70-79', '80-84', '85-89', '90+'];
const ARCHETYPES = ['nacional', 'mediterraneo', 'norte', 'minutos', 'comercial'];
const TOP5_LEAGUE_IDS = new Set(['17', '19', '18', '20', '50']);

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const round1 = (n) => Math.round(Number(n) * 10) / 10;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const cleanStr = (s, max = 140) => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const normName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

function hashStr(str) {
  let h = 2166136261;
  for (const c of String(str || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

function readJsonSafe(file, fallback = null) {
  try {
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* usar respaldo */ }
  return fallback;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function loadConfigWithSeed(defaultPath, dataDir, fileName) {
  const seed = readJsonSafe(defaultPath, {}) || {};
  if (!dataDir) return seed;
  const target = path.join(dataDir, fileName);
  if (!fs.existsSync(target)) {
    try { writeJsonAtomic(target, seed); } catch { /* solo lectura */ }
    return seed;
  }
  const loaded = readJsonSafe(target, null);
  return loaded && typeof loaded === 'object' ? { ...seed, ...loaded } : seed;
}

function loadAgentsConfig(dataDir = null) {
  const cfg = loadConfigWithSeed(DEFAULT_AGENTS_PATH, dataDir, 'representantes.json');
  const fuente = cfg.fuente_media === 'lifelegend_estimada' ? 'lifelegend_estimada' : 'fl27_manual';
  const tiers = {};
  for (const tk of TIER_ORDER) {
    const rawList = Array.isArray(cfg.tiers?.[tk]) ? cfg.tiers[tk] : [];
    tiers[tk] = rawList.slice(0, 5).map((a, idx) => ({
      id: cleanStr(a.id || `ag_${tk}_${idx}`, 50),
      name: cleanStr(a.name || `Agente ${idx + 1}`, 80),
      tier: tk,
      minReputation: clamp(Math.round(Number(a.minReputation) || 0), 0, 100),
      mandateSeasons: Math.max(1, Math.min(3, Math.round(Number(a.mandateSeasons) || 1))),
      archetype: ARCHETYPES.includes(a.archetype) ? a.archetype : ARCHETYPES[idx % ARCHETYPES.length],
      specialty: cleanStr(a.specialty || '', 120),
      bio: cleanStr(a.bio || '', 180),
    }));
  }
  return {
    fuente_media: fuente,
    earlyBreakCost: {
      type: cfg.earlyBreakCost?.type === 'reputation' ? 'reputation' : 'xp',
      xp: Math.max(0, Math.round(Number(cfg.earlyBreakCost?.xp ?? 150))),
      reputation: Math.max(0, Math.round(Number(cfg.earlyBreakCost?.reputation ?? 8))),
    },
    vetoedPenalty: {
      type: cfg.vetoedPenalty?.type === 'xp' ? 'xp' : 'reputation',
      reputation: Math.max(0, Math.round(Number(cfg.vetoedPenalty?.reputation ?? 10))),
      xp: Math.max(0, Math.round(Number(cfg.vetoedPenalty?.xp ?? 120))),
    },
    archetypes: cfg.archetypes || {},
    tiers,
  };
}

function saveAgentsConfig(dataDir, nextConfig) {
  const normalized = loadAgentsConfig(null);
  const merged = { ...normalized, ...(nextConfig && typeof nextConfig === 'object' ? nextConfig : {}) };
  if (dataDir) writeJsonAtomic(path.join(dataDir, 'representantes.json'), merged);
  return loadAgentsConfig(dataDir);
}

function loadLeaguesAffinityConfig(dataDir = null) {
  return loadConfigWithSeed(DEFAULT_LEAGUES_PATH, dataDir, 'ligas_afinidad.json');
}

function saveLeaguesAffinityConfig(dataDir, nextConfig) {
  const seed = readJsonSafe(DEFAULT_LEAGUES_PATH, {}) || {};
  const merged = { ...seed, ...(nextConfig && typeof nextConfig === 'object' ? nextConfig : {}) };
  if (dataDir) writeJsonAtomic(path.join(dataDir, 'ligas_afinidad.json'), merged);
  return loadLeaguesAffinityConfig(dataDir);
}

function normalizeClubLevelsConfig(raw) {
  const seed = readJsonSafe(DEFAULT_CLUB_LEVELS_PATH, {}) || {};
  const src = raw && typeof raw === 'object' ? raw : {};
  const escalaNotaEquipo = Array.isArray(src.escalaNotaEquipo) && src.escalaNotaEquipo.length
    ? src.escalaNotaEquipo
    : (seed.escalaNotaEquipo || []);
  const escaparateLigaTop5 = {
    enabled: src.escaparateLigaTop5?.enabled !== undefined
      ? Boolean(src.escaparateLigaTop5.enabled)
      : (seed.escaparateLigaTop5?.enabled !== false),
    maxBonus: clamp(Number(src.escaparateLigaTop5?.maxBonus ?? seed.escaparateLigaTop5?.maxBonus ?? 4), 0, 8),
  };
  const roleThresholds = {
    starterDiff: Number.isFinite(Number(src.roleThresholds?.starterDiff))
      ? Number(src.roleThresholds.starterDiff)
      : (seed.roleThresholds?.starterDiff ?? -2),
    rotationMinDiff: Number.isFinite(Number(src.roleThresholds?.rotationMinDiff))
      ? Number(src.roleThresholds.rotationMinDiff)
      : (seed.roleThresholds?.rotationMinDiff ?? -5),
  };
  const fallbackByLeagueTier = { ...(seed.fallbackByLeagueTier || {}), ...(src.fallbackByLeagueTier || {}) };
  const clubs = {};
  for (const [k, v] of Object.entries(src.clubs || {})) {
    if (!v || typeof v !== 'object') continue;
    const key = cleanStr(k, 80);
    const mediaXI = Number(v.mediaXI);
    if (!key || !Number.isFinite(mediaXI)) continue;
    clubs[key] = {
      clubName: cleanStr(v.clubName || key, 80),
      clubRef: v.clubRef != null && Number.isFinite(Number(v.clubRef)) ? Number(v.clubRef) : null,
      mediaXI: clamp(round2(mediaXI), 40, 99),
      mediaGlobal: Number.isFinite(Number(v.mediaGlobal)) ? clamp(round2(Number(v.mediaGlobal)), 40, 99) : clamp(round2(mediaXI - 1), 40, 99),
      season: cleanStr(v.season || '', 20),
      note: cleanStr(v.note || '', 140),
    };
  }
  return { escalaNotaEquipo, escaparateLigaTop5, roleThresholds, fallbackByLeagueTier, clubs };
}

function loadClubLevelsConfig(dataDir = null) {
  const raw = loadConfigWithSeed(DEFAULT_CLUB_LEVELS_PATH, dataDir, 'nivel_clubes.json');
  return normalizeClubLevelsConfig(raw);
}

function saveClubLevelsConfig(dataDir, nextConfig) {
  const cur = loadClubLevelsConfig(dataDir);
  const nextRaw = {
    ...cur,
    ...(nextConfig && typeof nextConfig === 'object' ? nextConfig : {}),
    escaparateLigaTop5: {
      ...cur.escaparateLigaTop5,
      ...(nextConfig?.escaparateLigaTop5 || {}),
    },
    roleThresholds: {
      ...cur.roleThresholds,
      ...(nextConfig?.roleThresholds || {}),
    },
    clubs: nextConfig?.clubs !== undefined ? nextConfig.clubs : cur.clubs,
  };
  const normalized = normalizeClubLevelsConfig(nextRaw);
  if (dataDir) writeJsonAtomic(path.join(dataDir, 'nivel_clubes.json'), normalized);
  return normalized;
}

function ovrTierKey(ovr) {
  const v = Number(ovr) || 65;
  if (v >= 90) return '90+';
  if (v >= 85) return '85-89';
  if (v >= 80) return '80-84';
  if (v >= 70) return '70-79';
  return '60-69';
}

function nextTierOf(tierKey) {
  const idx = TIER_ORDER.indexOf(tierKey);
  return idx >= 0 && idx < TIER_ORDER.length - 1 ? TIER_ORDER[idx + 1] : null;
}

function parseSeasonEndYear(seasonStr, fallbackYear = 2027) {
  const m = /(\d{4})(?:\s*[-/]\s*(\d{4}))?/.exec(String(seasonStr || ''));
  if (!m) return fallbackYear;
  return Number(m[2] || m[1]);
}

function addSeasonsToLabel(seasonStr, extraSeasons) {
  const m = /(\d{4})\s*[-/]\s*(\d{4})/.exec(String(seasonStr || ''));
  if (m) {
    const y1 = Number(m[1]) + extraSeasons;
    const y2 = Number(m[2]) + extraSeasons;
    return `${y1}-${y2}`;
  }
  const y = parseSeasonEndYear(seasonStr, 2027) + extraSeasons;
  return String(y);
}

function ensureMercadoAgentesState(state, agentsConfig = null) {
  const cfg = agentsConfig || loadAgentsConfig(null);
  state.mercadoAgentes ||= {
    ovrSource: cfg.fuente_media || 'fl27_manual',
    manualOvr: null,
    showcaseBonusEnabled: null,
    activeAgent: null,
    internalReputation: 0,
    shortlist: [],
    shortlistMeta: null,
    history: [],
    claimedIds: [],
    earlyBreakMode: cfg.earlyBreakCost?.type || 'xp',
    vetoedPenaltyMode: cfg.vetoedPenalty?.type || 'reputation',
    deadlineDay: null,
    lastSyncDate: null,
  };
  const ma = state.mercadoAgentes;
  if (ma.ovrSource !== 'fl27_manual' && ma.ovrSource !== 'lifelegend_estimada') {
    ma.ovrSource = cfg.fuente_media || 'fl27_manual';
  }
  if (ma.manualOvr != null && ma.manualOvr !== '') {
    const n = Number(ma.manualOvr);
    ma.manualOvr = (Number.isFinite(n) && n >= 40 && n <= 99) ? Math.round(n) : null;
  } else {
    ma.manualOvr = null;
  }
  if (ma.showcaseBonusEnabled !== undefined && ma.showcaseBonusEnabled !== null) {
    ma.showcaseBonusEnabled = Boolean(ma.showcaseBonusEnabled);
  }
  if (!Number.isFinite(Number(ma.internalReputation))) ma.internalReputation = 0;
  if (!Array.isArray(ma.shortlist)) ma.shortlist = [];
  if (!Array.isArray(ma.history)) ma.history = [];
  if (!Array.isArray(ma.claimedIds)) ma.claimedIds = [];
  if (ma.earlyBreakMode !== 'xp' && ma.earlyBreakMode !== 'reputation') ma.earlyBreakMode = cfg.earlyBreakCost?.type || 'xp';
  if (ma.vetoedPenaltyMode !== 'xp' && ma.vetoedPenaltyMode !== 'reputation') ma.vetoedPenaltyMode = cfg.vetoedPenalty?.type || 'reputation';
  return ma;
}

function resolveLeagueMeta(compId, compName, leaguesCfg) {
  const leagues = leaguesCfg?.leagues || {};
  if (compId != null && leagues[String(compId)]) {
    return { ...leagues[String(compId)], leagueId: Number(compId) };
  }
  const q = normName(compName);
  if (q) {
    for (const entry of Object.values(leagues)) {
      if (normName(entry.name) === q || (Array.isArray(entry.aliases) && entry.aliases.some((al) => normName(al) === q))) {
        return { ...entry, leagueId: Number(entry.id) };
      }
    }
    for (const entry of Object.values(leagues)) {
      if (Array.isArray(entry.aliases) && entry.aliases.some((al) => q.includes(normName(al)))) {
        return { ...entry, leagueId: Number(entry.id) };
      }
    }
  }
  const classified = classifyLeague(compId, compName);
  if (classified) {
    const tier = classified.isTop5 && classified.tier === 1
      ? 'top5_mid'
      : classified.tier === 2
        ? 'top5_tier2'
        : 'bridge_mid';
    const regionMap = { ES: 'iberia', PT: 'iberia', IT: 'italia', EN: 'anglo', SC: 'anglo', FR: 'centroeuropa', DE: 'centroeuropa', NL: 'norte_benelux', BE: 'norte_benelux', DK: 'norte_benelux', BR: 'latam', AR: 'latam', CO: 'latam', CL: 'latam' };
    return {
      id: classified.id,
      leagueId: classified.id,
      name: compName || classified.name || 'Liga',
      country: classified.country,
      region: regionMap[classified.country] || 'este_exoticas',
      tier,
      baseReputation: Math.round(classified.level * 28),
      minOvr: classified.tier === 1 ? 69 : 62,
    };
  }
  return {
    id: compId ?? null,
    leagueId: compId ?? null,
    name: compName || 'Liga',
    country: null,
    region: 'iberia',
    tier: 'top5_tier2',
    baseReputation: 11,
    minOvr: 62,
  };
}

function interpolateScale(mediaXI, brackets) {
  const list = [...(Array.isArray(brackets) ? brackets : [])]
    .filter((b) => Number.isFinite(Number(b.minMedia)) && Number.isFinite(Number(b.maxMedia)))
    .sort((a, b) => Number(a.minMedia) - Number(b.minMedia));
  if (!list.length) return clamp(Math.round((mediaXI - 55) * 2.5), 20, 100);
  const m = Number(mediaXI);
  if (m <= Number(list[0].minMedia)) return Number(list[0].minNota);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const loM = Number(b.minMedia);
    const hiM = Number(b.maxMedia);
    const loN = Number(b.minNota);
    const hiN = Number(b.maxNota);
    if (m >= loM && m <= hiM) {
      const span = Math.max(0.01, hiM - loM);
      return loN + ((m - loM) / span) * (hiN - loN);
    }
    const next = list[i + 1];
    if (next && m > hiM && m < Number(next.minMedia)) {
      const gap = Math.max(0.01, Number(next.minMedia) - hiM);
      return hiN + ((m - hiM) / gap) * (Number(next.minNota) - hiN);
    }
  }
  const last = list[list.length - 1];
  return Number(last.maxNota);
}

function computeNotaEquipo(mediaXI, { leagueMeta = null, config = null, showcaseBonusEnabled = null } = {}) {
  const cfg = config || normalizeClubLevelsConfig(null);
  const baseNota = clamp(Math.round(interpolateScale(mediaXI, cfg.escalaNotaEquipo)), 15, 100);
  const esc = cfg.escaparateLigaTop5 || { enabled: true, maxBonus: 4 };
  const enabled = showcaseBonusEnabled !== null && showcaseBonusEnabled !== undefined
    ? Boolean(showcaseBonusEnabled)
    : Boolean(esc.enabled);

  const isTop5First = Boolean(
    leagueMeta && (
      TOP5_LEAGUE_IDS.has(String(leagueMeta.id ?? leagueMeta.leagueId ?? ''))
      || ['top5_elite', 'top5_mid', 'top5_low'].includes(leagueMeta.tier)
    )
  );
  let showcaseBonus = 0;
  if (enabled && isTop5First && esc.maxBonus > 0) {
    const maxB = Number(esc.maxBonus) || 4;
    showcaseBonus = mediaXI >= 78 ? maxB : mediaXI >= 73 ? Math.max(1, Math.round(maxB * 0.75)) : Math.max(1, Math.round(maxB * 0.5));
  }
  const notaEquipo = clamp(baseNota + showcaseBonus, 15, 100);
  return { notaEquipo, baseNota, showcaseBonus };
}

function predictPlayerRole(userOvr, targetMediaXI, config = null) {
  const cfg = config || normalizeClubLevelsConfig(null);
  const starterDiff = Number(cfg.roleThresholds?.starterDiff ?? -2);
  const rotationMinDiff = Number(cfg.roleThresholds?.rotationMinDiff ?? -5);
  const diff = round1(Number(userOvr) - Number(targetMediaXI));
  if (diff >= starterDiff) {
    return { code: 'starter', label: 'Titular / pieza clave', diff };
  }
  if (diff >= rotationMinDiff) {
    return { code: 'rotation', label: 'Rotación / salto ambicioso', diff };
  }
  return { code: 'bench_risk', label: 'Riesgo alto de banquillo', diff };
}

function findManualClubOverride(clubRef, clubName, clubLevelsConfig) {
  const clubs = clubLevelsConfig?.clubs || {};
  if (clubRef != null && clubs[String(clubRef)]) {
    return clubs[String(clubRef)];
  }
  const nq = normName(clubName);
  if (nq) {
    for (const [k, v] of Object.entries(clubs)) {
      if (normName(k) === nq || normName(v?.clubName) === nq) return v;
      if (clubRef != null && v?.clubRef != null && Number(v.clubRef) === Number(clubRef)) return v;
    }
  }
  return null;
}

function resolveClubInternalLevel(teamOrRef, clubName, {
  career = null,
  snapshot = null,
  db = null,
  clubLevelsConfig = null,
  leagueMeta = null,
  rankFrac = 0.5,
  userPlayerId = null,
  userOvr = null,
} = {}) {
  const cfg = clubLevelsConfig || loadClubLevelsConfig(null);
  const teamObj = (teamOrRef && typeof teamOrRef === 'object')
    ? teamOrRef
    : (career?.teams && teamOrRef != null ? career.teams.get(Number(teamOrRef)) : null);
  const ref = teamObj?.ref ?? (typeof teamOrRef === 'number' ? teamOrRef : null);
  const resolvedName = clubName || teamObj?.name || snapshot?.club?.name || '';

  // 1. Prioridad máxima: override manual en nivel_clubes.json
  const override = findManualClubOverride(ref, resolvedName, cfg);
  if (override && Number.isFinite(Number(override.mediaXI))) {
    return {
      mediaXI: round2(Number(override.mediaXI)),
      mediaGlobal: Number.isFinite(Number(override.mediaGlobal)) ? round2(Number(override.mediaGlobal)) : round2(Number(override.mediaXI) - 1),
      xiResolved: 11,
      xiTotal: 11,
      rosterResolved: teamObj?.roster?.length || 22,
      rosterTotal: teamObj?.roster?.length || 22,
      levelSource: 'nivel_clubes.json',
      overrideNote: override.note || '',
    };
  }

  // 2. Player.bin + startingXiIds / roster
  if (teamObj && db?.ovrs?.size) {
    const str = computeClubStrengthFromDb(teamObj, db, { userPlayerId, userOvr });
    if (str.mediaXI != null && str.xiResolved >= 6) {
      return {
        ...str,
        levelSource: 'Player.bin',
        overrideNote: '',
      };
    }
  }

  // 3. Fallback por tier de liga + puesto en tabla
  const tier = leagueMeta?.tier || 'top5_tier2';
  const baseMedia = Number(cfg.fallbackByLeagueTier?.[tier] ?? 70.0);
  const mediaXI = clamp(round2(baseMedia + (Number(rankFrac ?? 0.5) - 0.5) * 4.0), 58, 90);
  return {
    mediaXI,
    mediaGlobal: round2(mediaXI - 1.2),
    xiResolved: 0,
    xiTotal: 11,
    rosterResolved: 0,
    rosterTotal: teamObj?.roster?.length || 0,
    levelSource: 'Fallback',
    overrideNote: '',
  };
}

function resolveTableStanding(snapshot) {
  const table = Array.isArray(snapshot?.table) ? snapshot.table : [];
  const myClubRef = snapshot?.club?.ref;
  const myClubName = snapshot?.club?.name;
  const myRow = table.find(
    (r) => r.mine || (myClubRef != null && r.ref === myClubRef) || (myClubName && r.team === myClubName),
  ) || null;
  const rankFrac = (myRow && table.length > 1)
    ? clamp(1 - (myRow.pos - 1) / Math.max(1, table.length - 1), 0, 1)
    : 0.5;
  return { table, myRow, rankFrac };
}

function computeParticipationFactor(snapshot) {
  const st = snapshot?.stats?.total || {};
  const apps = Number(st.apps) || 0;
  const starts = Number(st.starts) || 0;
  const minutes = Number(st.minutes) || 0;
  const { myRow } = resolveTableStanding(snapshot);
  const fixturesPlayed = (snapshot?.fixtures || []).filter((f) => f.played).length;
  const clubPlayed = Math.max(apps, fixturesPlayed, Number(myRow?.p) || 0);

  if (clubPlayed <= 0) return 0.75;
  const minShare = clamp(minutes / (clubPlayed * 90), 0, 1);
  const startShare = clamp(starts / clubPlayed, 0, 1);
  const raw = 0.65 * minShare + 0.35 * startShare;
  if (raw >= 0.82) return 1.0;
  return round2(0.40 + (raw / 0.82) * 0.60);
}

function computeOptaScoutingPulse(snapshot, state = null, ovrUsed = null) {
  const st = snapshot?.stats?.total || {};
  const apps = Number(st.apps) || 0;
  const starts = Number(st.starts) || 0;
  const minutes = Number(st.minutes) || 0;
  const goals = Number(st.goals) || 0;
  const assists = Number(st.assists) || 0;
  const ga = goals + assists;
  const avgRating = Number.isFinite(Number(st.avgRating)) ? round2(Number(st.avgRating)) : null;
  const gaPer90 = minutes >= 30
    ? round2((ga * 90) / minutes)
    : (apps > 0 ? round2(ga / apps) : 0);

  const recentPlayed = (snapshot?.fixtures || [])
    .filter((f) => f && f.played && f.me && Number.isFinite(Number(f.me.rating)))
    .slice(-5);
  const recentAvgRating = recentPlayed.length
    ? round2(recentPlayed.reduce((s, f) => s + Number(f.me.rating), 0) / recentPlayed.length)
    : avgRating;

  const { myRow, rankFrac } = resolveTableStanding(snapshot);
  const fixturesPlayed = (snapshot?.fixtures || []).filter((f) => f.played).length;
  const clubPlayed = Math.max(apps, fixturesPlayed, Number(myRow?.p) || 0);

  const myClub = snapshot?.club?.name || '';
  const keyMap = state?.keyFixtures || {};
  let keyMatchesGood = 0;
  for (const f of snapshot?.fixtures || []) {
    if (!f?.played || !f?.me) continue;
    const key = `${f.date}|${f.home || ''}|${f.away || ''}`;
    if ((keyMap[key]?.multiplier ?? 1) <= 1) continue;
    const fGa = (Number(f.me.goals) || 0) + (Number(f.me.assists) || 0);
    const side = f.home === myClub ? 0 : f.away === myClub ? 1 : -1;
    const won = side >= 0 && matchWinnerSide(f) === side;
    if (fGa >= 1 || won || (f.me.starter && (Number(f.me.minutes) || 0) >= 65)) keyMatchesGood++;
  }

  const gaPts = clamp(Math.round(gaPer90 * 48), 0, 40);
  const shareMin = clamp(minutes / Math.max(1, clubPlayed * 90), 0, 1);
  const shareStarts = clamp(starts / Math.max(1, clubPlayed), 0, 1);
  const minutesPts = clamp(Math.round(shareMin * 22 + shareStarts * 8 + Math.min(5, minutes / 300)), 0, 35);
  const momPts = clamp(Math.round(rankFrac * 10) + Math.min(5, keyMatchesGood * 2), 0, 15);
  const volPts = clamp(Math.round(minutes / 120), 0, 10);
  const optaScore = clamp(gaPts + minutesPts + momPts + volPts, 0, 100);

  const primeraRadar = Boolean(
    ga >= 2
    || gaPer90 >= 0.45
    || (minutes >= 540 && rankFrac >= 0.55)
    || (ovrUsed != null && ovrUsed >= 71 && apps >= 2)
  );

  const gaPer90Label = `${gaPer90.toFixed(2)} G+A/90`;
  const minutesLabel = minutes > 0 ? `${minutes} min · ${starts} tit.` : `${apps} PJ`;
  const tableBadge = myRow?.pos ? `${myRow.pos}º en liga` : null;
  const ratingLabel = avgRating != null ? `Nota ${avgRating.toFixed(1)}` : 'Sin nota';
  const badges = [gaPer90Label, minutesLabel];
  if (tableBadge) badges.push(tableBadge);
  if (keyMatchesGood > 0) badges.push(`${keyMatchesGood} ${keyMatchesGood === 1 ? 'cita clave' : 'citas clave'}`);
  if (primeraRadar) badges.push('Radar 1.ª División');

  return {
    apps,
    starts,
    minutes,
    goals,
    assists,
    ga,
    gaPer90,
    avgRating,
    recentAvgRating,
    rankFrac: round2(rankFrac),
    tablePos: myRow?.pos ?? null,
    keyMatchesGood,
    optaScore,
    primeraRadar,
    gaPer90Label,
    minutesLabel,
    tableBadge,
    ratingLabel,
    badges,
    summary: `${gaPer90Label} · ${minutesLabel}${apps > 0 ? ` (${apps} PJ)` : ''}`,
  };
}

function computeMarketReputation(state, snapshot, {
  dataDir = null,
  agentsConfig = null,
  leaguesConfig = null,
  clubLevelsConfig = null,
  career = null,
  db = null,
} = {}) {
  const cfg = agentsConfig || loadAgentsConfig(dataDir);
  const lCfg = leaguesConfig || loadLeaguesAffinityConfig(dataDir);
  const clCfg = clubLevelsConfig || loadClubLevelsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);

  const prof = snapshot?.player?.profile || {};
  const pos = prof.position || 'AC';
  const ovrEstimated = prof?.abilities
    ? estimateFl27Overall(prof.abilities, pos)
    : estimateOverall(prof.abilities, pos);
  const ovrSource = ma.ovrSource;
  const hasValidManualOvr = ma.manualOvr != null && ma.manualOvr !== '' && Number.isFinite(Number(ma.manualOvr));
  const ovrUsed = (ovrSource === 'fl27_manual' && hasValidManualOvr)
    ? clamp(Math.round(Number(ma.manualOvr)), 40, 99)
    : ovrEstimated;

  // 1) ~50% OVR elegido (40..99 mapeado entre 0..50 pts)
  const ovrPts = clamp(Math.round(((ovrUsed - 55) / 40) * 50), 0, 50);

  // 2) ~30% nivel real del club (notaEquipo * factorParticipación)
  const leagueMeta = resolveLeagueMeta(snapshot?.league?.id, snapshot?.league?.name, lCfg);
  const { rankFrac } = resolveTableStanding(snapshot);
  const myClubTeam = career?.teams?.get?.(snapshot?.club?.ref) || {
    ref: snapshot?.club?.ref,
    name: snapshot?.club?.name,
    roster: snapshot?.playerIds ? Object.values(snapshot.playerIds) : [],
    startingXiIds: (snapshot?.squad || []).filter((p) => p.inStartingXi).map((p) => p.id),
  };

  const levelInfo = resolveClubInternalLevel(myClubTeam, snapshot?.club?.name, {
    career,
    snapshot,
    db,
    clubLevelsConfig: clCfg,
    leagueMeta,
    rankFrac,
    userPlayerId: snapshot?.player?.id ?? null,
    userOvr: ovrUsed,
  });

  const showcaseEnabled = ma.showcaseBonusEnabled !== null && ma.showcaseBonusEnabled !== undefined
    ? Boolean(ma.showcaseBonusEnabled)
    : Boolean(clCfg.escaparateLigaTop5?.enabled);

  const notaObj = computeNotaEquipo(levelInfo.mediaXI, {
    leagueMeta,
    config: clCfg,
    showcaseBonusEnabled: showcaseEnabled,
  });
  const participationFactor = computeParticipationFactor(snapshot);
  const effectiveClubNota = round1(notaObj.notaEquipo * participationFactor);
  const clubPts = clamp(Math.round((effectiveClubNota / 100) * 30), 3, 30);

  // 3) ~20% rendimiento de temporada + pulso Opta + hitos
  const optaPulse = computeOptaScoutingPulse(snapshot, state, ovrUsed);
  const st = snapshot?.stats?.total || {};
  const apps = Number(st.apps) || 0;
  const minutes = Number(st.minutes) || 0;
  const ga = (Number(st.goals) || 0) + (Number(st.assists) || 0);
  const recApps = Number(snapshot?.player?.careerRecords?.combinedTotals?.apps || 0);
  const completedChallenges = (state?.challenges?.history || []).filter((h) => h.status === 'completed').length;
  const keyMatchesPlayed = Object.values(state?.keyFixtures || {}).filter((k) => k?.played && (k?.multiplier ?? 1) > 1).length;
  const trophies = (snapshot?.trophies?.length || 0) + Object.values(state?.seasons || {}).reduce((s, x) => s + (x?.trophies?.length || 0), 0);
  const seasonAwardPts = Math.min(4, (state?.awards?.seasons?.length || 0) * 2 + (state?.paperAwards?.potm?.length || 0));

  let perfRaw = 0;
  perfRaw += Math.min(5, Math.floor((apps + recApps * 0.25) / 5));
  perfRaw += Math.min(5, Math.floor(ga / 2));
  perfRaw += Math.min(5, Math.floor(minutes / 320) + (participationFactor >= 0.72 ? 2 : 0));
  if (rankFrac >= 0.60 && participationFactor >= 0.55) {
    perfRaw += rankFrac >= 0.75 ? 3 : 2;
  }
  perfRaw += Math.min(3, completedChallenges + keyMatchesPlayed);
  perfRaw += Math.min(4, trophies * 2 + seasonAwardPts);
  perfRaw += Math.min(2, Math.floor(optaPulse.optaScore / 35));
  const perfPts = clamp(perfRaw, 0, 20);

  const repAdjust = clamp(Math.round(Number(ma.internalReputation) || 0), -25, 25);
  const score = clamp(ovrPts + clubPts + perfPts + repAdjust, 0, 100);

  const tierKey = ovrTierKey(ovrUsed);
  const nextTierKey = nextTierOf(tierKey);
  const activeTierIdx = ma.activeAgent ? TIER_ORDER.indexOf(ma.activeAgent.tier) : -1;
  const currentTierIdx = TIER_ORDER.indexOf(tierKey);
  const canStepUp = Boolean(ma.activeAgent && currentTierIdx > activeTierIdx);

  const clubLevel = {
    notaEquipo: notaObj.notaEquipo,
    baseNota: notaObj.baseNota,
    showcaseBonus: notaObj.showcaseBonus,
    showcaseBonusEnabled: showcaseEnabled,
    mediaXI: levelInfo.mediaXI,
    mediaGlobal: levelInfo.mediaGlobal,
    levelSource: levelInfo.levelSource,
    xiResolved: levelInfo.xiResolved,
    xiTotal: levelInfo.xiTotal,
    participationFactor,
    effectiveClubNota,
  };

  return {
    score,
    ovrUsed,
    ovrEstimated,
    ovrSource,
    tierKey,
    nextTierKey,
    leagueMeta,
    clubLevel,
    rankFrac: round2(rankFrac),
    participationFactor,
    optaPulse,
    parts: {
      ovrPts,
      clubPts,
      perfPts,
      repAdjust,
      notaEquipo: clubLevel.notaEquipo,
      mediaXI: clubLevel.mediaXI,
      mediaGlobal: clubLevel.mediaGlobal,
      levelSource: clubLevel.levelSource,
      participationFactor,
      effectiveClubNota,
      showcaseBonus: clubLevel.showcaseBonus,
      optaScore: optaPulse.optaScore,
      gaPer90: optaPulse.gaPer90,
      primeraRadar: optaPulse.primeraRadar,
    },
    canStepUp,
  };
}

function isMandateExpired(activeAgent, snapshot) {
  if (!activeAgent) return false;
  const curEnd = parseSeasonEndYear(snapshot?.season || snapshot?.gameDate?.slice(0, 4), 2027);
  const expEnd = parseSeasonEndYear(activeAgent.expiresAfterSeason || activeAgent.signedSeason, curEnd);
  return curEnd > expEnd;
}

function getAgentsCatalogForState(state, snapshot, { dataDir = null, career = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const lCfg = loadLeaguesAffinityConfig(dataDir);
  const clCfg = loadClubLevelsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const rep = computeMarketReputation(state, snapshot, { dataDir, agentsConfig: cfg, leaguesConfig: lCfg, clubLevelsConfig: clCfg, career, db });
  const expired = isMandateExpired(ma.activeAgent, snapshot);
  const canInterview = !ma.activeAgent || expired || rep.canStepUp;

  const tierAgents = (cfg.tiers[rep.tierKey] || []).map((a) => {
    const isCurrent = Boolean(ma.activeAgent && ma.activeAgent.id === a.id && !expired);
    const eligible = rep.score >= a.minReputation;
    const interviewAvailable = !isCurrent && eligible && canInterview;
    return {
      ...a,
      archetypeMeta: cfg.archetypes?.[a.archetype] || null,
      isCurrent,
      eligible,
      interviewAvailable,
      requiresEarlyBreak: Boolean(ma.activeAgent && !expired && !rep.canStepUp && !isCurrent),
      availabilityLabel: isCurrent
        ? 'Agente activo'
        : !eligible
          ? `Requiere reputación ${a.minReputation}`
          : (canInterview ? 'Disponible para entrevistar' : 'Disponible (ruptura anticipada)'),
    };
  });

  const nextTierPreview = rep.nextTierKey
    ? {
      tierKey: rep.nextTierKey,
      agents: (cfg.tiers[rep.nextTierKey] || []).map((a) => ({
        ...a,
        archetypeMeta: cfg.archetypes?.[a.archetype] || null,
        locked: true,
        lockedReason: `Requiere tramo OVR ${rep.nextTierKey} y reputación ${a.minReputation}`,
      })),
    }
    : null;

  return {
    tierKey: rep.tierKey,
    canInterview,
    mandateExpired: expired,
    agents: tierAgents,
    nextTierPreview,
  };
}

function recordHistory(ma, entry) {
  if (!entry || ma.history.some((h) => h.id === entry.id)) return false;
  ma.history.unshift(entry);
  if (ma.history.length > 60) ma.history.length = 60;
  return true;
}

function renewAgent(state, snapshot, { dataDir = null, career = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  if (!ma.activeAgent) throw new Error('No tienes ningún representante activo para renovar.');
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const curSeason = String(snapshot?.season || today.slice(0, 4));
  const baseSeasonEnd = Math.max(
    parseSeasonEndYear(curSeason, 2027),
    parseSeasonEndYear(ma.activeAgent.expiresAfterSeason, 2027),
  );
  const baseSeasonStr = `${baseSeasonEnd - 1}-${baseSeasonEnd}`;
  const seasonsToAdd = Math.max(1, Number(ma.activeAgent.mandateSeasons) || 1);
  ma.activeAgent.expiresAfterSeason = addSeasonsToLabel(baseSeasonStr, seasonsToAdd);
  ma.activeAgent.renewedAt = today;

  recordHistory(ma, {
    id: `agent_renew:${ma.activeAgent.id}:${curSeason}:${today}`,
    type: 'agent_renewed',
    status: 'renewed',
    date: today,
    season: curSeason,
    title: `Renovación de representante: ${ma.activeAgent.name}`,
    detail: `Mandato ampliado hasta ${ma.activeAgent.expiresAfterSeason} (sin penalización)`,
    agentName: ma.activeAgent.name,
    xpDelta: 0,
    reputationDelta: 0,
  });

  return {
    ok: true,
    renewed: true,
    agent: ma.activeAgent,
    earlyBreakApplied: false,
    costApplied: null,
    view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }),
  };
}

function signAgent(state, snapshot, agentId, { dataDir = null, career = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const rep = computeMarketReputation(state, snapshot, { dataDir, agentsConfig: cfg, career, db });
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const season = String(snapshot?.season || today.slice(0, 4));

  const tierAgents = cfg.tiers[rep.tierKey] || [];
  const allAgents = Object.values(cfg.tiers).flat();
  const target = tierAgents.find((a) => a.id === agentId) || allAgents.find((a) => a.id === agentId);
  if (!target) throw new Error('Representante no encontrado.');
  if (TIER_ORDER.indexOf(target.tier) > TIER_ORDER.indexOf(rep.tierKey)) {
    throw new Error(`Este agente pertenece al tramo ${target.tier} (tu media actual es ${rep.ovrUsed}).`);
  }
  if (rep.score < target.minReputation) {
    throw new Error(`Necesitas ${target.minReputation} de reputación de mercado para firmar con ${target.name} (tienes ${rep.score}).`);
  }

  // Renovación sin penalización si el jugador elige al mismo agente activo.
  if (ma.activeAgent && ma.activeAgent.id === target.id) {
    if (isMandateExpired(ma.activeAgent, snapshot)) {
      return renewAgent(state, snapshot, { dataDir, career, db });
    }
    return { ok: true, alreadyActive: true, agent: ma.activeAgent, earlyBreakApplied: false, view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }) };
  }

  let earlyBreakApplied = false;
  let costApplied = null;
  const expired = isMandateExpired(ma.activeAgent, snapshot);
  if (ma.activeAgent && !expired && !rep.canStepUp) {
    const prevAgent = ma.activeAgent;
    const breakId = `agent_break:${prevAgent.id}:${target.id}:${season}:${today}`;
    if (!ma.claimedIds.includes(breakId)) {
      ma.claimedIds.push(breakId);
      earlyBreakApplied = true;
      if (ma.earlyBreakMode === 'xp') {
        const xp = ensureXpState(state);
        const curSummary = computeXpSummary(state);
        const unspent = Math.max(0, curSummary.earned - curSummary.spent);
        const penalty = Math.min(cfg.earlyBreakCost.xp, unspent);
        xp.agentPenalties[breakId] = { id: breakId, xp: penalty, date: today, title: `Ruptura anticipada con ${prevAgent.name}` };
        costApplied = { type: 'xp', amount: penalty };
      } else {
        ma.internalReputation = clamp((ma.internalReputation || 0) - cfg.earlyBreakCost.reputation, -25, 25);
        costApplied = { type: 'reputation', amount: cfg.earlyBreakCost.reputation };
      }
      recordHistory(ma, {
        id: breakId,
        type: 'agent_break',
        status: 'early_break',
        date: today,
        season,
        title: `Ruptura anticipada con ${prevAgent.name}`,
        detail: costApplied.type === 'xp' ? `-${costApplied.amount} XP de compensación` : `-${costApplied.amount} reputación de mercado`,
        agentName: prevAgent.name,
        xpDelta: costApplied.type === 'xp' ? -costApplied.amount : 0,
        reputationDelta: costApplied.type === 'reputation' ? -costApplied.amount : 0,
      });
    }
  }

  const expiresAfterSeason = addSeasonsToLabel(season, Math.max(0, (target.mandateSeasons || 1) - 1));
  ma.activeAgent = {
    id: target.id,
    name: target.name,
    tier: target.tier,
    archetype: target.archetype,
    specialty: target.specialty,
    minReputation: target.minReputation,
    mandateSeasons: target.mandateSeasons,
    signedAt: today,
    signedSeason: season,
    expiresAfterSeason,
  };

  recordHistory(ma, {
    id: `agent_sign:${target.id}:${season}:${today}`,
    type: 'agent_signed',
    status: 'signed',
    date: today,
    season,
    title: `Nuevo representante: ${target.name}`,
    detail: `${target.specialty} (mandato ${target.mandateSeasons} temp.)`,
    agentName: target.name,
    xpDelta: 0,
    reputationDelta: 0,
  });

  return {
    ok: true,
    alreadyActive: false,
    agent: ma.activeAgent,
    earlyBreakApplied,
    costApplied,
    view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }),
  };
}

function positionFamily(pos) {
  const p = String(pos || 'AC').toUpperCase();
  if (p === 'GB') return 'GB';
  if (['DC'].includes(p)) return 'DC';
  if (['DG', 'DD'].includes(p)) return 'LAT';
  if (['MDC', 'MC', 'MG', 'MD', 'MOC'].includes(p)) return 'MED';
  return 'ATK';
}

const ROLE_ES = {
  GB: 'PT',
  DC: 'DFC',
  DG: 'LI',
  DD: 'LD',
  MDC: 'MCD',
  MC: 'MC',
  MG: 'MI',
  MD: 'MD',
  MOC: 'MCO',
  AG: 'EI',
  AD: 'ED',
  SA: 'SD',
  AC: 'DC',
};

const COMPATIBLE_ROLES = {
  GB: [],
  DC: ['MDC', 'DG', 'DD'],
  DG: ['MG', 'DC', 'DD'],
  DD: ['MD', 'DC', 'DG'],
  MDC: ['MC', 'DC'],
  MC: ['MDC', 'MOC', 'MG', 'MD'],
  MG: ['AG', 'MC', 'DG', 'MD'],
  MD: ['AD', 'MC', 'DD', 'MG'],
  MOC: ['MC', 'SA', 'AG', 'AD', 'AC'],
  AG: ['MG', 'SA', 'AC', 'MOC', 'AD'],
  AD: ['MD', 'SA', 'AC', 'MOC', 'AG'],
  SA: ['AC', 'MOC', 'AG', 'AD'],
  AC: ['SA', 'AG', 'AD', 'MOC'],
};

const TACTIC_LABELS = {
  attackStyle: { posesion: 'Posesión', contraataque: 'Contraataque' },
  buildUp: { corto: 'Pase corto', largo: 'Pase largo' },
  attackArea: { centro: 'Por el centro', bandas: 'Por bandas' },
  positioning: { flexible: 'Flexible', mantener: 'Mantener formación' },
  defensiveStyle: { repliegue: 'Defensa total', presion_alta: 'Presión delantera' },
  containment: { bandas: 'Contención en bandas', centro: 'Contención centro' },
  pressing: { conservadora: 'Presión conservadora', agresiva: 'Presión agresiva' },
};

function computeSchemeFit(roles, myPos) {
  if (!Array.isArray(roles) || !roles.length || !myPos) {
    return { status: 'unknown', label: 'Esquema no disponible' };
  }
  const role = String(myPos || '').toUpperCase();
  const roleEs = ROLE_ES[role] || role;
  if (roles.includes(role)) {
    const count = roles.filter((r) => r === role).length;
    return {
      status: 'exact',
      label: count > 1 ? `Encaje exacto (${count}× ${roleEs})` : `Encaje exacto (${roleEs})`,
    };
  }
  const compatList = COMPATIBLE_ROLES[role] || [];
  const hits = [...new Set(compatList.filter((r) => roles.includes(r)))];
  if (hits.length) {
    return {
      status: 'compatible',
      label: `Compatible vía ${hits.map((r) => ROLE_ES[r] || r).join('/')} (tu pos: ${roleEs})`,
    };
  }
  return {
    status: 'adapt',
    label: `Sin ${roleEs} puro en el XI (adaptación)`,
  };
}

function buildStyleTag(t) {
  if (!t) return null;
  if (t.attackStyle === 'posesion') {
    if (t.defensiveStyle === 'presion_alta' && t.defensiveLine >= 6) return 'Posesión y presión alta';
    if (t.buildUp === 'corto') return 'Posesión y toque corto';
    return 'Control de balón';
  }
  if (t.defensiveStyle === 'repliegue' && t.defensiveLine <= 5) return 'Bloque bajo y contraataque';
  if (t.defensiveStyle === 'presion_alta') return 'Presión alta y transición rápida';
  if (t.buildUp === 'largo') return 'Juego directo y contraataque';
  return 'Transiciones rápidas';
}

function buildClubTacticalProfile(team, myPos = 'AC') {
  if (!team) return null;
  const desc = team.formation ? describeFormation(team.formation) : null;
  const roles = Array.isArray(desc?.roles) ? desc.roles : [];
  const rolesEs = roles.map((r) => ROLE_ES[r] || r);
  const rawTac = team.tactics || null;
  const tactics = rawTac ? {
    ...rawTac,
    attackStyleLabel: TACTIC_LABELS.attackStyle[rawTac.attackStyle] || rawTac.attackStyle,
    buildUpLabel: TACTIC_LABELS.buildUp[rawTac.buildUp] || rawTac.buildUp,
    attackAreaLabel: TACTIC_LABELS.attackArea[rawTac.attackArea] || rawTac.attackArea,
    positioningLabel: TACTIC_LABELS.positioning[rawTac.positioning] || rawTac.positioning,
    defensiveStyleLabel: TACTIC_LABELS.defensiveStyle[rawTac.defensiveStyle] || rawTac.defensiveStyle,
    containmentLabel: TACTIC_LABELS.containment[rawTac.containment] || rawTac.containment,
    pressingLabel: TACTIC_LABELS.pressing[rawTac.pressing] || rawTac.pressing,
  } : null;

  return {
    coach: cleanStr(team.coach, 80) || null,
    stadium: cleanStr(team.stadium, 80) || null,
    formation: desc?.gameName || null,
    commonFormation: desc?.name && desc.name !== desc.gameName ? desc.name : null,
    roles,
    rolesEs,
    schemeFit: computeSchemeFit(roles, myPos),
    tactics,
    styleTag: buildStyleTag(rawTac),
    attackSummary: tactics
      ? `${tactics.attackStyleLabel} · ${tactics.buildUpLabel} · ${tactics.attackAreaLabel} · ${tactics.positioningLabel}`
      : null,
    defenseSummary: tactics
      ? `${tactics.defensiveStyleLabel} · ${tactics.containmentLabel} · ${tactics.pressingLabel}`
      : null,
    slidersSummary: tactics
      ? `Apoyo ${tactics.supportRange}/10 · Línea ${tactics.defensiveLine}/10 · Compacidad ${tactics.compactness}/10`
      : null,
  };
}

const FILIAL_SUFFIX_RE = /\s+(b|ii|castilla|atletic|atl[eé]tic|mestalla|promesas|deportivo|fortuna|vetusta|fabril|juventud)$/i;
const FILIAL_PAIRS = [
  ['sociedad b', 'real sociedad'],
  ['barca atletic', 'barcelona'],
  ['barcelona b', 'barcelona'],
  ['real madrid castilla', 'real madrid'],
  ['bilbao athletic', 'athletic club'],
  ['athletic club b', 'athletic club'],
  ['sevilla atletico', 'sevilla'],
  ['betis deportivo', 'real betis'],
  ['valencia mestalla', 'valencia'],
  ['celta fortuna', 'celta de vigo'],
  ['osasuna promesas', 'osasuna'],
  ['villarreal b', 'villarreal'],
];

function isFilialPromotion(fromName, toName, sameCountry = true) {
  if (!sameCountry || !fromName || !toName) return false;
  const f = normName(fromName);
  const t = normName(toName);
  if (f === t) return false;
  for (const [filial, parent] of FILIAL_PAIRS) {
    if (f.includes(filial) && t.includes(parent) && !t.includes(filial)) return true;
  }
  const fBase = f.replace(FILIAL_SUFFIX_RE, '').trim();
  return fBase !== f && fBase.length >= 4 && t.includes(fBase) && !t.match(FILIAL_SUFFIX_RE);
}

function buildClubDirectory(career, snapshot, leaguesCfg, clubLevelsCfg, db, userOvr, userPos = null) {
  if (!career?.teams || typeof career.teams.values !== 'function') return [];
  const currentRef = Number(snapshot?.club?.ref ?? career?.club?.ref);
  const myPos = userPos || snapshot?.player?.profile?.position || 'AC';
  const national = nationalTeams(career.teams);

  const counts = new Map();
  for (const m of career.matches || []) {
    if (m.competitionId == null) continue;
    const compName = career.competitions?.get?.(m.competitionId) || '';
    if (!classifyLeague(m.competitionId, compName)) continue;
    for (const ref of [m.home?.ref, m.away?.ref]) {
      if (ref == null) continue;
      let map = counts.get(ref);
      if (!map) { map = new Map(); counts.set(ref, map); }
      map.set(m.competitionId, (map.get(m.competitionId) || 0) + 1);
    }
  }

  const leagueRankByComp = new Map();
  const seenCompIds = new Set();
  for (const map of counts.values()) for (const cid of map.keys()) seenCompIds.add(cid);
  for (const cid of seenCompIds) {
    const tbl = leagueTable(career.matches || [], cid);
    if (!tbl.length) continue;
    const posMap = new Map();
    tbl.forEach((r, idx) => posMap.set(r.ref, { pos: idx + 1, total: tbl.length, frac: tbl.length > 1 ? 1 - idx / (tbl.length - 1) : 0.5 }));
    leagueRankByComp.set(cid, posMap);
  }

  const list = [];
  for (const t of career.teams.values()) {
    if (!t || !t.name) continue;
    if (Number(t.ref) === currentRef) continue;
    if (national.has(t.ref)) continue;
    const compCounts = counts.get(t.ref);
    if (!compCounts && !realTeam(t)) continue;
    const topComp = compCounts ? [...compCounts.entries()].sort((a, b) => b[1] - a[1])[0] : null;
    if (!topComp) continue;
    const compId = topComp[0];
    const compName = career.competitions?.get?.(compId) || '';
    const lMeta = resolveLeagueMeta(compId, compName, leaguesCfg);
    const rankInfo = leagueRankByComp.get(compId)?.get(t.ref) || { pos: 10, total: 20, frac: 0.5 };

    let clubTier = lMeta.tier;
    if (clubTier === 'top5_mid') {
      if (rankInfo.frac >= 0.80) clubTier = 'top5_elite';
      else if (rankInfo.frac <= 0.35) clubTier = 'top5_low';
      else clubTier = 'top5_mid';
    }

    const levelInfo = resolveClubInternalLevel(t, t.name, {
      career,
      snapshot,
      db,
      clubLevelsConfig: clubLevelsCfg,
      leagueMeta: { ...lMeta, tier: clubTier },
      rankFrac: rankInfo.frac,
      userPlayerId: snapshot?.player?.id ?? null,
      userOvr,
    });

    const rosterLen = Array.isArray(t.roster) ? t.roster.length : 22;
    list.push({
      clubRef: t.ref,
      clubId: t.id ?? (t.ref >>> 14),
      clubName: t.name,
      leagueId: compId,
      league: compName || lMeta.name,
      country: lMeta.country,
      region: lMeta.region,
      leagueTier: clubTier,
      leagueMeta: { ...lMeta, tier: clubTier },
      baseReputation: lMeta.baseReputation,
      minOvr: lMeta.minOvr,
      rank: rankInfo.pos,
      leagueSize: rankInfo.total,
      rankFrac: rankInfo.frac,
      rosterCount: rosterLen,
      isFull: rosterLen >= 40,
      mediaXI: levelInfo.mediaXI,
      mediaGlobal: levelInfo.mediaGlobal,
      levelSource: levelInfo.levelSource,
      xiResolved: levelInfo.xiResolved,
      xiTotal: levelInfo.xiTotal,
      tacticalProfile: buildClubTacticalProfile(t, myPos),
    });
  }
  return list;
}

const TIER_RANK = {
  americas_tier2: 1,
  top5_tier2: 2,
  secondary_exotic: 3,
  americas_top: 4,
  bridge_mid: 4,
  top5_low: 5,
  bridge_high: 5,
  top5_mid: 6,
  top5_elite: 7,
};
const leagueTierRank = (t) => TIER_RANK[t] ?? 3;

function evaluateClubCompatibility(club, { rep, archetype, leaguesCfg, clubLevelsCfg, myPos, myClubName, showcaseBonusEnabled, optaPulse = null }) {
  const curLeague = rep.leagueMeta;
  const curNota = rep.clubLevel?.notaEquipo ?? 45;
  const compatibleRegions = leaguesCfg?.regionCompatibility?.[curLeague.region] || [curLeague.region];
  const reasons = [];

  const notaObj = computeNotaEquipo(club.mediaXI, {
    leagueMeta: club.leagueMeta || { id: club.leagueId, tier: club.leagueTier },
    config: clubLevelsCfg,
    showcaseBonusEnabled,
  });
  const targetNota = notaObj.notaEquipo;
  const rolePrediction = predictPlayerRole(rep.ovrUsed, club.mediaXI, clubLevelsCfg);

  const isExotic = club.leagueTier === 'secondary_exotic';
  const sameCountry = Boolean(curLeague.country && club.country && curLeague.country === club.country);
  const sameLeague = Boolean(
    (curLeague.id != null && club.leagueId != null && Number(curLeague.id) === Number(club.leagueId))
    || (curLeague.name && club.league && normName(curLeague.name) === normName(club.league))
  );
  const sameRegion = club.region === curLeague.region;
  const regionCompatible = sameRegion || compatibleRegions.includes(club.region);
  const hasAgent = Boolean(archetype);
  const curTierRank = leagueTierRank(curLeague.tier);
  const curRankFrac = rep.rankFrac ?? 0.5;
  const participationFactor = rep.participationFactor ?? rep.clubLevel?.participationFactor ?? 0.75;
  const topHalfPrimeraMerit = Boolean(hasAgent && curTierRank >= 5 && curRankFrac >= 0.60 && participationFactor >= 0.65);
  const filialPromo = hasAgent && isFilialPromotion(myClubName, club.clubName, sameCountry);
  const primeraBoost = Boolean(
    hasAgent
    && optaPulse?.primeraRadar
    && (
      club.leagueTier === 'top5_low'
      || club.leagueTier === 'bridge_high'
      || (topHalfPrimeraMerit && club.leagueTier === 'top5_mid')
    )
    && club.mediaXI <= rep.ovrUsed + 6.5
  );

  // 1. Nivel interno real (notaEquipo + media_XI + previsión de rol) como criterio principal
  const maxReachNota = hasAgent
    ? clamp(Math.round(rep.score * 1.15 + 24 + (rep.ovrUsed >= 82 ? 6 : 0) + (primeraBoost ? 4 : 0) + (topHalfPrimeraMerit ? 5 : 0)), 38, 100)
    : (curNota + 2);
  const minFloorNota = hasAgent ? Math.max(18, curNota - 18) : Math.max(15, curNota - 24);
  let levelOk = true;
  let noAgentBlocked = false;

  if (!hasAgent) {
    const tierJumpBlocked = leagueTierRank(club.leagueTier) > curTierRank;
    if ((!sameCountry && !sameLeague) || tierJumpBlocked || targetNota > curNota + 2) {
      levelOk = false;
      noAgentBlocked = true;
      reasons.push(`Sin representante: limitado a clubes de tu división/país actual o nivel inferior (${club.league}). Contrata un agente para abrir saltos o el extranjero.`);
    }
  }

  if (levelOk && hasAgent && curTierRank >= 5 && (participationFactor >= 0.65 || curRankFrac >= 0.50) && !filialPromo) {
    const targetRankFrac = club.rankFrac ?? 0.5;
    if ((club.leagueTier === 'top5_tier2' || club.leagueTier === 'americas_tier2') && targetRankFrac < 0.78) {
      levelOk = false;
      reasons.push('Ya compites en 1.ª División: no encaja bajar a zona media/baja de 2.ª');
    } else if ((club.leagueTier === 'bridge_high' || club.leagueTier === 'bridge_mid') && targetRankFrac < 0.45) {
      levelOk = false;
      reasons.push(`Su posición actual (${club.rank}º) supone un paso atrás deportivo`);
    }
  }

  if (levelOk && !filialPromo && targetNota > maxReachNota) {
    levelOk = false;
    reasons.push(`Nivel de club demasiado alto (media XI ${club.mediaXI}, nota ${targetNota}/100 frente a reputación ${rep.score})`);
  } else if (levelOk && rolePrediction.code === 'bench_risk' && rolePrediction.diff <= (primeraBoost ? -6.5 : -8) && !filialPromo) {
    levelOk = false;
    reasons.push(`Riesgo alto de banquillo (tu media ${rep.ovrUsed} vs XI ${club.mediaXI})`);
  } else if (levelOk && targetNota < minFloorNota && !isExotic) {
    levelOk = false;
    reasons.push(`Paso atrás deportivo excesivo (nota ${targetNota} frente a tu club actual ${curNota})`);
  }

  // 2. Regla estricta de ligas secundarias / exóticas: solo comercial (salvo que ya juegues allí)
  let exoticOk = true;
  if (!noAgentBlocked && isExotic && curLeague.tier !== 'secondary_exotic') {
    if (archetype === 'comercial') {
      if (rep.ovrUsed < Math.max(62, (club.minOvr || 66) - 2)) {
        levelOk = false;
        reasons.push(`OVR insuficiente para ese mercado alternativo (${rep.ovrUsed})`);
      }
    } else {
      exoticOk = false;
      reasons.push('Liga secundaria/exótica: requiere representante Comercial');
    }
  }

  // 3. Regla de arquetipo / región
  let agentOk = !noAgentBlocked;
  if (!noAgentBlocked && !filialPromo) {
    if (archetype === 'nacional') {
      if (!sameCountry && !sameRegion) {
        agentOk = false;
        reasons.push('Tu agente Nacional solo opera en el país/región actual');
      }
    } else if (archetype === 'mediterraneo') {
      const medRegions = new Set(['iberia', 'italia']);
      if (!medRegions.has(club.region) && !sameRegion) {
        agentOk = false;
        reasons.push('Tu agente Mediterráneo prioriza España, Italia y Portugal');
      }
    } else if (archetype === 'norte') {
      const northRegions = new Set(['anglo', 'centroeuropa', 'norte_benelux']);
      if (!northRegions.has(club.region) && !sameRegion) {
        agentOk = false;
        reasons.push('Tu agente Norte opera en Inglaterra, Alemania, Francia y Benelux');
      }
    } else if (archetype === 'minutos') {
      if (!regionCompatible && !sameCountry) {
        agentOk = false;
        reasons.push('Destino fuera de la red de tu agente de Minutos');
      }
      if (rolePrediction.code === 'bench_risk') {
        agentOk = false;
        reasons.push(`Agente de Minutos veta destinos con riesgo alto de banquillo (XI ${club.mediaXI})`);
      }
    }
  }

  const fam = positionFamily(myPos);
  const rosterTight = club.rosterCount <= 26;
  const positionalFit = round2(
    clamp(
      (rolePrediction.code === 'starter' ? 0.60 : rolePrediction.code === 'rotation' ? 0.42 : 0.20)
      + (rosterTight ? 0.25 : 0.12)
      + (fam === 'ATK' || fam === 'MED' ? 0.12 : 0.08),
      0.1,
      0.99,
    ),
  );

  let tag = 'Oferta sólida';
  if (filialPromo) tag = 'Salto ambicioso';
  else if (archetype === 'minutos' && rolePrediction.code === 'starter') tag = 'Opción de minutos';
  else if (targetNota >= curNota + 8 || rolePrediction.code === 'rotation') tag = 'Salto ambicioso';
  else if (rolePrediction.code === 'starter' && targetNota >= curNota - 4) tag = 'Opción de minutos';

  const valid = levelOk && exoticOk && agentOk && !club.isFull;
  if (club.isFull) reasons.push('Plantilla llena (40/40)');

  if (valid) {
    if (filialPromo) reasons.push(`Promoción interna desde filial a ${club.clubName}`);
    else if (sameCountry) reasons.push(`Mismo mercado nacional (${club.league})`);
    else if (regionCompatible) reasons.push(`Afinidad regional (${club.region})`);
    if (isExotic && archetype === 'comercial') reasons.push('Mercado alternativo abierto por perfil Comercial');
    reasons.push(`XI ${club.mediaXI} · Nota ${targetNota}/100 · ${rolePrediction.label}`);
  }

  const roleBonus = rolePrediction.code === 'starter' ? 18 : rolePrediction.code === 'rotation' ? 10 : -18;
  const targetRankFrac = club.rankFrac ?? 0.5;
  const standingAdj = Math.round(targetRankFrac * 10) - (targetRankFrac < 0.25 ? 14 : 0);
  const fitScore = (valid ? 100 : 0)
    + (filialPromo ? 22 : sameCountry ? 16 : regionCompatible ? 10 : 0)
    + roleBonus
    + Math.round(positionalFit * 15)
    + standingAdj
    - Math.abs(targetNota - clamp(curNota + 6, 35, 95)) * 0.6;

  return {
    valid,
    status: valid ? 'VALIDADA' : 'VETADA',
    tag,
    reasons,
    mediaXI: club.mediaXI,
    mediaGlobal: club.mediaGlobal,
    notaEquipo: targetNota,
    baseNota: notaObj.baseNota,
    showcaseBonus: notaObj.showcaseBonus,
    levelSource: club.levelSource,
    rolePrediction,
    positionalFit,
    fitScore: round2(fitScore),
    criteria: {
      leagueOk: levelOk && !club.isFull,
      regionOk: agentOk && exoticOk,
      reputationOk: levelOk,
      agentOk: agentOk && exoticOk,
      roleOk: rolePrediction.code !== 'bench_risk',
    },
  };
}

function generateShortlist(state, snapshot, career = null, { dataDir = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const lCfg = loadLeaguesAffinityConfig(dataDir);
  const clCfg = loadClubLevelsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const rep = computeMarketReputation(state, snapshot, { dataDir, agentsConfig: cfg, leaguesConfig: lCfg, clubLevelsConfig: clCfg, career, db });
  const optaPulse = rep.optaPulse || computeOptaScoutingPulse(snapshot, state, rep.ovrUsed);
  const archetype = ma.activeAgent?.archetype || null;
  const myPos = snapshot?.player?.profile?.position || 'AC';
  const myClubName = snapshot?.club?.name || '';
  const showcaseBonusEnabled = rep.clubLevel.showcaseBonusEnabled;

  if (!career?.teams) {
    return Array.isArray(ma.shortlist) ? ma.shortlist : [];
  }

  const prevShortlist = Array.isArray(ma.shortlist) ? ma.shortlist : [];
  const prevRefs = new Set(prevShortlist.map((c) => Number(c.clubRef)));
  const clubs = buildClubDirectory(career, snapshot, lCfg, clCfg, db, rep.ovrUsed);
  const monthKey = String(snapshot?.gameDate || '').slice(0, 7);
  const rollSeed = `${state?.careerId || ''}|${snapshot?.club?.ref || ''}|${archetype || 'none'}|${rep.tierKey}|apps=${optaPulse.apps}|m=${monthKey}|opta=${optaPulse.optaScore}`;
  const stickySeed = `${state?.careerId || ''}|${snapshot?.club?.ref || ''}|${archetype || 'none'}|${rep.tierKey}`;

  const scored = [];
  for (const club of clubs) {
    if (club.isFull) continue;
    const ev = evaluateClubCompatibility(club, {
      rep,
      archetype,
      leaguesCfg: lCfg,
      clubLevelsCfg: clCfg,
      myPos,
      myClubName,
      showcaseBonusEnabled,
      optaPulse,
    });
    if (!ev.valid) continue;
    const wasPrev = prevRefs.has(Number(club.clubRef));
    // Continuidad controlada + variación por partido/mes/pulso Opta para que el mercado esté vivo.
    const rollJit = (hashStr(`${rollSeed}|${club.clubRef}`) % 140) / 10; // 0..14 pts rotativos
    const stickyBonus = wasPrev ? 6 : 0;
    const tie = (hashStr(`${stickySeed}|${club.clubRef}`) % 100) / 100;
    const isPrimeraStep = ['top5_low', 'top5_mid', 'bridge_high'].includes(club.leagueTier) && club.mediaXI <= rep.ovrUsed + 6.5;
    const isOptaPrimera = Boolean(archetype && optaPulse.primeraRadar && isPrimeraStep && ev.tag === 'Salto ambicioso');
    const isNew = prevShortlist.length > 0 && !wasPrev;
    const scoutingTag = isOptaPrimera
      ? 'Ojeado vía Opta'
      : (isNew ? 'Nuevo seguimiento' : null);

    const optaReasonPrefix = scoutingTag === 'Ojeado vía Opta'
      ? `Ojeado vía Opta (${optaPulse.gaPer90Label}) · `
      : '';

    scored.push({
      clubRef: club.clubRef,
      clubId: club.clubId,
      clubName: club.clubName,
      league: club.league,
      leagueId: club.leagueId,
      leagueTier: club.leagueTier,
      region: club.region,
      rank: club.rank,
      rosterCount: club.rosterCount,
      mediaXI: ev.mediaXI,
      mediaGlobal: ev.mediaGlobal,
      notaEquipo: ev.notaEquipo,
      levelSource: ev.levelSource,
      rolePrediction: ev.rolePrediction,
      tag: ev.tag,
      scoutingTag,
      isNew,
      isPrimeraStep,
      reason: `${optaReasonPrefix}${ev.reasons.slice(0, 2).join(' · ')}`,
      reasons: scoutingTag === 'Ojeado vía Opta'
        ? [`Ojeado vía Opta (${optaPulse.summary})`, ...ev.reasons]
        : ev.reasons,
      fitScore: round2(ev.fitScore + stickyBonus + rollJit + tie),
      positionalFit: ev.positionalFit,
      archetypeMatch: archetype || 'libre',
      tacticalProfile: club.tacticalProfile || null,
      wasPrev,
    });
  }

  scored.sort((a, b) => b.fitScore - a.fitScore || a.clubName.localeCompare(b.clubName, 'es'));

  const picked = [];
  const usedRefs = new Set();
  const usedLeagues = new Map();
  const tryPick = (item) => {
    if (!item || picked.length >= 5 || usedRefs.has(item.clubRef)) return false;
    if ((usedLeagues.get(item.league) || 0) >= 2) return false;
    picked.push(item);
    usedRefs.add(item.clubRef);
    usedLeagues.set(item.league, (usedLeagues.get(item.league) || 0) + 1);
    return true;
  };

  // 1. Cuando hay agente activo y el pulso Opta activa el radar de Primera, reserva 1-2 plazas para clubes alcanzables de 1ª / Salto ambicioso.
  const ambitiousPrimera = scored.filter((c) => c.isPrimeraStep && c.tag === 'Salto ambicioso' && c.rolePrediction?.code !== 'bench_risk');
  if (archetype && optaPulse.primeraRadar && ambitiousPrimera.length > 0) {
    const stickyAmbitious = ambitiousPrimera.find((c) => c.wasPrev);
    const freshAmbitious = ambitiousPrimera.find((c) => !c.wasPrev);
    if (stickyAmbitious) tryPick(stickyAmbitious);
    if (freshAmbitious) tryPick(freshAmbitious);
    else if (!stickyAmbitious) tryPick(ambitiousPrimera[0]);
    if (picked.length < 2 && ambitiousPrimera.length > 1) tryPick(ambitiousPrimera[1]);
  }

  // 2. Reserva hasta 2 opciones sólidas / de minutos ya seguidas (continuidad) y rota 1-2 frescas al avanzar partidos.
  const nonPrimeraSticky = scored.filter((c) => c.wasPrev && !usedRefs.has(c.clubRef));
  for (const item of nonPrimeraSticky.slice(0, 2)) {
    if (picked.length >= 3) break;
    tryPick(item);
  }

  // Garantiza al menos 1 opción fresca cuando hay histórico previo y candidatos disponibles.
  if (prevShortlist.length > 0) {
    const freshMinutes = scored.find((c) => !c.wasPrev && !usedRefs.has(c.clubRef) && (c.tag === 'Opción de minutos' || c.rolePrediction?.code === 'starter'));
    const anyFresh = freshMinutes || scored.find((c) => !c.wasPrev && !usedRefs.has(c.clubRef));
    if (anyFresh && picked.length < 5) tryPick(anyFresh);
  }

  // 3. Completa hasta 5 priorizando diversidad de etiquetas (Opción de minutos + Oferta sólida) y ligas.
  const minutesPick = scored.find((c) => !usedRefs.has(c.clubRef) && c.tag === 'Opción de minutos');
  if (minutesPick && picked.length < 5) tryPick(minutesPick);
  const solidPick = scored.find((c) => !usedRefs.has(c.clubRef) && c.tag === 'Oferta sólida');
  if (solidPick && picked.length < 5) tryPick(solidPick);

  for (const item of scored) {
    if (picked.length >= 5) break;
    tryPick(item);
  }
  for (const item of scored) {
    if (picked.length >= 5) break;
    if (usedRefs.has(item.clubRef)) continue;
    picked.push(item);
    usedRefs.add(item.clubRef);
  }

  ma.shortlist = picked.slice(0, 5).map(({ wasPrev, isPrimeraStep, ...rest }) => rest);
  ma.shortlistMeta = {
    generatedAt: snapshot?.gameDate || new Date().toISOString().slice(0, 10),
    clubRef: snapshot?.club?.ref ?? null,
    leagueId: snapshot?.league?.id ?? null,
    archetype: archetype || null,
    ovrUsed: rep.ovrUsed,
    reputationScore: rep.score,
    showcaseBonusEnabled,
    apps: optaPulse.apps,
    optaScore: optaPulse.optaScore,
    tacticalVersion: 1,
    filterVersion: 2,
  };
  return ma.shortlist;
}

function validateFl27Offer(state, snapshot, career = null, { clubRef = null, clubQuery = '' } = {}, { dataDir = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const lCfg = loadLeaguesAffinityConfig(dataDir);
  const clCfg = loadClubLevelsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const rep = computeMarketReputation(state, snapshot, { dataDir, agentsConfig: cfg, leaguesConfig: lCfg, clubLevelsConfig: clCfg, career, db });
  const archetype = ma.activeAgent?.archetype || null;
  const myPos = snapshot?.player?.profile?.position || 'AC';
  const myClubName = snapshot?.club?.name || '';
  const showcaseBonusEnabled = rep.clubLevel.showcaseBonusEnabled;

  let club = null;
  if (career?.teams) {
    const dir = buildClubDirectory(career, snapshot, lCfg, clCfg, db, rep.ovrUsed);
    if (clubRef != null) {
      club = dir.find((c) => Number(c.clubRef) === Number(clubRef)) || null;
    }
    if (!club && clubQuery) {
      const q = normName(clubQuery);
      club = dir.find((c) => normName(c.clubName) === q)
        || dir.find((c) => normName(c.clubName).includes(q) || q.includes(normName(c.clubName)))
        || null;
    }
  }
  if (!club && clubRef != null) {
    const inShortlist = (ma.shortlist || []).find((c) => Number(c.clubRef) === Number(clubRef));
    if (inShortlist) {
      club = {
        ...inShortlist,
        country: null,
        rankFrac: 0.5,
        minOvr: rep.ovrUsed,
        isFull: false,
      };
    }
  }
  if (!club) {
    throw new Error('Club no encontrado para validar la oferta de FL27.');
  }

  const ev = evaluateClubCompatibility(club, {
    rep,
    archetype,
    leaguesCfg: lCfg,
    clubLevelsCfg: clCfg,
    myPos,
    myClubName,
    showcaseBonusEnabled,
    optaPulse: rep.optaPulse,
  });
  return {
    status: ev.status,
    valid: ev.valid,
    clubRef: club.clubRef,
    clubId: club.clubId,
    clubName: club.clubName,
    league: club.league,
    leagueTier: club.leagueTier,
    region: club.region,
    mediaXI: ev.mediaXI,
    mediaGlobal: ev.mediaGlobal,
    notaEquipo: ev.notaEquipo,
    levelSource: ev.levelSource,
    rolePrediction: ev.rolePrediction,
    tag: ev.tag,
    reasons: ev.reasons,
    criteria: ev.criteria,
    positionalFit: ev.positionalFit,
    archetype: archetype || null,
    tacticalProfile: club.tacticalProfile || null,
  };
}

function applyOfferDecision(state, snapshot, career = null, { clubRef = null, clubName = '', league = '', action = 'accept_validated', saveResult = null, preValidation = null } = {}, { dataDir = null, db = null } = {}) {
  if (action !== 'accept_validated' && action !== 'force_vetoed') {
    throw new Error('Acción de oferta no válida.');
  }
  const cfg = loadAgentsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const season = String(snapshot?.season || today.slice(0, 4));
  const clubKey = clubRef != null ? String(clubRef) : normName(clubName);
  const decisionId = `offer_dec:${action}:${season}:${clubKey}`;

  if (ma.claimedIds.includes(decisionId)) {
    return {
      ok: true,
      alreadyClaimed: true,
      decisionId,
      xpDelta: 0,
      reputationDelta: 0,
      saveMode: saveResult?.mode || null,
      shirt: saveResult?.shirt ?? null,
      view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }),
    };
  }

  let validation = preValidation || null;
  if (!validation && (career?.teams || (ma.shortlist || []).some((c) => Number(c.clubRef) === Number(clubRef)))) {
    try {
      validation = validateFl27Offer(state, snapshot, career, { clubRef, clubQuery: clubName }, { dataDir, db });
    } catch { /* usar datos pasados */ }
  }
  const resolvedName = validation?.clubName || clubName || `Club ${clubRef}`;
  const resolvedLeague = validation?.league || league || '';
  const saveSuffix = saveResult?.mode === 'offer_redirect'
    ? ' · Oferta oficial enviada a FL27'
    : saveResult?.mode === 'direct_transfer'
      ? ` · Traspaso directo aplicado en FL27 (#${saveResult.shirt ?? '?'})`
      : saveResult?.mode === 'already_offered'
        ? ' · Oferta ya abierta en FL27'
        : '';
  const xp = ensureXpState(state);
  ma.claimedIds.push(decisionId);

  if (action === 'accept_validated') {
    const isMinutos = ma.activeAgent?.archetype === 'minutos';
    const goodMinutosFit = isMinutos && (validation ? (validation.rolePrediction?.code === 'starter' || validation.positionalFit >= 0.65) : true);
    const xpBonus = goodMinutosFit ? 200 : 120;
    const repGain = 4;
    xp.agentBonuses[decisionId] = {
      id: decisionId,
      xp: xpBonus,
      date: today,
      title: `Fichaje validado: ${resolvedName}`,
    };
    ma.internalReputation = clamp((ma.internalReputation || 0) + repGain, -25, 25);
    const hub = ensureLifeHub(state, snapshot);
    queueSaveEffects(hub, { affectionDelta: 2 }, `Agente: fichaje validado (${resolvedName})`);

    recordHistory(ma, {
      id: decisionId,
      type: 'offer_validated',
      status: 'validated_accepted',
      date: today,
      season,
      clubRef: clubRef ?? validation?.clubRef ?? null,
      clubName: resolvedName,
      league: resolvedLeague,
      agentName: ma.activeAgent?.name || null,
      mediaXI: validation?.mediaXI ?? null,
      notaEquipo: validation?.notaEquipo ?? null,
      rolePrediction: validation?.rolePrediction || null,
      title: `Fichaje validado: ${resolvedName}`,
      detail: (goodMinutosFit
        ? `Bono Arquitecto de Minutos (+${xpBonus} XP, +${repGain} reputación)`
        : `Operación respaldada por tu agente (+${xpBonus} XP, +${repGain} reputación)`) + saveSuffix,
      xpDelta: xpBonus,
      reputationDelta: repGain,
      saveMode: saveResult?.mode || null,
      shirt: saveResult?.shirt ?? null,
    });

    return {
      ok: true,
      alreadyClaimed: false,
      decisionId,
      xpDelta: xpBonus,
      reputationDelta: repGain,
      saveMode: saveResult?.mode || null,
      shirt: saveResult?.shirt ?? null,
      view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }),
    };
  }

  const mode = ma.vetoedPenaltyMode || cfg.vetoedPenalty.type || 'reputation';
  let xpDelta = 0;
  let repDelta = 0;
  if (mode === 'xp') {
    const curSummary = computeXpSummary(state);
    const unspent = Math.max(0, curSummary.earned - curSummary.spent);
    const pen = Math.min(cfg.vetoedPenalty.xp, unspent);
    xp.agentPenalties[decisionId] = {
      id: decisionId,
      xp: pen,
      date: today,
      title: `Oferta vetada forzada: ${resolvedName}`,
    };
    xpDelta = -pen;
  } else {
    repDelta = -cfg.vetoedPenalty.reputation;
    ma.internalReputation = clamp((ma.internalReputation || 0) + repDelta, -25, 25);
  }

  recordHistory(ma, {
    id: decisionId,
    type: 'offer_vetoed_forced',
    status: 'vetoed_forced',
    date: today,
    season,
    clubRef: clubRef ?? validation?.clubRef ?? null,
    clubName: resolvedName,
    league: resolvedLeague,
    agentName: ma.activeAgent?.name || null,
    mediaXI: validation?.mediaXI ?? null,
    notaEquipo: validation?.notaEquipo ?? null,
    rolePrediction: validation?.rolePrediction || null,
    title: `Advertencia de agente: ${resolvedName} (oferta vetada)`,
    detail: (mode === 'xp'
      ? `Operación forzada contra criterio del agente (${xpDelta} XP)`
      : `Operación forzada contra criterio del agente (${repDelta} reputación)`) + saveSuffix,
    xpDelta,
    reputationDelta: repDelta,
    saveMode: saveResult?.mode || null,
    shirt: saveResult?.shirt ?? null,
  });

  return {
    ok: true,
    alreadyClaimed: false,
    decisionId,
    xpDelta,
    reputationDelta: repDelta,
    saveMode: saveResult?.mode || null,
    shirt: saveResult?.shirt ?? null,
    view: getMercadoAgentesView(state, snapshot, career, { dataDir, db }),
  };
}

function setMercadoOvrConfig(state, snapshot, { ovrSource, manualOvr, earlyBreakMode, vetoedPenaltyMode, showcaseBonusEnabled } = {}, { dataDir = null, career = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  if (ovrSource === 'fl27_manual' || ovrSource === 'lifelegend_estimada') {
    ma.ovrSource = ovrSource;
  }
  if (manualOvr !== undefined) {
    if (manualOvr === null || manualOvr === '') {
      ma.manualOvr = null;
    } else {
      const n = Number(manualOvr);
      if (Number.isFinite(n)) ma.manualOvr = clamp(Math.round(n), 40, 99);
    }
  }
  if (earlyBreakMode === 'xp' || earlyBreakMode === 'reputation') ma.earlyBreakMode = earlyBreakMode;
  if (vetoedPenaltyMode === 'xp' || vetoedPenaltyMode === 'reputation') ma.vetoedPenaltyMode = vetoedPenaltyMode;
  if (typeof showcaseBonusEnabled === 'boolean') ma.showcaseBonusEnabled = showcaseBonusEnabled;
  return getMercadoAgentesView(state, snapshot, career, { dataDir, db });
}

function computeDeadlineDayState(snapshot) {
  const today = snapshot?.gameDate || null;
  const ws = getTransferWindowStatus(today, snapshot?.windows || null);
  const close = ws.currentWindow?.close || null;
  let daysToClose = null;
  if (today && close) {
    daysToClose = Math.round((Date.parse(`${close}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
  }
  return {
    windowOpen: ws.open,
    period: ws.period,
    label: ws.label,
    closeDate: close,
    daysToClose,
    isDeadlineDay: Boolean(ws.open && daysToClose != null && daysToClose >= 0 && daysToClose <= 3),
    nextWindow: ws.nextWindow,
  };
}

function syncMercadoAgentes(state, snapshot, career = null, { dataDir = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  ma.deadlineDay = computeDeadlineDayState(snapshot);
  if (career?.teams) {
    generateShortlist(state, snapshot, career, { dataDir, db });
  }
  ma.lastSyncDate = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  return getMercadoAgentesView(state, snapshot, career, { dataDir, db });
}

function getMercadoAgentesView(state, snapshot, career = null, { dataDir = null, db = null } = {}) {
  const cfg = loadAgentsConfig(dataDir);
  const lCfg = loadLeaguesAffinityConfig(dataDir);
  const clCfg = loadClubLevelsConfig(dataDir);
  const ma = ensureMercadoAgentesState(state, cfg);
  const reputation = computeMarketReputation(state, snapshot, { dataDir, agentsConfig: cfg, leaguesConfig: lCfg, clubLevelsConfig: clCfg, career, db });
  const catalog = getAgentsCatalogForState(state, snapshot, { dataDir, career, db });
  const deadlineDay = computeDeadlineDayState(snapshot);
  ma.deadlineDay = deadlineDay;

  const optaPulse = reputation.optaPulse || computeOptaScoutingPulse(snapshot, state, reputation.ovrUsed);
  if (career?.teams && (
    !ma.shortlist.length
    || ma.shortlistMeta?.clubRef !== (snapshot?.club?.ref ?? null)
    || ma.shortlistMeta?.leagueId !== (snapshot?.league?.id ?? null)
    || ma.shortlistMeta?.archetype !== (ma.activeAgent?.archetype || null)
    || ma.shortlistMeta?.ovrUsed !== reputation.ovrUsed
    || ma.shortlistMeta?.showcaseBonusEnabled !== reputation.clubLevel.showcaseBonusEnabled
    || ma.shortlistMeta?.apps !== optaPulse.apps
    || ma.shortlistMeta?.optaScore !== optaPulse.optaScore
    || ma.shortlistMeta?.tacticalVersion !== 1
    || ma.shortlistMeta?.filterVersion !== 2
    || ma.shortlist.some((c) => !c.tacticalProfile)
  )) {
    generateShortlist(state, snapshot, career, { dataDir, db });
  }

  const fl27Offers = (snapshot?.player?.offers || [])
    .filter((o) => o && o.status === 'pending')
    .map((o) => {
      let validation = null;
      if (career?.teams) {
        try {
          validation = validateFl27Offer(state, snapshot, career, { clubRef: o.clubRef, clubQuery: o.club }, { dataDir, db });
        } catch { /* sin detalle */ }
      }
      return { ...o, validation };
    });

  return {
    ovrSource: ma.ovrSource,
    manualOvr: ma.manualOvr,
    showcaseBonusEnabled: reputation.clubLevel.showcaseBonusEnabled,
    reputation,
    optaPulse,
    activeAgent: ma.activeAgent,
    agentsCatalog: catalog,
    nextTierPreview: catalog.nextTierPreview,
    shortlist: ma.shortlist,
    shortlistMeta: ma.shortlistMeta,
    deadlineDay,
    history: ma.history,
    fl27Offers,
    clubLevelsConfig: clCfg,
    settings: {
      earlyBreakMode: ma.earlyBreakMode,
      vetoedPenaltyMode: ma.vetoedPenaltyMode,
      earlyBreakCost: cfg.earlyBreakCost,
      vetoedPenalty: cfg.vetoedPenalty,
      showcaseBonusEnabled: reputation.clubLevel.showcaseBonusEnabled,
    },
  };
}

module.exports = {
  TIER_ORDER,
  ARCHETYPES,
  loadAgentsConfig,
  saveAgentsConfig,
  loadLeaguesAffinityConfig,
  saveLeaguesAffinityConfig,
  loadClubLevelsConfig,
  saveClubLevelsConfig,
  ensureMercadoAgentesState,
  computeOptaScoutingPulse,
  buildClubTacticalProfile,
  resolveClubInternalLevel,
  computeNotaEquipo,
  predictPlayerRole,
  computeParticipationFactor,
  computeMarketReputation,
  getAgentsCatalogForState,
  signAgent,
  renewAgent,
  generateShortlist,
  validateFl27Offer,
  applyOfferDecision,
  setMercadoOvrConfig,
  syncMercadoAgentes,
  getMercadoAgentesView,
};
