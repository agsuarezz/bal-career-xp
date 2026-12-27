'use strict';
// Análisis realista y exigente de interés de mercado (1 sola llamada IA ligera + respaldo determinista).
// Un jugador de 2.ª división con pocos partidos NO recibe ofertas de Premier/Ligue 1 ni rellenos artificiales:
// el filtro estricto de liga/prestigio/partidos se aplica tanto antes como después de consultar a la IA.

const { complete: defaultComplete, providerNeedsKey } = require('../ai/providers');
const { ABILITIES, isGoalkeeper } = require('../save/playerProfile');
const { leagueTable } = require('../save/blReader');
const { estimateOverall } = require('./xpProgression');
const { nationalTeams, windowOpen } = require('./mercato');
const { realTeam } = require('./competitions');
const { clubHandle } = require('./mentions');

const VALID_STATUSES = ['Seguimiento', 'Interés fuerte', 'Oferta concreta'];
const MIN_ACCEPT_PROB = 50;
const MIN_ACCEPT_APPS = 6;
const MAX_CANDIDATES = 18;
const ELITE_MIN_OVR = 81;
const ELITE_MIN_APPS = 18;

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

// Catálogo de ligas domésticas de PES 2021 / Football Life 2027 (país, división 1ª/2ª, top-5, nivel base).
const LEAGUE_BY_ID = {
  17: { country: 'EN', tier: 1, isTop5: true, level: 0.72 },   // Premier League
  79: { country: 'EN', tier: 2, isTop5: false, level: 0.44 },  // EFL Championship
  19: { country: 'ES', tier: 1, isTop5: true, level: 0.68 },   // LaLiga
  80: { country: 'ES', tier: 2, isTop5: false, level: 0.36 },  // LaLiga 2
  18: { country: 'IT', tier: 1, isTop5: true, level: 0.66 },   // Serie A
  82: { country: 'IT', tier: 2, isTop5: false, level: 0.34 },  // Serie B
  20: { country: 'FR', tier: 1, isTop5: true, level: 0.62 },   // Ligue 1
  81: { country: 'FR', tier: 2, isTop5: false, level: 0.33 },  // Ligue 2
  50: { country: 'DE', tier: 1, isTop5: true, level: 0.66 },   // Bundesliga
  21: { country: 'NL', tier: 1, isTop5: false, level: 0.48 },  // Eredivisie
  22: { country: 'PT', tier: 1, isTop5: false, level: 0.50 },  // Liga Portugal
  29: { country: 'BR', tier: 1, isTop5: false, level: 0.46 },  // Brasileirão Série A
  163: { country: 'BR', tier: 2, isTop5: false, level: 0.30 }, // Brasileirão Série B
  30: { country: 'AR', tier: 1, isTop5: false, level: 0.44 },  // Liga Profesional Argentina
  51: { country: 'US', tier: 1, isTop5: false, level: 0.40 },  // MLS
  166: { country: 'US', tier: 1, isTop5: false, level: 0.40 }, // MLS First Round
  167: { country: 'US', tier: 1, isTop5: false, level: 0.40 }, // MLS Second Round
  52: { country: 'JP', tier: 1, isTop5: false, level: 0.34 },  // J1 League
  67: { country: 'CL', tier: 1, isTop5: false, level: 0.34 },  // Liga Chile
  115: { country: 'BE', tier: 1, isTop5: false, level: 0.44 }, // Jupiler Pro League
  116: { country: 'RU', tier: 1, isTop5: false, level: 0.40 }, // Russian Premier
  117: { country: 'GR', tier: 1, isTop5: false, level: 0.38 }, // Super League Greece
  118: { country: 'TR', tier: 1, isTop5: false, level: 0.42 }, // Süper Lig
  119: { country: 'CO', tier: 1, isTop5: false, level: 0.34 }, // Liga BetPlay
  168: { country: 'CO', tier: 1, isTop5: false, level: 0.34 },
  169: { country: 'CO', tier: 1, isTop5: false, level: 0.34 },
  120: { country: 'CN', tier: 1, isTop5: false, level: 0.32 }, // CFA Super League
  133: { country: 'SC', tier: 1, isTop5: false, level: 0.38 }, // Scottish Premiership
  141: { country: 'DK', tier: 1, isTop5: false, level: 0.37 }, // 3F Superliga
  162: { country: 'SA', tier: 1, isTop5: false, level: 0.45 }, // Saudi Pro League
};

function classifyLeague(compId, compName) {
  const id = Number(compId);
  const name = String(compName || '').trim();
  // Descarta copas, torneos internacionales, amistosos y playoffs para no confundir la liga doméstica.
  if (/(champions|europa league|libertadores|super ?cup|supercopa|superta[cç]a|world cup|euro\b|copa america|copa américa|asian cup|afcon|africa cup|cup\b|copa\b|coupe|pokal|taca|taça|shield|play-?off|eliminat|clasif|friendly|amistoso|entrenamiento|homenaje|pre-?season|challenge|first phase|top six|bottom six|group [ab])/i.test(name)) {
    return null;
  }
  if (LEAGUE_BY_ID[id]) {
    const info = LEAGUE_BY_ID[id];
    // Si en vanilla PES id 50 es "PEU League" (no Bundesliga), rebaja nivel.
    if (id === 50 && !/bundesliga/i.test(name)) {
      return { country: 'EU', tier: 1, isTop5: false, level: 0.40, id, name };
    }
    return { ...info, id, name };
  }
  // Fallback por nombre para otros parches/divisiones.
  if (/la ?liga\s*2|segunda|hypermotion/i.test(name)) return { country: 'ES', tier: 2, isTop5: false, level: 0.36, id, name };
  if (/la ?liga\b/i.test(name)) return { country: 'ES', tier: 1, isTop5: true, level: 0.68, id, name };
  if (/championship/i.test(name)) return { country: 'EN', tier: 2, isTop5: false, level: 0.44, id, name };
  if (/premier league/i.test(name)) return { country: 'EN', tier: 1, isTop5: true, level: 0.72, id, name };
  if (/serie b/i.test(name)) return { country: 'IT', tier: 2, isTop5: false, level: 0.34, id, name };
  if (/serie a/i.test(name)) return { country: 'IT', tier: 1, isTop5: true, level: 0.66, id, name };
  if (/ligue 2/i.test(name)) return { country: 'FR', tier: 2, isTop5: false, level: 0.33, id, name };
  if (/ligue 1/i.test(name)) return { country: 'FR', tier: 1, isTop5: true, level: 0.62, id, name };
  if (/2\.\s*bundesliga/i.test(name)) return { country: 'DE', tier: 2, isTop5: false, level: 0.35, id, name };
  if (/bundesliga/i.test(name)) return { country: 'DE', tier: 1, isTop5: true, level: 0.66, id, name };
  if (/s[eé]rie b/i.test(name)) return { country: 'BR', tier: 2, isTop5: false, level: 0.30, id, name };
  if (/brasileir[aã]o|s[eé]rie a/i.test(name)) return { country: 'BR', tier: 1, isTop5: false, level: 0.46, id, name };
  if (/eredivisie/i.test(name)) return { country: 'NL', tier: 1, isTop5: false, level: 0.48, id, name };
  if (/liga portugal|primeira liga/i.test(name)) return { country: 'PT', tier: 1, isTop5: false, level: 0.50, id, name };
  if (/(^|\s)(2|ii|bkt|segunda|2nd|division 2)\b/i.test(name)) return { country: null, tier: 2, isTop5: false, level: 0.32, id, name };
  return null;
}

function normalizeText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(fc|cf|ac|sc|afc|cd|ud|sd|rc|rcd|as|ss|ssc|club|de|del|la|el|los|las|calcio|futbol|football|futebol|clube|spg|sv|vfb|vfl|tsg|borussia|olympique|racing|real|sporting|atletico|deportivo|union)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function hash(str) {
  let h = 2166136261;
  for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

function playerSummaryFrom(snapshot) {
  const p = snapshot?.player || {};
  const prof = p.profile || {};
  const abilities = prof.abilities || {};
  const position = prof.position || 'AC';
  const ovr = estimateOverall(abilities, position);
  const outfield = !isGoalkeeper(prof);
  const topAbilities = ABILITIES
    .filter(([k]) => outfield !== k.startsWith('gk'))
    .map(([k, label]) => ({ key: k, label, value: Number(abilities[k]) }))
    .filter((x) => Number.isFinite(x.value))
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);

  const st = snapshot?.stats?.total || {};
  const apps = Number(st.apps || 0);
  const minutes = Number(st.minutes || 0);
  const goals = Number(st.goals || 0);
  const assists = Number(st.assists || 0);
  const gaPer90 = minutes >= 30 ? Math.round(((goals + assists) * 9000) / minutes) / 100 : (apps > 0 ? Math.round(((goals + assists) * 100) / apps) / 100 : 0);
  const avgRating = Number.isFinite(Number(st.avgRating)) ? Number(st.avgRating) : null;
  const careerApps = Math.max(apps, Number(p.careerRecords?.combinedTotals?.apps || 0));

  return {
    name: p.name || 'Jugador',
    position,
    age: Number.isFinite(Number(prof.age)) ? Number(prof.age) : null,
    ovr,
    topAbilities,
    clubRef: snapshot?.club?.ref ?? null,
    clubName: snapshot?.club?.name || 'Club actual',
    leagueId: snapshot?.league?.id ?? null,
    league: snapshot?.league?.name || null,
    apps,
    minutes,
    careerApps,
    goals,
    assists,
    gaPer90,
    avgRating,
    marketValue: Number.isFinite(Number(p.marketValue ?? prof.marketValue)) ? Number(p.marketValue ?? prof.marketValue) : null,
    contractUntil: p.contractUntil || null,
    formArrow: prof.formArrow || null,
    unavailableDays: Number(prof.unavailableDays || 0),
  };
}

// Evalúa en qué escalón real de reputación está el jugador ahora mismo.
function evaluateMarketStage(summary) {
  const leagueInfo = classifyLeague(summary.leagueId, summary.league) || {
    country: null,
    tier: /2|segunda|championship|serie b|ligue 2/i.test(summary.league || '') ? 2 : 1,
    isTop5: false,
    level: 0.42,
    id: summary.leagueId,
    name: summary.league || 'su liga',
  };
  const apps = summary.apps;
  const careerApps = summary.careerApps;
  const ga = summary.goals + summary.assists;
  const rating = summary.avgRating;
  const ovr = summary.ovr;
  const isEstablished = apps >= 12 || careerApps >= 15;
  const leagueLabel = summary.league || 'su división';

  // Escalón 1: <= 2 partidos (y sin trayectoria previa consolidada)
  if (!isEstablished && apps <= 2) {
    const tooEarly = apps === 0 || (rating != null && rating < 6.0);
    return {
      key: 'rookie_invisible',
      label: 'Apenas observado',
      currentLeagueId: leagueInfo.id,
      currentCountry: leagueInfo.country,
      currentTier: leagueInfo.tier,
      currentLevel: leagueInfo.level,
      apps,
      careerApps,
      maxClubs: tooEarly ? 0 : 1,
      maxProb: 18,
      minAcceptProb: MIN_ACCEPT_PROB,
      allowSameDivAnyCountry: true,
      allowBalancedNonTop5: true,
      allowModestTop5: false,
      allowForeign: true,
      allowForeignTop5: false,
      allowElite: false,
      allowedStatuses: ['Seguimiento'],
      scoutingNote: tooEarly
        ? `Aún no tienes rodaje suficiente en ${leagueLabel} (${apps} PJ): ningún club te sigue todavía. Suma minutos y buenas actuaciones para entrar en agenda.`
        : `Llevas muy pocos partidos (${apps} PJ) en ${leagueLabel}: apenas algún club de tu categoría o de nivel parecido (nacional o extranjero) empieza a tomar nota. Sigue sumando partidos para recibir interés real.`,
    };
  }

  // Escalón 2: 3–5 partidos (sin trayectoria previa consolidada)
  if (!isEstablished && apps <= 5) {
    const strongBurst = rating != null && rating >= 7.5 && ga >= 4;
    const optaStrong = ga >= 2 && (rating == null || rating >= 6.4);
    const allowModestTop5Early = optaStrong || strongBurst;
    return {
      key: 'early_radar',
      label: allowModestTop5Early ? 'Primeras miradas (radar Opta)' : 'Primeras miradas',
      currentLeagueId: leagueInfo.id,
      currentCountry: leagueInfo.country,
      currentTier: leagueInfo.tier,
      currentLevel: leagueInfo.level,
      apps,
      careerApps,
      maxClubs: (strongBurst || optaStrong) ? 3 : (rating != null && rating < 6.3 ? 1 : 2),
      maxProb: 32,
      minAcceptProb: MIN_ACCEPT_PROB,
      allowSameDivAnyCountry: true,
      allowBalancedNonTop5: true,
      allowModestTop5: allowModestTop5Early,
      allowForeign: true,
      allowForeignTop5: allowModestTop5Early,
      allowElite: false,
      allowedStatuses: strongBurst ? ['Seguimiento', 'Interés fuerte'] : ['Seguimiento'],
      scoutingNote: allowModestTop5Early
        ? `Gran arranque (${apps} PJ, ${ga} G/A, ${summary.gaPer90?.toFixed?.(2) ?? '0.00'} G+A/90, nota ${rating ?? '-'}) en ${leagueLabel}: clubes de tu división, ligas equilibradas y algún modesto de 1.ª División empiezan a seguirte.`
        : `Llevas solo ${apps} partidos en ${leagueLabel}: algún club de tu categoría o de ligas equilibradas te vigila de cerca. Necesitas regularidad para recibir ofertas concretas.`,
    };
  }

  // Escalón 3: 6–11 partidos (sin trayectoria previa consolidada)
  if (!isEstablished) {
    const canStepUpModestTop5 = leagueInfo.tier === 1 || (ovr >= 76 && (rating ?? 0) >= 6.8 && ga >= 3);
    const goodForm = (rating == null || rating >= 6.6) && ga >= 2;
    return {
      key: 'local_radar',
      label: canStepUpModestTop5 ? 'En la órbita de Primera' : 'Radar internacional modesto',
      currentLeagueId: leagueInfo.id,
      currentCountry: leagueInfo.country,
      currentTier: leagueInfo.tier,
      currentLevel: leagueInfo.level,
      apps,
      careerApps,
      maxClubs: goodForm ? 3 : 2,
      maxProb: 58,
      minAcceptProb: MIN_ACCEPT_PROB,
      allowSameDivAnyCountry: true,
      allowBalancedNonTop5: true,
      allowModestTop5: canStepUpModestTop5,
      allowForeign: true,
      allowForeignTop5: canStepUpModestTop5,
      allowElite: false,
      allowedStatuses: ['Seguimiento', 'Interés fuerte', 'Oferta concreta'],
      scoutingNote: canStepUpModestTop5
        ? `Con ${apps} partidos y media ${ovr}, tu rendimiento en ${leagueLabel} empieza a llamar la atención de ligas equilibradas e incluso clubes modestos de Primera.`
        : `Con ${apps} partidos en ${leagueLabel} ya estás en seguimiento en tu categoría y ligas equilibradas del extranjero. Mantén el nivel y supera los 12 partidos para aspirar a clubes más grandes.`,
    };
  }

  // Escalón 4: >= 12 partidos en temporada O >= 15 en carrera -> mercado abierto según nivel real.
  const canForeignTop5 = leagueInfo.tier === 1
    ? ovr >= 74
    : (ovr >= 76 && (rating ?? 0) >= 6.8 && apps >= 12);
  const canElite = ovr >= ELITE_MIN_OVR && (apps >= ELITE_MIN_APPS || careerApps >= 25) && (rating == null || rating >= 6.9);
  const maxClubs = ovr >= 80 ? 6 : (ovr >= 75 ? 5 : 4);
  return {
    key: canElite ? 'elite_market' : 'established_market',
    label: canElite ? 'Objetivo de élite' : 'Mercado abierto',
    currentLeagueId: leagueInfo.id,
    currentCountry: leagueInfo.country,
    currentTier: leagueInfo.tier,
    currentLevel: leagueInfo.level,
    apps,
    careerApps,
    maxClubs,
    maxProb: canElite ? 92 : (ovr >= 77 ? 84 : 74),
    minAcceptProb: MIN_ACCEPT_PROB,
    allowSameDivOnly: false,
    allowSameCountryTier1: true,
    allowForeign: ovr >= 73,
    allowTop5Foreign: canForeignTop5,
    allowElite: canElite,
    allowedStatuses: ['Seguimiento', 'Interés fuerte', 'Oferta concreta'],
    scoutingNote: canElite
      ? `Temporada consolidada (${apps} PJ, OVR ${ovr}): clubes de élite y ligas top te siguen de cerca.`
      : canForeignTop5
        ? `Ya eres una pieza contrastada (${Math.max(apps, careerApps)} PJ, OVR ${ovr}): el mercado nacional y varias ligas europeas te valoran según tu rendimiento.`
        : `Tienes continuidad (${Math.max(apps, careerApps)} PJ, OVR ${ovr}), principalmente con seguimiento en tu país y ligas acordes a tu nivel actual.`,
  };
}

// Calcula la liga doméstica real y el prestigio (0..1) de cada club a partir de las tablas del save.
function buildClubIndex(career, currentLeagueId) {
  const counts = new Map(); // ref -> Map(compId -> count)
  for (const m of career?.matches || []) {
    if (m.competitionId == null) continue;
    const info = classifyLeague(m.competitionId, career.competitions?.get?.(m.competitionId));
    if (!info) continue;
    for (const ref of [m.home?.ref, m.away?.ref]) {
      if (ref == null) continue;
      let map = counts.get(ref);
      if (!map) { map = new Map(); counts.set(ref, map); }
      map.set(m.competitionId, (map.get(m.competitionId) || 0) + 1);
    }
  }

  // Tablas de posiciones por competición doméstica (incluye también ligas reconocidas fuera de LEAGUE_BY_ID).
  const discoveredLeagues = new Set();
  for (const map of counts.values()) for (const cid of map.keys()) discoveredLeagues.add(cid);
  const leagueTables = new Map();
  const tableIds = new Set([...Object.keys(LEAGUE_BY_ID).map(Number), currentLeagueId, ...discoveredLeagues].filter((x) => Number.isFinite(x)));
  for (const compId of tableIds) {
    const info = classifyLeague(compId, career.competitions?.get?.(compId));
    if (!info) continue;
    const table = leagueTable(career.matches || [], compId);
    if (!table.length) continue;
    const played = Math.max(0, ...table.map((r) => r.p));
    const w = clamp(played / 12, 0, 1);
    const posMap = new Map();
    table.forEach((r, i) => {
      const rankFrac = table.length > 1 ? 1 - i / (table.length - 1) : 0.5;
      const prestige = clamp(info.level + 0.28 * (rankFrac * w + 0.5 * (1 - w)), 0.2, 0.99);
      posMap.set(r.ref, { rank: i + 1, teams: table.length, rankFrac, prestige, info });
    });
    leagueTables.set(compId, posMap);
  }

  const byRef = new Map();
  for (const [ref, map] of counts) {
    const top = [...map.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!top) continue;
    const compId = top[0];
    const compName = career.competitions?.get?.(compId) || '';
    const info = classifyLeague(compId, compName);
    if (!info) continue;
    const row = leagueTables.get(compId)?.get(ref);
    byRef.set(ref, {
      leagueId: compId,
      league: compName,
      country: info.country,
      tier: info.tier,
      isTop5: info.isTop5,
      level: info.level,
      rank: row?.rank ?? null,
      teamsInLeague: row?.teams ?? null,
      rankFrac: row?.rankFrac ?? 0.5,
      prestige: row?.prestige ?? clamp(info.level + 0.12, 0.2, 0.95),
    });
  }
  return byRef;
}

function isClubEligible(candidate, stage, summary, currentClubPrestige = null) {
  if (candidate.clubRef === summary.clubRef) return false;
  // Ofertas e intereses reales del propio guardado de FL27 siempre se respetan.
  if (candidate.fromSaveOffer || candidate.fromSaveInterest) return true;
  if (stage.maxClubs <= 0) return false;

  const sameLeague = stage.currentLeagueId != null && candidate.leagueId === stage.currentLeagueId;
  const sameTier = candidate.tier === stage.currentTier;
  const sameCountry = Boolean(stage.currentCountry && candidate.country && candidate.country === stage.currentCountry);
  const clubBase = Number.isFinite(currentClubPrestige) ? currentClubPrestige : (stage.currentLevel + 0.12);

  // Escalón 1 (<= 2 PJ): misma división (cualquier país) o ligas menores/equilibradas modestas (sin 1ª top-5 ni grandes).
  if (stage.key === 'rookie_invisible') {
    if (candidate.isTop5 && candidate.tier === 1) return false;
    const modestMinor = !candidate.isTop5 && (candidate.level ?? candidate.prestige) <= stage.currentLevel + 0.04 && candidate.rankFrac <= 0.65;
    return sameLeague || (sameTier && !candidate.isTop5) || modestMinor;
  }

  // Escalón 2 (3–5 PJ): misma división (cualquier país) o ligas menores/intermedias equilibradas (+ modesto 1ª si Opta destaca).
  if (stage.key === 'early_radar') {
    if (candidate.isTop5 && candidate.tier === 1) {
      if (!stage.allowModestTop5) return false;
      return candidate.rankFrac <= 0.45 && candidate.prestige <= 0.76;
    }
    const balancedMinor = !candidate.isTop5 && (candidate.level ?? candidate.prestige) <= stage.currentLevel + 0.10 && candidate.rankFrac <= 0.70;
    return sameLeague || (sameTier && !candidate.isTop5) || balancedMinor;
  }

  // Escalón 3 (6–11 PJ): misma división (cualquier país) + equilibrados + modestos de 1ª top-5 (si habilitado).
  if (stage.key === 'local_radar') {
    if (sameLeague || (sameTier && !candidate.isTop5)) return true;
    if (!candidate.isTop5 && candidate.prestige <= Math.max(0.62, clubBase + 0.18)) return true;
    if (stage.allowModestTop5 && candidate.isTop5 && candidate.tier === 1) {
      return candidate.rankFrac <= 0.55 && candidate.prestige <= 0.78;
    }
    return false;
  }

  // Escalón 4 (consolidado): reglas por nivel/país/élite.
  const isElite = candidate.prestige >= 0.84 || (candidate.isTop5 && candidate.rankFrac >= 0.80);
  if (isElite && !stage.allowElite) return false;
  if (!sameCountry && candidate.isTop5 && !stage.allowTop5Foreign) return false;
  if (!sameCountry && !sameLeague && !stage.allowForeign) return false;
  // Evita saltos absurdos de prestigio respecto al OVR del jugador.
  const maxAllowedPrestige = clamp(0.45 + Math.max(0, summary.ovr - 66) * 0.028 + (stage.allowElite ? 0.12 : 0), 0.48, 0.99);
  if (candidate.prestige > maxAllowedPrestige) return false;
  // Un jugador consolidado de 1ª de élite no debería llenarse de clubes de 2ª extranjera.
  if (stage.currentTier === 1 && summary.ovr >= 79 && candidate.tier >= 2 && !sameCountry) return false;
  return true;
}

function playerTargetPrestige(summary, stage) {
  const base = 0.28 + clamp((summary.ovr - 62) / 34, 0, 1) * 0.62;
  const ratingBoost = summary.avgRating != null ? clamp((summary.avgRating - 6.3) * 0.05, -0.05, 0.07) : 0;
  const outputPerGame = summary.apps > 0 ? (summary.goals + summary.assists * 0.7) / summary.apps : 0;
  const outputBoost = clamp(outputPerGame * 0.05, 0, 0.06);
  const ageBoost = summary.age != null && summary.age <= 22 ? 0.03 : (summary.age != null && summary.age >= 32 ? -0.03 : 0);
  const capped = (stage.key === 'rookie_invisible' || stage.key === 'early_radar')
    ? stage.currentLevel + 0.2
    : 0.98;
  return clamp(base + ratingBoost + outputBoost + ageBoost, 0.28, capped);
}

function computeEvalFingerprint({ snapshot, summary, saveOffers, saveInterests }) {
  const offersKey = (saveOffers || []).map((o) => `${o.clubRef}:${o.status}`).sort().join(',');
  const interestsKey = (saveInterests || []).map((i) => `${i.clubRef}`).sort().join(',');
  return [
    snapshot?.gameDate || '',
    summary.clubRef ?? '',
    summary.apps,
    summary.minutes ?? 0,
    summary.careerApps,
    summary.goals,
    summary.assists,
    summary.gaPer90 ?? 0,
    summary.avgRating ?? '',
    summary.ovr,
    offersKey,
    interestsKey,
  ].join('|');
}

function extractCandidateClubs(career, snapshot, { limit = MAX_CANDIDATES, stage = null, previousRefs = null, careerKey = '' } = {}) {
  const summary = playerSummaryFrom(snapshot);
  const stg = stage || evaluateMarketStage(summary);
  const currentRef = summary.clubRef;
  const teamsMap = career?.teams;
  if (!teamsMap || typeof teamsMap.values !== 'function') return [];

  const national = nationalTeams(teamsMap);
  const clubIndex = buildClubIndex(career, summary.leagueId);
  const currentClubPrestige = clubIndex.get(currentRef)?.prestige ?? (stg.currentLevel + 0.12);
  const target = playerTargetPrestige(summary, stg);
  const seed = `${careerKey || summary.name || ''}|${currentRef || ''}`;
  const prevSet = previousRefs instanceof Set ? previousRefs : new Set(Array.isArray(previousRefs) ? previousRefs.map(Number) : []);

  const offerRefs = new Set((snapshot?.player?.offers || []).filter((o) => o && o.status !== 'closed').map((o) => Number(o.clubRef)));
  const interestRefs = new Set((snapshot?.player?.interests || []).map((i) => Number(i.clubRef)));

  const all = [];
  for (const t of teamsMap.values()) {
    if (!t || !t.name) continue;
    if (t.ref === currentRef) continue;
    if (national.has(t.ref)) continue;

    const meta = clubIndex.get(t.ref);
    const fromSaveOffer = offerRefs.has(t.ref);
    const fromSaveInterest = interestRefs.has(t.ref);
    const wasFollowing = prevSet.has(Number(t.ref));
    const isReal = Boolean(realTeam(t)) || Boolean(meta) || fromSaveOffer || fromSaveInterest;
    if (!isReal) continue;
    if (!meta && !fromSaveOffer && !fromSaveInterest) continue;

    const candidate = {
      clubRef: t.ref,
      clubId: t.id ?? (t.ref >>> 14),
      clubName: t.name,
      leagueId: meta?.leagueId ?? null,
      league: meta?.league || 'Liga desconocida',
      country: meta?.country ?? null,
      tier: meta?.tier ?? 1,
      level: meta?.level ?? 0.38,
      isTop5: Boolean(meta?.isTop5),
      rankFrac: meta?.rankFrac ?? 0.5,
      handle: clubHandle(t),
      prestige: meta?.prestige ?? 0.42,
      gap: (meta?.prestige ?? 0.42) - target,
      fromSaveOffer,
      fromSaveInterest,
      wasFollowing,
      tactics: t.tactics || null,
    };

    if (!isClubEligible(candidate, stg, summary, currentClubPrestige)) continue;

    const tieBreak = (hash(`${t.ref}|${seed}`) % 1000) / 10000;
    candidate.priority = (fromSaveOffer ? 10 : 0) + (fromSaveInterest ? 5 : 0) + (wasFollowing ? 3 : 0) - Math.abs(candidate.gap) + tieBreak;
    all.push(candidate);
  }

  const sorted = all.sort((a, b) => b.priority - a.priority);
  const picked = [];
  const used = new Set();
  const leagueCount = new Map();

  for (const c of sorted) {
    if (picked.length >= limit) break;
    if (c.fromSaveOffer || c.fromSaveInterest || c.wasFollowing) {
      picked.push(c);
      used.add(c.clubRef);
      leagueCount.set(c.league, (leagueCount.get(c.league) || 0) + 1);
    }
  }
  const perLeagueCap = stg.key === 'local_radar' ? 2 : 3;
  for (const c of sorted) {
    if (picked.length >= limit) break;
    if (used.has(c.clubRef)) continue;
    if ((leagueCount.get(c.league) || 0) >= perLeagueCap) continue;
    picked.push(c);
    used.add(c.clubRef);
    leagueCount.set(c.league, (leagueCount.get(c.league) || 0) + 1);
  }
  for (const c of sorted) {
    if (picked.length >= limit) break;
    if (used.has(c.clubRef)) continue;
    picked.push(c);
    used.add(c.clubRef);
  }
  return picked;
}

function formatMoney(v) {
  if (!Number.isFinite(Number(v)) || Number(v) <= 0) return null;
  const n = Number(v);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M€`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K€`;
  return `${n}€`;
}

function buildTransferPrompt({ summary, stage, candidates, saveOffers, saveInterests, previousClubs = [], gameDate }) {
  const topStats = summary.topAbilities.map((a) => `${a.label} ${a.value}`).join(', ');
  const isOpen = gameDate ? windowOpen(gameDate) : false;
  const lines = [
    `JUGADOR: ${summary.name} | ${summary.position} | ${summary.age ?? '?'} años | OVR ${summary.ovr}`,
    `CLUB ACTUAL (EXCLUIR): ${summary.clubName} (${summary.league || '?'})`,
    `REPUTACIÓN: ${stage.label} (${summary.apps} PJ temp., ${summary.careerApps} PJ carrera)`,
    `STATS TEMPORADA: ${summary.apps} PJ, ${summary.goals} G, ${summary.assists} A, nota ${summary.avgRating ?? '-'}`,
    topStats ? `MEJORES ATRIBUTOS: ${topStats}` : null,
    summary.marketValue ? `VALOR: ${formatMoney(summary.marketValue)} | CONTRATO: ${summary.contractUntil || '?'}` : null,
    `FECHA: ${gameDate || '?'} | MERCADO: ${isOpen ? 'ABIERTO' : 'CERRADO'}`,
    saveOffers.length ? `OFERTAS EN PARTIDA: ${saveOffers.map((o) => `${o.club} (${o.status})`).join(', ')}` : null,
    saveInterests.length ? `INTERÉS EN PARTIDA: ${saveInterests.map((i) => i.club).join(', ')}` : null,
    previousClubs.length ? `YA TE SIGUEN (mantenerlos y actualizar su % según los nuevos partidos): ${previousClubs.map((p) => `${p.clubName} (${p.probability}%)`).join(', ')}` : null,
    '',
    'CLUBES REALES ELEGIBLES (clubRef|club|liga|tactica):',
    ...candidates.map((c) => {
      const tacTxt = c.tactics
        ? `|${c.tactics.formation || ''} ${c.tactics.attackingStyle || ''}/${c.tactics.buildUp || ''}/${c.tactics.defensiveStyle || ''}`.trim()
        : '';
      return `${c.clubRef}|${c.clubName}|${c.league}${tacTxt}`;
    }),
  ].filter((x) => x !== null);

  const statusesText = stage.allowedStatuses.map((s) => `"${s}"`).join(', ');
  const system = [
    'Eres un director deportivo REALISTA y EXIGENTE.',
    'Devuelve SOLO JSON válido, sin texto adicional ni markdown.',
    `Elige entre 1 y ${Math.max(1, stage.maxClubs)} clubes de la lista dada (NUNCA el club actual).`,
    'Formato exacto:',
    '{"clubs":[{"clubRef":12345,"probability":15,"status":"Seguimiento","reason":"Una frase corta en español."}]}',
    'Reglas estrictas:',
    `- probability: entero entre 5 y ${stage.maxProb}.`,
    `- status: exactamente uno de ${statusesText}.`,
    '- Sé muy exigente: con pocos partidos las probabilidades son bajas y casi todo es Seguimiento.',
    '- reason: 1 sola frase corta en español (máx 18 palabras) basada en stats, partidos, edad, OVR o división.',
    '- Si un club ya tiene oferta en partida, priorízalo.',
  ].join('\n');

  const user = `${lines.join('\n')}\n\nResponde SOLO con el JSON ordenado de mayor a menor probability.`;
  return { system, user };
}

function cleanJsonString(raw) {
  return String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
}

function pickArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return null;
  for (const key of ['clubs', 'clubes', 'interests', 'intereses', 'teams', 'equipos', 'ofertas', 'offers', 'targets', 'results']) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  return Object.values(parsed).find((v) => Array.isArray(v)) || null;
}

function parseTransferInterestJson(rawText) {
  const cleaned = cleanJsonString(rawText);
  if (!cleaned) return [];
  try {
    const arr = pickArray(JSON.parse(cleaned));
    if (arr?.length) return arr;
  } catch { /* sigue */ }

  const oStart = cleaned.indexOf('{');
  const oEnd = cleaned.lastIndexOf('}');
  if (oStart >= 0 && oEnd > oStart) {
    try {
      const slice = cleaned.slice(oStart, oEnd + 1).replace(/,\s*([}\]])/g, '$1');
      const arr = pickArray(JSON.parse(slice));
      if (arr?.length) return arr;
    } catch { /* sigue */ }
  }

  const aStart = cleaned.indexOf('[');
  const aEnd = cleaned.lastIndexOf(']');
  if (aStart >= 0 && aEnd > aStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(aStart, aEnd + 1).replace(/,\s*([}\]])/g, '$1'));
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch { /* sigue */ }
  }

  const items = [];
  const re = /\{[^{}]+\}/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    try {
      const obj = JSON.parse(m[0].replace(/,\s*}/g, '}'));
      if (obj && typeof obj === 'object' && ('clubRef' in obj || 'club_ref' in obj || 'clubName' in obj || 'club' in obj || 'name' in obj || 'team' in obj)) {
        items.push(obj);
      }
    } catch { /* ignora bloque roto */ }
  }
  return items;
}

function normalizeStatus(rawStatus, probability, allowedStatuses = VALID_STATUSES) {
  const s = String(rawStatus || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let candidate;
  if (/oferta|concret|offer|bid|firm|formal/.test(s)) candidate = 'Oferta concreta';
  else if (/fuerte|alto|strong|high|serious|avanzad|priorit/.test(s)) candidate = 'Interés fuerte';
  else if (/seguimiento|observa|watch|scout|monitor|rumor|bajo/.test(s)) candidate = 'Seguimiento';
  else candidate = probability >= 65 ? 'Oferta concreta' : probability >= 32 ? 'Interés fuerte' : 'Seguimiento';

  // Fuerza coherencia con probabilidad y escalón permitido.
  if (candidate === 'Oferta concreta' && probability < MIN_ACCEPT_PROB) candidate = 'Interés fuerte';
  if (candidate === 'Interés fuerte' && probability < 25 && allowedStatuses.includes('Seguimiento')) candidate = 'Seguimiento';
  if (!allowedStatuses.includes(candidate)) {
    if (candidate === 'Oferta concreta' && allowedStatuses.includes('Interés fuerte')) return 'Interés fuerte';
    return allowedStatuses[0] || 'Seguimiento';
  }
  return candidate;
}

function normalizeProbability(rawProb, fallback, maxProb, isSaveOffer = false) {
  const cap = isSaveOffer ? 99 : maxProb;
  if (typeof rawProb === 'number' && Number.isFinite(rawProb)) {
    const val = rawProb > 0 && rawProb <= 1 ? rawProb * 100 : rawProb;
    return clamp(Math.round(val), isSaveOffer ? 70 : 5, cap);
  }
  const m = /-?\d+(?:[.,]\d+)?/.exec(String(rawProb ?? ''));
  if (m) {
    const num = Number(m[0].replace(',', '.'));
    if (Number.isFinite(num)) {
      const val = num > 0 && num <= 1 ? num * 100 : num;
      return clamp(Math.round(val), isSaveOffer ? 70 : 5, cap);
    }
  }
  return clamp(Math.round(fallback), isSaveOffer ? 70 : 5, cap);
}

function cleanReason(rawReason, fallback) {
  let s = String(rawReason || '').replace(/\s+/g, ' ').replace(/^["'«»]+|["'«»]+$/g, '').trim();
  if (!s || s.length < 8) return fallback;
  if (s.length > 160) s = `${s.slice(0, 157).trim()}…`;
  return s;
}

function matchCandidate(item, byRef, candidates, currentRef) {
  if (!item || typeof item !== 'object') return null;
  const refRaw = item.clubRef ?? item.club_ref ?? item.ref ?? item.id;
  const refNum = Number(refRaw);
  if (Number.isFinite(refNum) && refNum !== currentRef && byRef.has(refNum)) {
    return byRef.get(refNum);
  }
  const nameRaw = item.clubName ?? item.club_name ?? item.club ?? item.name ?? item.team ?? item.equipo;
  const nq = normalizeText(nameRaw);
  if (!nq || nq.length < 3) return null;
  for (const c of candidates) {
    if (c.clubRef === currentRef) continue;
    if (normalizeText(c.clubName) === nq) return c;
  }
  if (nq.length >= 4) {
    for (const c of candidates) {
      if (c.clubRef === currentRef) continue;
      const nc = normalizeText(c.clubName);
      if (nc && (nc.includes(nq) || nq.includes(nc))) return c;
    }
  }
  return null;
}

function canAcceptClub(club, stage) {
  if (club.fromSaveOffer) return true;
  const effectiveApps = Math.max(stage?.apps || 0, stage?.careerApps || 0);
  return club.status === 'Oferta concreta'
    && Number(club.probability) >= MIN_ACCEPT_PROB
    && effectiveApps >= MIN_ACCEPT_APPS;
}

function fallbackReason(candidate, summary, stage) {
  if (candidate.fromSaveOffer) {
    return `Ha presentado una oferta formal por ${summary.name} directamente en la partida.`;
  }
  if (candidate.fromSaveInterest) {
    return `Sigue de cerca a ${summary.name} según los informes de ojeo del juego.`;
  }
  if (stage.apps <= 2) {
    return `Toma notas preliminares tras ${summary.apps} partidos en ${summary.league || 'su división'}; aún espera más muestra.`;
  }
  if (stage.apps <= 5) {
    return `Primer seguimiento en ${candidate.league} por su arranque (${summary.goals}G/${summary.assists}A en ${summary.apps} PJ).`;
  }
  const hasStats = summary.apps >= 6 && (summary.goals + summary.assists) > 0;
  if (hasStats) {
    return `Sus ${summary.goals} goles y ${summary.assists} asistencias en ${summary.apps} partidos encajan en ${candidate.clubName}.`;
  }
  return `Perfil (${summary.position}, OVR ${summary.ovr}) seguido dentro de ${candidate.league}.`;
}

function deterministicScore(candidate, summary, stage, gameDate, careerKey = '') {
  if (candidate.fromSaveOffer) return clamp(84 + (hash(`${candidate.clubRef}|offer`) % 11), 82, 95);

  const isOpen = gameDate ? windowOpen(gameDate) : false;
  const form = summary.avgRating != null ? clamp((summary.avgRating - 6.0) / 1.8, 0.05, 1) : 0.35;
  const appsFactor = clamp(Math.max(summary.apps, summary.careerApps * 0.85) / 18, 0.08, 1);
  const outputPerGame = summary.apps > 0 ? (summary.goals + summary.assists * 0.7) / summary.apps : 0;
  const ga90Boost = clamp((summary.gaPer90 || 0) / 1.1, 0, 1);
  const output = clamp(Math.max(outputPerGame / 0.9, ga90Boost * 0.95), 0, 1);
  const fit = Math.exp(-((candidate.gap) ** 2) / (2 * 0.14 ** 2));
  const noise = 0.88 + (hash(`${careerKey || summary.name || ''}|${candidate.clubRef}`) % 240) / 1000;
  const windowBoost = isOpen ? 1.06 : 0.92;

  let raw = (6 + appsFactor * 26 + form * 18 + output * 14 + fit * 18) * windowBoost * noise;
  if (candidate.fromSaveInterest) raw += 10;
  const maxCap = candidate.fromSaveInterest ? Math.max(stage.maxProb, 52) : stage.maxProb;
  return clamp(Math.round(raw), 5, maxCap);
}

function toClubEntry(c, { probability, status, reason, stage }) {
  const entry = {
    clubRef: c.clubRef,
    clubId: c.clubId,
    clubName: c.clubName,
    league: c.league,
    handle: c.handle,
    emblem: null,
    probability,
    status,
    reason,
    fromSaveOffer: Boolean(c.fromSaveOffer),
    fromSaveInterest: Boolean(c.fromSaveInterest),
    minAcceptProb: MIN_ACCEPT_PROB,
    accepted: false,
    acceptedAt: null,
    tactics: c.tactics || null,
  };
  entry.canAccept = canAcceptClub(entry, stage);
  return entry;
}

function deterministicRank({ summary, stage, candidates, gameDate, limit, careerKey = '' }) {
  const cap = limit ?? stage.maxClubs;
  const scored = [...candidates]
    .map((c) => {
      const probability = deterministicScore(c, summary, stage, gameDate, careerKey);
      const status = c.fromSaveOffer
        ? 'Oferta concreta'
        : normalizeStatus('', probability, stage.allowedStatuses);
      return toClubEntry(c, {
        probability,
        status,
        reason: fallbackReason(c, summary, stage),
        stage,
      });
    })
    .sort((a, b) => {
      const pa = candidates.find((c) => c.clubRef === a.clubRef)?.wasFollowing ? 1 : 0;
      const pb = candidates.find((c) => c.clubRef === b.clubRef)?.wasFollowing ? 1 : 0;
      return Number(b.fromSaveOffer) - Number(a.fromSaveOffer)
        || Number(b.fromSaveInterest) - Number(a.fromSaveInterest)
        || pb - pa
        || b.probability - a.probability
        || a.clubName.localeCompare(b.clubName, 'es');
    });

  // Prioriza continuidad de clubes que ya seguían al jugador y variedad de ligas al añadir nuevos.
  const picked = [];
  const used = new Set();
  const leagueCount = new Map();
  let earlyTop5Count = 0;
  const candByRef = new Map(candidates.map((c) => [c.clubRef, c]));
  const canPickEarlyTop5 = (item) => {
    if (stage.key !== 'early_radar') return true;
    const c = candByRef.get(item.clubRef);
    if (!c || !(c.isTop5 && c.tier === 1) || c.fromSaveOffer || c.fromSaveInterest) return true;
    return earlyTop5Count < 1;
  };
  for (const item of scored) {
    if (picked.length >= cap) break;
    if (!canPickEarlyTop5(item)) continue;
    const c = candByRef.get(item.clubRef);
    const wasPrev = Boolean(c?.wasFollowing);
    if (item.fromSaveOffer || item.fromSaveInterest || wasPrev || (leagueCount.get(item.league) || 0) < 1) {
      picked.push(item);
      used.add(item.clubRef);
      leagueCount.set(item.league, (leagueCount.get(item.league) || 0) + 1);
      if (c && c.isTop5 && c.tier === 1 && !c.fromSaveOffer && !c.fromSaveInterest) earlyTop5Count++;
    }
  }
  for (const item of scored) {
    if (picked.length >= cap) break;
    if (used.has(item.clubRef) || !canPickEarlyTop5(item)) continue;
    const c = candByRef.get(item.clubRef);
    picked.push(item);
    used.add(item.clubRef);
    if (c && c.isTop5 && c.tier === 1 && !c.fromSaveOffer && !c.fromSaveInterest) earlyTop5Count++;
  }
  return picked;
}

const TRANSFER_MODES = {
  realista: {
    id: 'realista',
    label: 'Realista',
    desc: 'Solo ofertas firmes (≥ 50% y ≥ 6 PJ) o reales del juego.',
  },
  arcade: {
    id: 'arcade',
    label: 'Arcade',
    desc: 'Fuerza el traspaso a cualquier club real en verano o invierno.',
  },
};

function normalizeWindowKind(rawKind) {
  const k = String(rawKind || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/ete|summer|verano/.test(k)) return 'verano';
  if (/hiver|winter|invierno/.test(k)) return 'invierno';
  return null;
}

function fallbackNextWindow(gameDate) {
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(gameDate || '')) ? String(gameDate) : '2026-09-01';
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  if (m < 1 || m === 12) {
    const ny = m === 12 ? y + 1 : y;
    return { period: 'invierno', open: `${ny}-01-01`, close: `${ny}-01-31` };
  }
  if (m >= 2 && m <= 6) {
    return { period: 'verano', open: `${y}-07-01`, close: `${y}-08-31` };
  }
  if (m >= 9 && m <= 11) {
    return { period: 'invierno', open: `${y + 1}-01-01`, close: `${y + 1}-01-31` };
  }
  return { period: 'invierno', open: `${y + 1}-01-01`, close: `${y + 1}-01-31` };
}

// Comprueba si el mercado de fichajes está abierto (solo verano o invierno en AMBOS modos).
function getTransferWindowStatus(gameDate, windows = null) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(gameDate || '')) ? String(gameDate) : null;
  if (!date) {
    return {
      open: false,
      period: null,
      label: 'Fecha desconocida',
      gameDate: null,
      currentWindow: null,
      nextWindow: null,
      message: 'No se pudo comprobar la fecha del mercado en la partida. Sincroniza primero.',
    };
  }

  const parsed = (Array.isArray(windows) ? windows : [])
    .map((w) => {
      const period = normalizeWindowKind(w?.kind || w?.period || w?.season);
      const open = String(w?.open || '');
      const close = String(w?.close || '');
      if (!period || !/^\d{4}-\d{2}-\d{2}$/.test(open) || !/^\d{4}-\d{2}-\d{2}$/.test(close)) return null;
      return { period, open, close };
    })
    .filter(Boolean)
    .sort((a, b) => a.open.localeCompare(b.open));

  if (parsed.length > 0) {
    const current = parsed.find((w) => date >= w.open && date <= w.close) || null;
    const maxClose = parsed.reduce((mx, w) => (w.close > mx ? w.close : mx), '');
    const staleForDate = maxClose && date > maxClose;
    if (current) {
      const label = current.period === 'verano' ? 'Mercado de verano abierto' : 'Mercado de invierno abierto';
      return {
        open: true,
        period: current.period,
        label,
        gameDate: date,
        currentWindow: current,
        nextWindow: parsed.find((w) => w.open > date) || fallbackNextWindow(date),
        message: `${label} (${current.open} – ${current.close}). Puedes aplicar fichajes en la partida.`,
      };
    }
    if (!staleForDate) {
      const next = parsed.find((w) => w.open > date) || fallbackNextWindow(date);
      return {
        open: false,
        period: null,
        label: 'Mercado cerrado',
        gameDate: date,
        currentWindow: null,
        nextWindow: next,
        message: `Mercado cerrado (${date}). Solo se puede fichar en verano (jul–ago) o invierno (ene). Próxima ventana: ${next.period} (${next.open} – ${next.close}).`,
      };
    }
  }

  // Respaldo por mes si la tabla de ventanas no está disponible.
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  if (m === 1) {
    const current = { period: 'invierno', open: `${y}-01-01`, close: `${y}-01-31` };
    return {
      open: true,
      period: 'invierno',
      label: 'Mercado de invierno abierto',
      gameDate: date,
      currentWindow: current,
      nextWindow: { period: 'verano', open: `${y}-07-01`, close: `${y}-08-31` },
      message: `Mercado de invierno abierto (${current.open} – ${current.close}). Puedes aplicar fichajes en la partida.`,
    };
  }
  if (m === 7 || m === 8) {
    const current = { period: 'verano', open: `${y}-07-01`, close: `${y}-08-31` };
    return {
      open: true,
      period: 'verano',
      label: 'Mercado de verano abierto',
      gameDate: date,
      currentWindow: current,
      nextWindow: { period: 'invierno', open: `${y + 1}-01-01`, close: `${y + 1}-01-31` },
      message: `Mercado de verano abierto (${current.open} – ${current.close}). Puedes aplicar fichajes en la partida.`,
    };
  }
  const next = fallbackNextWindow(date);
  return {
    open: false,
    period: null,
    label: 'Mercado cerrado',
    gameDate: date,
    currentWindow: null,
    nextWindow: next,
    message: `Mercado cerrado (${date}). Solo se puede fichar en verano (jul–ago) o invierno (ene). Próxima ventana: ${next.period} (${next.open} – ${next.close}).`,
  };
}

// Lista todos los clubes reales jugables de la partida (excluye club actual y selecciones) para el modo Arcade.
function listAllPlayableClubs(career, snapshot, state = null) {
  const teamsMap = career?.teams;
  if (!teamsMap || typeof teamsMap.values !== 'function') return { clubs: [], leagues: [] };
  const currentRef = Number(snapshot?.club?.ref ?? career?.club?.ref);
  const national = nationalTeams(teamsMap);
  const clubIndex = buildClubIndex(career, snapshot?.league?.id);
  const pages = state?.clubPages || {};
  const byId = new Map();
  for (const p of Object.values(pages)) {
    if (p?.emblem) {
      const m = /^(\d+)\.png$/i.exec(String(p.emblem));
      if (m) byId.set(Number(m[1]), p.emblem);
    }
  }

  const clubs = [];
  const leagueSet = new Set();
  for (const t of teamsMap.values()) {
    if (!t || !t.name) continue;
    if (Number(t.ref) === currentRef) continue;
    if (national.has(t.ref)) continue;
    const meta = clubIndex.get(t.ref);
    const isReal = Boolean(realTeam(t)) || Boolean(meta);
    if (!isReal) continue;
    const clubId = t.id ?? (t.ref >>> 14);
    const handle = clubHandle(t);
    const page = pages[String(handle).toLowerCase()] || null;
    const league = meta?.league || page?.league || 'Otras ligas';
    const emblem = page?.emblem || byId.get(Number(clubId)) || null;
    const rosterCount = Array.isArray(t.roster) ? t.roster.length : null;
    leagueSet.add(league);
    clubs.push({
      clubRef: t.ref,
      clubId,
      clubName: t.name,
      league,
      handle,
      emblem,
      rosterCount,
      isFull: rosterCount != null && rosterCount >= 40,
      tactics: t.tactics || null,
    });
  }

  clubs.sort((a, b) => a.clubName.localeCompare(b.clubName, 'es'));
  const leagues = [...leagueSet].sort((a, b) => a.localeCompare(b, 'es'));
  return { clubs, leagues };
}

function decorateTransferInterests(data, state, careerTeams = null) {
  if (!data || typeof data !== 'object') return data;
  const pages = state?.clubPages || {};
  const byId = new Map();
  for (const p of Object.values(pages)) {
    if (p?.emblem) {
      const m = /^(\d+)\.png$/i.exec(String(p.emblem));
      if (m) byId.set(Number(m[1]), p.emblem);
    }
  }
  const tacOf = (ref) => (careerTeams && ref != null ? careerTeams.get(Number(ref))?.tactics || null : null);
  const acceptedRef = data.lastAccepted?.clubRef != null ? Number(data.lastAccepted.clubRef) : null;
  const stg = data.marketStage || (state?.snapshot ? evaluateMarketStage(playerSummaryFrom(state.snapshot)) : null);
  const transferMode = state?.transferMode === 'arcade' ? 'arcade' : 'realista';
  const windowStatus = getTransferWindowStatus(
    data.gameDate || state?.snapshot?.gameDate || null,
    state?.snapshot?.windows || null,
  );
  const clubs = (data.clubs || []).map((c) => {
    const h = String(c.handle || '').toLowerCase();
    const page = pages[h] || null;
    const emblem = c.emblem || page?.emblem || byId.get(Number(c.clubId)) || null;
    const isAccepted = Boolean(c.accepted) || (acceptedRef != null && Number(c.clubRef) === acceptedRef);
    const enriched = {
      ...c,
      clubId: c.clubId ?? (Number(c.clubRef) >>> 14),
      handle: c.handle || page?.handle || clubHandle({ ref: c.clubRef, name: c.clubName }),
      emblem,
      tactics: c.tactics || tacOf(c.clubRef) || null,
      minAcceptProb: c.minAcceptProb ?? MIN_ACCEPT_PROB,
      accepted: isAccepted,
      acceptedAt: c.acceptedAt || (isAccepted ? data.lastAccepted?.at || null : null),
    };
    enriched.canAccept = stg ? canAcceptClub(enriched, stg) : Boolean(enriched.canAccept);
    return enriched;
  });
  const enrichSaveRow = (row) => (row ? { ...row, tactics: row.tactics || tacOf(row.clubRef) || null } : row);
  const rawSaveOffers = (state?.snapshot?.player?.offers || []).filter((o) => o && o.status !== 'closed');
  const rawSaveInterests = state?.snapshot?.player?.interests || [];
  return {
    ...data,
    transferMode,
    windowStatus,
    minAcceptProb: data.minAcceptProb ?? MIN_ACCEPT_PROB,
    clubs,
    saveOffers: rawSaveOffers.map(enrichSaveRow),
    saveInterests: rawSaveInterests.map(enrichSaveRow),
  };
}

function canCallAi(settings, apiKey) {
  if (!settings?.provider || !settings?.model) return false;
  if (providerNeedsKey(settings.provider) && !apiKey) return false;
  return true;
}

async function analyzeTransferInterest({
  career,
  snapshot,
  state = null,
  settings = {},
  apiKey = '',
  completeFn = defaultComplete,
  onProgress = null,
  log = null,
}) {
  const gameDate = snapshot?.gameDate || null;
  const summary = playerSummaryFrom(snapshot);
  const stage = evaluateMarketStage(summary);
  const careerKey = state?.careerId || `${snapshot?.player?.id || ''}|${summary.name || ''}`;
  const saveOffers = (snapshot?.player?.offers || []).filter((o) => o && o.status !== 'closed');
  const saveInterests = snapshot?.player?.interests || [];
  const evalFingerprint = computeEvalFingerprint({ snapshot, summary, saveOffers, saveInterests });

  const previousRaw = Array.isArray(state?.transferInterest?.clubs) ? state.transferInterest.clubs : [];
  const previousRefs = new Set(previousRaw.map((c) => Number(c?.clubRef)).filter((n) => Number.isFinite(n) && n > 0));
  const clubIndex = buildClubIndex(career, summary.leagueId);
  const currentClubPrestige = clubIndex.get(summary.clubRef)?.prestige ?? (stage.currentLevel + 0.12);
  const candidates = extractCandidateClubs(career, snapshot, { limit: MAX_CANDIDATES, stage, previousRefs, careerKey });
  const byRef = new Map(candidates.map((c) => [c.clubRef, c]));
  const specialCandidates = candidates.filter((c) => c.fromSaveOffer || c.fromSaveInterest);
  const effectiveCap = Math.max(stage.maxClubs, specialCandidates.length);

  // Valida cuáles de los clubes anteriores siguen siendo elegibles bajo las reglas actuales.
  const validPrevious = previousRaw.filter((p) => {
    const ref = Number(p?.clubRef);
    return Number.isFinite(ref) && ref !== summary.clubRef && byRef.has(ref);
  });
  const hasInvalidPrevious = previousRaw.length > 0 && validPrevious.length < previousRaw.length;
  const sameFingerprint = Boolean(state?.transferInterest?.evalFingerprint && state.transferInterest.evalFingerprint === evalFingerprint);

  // Continuidad total: si no ha cambiado nada en la partida y todos los clubes anteriores siguen siendo válidos,
  // conservamos exactamente los mismos equipos y probabilidades (sin cambiar al azar al pulsar «Reevaluar»).
  if (sameFingerprint && !hasInvalidPrevious && validPrevious.length <= effectiveCap) {
    const canKeepEmpty = effectiveCap === 0 && validPrevious.length === 0;
    const canKeepClubs = validPrevious.length > 0 && validPrevious.length >= Math.min(effectiveCap, candidates.length);
    if (canKeepEmpty || canKeepClubs) {
      log?.('Mercado: sin partidos nuevos — se mantienen los mismos clubes y probabilidades.');
      const kept = validPrevious.map((p) => {
        const entry = {
          ...p,
          status: p.fromSaveOffer ? 'Oferta concreta' : normalizeStatus(p.status, p.probability, stage.allowedStatuses),
          probability: p.fromSaveOffer ? clamp(Math.round(Number(p.probability) || 85), 70, 99) : clamp(Math.round(Number(p.probability) || 10), 5, stage.maxProb),
          minAcceptProb: MIN_ACCEPT_PROB,
        };
        entry.canAccept = canAcceptClub(entry, stage);
        return entry;
      });
      const stableResult = {
        ...state.transferInterest,
        updatedAt: new Date().toISOString(),
        gameDate,
        evalFingerprint,
        keptStable: true,
        minAcceptProb: MIN_ACCEPT_PROB,
        scoutingNote: stage.scoutingNote,
        marketStage: stage,
        playerSummary: {
          name: summary.name,
          position: summary.position,
          age: summary.age,
          ovr: summary.ovr,
          clubRef: summary.clubRef,
          clubName: summary.clubName,
          league: summary.league,
          apps: summary.apps,
          careerApps: summary.careerApps,
          goals: summary.goals,
          assists: summary.assists,
          avgRating: summary.avgRating,
          marketValue: summary.marketValue,
        },
        clubs: kept,
        saveOffers,
        saveInterests,
        lastAccepted: state?.transferInterest?.lastAccepted || null,
      };
      return state ? decorateTransferInterests(stableResult, state, career?.teams || null) : stableResult;
    }
  }

  let source = 'fallback';
  let modelUsed = null;
  let aiError = null;
  let clubs = [];

  if (effectiveCap > 0 && candidates.length > 0 && canCallAi(settings, apiKey)) {
    const { system, user } = buildTransferPrompt({ summary, stage, candidates, saveOffers, saveInterests, previousClubs: validPrevious, gameDate });
    try {
      log?.(`Mercado (IA): evaluando interés realista (${stage.label})…`);
      const raw = await completeFn(settings, apiKey, {
        system,
        user,
        maxTokens: 550,
        light: true,
        log,
        onProgress: (p) => {
          if (p?.model) modelUsed = p.model;
          onProgress?.(p);
        },
      });
      const parsedItems = parseTransferInterestJson(raw);
      const seen = new Set();
      let aiEarlyTop5 = 0;
      for (const item of parsedItems) {
        if (clubs.length >= effectiveCap) break;
        const matched = matchCandidate(item, byRef, candidates, summary.clubRef);
        if (!matched || seen.has(matched.clubRef)) continue;
        // Doble barrera de seguridad por si la IA inventa o intenta colar un club no elegible.
        if (!isClubEligible(matched, stage, summary, currentClubPrestige)) continue;
        if (stage.key === 'early_radar' && matched.isTop5 && matched.tier === 1 && !matched.fromSaveOffer && !matched.fromSaveInterest) {
          if (aiEarlyTop5 >= 1) continue;
          aiEarlyTop5++;
        }
        seen.add(matched.clubRef);
        const detProb = deterministicScore(matched, summary, stage, gameDate, careerKey);
        const probability = normalizeProbability(
          item.probability ?? item.probabilidad ?? item.chance ?? item.pct,
          detProb,
          matched.fromSaveInterest ? Math.max(stage.maxProb, 52) : stage.maxProb,
          matched.fromSaveOffer,
        );
        const status = matched.fromSaveOffer
          ? 'Oferta concreta'
          : normalizeStatus(item.status ?? item.estado ?? item.level ?? item.nivel, probability, stage.allowedStatuses);
        clubs.push(toClubEntry(matched, {
          probability,
          status,
          reason: cleanReason(item.reason ?? item.motivo ?? item.razon ?? item.rationale, fallbackReason(matched, summary, stage)),
          stage,
        }));
      }
      if (clubs.length > 0) source = 'ai';
      else aiError = 'La IA no devolvió clubes elegibles; se usó estimación realista.';
    } catch (err) {
      aiError = err?.message ? String(err.message).slice(0, 160) : 'Error al consultar la IA.';
      log?.(`Mercado (IA): respaldo realista (${aiError})`);
    }
  } else if (effectiveCap > 0 && candidates.length > 0) {
    aiError = 'IA no configurada; se usó estimación automática.';
  } else {
    source = 'rules';
  }

  // Continuidad: conserva los clubes válidos que ya seguían al jugador (si la IA los omitió, actualiza su % progresivamente).
  if (validPrevious.length > 0 && effectiveCap > 0) {
    const seen = new Set(clubs.map((c) => c.clubRef));
    for (const prev of validPrevious) {
      const ref = Number(prev.clubRef);
      if (seen.has(ref)) continue;
      const cand = byRef.get(ref);
      if (!cand) continue;
      const detProb = deterministicScore(cand, summary, stage, gameDate, careerKey);
      const prevProb = Number(prev.probability) || detProb;
      const updatedProb = cand.fromSaveOffer
        ? detProb
        : clamp(Math.round(prevProb * 0.45 + detProb * 0.55), 5, cand.fromSaveInterest ? Math.max(stage.maxProb, 52) : stage.maxProb);
      const status = cand.fromSaveOffer ? 'Oferta concreta' : normalizeStatus('', updatedProb, stage.allowedStatuses);
      clubs.push(toClubEntry(cand, {
        probability: updatedProb,
        status,
        reason: fallbackReason(cand, summary, stage),
        stage,
      }));
      seen.add(ref);
    }
  }

  // Garantiza que las ofertas/intereses reales del save de FL27 aparezcan SIEMPRE.
  if (specialCandidates.length > 0) {
    const seen = new Set(clubs.map((c) => c.clubRef));
    for (const sc of specialCandidates) {
      if (seen.has(sc.clubRef)) continue;
      const probability = deterministicScore(sc, summary, stage, gameDate, careerKey);
      const status = sc.fromSaveOffer ? 'Oferta concreta' : normalizeStatus('', probability, stage.allowedStatuses);
      clubs.push(toClubEntry(sc, { probability, status, reason: fallbackReason(sc, summary, stage), stage }));
      seen.add(sc.clubRef);
    }
  }

  // Si aún faltan clubes para el límite realista (o IA falló), rellena de forma estable respetando variedad.
  if (clubs.length < effectiveCap && candidates.length > 0) {
    const seen = new Set(clubs.map((c) => c.clubRef));
    const fill = deterministicRank({
      summary,
      stage,
      candidates: candidates.filter((c) => !seen.has(c.clubRef)),
      gameDate,
      limit: effectiveCap - clubs.length,
      careerKey,
    });
    clubs = [...clubs, ...fill];
    if (clubs.length > 0 && source !== 'ai') source = 'fallback';
  }

  // Prioriza ofertas/intereses reales, luego clubes que ya te seguían, luego probabilidad estable.
  const prevOrder = new Map(validPrevious.map((p, idx) => [Number(p.clubRef), idx]));
  clubs.sort((a, b) => (
    Number(b.fromSaveOffer) - Number(a.fromSaveOffer)
    || Number(b.fromSaveInterest) - Number(a.fromSaveInterest)
    || Number(prevOrder.has(b.clubRef)) - Number(prevOrder.has(a.clubRef))
    || b.probability - a.probability
    || a.clubName.localeCompare(b.clubName, 'es')
  ));
  clubs = clubs.slice(0, effectiveCap);

  const result = {
    updatedAt: new Date().toISOString(),
    gameDate,
    evalFingerprint,
    keptStable: false,
    source,
    model: modelUsed || (source.startsWith('ai') ? settings?.model || null : null),
    error: aiError,
    minAcceptProb: MIN_ACCEPT_PROB,
    scoutingNote: stage.scoutingNote,
    marketStage: stage,
    playerSummary: {
      name: summary.name,
      position: summary.position,
      age: summary.age,
      ovr: summary.ovr,
      clubRef: summary.clubRef,
      clubName: summary.clubName,
      league: summary.league,
      apps: summary.apps,
      careerApps: summary.careerApps,
      goals: summary.goals,
      assists: summary.assists,
      avgRating: summary.avgRating,
      marketValue: summary.marketValue,
    },
    clubs,
    saveOffers,
    saveInterests,
    lastAccepted: state?.transferInterest?.lastAccepted || null,
  };

  return state ? decorateTransferInterests(result, state, career?.teams || null) : result;
}

module.exports = {
  TRANSFER_MODES,
  getTransferWindowStatus,
  listAllPlayableClubs,
  analyzeTransferInterest,
  decorateTransferInterests,
  extractCandidateClubs,
  parseTransferInterestJson,
  deterministicRank,
  playerSummaryFrom,
  buildTransferPrompt,
  evaluateMarketStage,
  classifyLeague,
  isClubEligible,
  canAcceptClub,
  computeEvalFingerprint,
  MIN_ACCEPT_PROB,
  MIN_ACCEPT_APPS,
};
