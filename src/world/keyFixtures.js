'use strict';
// Motor determinista de Partidos Clave (derbis, rivales directos, tramo decisivo, eliminatorias de copa y marcado manual).
// Congela el multiplicador en state.keyFixtures[key] al detectarse por primera vez para no alterar partidos antiguos.

const fs = require('fs');
const path = require('path');
const { derbyOf } = require('./derby');

const DEFAULT_CONFIG_PATH = path.join(__dirname, '..', '..', 'data', 'config_competiciones.json');

const FALLBACK_CONFIG = {
  default: { directPromotion: 3, playoffSpots: 0, relegation: 3 },
  competitions: {
    'LaLiga 2': { directPromotion: 2, playoffSpots: 4, relegation: 4 },
    '80': { directPromotion: 2, playoffSpots: 4, relegation: 4 },
    'LaLiga': { directPromotion: 0, playoffSpots: 0, relegation: 3 },
    'Premier League': { directPromotion: 0, playoffSpots: 0, relegation: 3 },
  },
  rivalries: [
    { name: 'Derbi Asturiano', clubA: 'Sporting Gijón', clubB: 'Real Oviedo' },
  ],
  rules: {
    tableGapPts: 3,
    tableGapPos: 2,
    finalStretchRounds: 6,
    keyMultiplier: 2,
    minRatingForMultiplier: 6.0,
  },
};

const cleanStr = (s, max = 80) => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return 0;
  const a = Date.parse(`${fromIso}T12:00:00Z`);
  const b = Date.parse(`${toIso}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 864e5);
}

function fixtureKey(m) {
  if (!m || !m.date) return '';
  const home = typeof m.home === 'string' ? m.home : (m.home?.name || '');
  const away = typeof m.away === 'string' ? m.away : (m.away?.name || '');
  return `${m.date}|${home}|${away}`;
}

function normalizeZone(z, fallback = FALLBACK_CONFIG.default) {
  return {
    directPromotion: Math.max(0, Math.min(10, Math.round(Number(z?.directPromotion ?? fallback.directPromotion) || 0))),
    playoffSpots: Math.max(0, Math.min(12, Math.round(Number(z?.playoffSpots ?? fallback.playoffSpots) || 0))),
    relegation: Math.max(0, Math.min(10, Math.round(Number(z?.relegation ?? fallback.relegation) || 0))),
  };
}

function normalizeConfig(raw) {
  let seed = FALLBACK_CONFIG;
  try {
    if (fs.existsSync(DEFAULT_CONFIG_PATH)) {
      seed = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
    }
  } catch { /* usar respaldo interno */ }

  const src = raw && typeof raw === 'object' ? raw : {};
  const def = normalizeZone(src.default, normalizeZone(seed.default));
  const competitions = {};
  const baseComps = { ...(seed.competitions || {}), ...(src.competitions || {}) };
  for (const [k, v] of Object.entries(baseComps)) {
    const key = cleanStr(k, 80);
    if (!key || !v || typeof v !== 'object') continue;
    competitions[key] = normalizeZone(v, def);
  }

  const rawRiv = Array.isArray(src.rivalries) ? src.rivalries : (Array.isArray(seed.rivalries) ? seed.rivalries : []);
  const rivalries = [];
  const seenRiv = new Set();
  for (const r of rawRiv) {
    const name = cleanStr(r?.name, 80);
    const clubA = cleanStr(r?.clubA, 80);
    const clubB = cleanStr(r?.clubB, 80);
    if (!name || !clubA || !clubB || clubA.toLowerCase() === clubB.toLowerCase()) continue;
    const sig = [clubA.toLowerCase(), clubB.toLowerCase()].sort().join('|') + '|' + name.toLowerCase();
    if (seenRiv.has(sig)) continue;
    seenRiv.add(sig);
    rivalries.push({ name, clubA, clubB });
  }

  const rIn = src.rules && typeof src.rules === 'object' ? src.rules : {};
  const rSeed = seed.rules || FALLBACK_CONFIG.rules;
  const rules = {
    tableGapPts: Math.max(0, Math.min(15, Math.round(Number(rIn.tableGapPts ?? rSeed.tableGapPts) || 3))),
    tableGapPos: Math.max(0, Math.min(10, Math.round(Number(rIn.tableGapPos ?? rSeed.tableGapPos) || 2))),
    finalStretchRounds: Math.max(1, Math.min(15, Math.round(Number(rIn.finalStretchRounds ?? rSeed.finalStretchRounds) || 6))),
    keyMultiplier: Math.max(1, Math.min(5, Number(rIn.keyMultiplier ?? rSeed.keyMultiplier) || 2)),
    minRatingForMultiplier: Math.max(4.0, Math.min(9.0, Number(rIn.minRatingForMultiplier ?? rSeed.minRatingForMultiplier) || 6.0)),
  };

  return { default: def, competitions, rivalries, rules };
}

function configPathFor(dataDir) {
  return dataDir ? path.join(dataDir, 'config_competiciones.json') : DEFAULT_CONFIG_PATH;
}

function loadCompetitionConfig(dataDir = null) {
  const seed = normalizeConfig(null);
  if (!dataDir) return seed;
  const file = configPathFor(dataDir);
  if (!fs.existsSync(file)) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(seed, null, 2), 'utf8');
    } catch { /* sin permiso de escritura, devolver seed */ }
    return seed;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return normalizeConfig(parsed);
  } catch {
    return seed;
  }
}

function saveCompetitionConfig(dataDir, nextConfig) {
  const normalized = normalizeConfig(nextConfig);
  const file = configPathFor(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return normalized;
}

function getCompetitionZones(config, snapshot) {
  const cfg = config || FALLBACK_CONFIG;
  const comps = cfg.competitions || {};
  const leagueId = snapshot?.league?.id;
  const leagueName = snapshot?.league?.name || '';
  let zone = null;
  if (leagueId != null && comps[String(leagueId)]) {
    zone = comps[String(leagueId)];
  } else if (leagueName && comps[leagueName]) {
    zone = comps[leagueName];
  } else if (leagueName) {
    const low = leagueName.toLowerCase();
    const matchKey = Object.keys(comps).find((k) => k.toLowerCase() === low || low.includes(k.toLowerCase()));
    if (matchKey) zone = comps[matchKey];
  }
  const base = normalizeZone(zone, cfg.default || FALLBACK_CONFIG.default);
  const tableLen = Array.isArray(snapshot?.table) ? snapshot.table.length : 20;
  const promotionCutoffPos = base.directPromotion;
  const playoffCutoffPos = base.directPromotion + base.playoffSpots;
  const relegationStartPos = base.relegation > 0 ? Math.max(1, tableLen - base.relegation + 1) : tableLen + 1;
  return {
    ...base,
    tableLen,
    promotionCutoffPos,
    playoffCutoffPos,
    relegationStartPos,
  };
}

function isCloseToStretchRace(myRow, table, zones) {
  if (!myRow || !Array.isArray(table) || table.length < 2) return false;
  const STRETCH_GAP = 9;
  const leaderPts = table[0]?.pts ?? myRow.pts;
  const secondPts = table[1]?.pts ?? myRow.pts;
  if (myRow.pos === 1 && Math.abs(myRow.pts - secondPts) <= STRETCH_GAP) return true;
  if (Math.abs(leaderPts - myRow.pts) <= STRETCH_GAP) return true;

  if (zones.directPromotion > 0 && table[zones.directPromotion - 1]) {
    const cut = table[zones.directPromotion - 1];
    const next = table[zones.directPromotion];
    if (Math.abs(myRow.pts - cut.pts) <= STRETCH_GAP) return true;
    if (next && Math.abs(myRow.pts - next.pts) <= STRETCH_GAP) return true;
  }
  if (zones.playoffSpots > 0 && table[zones.playoffCutoffPos - 1]) {
    const cut = table[zones.playoffCutoffPos - 1];
    const next = table[zones.playoffCutoffPos];
    if (Math.abs(myRow.pts - cut.pts) <= STRETCH_GAP) return true;
    if (next && Math.abs(myRow.pts - next.pts) <= STRETCH_GAP) return true;
  }
  if (zones.relegation > 0 && table[zones.relegationStartPos - 1]) {
    const relTop = table[zones.relegationStartPos - 1];
    const safeLast = table[zones.relegationStartPos - 2];
    if (Math.abs(myRow.pts - relTop.pts) <= STRETCH_GAP) return true;
    if (safeLast && Math.abs(myRow.pts - safeLast.pts) <= STRETCH_GAP) return true;
  }
  return false;
}

function matchTeamRef(m, side) {
  if (side === 'home') return m.homeRef ?? m.home?.ref ?? m.home;
  return m.awayRef ?? m.away?.ref ?? m.away;
}

function allPlayerFixtures(snapshot, { includeUnplayedNt = true } = {}) {
  const club = (Array.isArray(snapshot?.fixtures) ? snapshot.fixtures : []).map((f) => ({
    ...f,
    isNational: Boolean(f?.isNational),
    team: f?.team || snapshot?.club?.name || '',
  }));
  const ntName = snapshot?.nationalTeam?.name || '';
  const ntRef = snapshot?.nationalTeam?.ref ?? null;
  const inSquad = Boolean(snapshot?.nationalTeam?.inSquad);
  const nt = (Array.isArray(snapshot?.nationalTeam?.fixtures) ? snapshot.nationalTeam.fixtures : [])
    .filter((f) => f && (f.played || includeUnplayedNt || inSquad))
    .map((f) => ({
      ...f,
      isNational: true,
      team: ntName,
      teamRef: ntRef,
    }));
  const seen = new Set();
  const out = [];
  for (const f of [...club, ...nt]) {
    const k = fixtureKey(f);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return out;
}

function detectCupKnockout(fixture, snapshot, careerMatches) {
  if (fixture.isNational) return null;
  const leagueId = snapshot?.league?.id;
  if (fixture.competitionId != null && leagueId != null && fixture.competitionId === leagueId) return null;
  const compName = String(fixture.competition || '').toLowerCase();
  if (/friendly|amistoso|preseason|pretemporada/.test(compName)) return null;

  const list = Array.isArray(careerMatches) ? careerMatches : [];
  const compMatches = list.filter((cm) => cm && cm.competitionId === fixture.competitionId && cm.date);
  if (!compMatches.length) return null;

  const windowMatches = compMatches.filter((cm) => Math.abs(daysBetween(cm.date, fixture.date)) <= 4);
  if (!windowMatches.length) return null;

  const pairKeys = windowMatches.map((cm) => {
    const h = String(matchTeamRef(cm, 'home'));
    const a = String(matchTeamRef(cm, 'away'));
    return h < a ? `${h}|${a}` : `${a}|${h}`;
  });
  const uniquePairs = new Set(pairKeys).size;
  const hasRepeatInWindow = uniquePairs < windowMatches.length;
  const effectiveCount = hasRepeatInWindow
    ? Math.max(1, Math.round(windowMatches.length / 2))
    : windowMatches.length;

  // Evita marcar un partido aislado de primera ronda como Final si aún quedan muchos días posteriores de copa.
  const maxCompDate = compMatches.reduce((mx, cm) => (cm.date > mx ? cm.date : mx), '');
  if (effectiveCount === 1 && compMatches.length > 2 && daysBetween(fixture.date, maxCompDate) > 6) {
    return null;
  }

  if (effectiveCount === 1) return { label: 'Final', code: 'cup_final', major: true };
  if (effectiveCount === 2) return { label: 'Semifinales', code: 'cup_semis', major: true };
  if (effectiveCount <= 4) return { label: 'Cuartos de final', code: 'cup_quarters', major: false };
  if (effectiveCount <= 8) return { label: 'Octavos de final', code: 'cup_r16', major: false };
  return null;
}

function majorNtTournamentLabel(compName) {
  const c = String(compName || '').toLowerCase();
  if (/world\s*cup|mundial|coupe\s*du\s*monde|copa\s*del\s*mundo/.test(c)) return 'Mundial';
  if (/\beuro\b|uefa\s*euro|eurocopa/.test(c)) return 'Eurocopa';
  if (/copa\s*am[eé]rica/.test(c)) return 'Copa América';
  if (/nations\s*league/.test(c)) return 'Nations League';
  if (/africa\s*cup|cup\s*of\s*nations|afcon|asian\s*cup|gold\s*cup|confederations|finalissima/.test(c)) return 'Torneo internacional';
  return null;
}

function isGroupStageComp(compMatches) {
  if (!Array.isArray(compMatches) || compMatches.length < 3) return false;
  const teams = new Set();
  const byDate = new Map();
  for (const cm of compMatches) {
    const h = Number(matchTeamRef(cm, 'home'));
    const a = Number(matchTeamRef(cm, 'away'));
    if (Number.isFinite(h) && h > 0 && h !== 0xFFFFFFFF) teams.add(h);
    if (Number.isFinite(a) && a > 0 && a !== 0xFFFFFFFF) teams.add(a);
    if (cm.date) byDate.set(cm.date, (byDate.get(cm.date) || 0) + 1);
  }
  const n = teams.size;
  if (n < 3 || n > 6) return false;
  const dateCounts = [...byDate.values()];
  const maxPerDate = Math.max(0, ...dateCounts);
  const minPerDate = Math.min(...dateCounts);
  // Todos contra todos en fase de grupos: n*(n-1)/2 (o doble vuelta) con número constante de partidos por jornada.
  return compMatches.length >= (n * (n - 1)) / 2 && maxPerDate === minPerDate;
}

function detectNationalTournamentMatch(fixture, careerMatches) {
  if (!fixture?.isNational) return null;
  const compName = String(fixture.competition || '').toLowerCase();
  if (/friendly|amistoso|amical|amichevole|freundschaft/.test(compName)) return null;

  const tourney = majorNtTournamentLabel(compName);
  const isQualifier = /qualif|eliminat|clasific/.test(compName);
  if (!tourney && !isQualifier) return null;
  if (isQualifier && !tourney) {
    return { label: 'Eliminatorias (Selección)', code: 'nt_qualifier', major: false };
  }

  const list = Array.isArray(careerMatches) ? careerMatches : [];
  const compMatches = list.filter((cm) => cm && cm.competitionId === fixture.competitionId && cm.date);
  if (!compMatches.length || isGroupStageComp(compMatches)) {
    return { label: `${tourney} · Fase de grupos`, code: 'nt_group', major: false };
  }

  const windowMatches = compMatches.filter((cm) => Math.abs(daysBetween(cm.date, fixture.date)) <= 3);
  const pairKeys = windowMatches.map((cm) => {
    const h = String(matchTeamRef(cm, 'home'));
    const a = String(matchTeamRef(cm, 'away'));
    return h < a ? `${h}|${a}` : `${a}|${h}`;
  });
  const uniquePairs = new Set(pairKeys).size;
  const hasRepeat = uniquePairs < windowMatches.length;
  const effectiveCount = hasRepeat ? Math.max(1, Math.round(windowMatches.length / 2)) : windowMatches.length;
  const maxCompDate = compMatches.reduce((mx, cm) => (cm.date > mx ? cm.date : mx), '');

  if (effectiveCount === 1 && compMatches.length > 2 && daysBetween(fixture.date, maxCompDate) > 5) {
    return { label: `${tourney} · Eliminatoria`, code: 'nt_knockout', major: true };
  }
  // En Mundial / Copa América el 3.º puesto y la Final suelen disputarse el mismo fin de semana.
  if (effectiveCount <= 2 && daysBetween(fixture.date, maxCompDate) <= 1) {
    const stage = effectiveCount === 1 ? 'Final' : 'Final / 3.º puesto';
    return { label: `${tourney} · ${stage}`, code: 'nt_final', major: true };
  }
  if (effectiveCount === 2) return { label: `${tourney} · Semifinales`, code: 'nt_semis', major: true };
  if (effectiveCount <= 4) return { label: `${tourney} · Cuartos de final`, code: 'nt_quarters', major: true };
  if (effectiveCount <= 8) return { label: `${tourney} · Octavos de final`, code: 'nt_r16', major: true };
  return { label: `${tourney} · Eliminatoria`, code: 'nt_knockout', major: true };
}

function findNextFixtureKey(snapshot) {
  const today = snapshot?.gameDate || '';
  const all = allPlayerFixtures(snapshot, { includeUnplayedNt: false })
    .filter((f) => f && !f.played && (!today || f.date >= today))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (all.length) return fixtureKey(all[0]);
  if (snapshot?.next?.date) return fixtureKey(snapshot.next);
  if (snapshot?.nationalTeam?.inSquad && snapshot?.nationalTeam?.next?.date) {
    return fixtureKey(snapshot.nationalTeam.next);
  }
  return '';
}

function evaluateFixtureRules(fixture, snapshot, { careerMatches = [], config, nextFixtureKey = '' }) {
  const reasons = [];
  const reasonCodes = [];
  let major = false;

  const homeName = typeof fixture.home === 'string' ? fixture.home : (fixture.home?.name || '');
  const awayName = typeof fixture.away === 'string' ? fixture.away : (fixture.away?.name || '');
  const myClubRef = snapshot?.club?.ref;
  const myClubName = snapshot?.club?.name || '';
  const rules = config?.rules || FALLBACK_CONFIG.rules;
  const today = snapshot?.gameDate || '';
  const fKey = fixtureKey(fixture);
  const daysAway = (today && fixture.date) ? daysBetween(today, fixture.date) : 0;

  // 1. Derbi (lista integrada + rivalidades personalizadas de config_competiciones.json)
  const derbyName = derbyOf(homeName, awayName, config?.rivalries || []);
  if (derbyName) {
    reasons.push(`Derbi (${derbyName})`);
    reasonCodes.push('derby');
    major = true;
  }

  // 2. Rival directo en tabla y 3. Tramo decisivo (sólo cuando la tabla ya tiene ≥5 partidos y el partido es próximo)
  const table = Array.isArray(snapshot?.table) ? snapshot.table : [];
  const leagueId = snapshot?.league?.id;
  const isLeagueMatch = (fixture.competitionId != null && leagueId != null)
    ? fixture.competitionId === leagueId
    : Boolean(table.some((r) => r.team === homeName) && table.some((r) => r.team === awayName));

  if (isLeagueMatch && table.length >= 2) {
    const myRow = table.find((r) => r.mine || (myClubRef != null && r.ref === myClubRef) || r.team === myClubName);
    const oppRow = table.find((r) => !r.mine && r.team !== myClubName && (
      (fixture.homeRef != null && (r.ref === fixture.homeRef || r.ref === fixture.awayRef))
      || r.team === homeName
      || r.team === awayName
    ));

    const nextKey = nextFixtureKey || findNextFixtureKey(snapshot);
    const canEvalDirectRival = myRow && oppRow && myRow.p >= 5 && (
      Boolean(fixture.played)
      || (today ? (daysAway >= 0 && daysAway <= 10) : true)
      || (nextKey && fKey === nextKey)
    );
    if (canEvalDirectRival) {
      const posDiff = Math.abs(myRow.pos - oppRow.pos);
      const ptsDiff = Math.abs(myRow.pts - oppRow.pts);
      if (posDiff <= rules.tableGapPos || ptsDiff <= rules.tableGapPts) {
        reasons.push(`Rival directo (${oppRow.pos}º · ${oppRow.pts} pts)`);
        reasonCodes.push('direct_rival');
      }
    }

    if (myRow && myRow.p >= 5) {
      const list = Array.isArray(careerMatches) ? careerMatches : [];
      const leagueMatches = leagueId != null ? list.filter((m) => m.competitionId === leagueId) : [];
      const maxFromCareer = leagueMatches.length
        ? Math.max(...leagueMatches.map((m) => (Number(m.round) || 0) + 1))
        : 0;
      const maxFromSnap = Math.max(0, ...(snapshot?.fixtures || [])
        .filter((f) => leagueId == null || f.competitionId === leagueId)
        .map((f) => Number(f.round) || 0));
      const estRounds = table.length > 1 ? (table.length - 1) * 2 : 38;
      const totalRounds = Math.max(maxFromCareer, maxFromSnap, estRounds);

      const maxPlayedCareer = leagueMatches.length
        ? Math.max(0, ...leagueMatches.filter((m) => m.played).map((m) => (Number(m.round) || 0) + 1))
        : 0;
      const maxPlayedSnap = Math.max(0, ...(snapshot?.fixtures || [])
        .filter((f) => f.played && (leagueId == null || f.competitionId === leagueId))
        .map((f) => Number(f.round) || 0));
      const currentLeagueRound = Math.max(myRow.p, maxPlayedCareer, maxPlayedSnap);

      const round1 = Number(fixture.round) || 0;
      const inOrEnteringStretch = Boolean(fixture.played)
        || (today ? (daysAway >= 0 && daysAway <= 14) : false)
        || currentLeagueRound >= totalRounds - rules.finalStretchRounds;
      if (round1 > 0 && round1 > totalRounds - rules.finalStretchRounds && inOrEnteringStretch) {
        const zones = getCompetitionZones(config, snapshot);
        if (isCloseToStretchRace(myRow, table, zones)) {
          reasons.push(`Tramo decisivo (J${round1}/${totalRounds})`);
          reasonCodes.push('decisive_stretch');
          major = true;
        }
      }
    }
  }

  // 4. Eliminatorias de copa (club) o torneos oficiales de selección
  if (fixture.isNational) {
    const ntMatch = detectNationalTournamentMatch(fixture, careerMatches);
    if (ntMatch) {
      reasons.push(ntMatch.label);
      reasonCodes.push(ntMatch.code);
      if (ntMatch.major) major = true;
    }
  } else {
    const cup = detectCupKnockout(fixture, snapshot, careerMatches);
    if (cup) {
      reasons.push(cup.label);
      reasonCodes.push(cup.code);
      if (cup.major) major = true;
    }
  }

  return { reasons, reasonCodes, major };
}

function buildFrozenEntry(fixture, key, evalResult, config, gameDate) {
  const mult = Number(config?.rules?.keyMultiplier) || 2;
  const minRating = Number(config?.rules?.minRatingForMultiplier) || 6.0;
  return {
    id: key,
    date: fixture.date,
    home: typeof fixture.home === 'string' ? fixture.home : (fixture.home?.name || ''),
    away: typeof fixture.away === 'string' ? fixture.away : (fixture.away?.name || ''),
    competition: fixture.competition || '',
    competitionId: fixture.competitionId ?? null,
    round: fixture.round ?? null,
    isNational: Boolean(fixture.isNational),
    team: fixture.team || '',
    played: Boolean(fixture.played),
    score: fixture.score || null,
    reasons: evalResult.reasons,
    reasonCodes: evalResult.reasonCodes,
    major: Boolean(evalResult.major),
    multiplier: mult,
    minRatingForMultiplier: minRating,
    manualOverride: false,
    lockedAt: gameDate || new Date().toISOString().slice(0, 10),
    headline: null,
  };
}

function syncKeyFixtures(state, snapshot, { careerMatches = [], dataDir = null } = {}) {
  state.keyFixtures ||= {};
  const wasSeeded = Boolean(state.keyFixturesMeta?.seeded);
  const today = snapshot?.gameDate || '';
  if (!wasSeeded) {
    state.keyFixturesMeta = { seeded: true, seededDate: today || null };
  }
  const seededDate = state.keyFixturesMeta?.seededDate || '';
  const config = loadCompetitionConfig(dataDir);
  const fixtures = allPlayerFixtures(snapshot, { includeUnplayedNt: false });
  const nextFixtureKey = findNextFixtureKey(snapshot);

  const newlyLocked = [];
  const newlyLockedMajor = [];

  for (const f of fixtures) {
    const key = fixtureKey(f);
    if (!key) continue;
    const existing = state.keyFixtures[key];
    if (existing) {
      // No sobrescribir multiplier/reasons congelados; solo actualizar estado jugado/marcador.
      existing.played = Boolean(f.played);
      if (f.isNational && !existing.isNational) existing.isNational = true;
      if (f.team && !existing.team) existing.team = f.team;
      if (f.score && !existing.score) existing.score = f.score;
      continue;
    }

    // Regla estricta: partidos antiguos previos a activar Partidos Clave nunca reciben x2 retroactivo.
    if (f.played) {
      if (!wasSeeded) continue;
      if (seededDate && f.date < seededDate) continue;
    }

    const res = evaluateFixtureRules(f, snapshot, { careerMatches, config, nextFixtureKey });
    if (!res.reasons.length) continue;

    const entry = buildFrozenEntry(f, key, res, config, today);
    state.keyFixtures[key] = entry;
    newlyLocked.push(entry);
    if (entry.major) newlyLockedMajor.push(entry);
  }

  return {
    keyFixtures: state.keyFixtures,
    newlyLocked,
    newlyLockedMajor,
    config,
  };
}

function reEvaluateUpcomingKeyFixtures(state, snapshot, { careerMatches = [], dataDir = null } = {}) {
  state.keyFixtures ||= {};
  const config = loadCompetitionConfig(dataDir);
  const today = snapshot?.gameDate || '';
  const fixtures = allPlayerFixtures(snapshot, { includeUnplayedNt: false });
  const nextFixtureKey = findNextFixtureKey(snapshot);

  for (const f of fixtures) {
    if (f.played) continue;
    const key = fixtureKey(f);
    if (!key) continue;
    const existing = state.keyFixtures[key];
    if (existing?.manualOverride) continue;

    const res = evaluateFixtureRules(f, snapshot, { careerMatches, config, nextFixtureKey });
    if (res.reasons.length) {
      const prevHeadline = existing?.headline || null;
      const next = buildFrozenEntry(f, key, res, config, today);
      if (prevHeadline) next.headline = prevHeadline;
      state.keyFixtures[key] = next;
    } else if (existing) {
      delete state.keyFixtures[key];
    }
  }
  return getKeyFixtureView(state, snapshot, { careerMatches, dataDir });
}

function toggleKeyFixtureManual(state, snapshot, matchKey, { forceKey, reason = '', dataDir = null } = {}) {
  if (!matchKey) throw new Error('Partido no especificado.');
  state.keyFixtures ||= {};
  const config = loadCompetitionConfig(dataDir);
  const mult = Number(config?.rules?.keyMultiplier) || 2;
  const minRating = Number(config?.rules?.minRatingForMultiplier) || 6.0;
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);

  const fixture = allPlayerFixtures(snapshot, { includeUnplayedNt: true }).find((f) => fixtureKey(f) === matchKey) || null;
  const existing = state.keyFixtures[matchKey] || null;
  if (!fixture && !existing) throw new Error('Partido no encontrado en el calendario.');

  const currentlyKey = Boolean(existing && existing.multiplier > 1);
  const makeKey = typeof forceKey === 'boolean' ? forceKey : !currentlyKey;

  const base = fixture || existing;
  const home = typeof base.home === 'string' ? base.home : (base.home?.name || '');
  const away = typeof base.away === 'string' ? base.away : (base.away?.name || '');
  const manualLabel = cleanStr(reason, 80) || 'Marcado manual';

  if (makeKey) {
    const prevReasons = Array.isArray(existing?.reasons) ? existing.reasons.filter((r) => r !== manualLabel) : [];
    state.keyFixtures[matchKey] = {
      id: matchKey,
      date: base.date,
      home,
      away,
      competition: base.competition || '',
      competitionId: base.competitionId ?? null,
      round: base.round ?? null,
      isNational: Boolean(base.isNational),
      team: base.team || '',
      played: Boolean(base.played),
      score: base.score || null,
      reasons: prevReasons.length ? [...prevReasons, manualLabel] : [manualLabel],
      reasonCodes: [...new Set([...(existing?.reasonCodes || []), 'manual'])],
      major: Boolean(existing?.major),
      multiplier: mult,
      minRatingForMultiplier: minRating,
      manualOverride: true,
      lockedAt: existing?.lockedAt || today,
      headline: existing?.headline || null,
    };
  } else {
    state.keyFixtures[matchKey] = {
      id: matchKey,
      date: base.date,
      home,
      away,
      competition: base.competition || '',
      competitionId: base.competitionId ?? null,
      round: base.round ?? null,
      isNational: Boolean(base.isNational),
      team: base.team || '',
      played: Boolean(base.played),
      score: base.score || null,
      reasons: [],
      reasonCodes: [],
      major: false,
      multiplier: 1,
      minRatingForMultiplier: minRating,
      manualOverride: true,
      lockedAt: existing?.lockedAt || today,
      headline: null,
    };
  }

  return getKeyFixtureView(state, snapshot, { dataDir });
}

function getKeyFixtureView(state, snapshot, { dataDir = null } = {}) {
  const config = loadCompetitionConfig(dataDir);
  const today = snapshot?.gameDate || '';
  const kfMap = state?.keyFixtures || {};
  const fixtures = allPlayerFixtures(snapshot, { includeUnplayedNt: true });

  const upcomingFixtures = fixtures
    .filter((f) => !f.played && (!today || f.date >= today))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((f) => {
      const key = fixtureKey(f);
      const kf = kfMap[key];
      const multiplier = kf?.multiplier ?? 1;
      return {
        id: key,
        key,
        date: f.date,
        home: f.home,
        away: f.away,
        competition: f.competition || '',
        competitionId: f.competitionId ?? null,
        round: f.round ?? null,
        venue: f.venue || null,
        odds: f.odds || null,
        isNational: Boolean(f.isNational),
        team: f.team || '',
        played: false,
        isKey: multiplier > 1,
        multiplier,
        major: Boolean(kf?.major),
        reasons: Array.isArray(kf?.reasons) ? kf.reasons : [],
        manualOverride: Boolean(kf?.manualOverride),
        headline: kf?.headline || null,
      };
    });

  const nextKeyFixture = upcomingFixtures.find((f) => f.isKey) || null;

  const recentKeyFixtures = Object.values(kfMap)
    .filter((kf) => kf && kf.played && (kf.multiplier ?? 1) > 1)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 12);

  return {
    nextKeyFixture,
    upcomingFixtures,
    recentKeyFixtures,
    config,
  };
}

function getMatchMultiplier(state, matchKey) {
  if (!matchKey) return 1;
  return state?.keyFixtures?.[matchKey]?.multiplier ?? 1;
}

module.exports = {
  DEFAULT_CONFIG_PATH,
  fixtureKey,
  loadCompetitionConfig,
  saveCompetitionConfig,
  getCompetitionZones,
  evaluateFixtureRules,
  syncKeyFixtures,
  reEvaluateUpcomingKeyFixtures,
  toggleKeyFixtureManual,
  getKeyFixtureView,
  getMatchMultiplier,
};
