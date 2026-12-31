'use strict';
// Sistema de experiencia (XP) y mejora progresiva de atributos para LifeLegend.
// Gana XP automáticamente por partidos, goles, asistencias, nota y MVP;
// el coste por +1 sube progresivamente cuanto mayor es tu media (OVR) y el nivel del atributo.

const { ABILITIES, abilityLabel } = require('../save/playerProfile');
const { SKILLS } = require('../save/training');

const VALID_KEYS = new Set(ABILITIES.map(([k]) => k));
const MAX_ABILITY = 99;
const SKILL_CAP = 10;

// Catálogo completo en español de las 41 habilidades especiales de PES 2021 / FL27 (códigos 67..107).
const SKILL_META = {
  // Regate (9)
  67: ['Amago con tijera', 'regate'],
  68: ['Elástica', 'regate'],
  69: ['Marsellesa', 'regate'],
  70: ['Sombrerito', 'regate'],
  71: ['Recorte atrás y giro', 'regate'],
  72: ['Amago por detrás', 'regate'],
  99: ['Control con la suela', 'regate'],
  104: ['Doble toque', 'regate'],
  105: ['Giro con recorte', 'regate'],
  // Tiro (9)
  73: ['Cabezazo', 'tiro'],
  74: ['Disparo con rosca lejano', 'tiro'],
  75: ['Tiro de empeine seco', 'tiro'],
  76: ['Finalización acrobática', 'tiro'],
  78: ['Remate al primer toque', 'tiro'],
  98: ['Control de vaselina', 'tiro'],
  100: ['Disparo descendente', 'tiro'],
  101: ['Disparo ascendente', 'tiro'],
  106: ['Disparo lejano', 'tiro'],
  // Pase (9)
  77: ['Taconazo', 'pase'],
  79: ['Pase al primer toque', 'pase'],
  80: ['Pase medido', 'pase'],
  81: ['Centro con rosca', 'pase'],
  82: ['Efecto exterior', 'pase'],
  83: ['Rabona', 'pase'],
  84: ['Pase bombeado bajo', 'pase'],
  95: ['Pase sin mirar', 'pase'],
  107: ['Pase en profundidad', 'pase'],
  // Defensa (4)
  89: ['Marcaje al hombre', 'defensa'],
  90: ['Retroceso defensivo', 'defensa'],
  91: ['Despeje acrobático', 'defensa'],
  103: ['Intercepción', 'defensa'],
  // Físico / Mental (6)
  86: ['Saque de banda largo', 'mental'],
  88: ['Picaresca', 'mental'],
  92: ['Capitanía', 'mental'],
  93: ['Revulsivo', 'mental'],
  94: ['Espíritu de lucha', 'mental'],
  96: ['Especialista en penaltis', 'mental'],
  // Portero (4)
  85: ['POR Saque bajo', 'portero'],
  87: ['POR Saque largo', 'portero'],
  97: ['POR Parapenaltis', 'portero'],
  102: ['POR Saque alto', 'portero'],
};

const SKILL_CATALOG = Object.keys(SKILL_META)
  .map(Number)
  .sort((a, b) => a - b)
  .map((code) => ({
    code,
    name: SKILL_META[code][0],
    nameEn: SKILLS[code]?.[1] || SKILL_META[code][0],
    category: SKILL_META[code][1],
  }));

const VALID_SKILL_CODES = new Set(SKILL_CATALOG.map((s) => s.code));
const SKILL_BY_CODE = new Map(SKILL_CATALOG.map((s) => [s.code, s]));

// 3 modos de progresión y ganancia de XP seleccionables desde la app.
const XP_MODES = {
  realista: {
    id: 'realista',
    label: 'Realista',
    gainMult: 0.65,
    costMult: 1.20,
    desc: 'Progresión lenta y exigente para carreras largas.',
  },
  normal: {
    id: 'normal',
    label: 'Normal',
    gainMult: 1.0,
    costMult: 1.0,
    desc: 'Equilibrio estándar entre rendimiento y mejora.',
  },
  arcade: {
    id: 'arcade',
    label: 'Arcade',
    gainMult: 1.65,
    costMult: 0.75,
    desc: 'Progresión rápida y divertida con costes reducidos.',
  },
};
const XP_MODE_LIST = [XP_MODES.realista, XP_MODES.normal, XP_MODES.arcade];
const MODE_IDS = ['realista', 'normal', 'arcade'];
const DEFAULT_XP_MODE = 'normal';
const modeOf = (mode) => XP_MODES[mode] || XP_MODES[DEFAULT_XP_MODE];

// Coste caro progresivo para aprender una habilidad especial:
// escala según cuántas habilidades tienes ya + tu media (OVR) + modo de XP, redondeado a múltiplos de 25 XP.
function skillUpgradeCost(ovr, ownedCount = 0, mode = DEFAULT_XP_MODE) {
  const m = modeOf(mode);
  const n = Math.max(0, Number(ownedCount) || 0);
  const base = n <= 2 ? 450
    : n <= 5 ? 650
      : n <= 8 ? 900
        : n === 9 ? 1200
          : 1200 + (n - 9) * 200;
  const ovrFactor = Math.pow(1.04, Math.max(0, (Number(ovr) || 70) - 70));
  return Math.max(200, Math.round((base * ovrFactor * m.costMult) / 25) * 25);
}

// Pesos aproximados estilo PES/FL para estimar la media (OVR) según la posición del jugador.
const POS_WEIGHTS = {
  GB: { gkAwareness: 0.24, gkCatching: 0.20, gkClearing: 0.16, gkReflexes: 0.24, gkReach: 0.16 },
  DC: { defensiveAwareness: 0.24, ballWinning: 0.22, physicalContact: 0.15, heading: 0.14, jump: 0.08, speed: 0.07, aggression: 0.06, lowPass: 0.04 },
  DG: { speed: 0.15, acceleration: 0.13, stamina: 0.14, defensiveAwareness: 0.14, ballWinning: 0.14, lowPass: 0.10, loftedPass: 0.10, ballControl: 0.05, dribbling: 0.05 },
  DD: { speed: 0.15, acceleration: 0.13, stamina: 0.14, defensiveAwareness: 0.14, ballWinning: 0.14, lowPass: 0.10, loftedPass: 0.10, ballControl: 0.05, dribbling: 0.05 },
  MDC: { defensiveAwareness: 0.18, ballWinning: 0.18, lowPass: 0.16, ballControl: 0.11, physicalContact: 0.11, stamina: 0.11, loftedPass: 0.08, aggression: 0.07 },
  MC: { lowPass: 0.19, ballControl: 0.16, tightPossession: 0.12, loftedPass: 0.12, stamina: 0.12, dribbling: 0.09, offensiveAwareness: 0.07, defensiveAwareness: 0.07, ballWinning: 0.06 },
  MG: { speed: 0.16, acceleration: 0.15, dribbling: 0.15, ballControl: 0.13, loftedPass: 0.13, lowPass: 0.10, stamina: 0.10, offensiveAwareness: 0.08 },
  MD: { speed: 0.16, acceleration: 0.15, dribbling: 0.15, ballControl: 0.13, loftedPass: 0.13, lowPass: 0.10, stamina: 0.10, offensiveAwareness: 0.08 },
  MOC: { ballControl: 0.18, lowPass: 0.17, dribbling: 0.15, tightPossession: 0.13, offensiveAwareness: 0.12, finishing: 0.10, loftedPass: 0.08, acceleration: 0.07 },
  AG: { speed: 0.17, acceleration: 0.16, dribbling: 0.16, ballControl: 0.14, finishing: 0.12, offensiveAwareness: 0.10, tightPossession: 0.08, loftedPass: 0.07 },
  AD: { speed: 0.17, acceleration: 0.16, dribbling: 0.16, ballControl: 0.14, finishing: 0.12, offensiveAwareness: 0.10, tightPossession: 0.08, loftedPass: 0.07 },
  SA: { offensiveAwareness: 0.17, finishing: 0.16, ballControl: 0.15, dribbling: 0.14, lowPass: 0.11, acceleration: 0.10, speed: 0.09, kickingPower: 0.08 },
  AC: {
    offensiveAwareness: 0.16,
    finishing: 0.18,
    ballControl: 0.10,
    dribbling: 0.08,
    tightPossession: 0.06,
    lowPass: 0.04,
    heading: 0.07,
    kickingPower: 0.08,
    speed: 0.06,
    acceleration: 0.06,
    jump: 0.04,
    physicalContact: 0.05,
    balance: 0.02,
  },
};

function estimateOverall(abilities, position = 'AC') {
  if (!abilities) return 70;
  const weights = POS_WEIGHTS[position] || POS_WEIGHTS.AC;
  let sum = 0;
  let totalW = 0;
  for (const [k, w] of Object.entries(weights)) {
    const v = Number(abilities[k]);
    if (Number.isFinite(v)) {
      sum += v * w;
      totalW += w;
    }
  }
  if (!totalW) return 70;
  const avg = sum / totalW;
  // Curva calibrada estilo PES 2021 / FL27: en DC (AC) la fórmula tiene mayor pendiente
  // y resta una constante (verificado con DC cazagoles real en FL27 = 72).
  const raw = position === 'AC' ? (1.25 * avg - 20.5) : avg;
  return Math.max(40, Math.min(99, Math.round(raw)));
}

// Coste de subir +1 un atributo: escala progresivamente con la media (OVR) y con el nivel actual del atributo.
// Ejemplos:
// - Media 70, atributo 70 -> 100 XP
// - Media 75, atributo 75 -> 170 XP
// - Media 80, atributo 80 -> 310 XP
// - Media 85, atributo 85 -> 575 XP
// - Media 90, atributo 90 -> 1130 XP
// - Media 95, atributo 95 -> 1860 XP
function upgradeCost(ovr, currentVal, mode = DEFAULT_XP_MODE) {
  if (currentVal >= MAX_ABILITY) return null;
  const m = modeOf(mode);
  const ovrFactor = Math.pow(1.105, Math.max(0, (Number(ovr) || 65) - 65));
  const statFactor = currentVal >= 90 ? 1.55
    : currentVal >= 85 ? 1.30
      : currentVal >= 80 ? 1.15
        : currentVal >= 75 ? 1.05
          : 1.0;
  return Math.max(35, Math.round((60 * ovrFactor * statFactor * m.costMult) / 5) * 5);
}

// XP ganada en un partido jugado (escalada por el modo activo y multiplicador de partido clave).
function matchXp(m, mode = DEFAULT_XP_MODE, multiplier = 1) {
  const keyMult = Math.max(1, Number(multiplier) || 1);
  const mult = modeOf(mode).gainMult * keyMult;
  const starterXp = Math.round((m.starter ? 25 : 15) * mult);
  const goals = Math.max(0, Number(m.goals) || 0);
  const assists = Math.max(0, Number(m.assists) || 0);
  const rating = Number(m.rating);
  const goalsXp = Math.round(goals * 50 * mult);
  const hatTrickXp = Math.round((goals >= 3 ? 40 : 0) * mult);
  const assistsXp = Math.round(assists * 35 * mult);
  const ratingXp = Math.round((Number.isFinite(rating) && rating >= 6.0 ? (rating - 5.5) * 30 : 0) * mult);
  const motmXp = Math.round((m.motm ? 40 : 0) * mult);
  const total = starterXp + goalsXp + hatTrickXp + assistsXp + ratingXp + motmXp;
  return {
    total,
    starterXp,
    goalsXp,
    hatTrickXp,
    assistsXp,
    ratingXp,
    motmXp,
    keyMultiplier: keyMult,
  };
}

// Recolecta todos los partidos jugados por el jugador en toda la carrera sin duplicados.
function collectPlayedMatches(state) {
  const byKey = new Map();
  const meName = state?.snapshot?.player?.name || '';
  const keyFixtures = state?.keyFixtures || {};

  const put = (m) => {
    if (!m || !m.date) return;
    const key = `${m.date}|${m.home || ''}|${m.away || ''}`;
    const prev = byKey.get(key);
    const rating = Number.isFinite(Number(m.rating)) ? Number(m.rating) : (prev?.rating ?? null);
    const kf = keyFixtures[key];
    const rawMult = Number(kf?.multiplier) > 1 ? Number(kf.multiplier) : 1;
    const minRating = Number.isFinite(Number(kf?.minRatingForMultiplier)) ? Number(kf.minRatingForMultiplier) : 6.0;
    const keyMultiplier = (rawMult > 1 && Number.isFinite(rating) && rating < minRating) ? 1 : rawMult;
    const keyReasons = Array.isArray(kf?.reasons) ? kf.reasons : [];
    const merged = {
      key,
      date: m.date,
      competition: m.competition || prev?.competition || '',
      home: m.home || prev?.home || '',
      away: m.away || prev?.away || '',
      score: m.score || prev?.score || null,
      minutes: Number(m.minutes ?? prev?.minutes ?? 0),
      starter: Boolean(m.starter ?? prev?.starter),
      rating,
      goals: Math.max(Number(m.goals || 0), Number(prev?.goals || 0)),
      assists: Math.max(Number(m.assists || 0), Number(prev?.assists || 0)),
      motm: Boolean(m.motm || prev?.motm),
      isNational: Boolean(m.isNational ?? prev?.isNational),
      team: m.team || prev?.team || '',
      keyMultiplier,
      keyReasons,
    };
    byKey.set(key, merged);
  };

  for (const season of Object.values(state?.seasons || {})) {
    for (const m of season?.log || []) put(m);
  }

  for (const ns of Object.values(state?.nationalSeasons || {})) {
    const ntTeam = ns?.team || state?.snapshot?.nationalTeam?.name || 'Selección';
    for (const m of ns?.log || []) {
      const me = m?.me || m;
      if (!m?.date || !me || (!(Number(me.minutes) > 0) && !me.starter && !Number.isFinite(Number(me.rating)))) continue;
      const score = m.score ?? (Number.isFinite(Number(m.hg)) && Number.isFinite(Number(m.ag)) ? `${m.hg}-${m.ag}` : null);
      put({
        date: m.date,
        competition: m.comp || m.competition || ntTeam,
        home: m.home,
        away: m.away,
        score,
        minutes: me.minutes,
        starter: me.starter,
        rating: me.rating,
        goals: me.goals,
        assists: me.assists,
        motm: Boolean(m.motm === true || (meName && m.motm?.name === meName)),
        isNational: true,
        team: m.team || ntTeam,
      });
    }
  }

  for (const f of state?.snapshot?.fixtures || []) {
    if (!f?.played || !f?.me) continue;
    put({
      date: f.date,
      competition: f.competition,
      home: f.home,
      away: f.away,
      score: Array.isArray(f.score) ? `${f.score[0]}-${f.score[1]}` : f.score,
      minutes: f.me.minutes,
      starter: f.me.starter,
      rating: f.me.rating,
      goals: f.me.goals,
      assists: f.me.assists,
      motm: Boolean(meName && f.motm?.name === meName),
    });
  }

  for (const f of state?.snapshot?.nationalTeam?.fixtures || []) {
    if (!f?.played || !f?.me) continue;
    put({
      date: f.date,
      competition: f.competition || state.snapshot.nationalTeam?.name || 'Selección',
      home: f.home,
      away: f.away,
      score: Array.isArray(f.score) ? `${f.score[0]}-${f.score[1]}` : f.score,
      minutes: f.me.minutes,
      starter: f.me.starter,
      rating: f.me.rating,
      goals: f.me.goals,
      assists: f.me.assists,
      motm: Boolean(meName && f.motm?.name === meName),
      isNational: true,
      team: state.snapshot.nationalTeam?.name || '',
    });
  }

  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function ensureXpState(state) {
  state.xpProgress ||= { mode: DEFAULT_XP_MODE, spent: 0, pending: [], pendingSkills: [], allowOverCap: false, history: [], challengeBonuses: {}, challengePenalties: {}, agentBonuses: {}, agentPenalties: {} };
  if (!XP_MODES[state.xpProgress.mode]) state.xpProgress.mode = DEFAULT_XP_MODE;
  if (!Number.isFinite(Number(state.xpProgress.spent))) state.xpProgress.spent = 0;
  if (!Array.isArray(state.xpProgress.pending)) state.xpProgress.pending = [];
  if (!Array.isArray(state.xpProgress.pendingSkills)) state.xpProgress.pendingSkills = [];
  if (typeof state.xpProgress.allowOverCap !== 'boolean') state.xpProgress.allowOverCap = false;
  if (!Array.isArray(state.xpProgress.history)) state.xpProgress.history = [];
  if (!state.xpProgress.challengeBonuses || typeof state.xpProgress.challengeBonuses !== 'object' || Array.isArray(state.xpProgress.challengeBonuses)) {
    state.xpProgress.challengeBonuses = {};
  }
  if (!state.xpProgress.challengePenalties || typeof state.xpProgress.challengePenalties !== 'object' || Array.isArray(state.xpProgress.challengePenalties)) {
    state.xpProgress.challengePenalties = {};
  }
  if (!state.xpProgress.agentBonuses || typeof state.xpProgress.agentBonuses !== 'object' || Array.isArray(state.xpProgress.agentBonuses)) {
    state.xpProgress.agentBonuses = {};
  }
  if (!state.xpProgress.agentPenalties || typeof state.xpProgress.agentPenalties !== 'object' || Array.isArray(state.xpProgress.agentPenalties)) {
    state.xpProgress.agentPenalties = {};
  }
  return state.xpProgress;
}

function computeChallengeXpDelta(xp) {
  const bonuses = Object.values(xp?.challengeBonuses || {}).reduce((s, b) => s + Math.max(0, Number(b?.xp) || 0), 0);
  const penalties = Object.values(xp?.challengePenalties || {}).reduce((s, p) => s + Math.max(0, Number(p?.xp) || 0), 0);
  return { bonuses, penalties, net: bonuses - penalties };
}

function computeAgentXpDelta(xp) {
  const bonuses = Object.values(xp?.agentBonuses || {}).reduce((s, b) => s + Math.max(0, Number(b?.xp) || 0), 0);
  const penalties = Object.values(xp?.agentPenalties || {}).reduce((s, p) => s + Math.max(0, Number(p?.xp) || 0), 0);
  return { bonuses, penalties, net: bonuses - penalties };
}

function emptySpentMap() {
  return { realista: 0, normal: 0, arcade: 0 };
}

function computeEarnedByMode(state, xp) {
  const matches = collectPlayedMatches(state);
  const { net: challengeNetXp } = computeChallengeXpDelta(xp);
  const { net: agentNetXp } = computeAgentXpDelta(xp);
  const byMode = {};
  for (const m of MODE_IDS) {
    const matchEarned = matches.reduce((sum, item) => sum + matchXp(item, m, item.keyMultiplier).total, 0);
    byMode[m] = Math.max(0, matchEarned + challengeNetXp + agentNetXp);
  }
  return { byMode, matches };
}

function sumHistoryByMode(xp, mode) {
  let sum = Number(xp?.legacySpentByMode?.[mode]) || 0;
  for (const h of xp?.history || []) {
    const v = Number(h?.costsByMode?.[mode]);
    sum += Number.isFinite(v) ? v : (Number(h?.cost) || 0);
  }
  return Math.max(0, Math.round(sum));
}

function clampCostsToEarned(xp, earnedByMode) {
  for (const m of MODE_IDS) {
    let diff = sumHistoryByMode(xp, m) - (Number(earnedByMode[m]) || 0);
    if (diff <= 0) continue;
    const sorted = [...(xp.history || [])].sort(
      (a, b) => (Number(b?.costsByMode?.[m]) || 0) - (Number(a?.costsByMode?.[m]) || 0)
    );
    for (const h of sorted) {
      if (diff <= 0) break;
      const cur = Number(h?.costsByMode?.[m]) || 0;
      if (cur <= 0) continue;
      const take = Math.min(cur, diff);
      h.costsByMode[m] = cur - take;
      diff -= take;
    }
    if (diff > 0 && xp.legacySpentByMode) {
      const curLeg = Number(xp.legacySpentByMode[m]) || 0;
      const take = Math.min(curLeg, diff);
      xp.legacySpentByMode[m] = curLeg - take;
    }
  }
}

// Garantiza que cada gasto guardado tenga su equivalente en los 3 modos y actualiza xp.spent al modo activo.
function syncSpentLedger(state, xp, precomputedEarned = null) {
  const needsInit = !xp.legacySpentByMode
    || typeof xp.legacySpentByMode !== 'object'
    || (xp.history || []).some((h) => !h?.costsByMode || typeof h.costsByMode !== 'object');
  if (!needsInit) {
    for (const h of xp.history || []) {
      if (h?.costsByMode && Number.isFinite(Number(h.costsByMode[xp.mode]))) {
        h.cost = Number(h.costsByMode[xp.mode]);
      }
    }
    xp.spent = sumHistoryByMode(xp, xp.mode);
    return precomputedEarned || computeEarnedByMode(state, xp).byMode;
  }

  const earned = precomputedEarned || computeEarnedByMode(state, xp).byMode;
  const rawSpent = Math.max(0, Number(xp.spent) || 0);
  const rawHistorySum = (xp.history || []).reduce((s, h) => s + Math.max(0, Number(h?.cost) || 0), 0);

  // Detecta el modo origen más ajustado si un gasto heredado de Arcade supera lo ganado en el modo actual.
  let sourceMode = xp.mode;
  if (rawSpent > (earned[sourceMode] || 0)) {
    const fitting = MODE_IDS.filter((m) => rawSpent <= (earned[m] || 0));
    sourceMode = fitting.length
      ? fitting.sort((a, b) => earned[a] - earned[b])[0]
      : [...MODE_IDS].sort((a, b) => earned[b] - earned[a])[0];
  }
  const srcEarned = Number(earned[sourceMode]) || 0;
  const denom = rawSpent > srcEarned && rawSpent > 0 ? rawSpent : Math.max(1, srcEarned);
  const scaleFromSource = (val, targetMode) => {
    const v = Math.max(0, Number(val) || 0);
    if (v === 0) return 0;
    if (targetMode === sourceMode) {
      return rawSpent > srcEarned && rawSpent > 0 ? Math.round(v * (srcEarned / rawSpent)) : v;
    }
    if (srcEarned <= 0) return v;
    const baseVal = rawSpent > srcEarned && rawSpent > 0 ? v * (srcEarned / rawSpent) : v;
    return Math.max(0, Math.round(baseVal * ((earned[targetMode] || 0) / Math.max(1, srcEarned))));
  };

  if (!xp.legacySpentByMode || typeof xp.legacySpentByMode !== 'object') {
    const extraLegacy = Math.max(0, rawSpent - rawHistorySum);
    xp.legacySpentByMode = emptySpentMap();
    for (const m of MODE_IDS) xp.legacySpentByMode[m] = scaleFromSource(extraLegacy, m);
  }
  for (const h of xp.history || []) {
    if (!h || typeof h !== 'object') continue;
    const baseCost = Math.max(0, Number(h.baseCost ?? h.cost) || 0);
    if (h.baseCost == null) h.baseCost = baseCost;
    if (!h.mode || !XP_MODES[h.mode]) h.mode = sourceMode;
    if (!h.costsByMode || typeof h.costsByMode !== 'object') {
      h.costsByMode = {};
      for (const m of MODE_IDS) h.costsByMode[m] = scaleFromSource(baseCost, m);
    }
  }
  clampCostsToEarned(xp, earned);
  for (const h of xp.history || []) {
    if (h?.costsByMode && Number.isFinite(Number(h.costsByMode[xp.mode]))) {
      h.cost = Number(h.costsByMode[xp.mode]);
    }
  }
  xp.spent = sumHistoryByMode(xp, xp.mode);
  return earned;
}

function recordHistorySpend(state, xp, entry) {
  const earned = syncSpentLedger(state, xp);
  const totalCost = Math.max(0, Number(entry?.cost) || 0);
  const curMode = xp.mode;
  const remBefore = {};
  for (const m of MODE_IDS) {
    remBefore[m] = Math.max(0, (earned[m] || 0) - sumHistoryByMode(xp, m));
  }
  const remCur = remBefore[curMode] || 0;
  const costsByMode = {};
  for (const m of MODE_IDS) {
    if (m === curMode) {
      costsByMode[m] = totalCost;
    } else if (totalCost === 0) {
      costsByMode[m] = 0;
    } else if (remCur > 0) {
      costsByMode[m] = Math.min(remBefore[m], Math.max(0, Math.round(totalCost * (remBefore[m] / remCur))));
    } else if ((earned[curMode] || 0) > 0) {
      costsByMode[m] = Math.max(0, Math.round(totalCost * ((earned[m] || 0) / earned[curMode])));
    } else {
      costsByMode[m] = totalCost;
    }
  }

  xp.history.push({
    ...entry,
    mode: curMode,
    baseCost: totalCost,
    cost: totalCost,
    costsByMode,
  });
  while (xp.history.length > 50) {
    const evicted = xp.history.shift();
    xp.legacySpentByMode ||= emptySpentMap();
    for (const m of MODE_IDS) {
      const v = Number(evicted?.costsByMode?.[m]);
      xp.legacySpentByMode[m] = (Number(xp.legacySpentByMode[m]) || 0) + (Number.isFinite(v) ? v : (Number(evicted?.cost) || 0));
    }
  }
  xp.spent = sumHistoryByMode(xp, curMode);
}

function ownedSkillsOf(state) {
  const raw = state?.snapshot?.player?.training?.skillsOwned || [];
  return [...new Set(raw.map(Number).filter((c) => VALID_SKILL_CODES.has(c)))].sort((a, b) => a - b);
}

function recalcPendingAbilities(xp, baseAbilities, position, mode) {
  const sim = { ...(baseAbilities || {}) };
  const nextPending = [];
  for (const item of xp.pending || []) {
    if (!VALID_KEYS.has(item?.key)) continue;
    const cur = sim[item.key];
    if (!Number.isFinite(cur) || cur >= MAX_ABILITY) continue;
    const ovr = estimateOverall(sim, position);
    const cost = upgradeCost(ovr, cur, mode);
    nextPending.push({ key: item.key, from: cur, to: cur + 1, cost, at: item.at || new Date().toISOString() });
    sim[item.key] = cur + 1;
  }
  xp.pending = nextPending;
  return { sim, projectedOvr: estimateOverall(sim, position) };
}

function recalcPendingSkills(xp, owned, projectedOvr, mode = xp?.mode || DEFAULT_XP_MODE) {
  const ownedSet = new Set(owned);
  const removes = [];
  const adds = [];
  const seenRemove = new Set();
  const seenAdd = new Set();
  for (const item of xp.pendingSkills || []) {
    const code = Number(item?.code);
    if (!VALID_SKILL_CODES.has(code)) continue;
    if (item.action === 'remove') {
      if (ownedSet.has(code) && !seenRemove.has(code)) {
        seenRemove.add(code);
        removes.push({ action: 'remove', code, cost: 0, at: item.at || new Date().toISOString() });
      }
    } else if (item.action === 'add') {
      if ((!ownedSet.has(code) || seenRemove.has(code)) && !seenAdd.has(code)) {
        seenAdd.add(code);
        adds.push({ action: 'add', code, at: item.at || new Date().toISOString() });
      }
    }
  }
  const baseCount = owned.filter((c) => !seenRemove.has(c)).length;
  const pricedAdds = adds.map((a, idx) => ({
    ...a,
    cost: skillUpgradeCost(projectedOvr, baseCount + idx, mode),
  }));
  xp.pendingSkills = [...removes, ...pricedAdds];
  return { removes, adds: pricedAdds };
}

// Reconstruye el estado actual proyectado teniendo en cuenta el modo, atributos y skills en cola.
function computeXpSummary(state) {
  const xp = ensureXpState(state);
  const mode = xp.mode;
  const modeInfo = modeOf(mode);
  const prof = state?.snapshot?.player?.profile;
  const baseAbilities = { ...(prof?.abilities || {}) };
  const position = prof?.position || 'AC';
  const matches = collectPlayedMatches(state).map((m) => ({ ...m, xp: matchXp(m, mode, m.keyMultiplier) }));
  const matchEarned = matches.reduce((sum, m) => sum + m.xp.total, 0);
  const { bonuses: challengeBonusXp, penalties: challengePenaltyXp, net: challengeNetXp } = computeChallengeXpDelta(xp);
  const { bonuses: agentBonusXp, penalties: agentPenaltyXp, net: agentNetXp } = computeAgentXpDelta(xp);
  const earned = Math.max(0, matchEarned + challengeNetXp + agentNetXp);
  syncSpentLedger(state, xp);
  const nextSnap = state?.snapshot?.next;
  const nextKey = nextSnap?.date ? `${nextSnap.date}|${nextSnap.home || ''}|${nextSnap.away || ''}` : null;
  const nextKf = nextKey ? state?.keyFixtures?.[nextKey] : null;
  const keyMultiplier = nextKf?.multiplier ?? 1;
  const keyReasons = Array.isArray(nextKf?.reasons) ? nextKf.reasons : [];

  const effectiveAbilities = { ...baseAbilities };
  const pendingDeltas = {};
  let pendingCost = 0;

  for (const item of xp.pending) {
    if (!VALID_KEYS.has(item.key)) continue;
    const cur = effectiveAbilities[item.key];
    if (!Number.isFinite(cur) || cur >= MAX_ABILITY) continue;
    effectiveAbilities[item.key] = cur + 1;
    pendingDeltas[item.key] = (pendingDeltas[item.key] || 0) + 1;
    pendingCost += Number(item.cost) || 0;
  }

  const baseOvr = estimateOverall(baseAbilities, position);
  const projectedOvr = estimateOverall(effectiveAbilities, position);

  const owned = ownedSkillsOf(state);
  const pendingRemoves = [];
  const pendingAdds = [];
  let pendingSkillCost = 0;
  const pendingActionByCode = new Map();
  for (const item of xp.pendingSkills) {
    const code = Number(item?.code);
    if (!VALID_SKILL_CODES.has(code)) continue;
    if (item.action === 'remove') {
      pendingRemoves.push(code);
      pendingActionByCode.set(code, 'remove');
    } else if (item.action === 'add') {
      pendingAdds.push(code);
      pendingSkillCost += Number(item.cost) || 0;
      pendingActionByCode.set(code, 'add');
    }
  }
  const removeSet = new Set(pendingRemoves);
  const ownedSet = new Set(owned);
  const effectiveOwnedSet = new Set([...owned.filter((c) => !removeSet.has(c)), ...pendingAdds]);
  const effectiveOwned = [...effectiveOwnedSet].sort((a, b) => a - b);
  const nextSkillCost = skillUpgradeCost(projectedOvr, effectiveOwned.length, mode);

  const available = Math.max(0, earned - xp.spent - pendingCost - pendingSkillCost);

  const nextCosts = {};
  for (const [key] of ABILITIES) {
    const val = effectiveAbilities[key];
    nextCosts[key] = Number.isFinite(val) ? upgradeCost(projectedOvr, val, mode) : null;
  }

  const addCostByCode = new Map(xp.pendingSkills.filter((x) => x.action === 'add').map((x) => [Number(x.code), Number(x.cost) || 0]));
  const catalog = SKILL_CATALOG.map((s) => ({
    ...s,
    owned: ownedSet.has(s.code),
    effectiveOwned: effectiveOwnedSet.has(s.code),
    pendingAction: pendingActionByCode.get(s.code) || null,
    cost: addCostByCode.has(s.code) ? addCostByCode.get(s.code) : nextSkillCost,
  }));

  return {
    mode,
    modeInfo,
    modes: XP_MODE_LIST,
    earned,
    matchEarned,
    challengeBonusXp,
    challengePenaltyXp,
    challengeNetXp,
    agentBonusXp,
    agentPenaltyXp,
    agentNetXp,
    keyMultiplier,
    keyReasons,
    spent: xp.spent,
    pendingCost,
    pendingSkillCost,
    available,
    baseOvr,
    projectedOvr,
    position,
    baseAbilities,
    effectiveAbilities,
    pendingDeltas,
    pendingCount: xp.pending.length,
    nextCosts,
    skills: {
      owned,
      effectiveOwned,
      pendingAdds,
      pendingRemoves,
      pendingSkillCost,
      pendingCount: pendingAdds.length + pendingRemoves.length,
      allowOverCap: Boolean(xp.allowOverCap),
      cap: SKILL_CAP,
      nextSkillCost,
      catalog,
    },
    matchesCount: matches.length,
    recentMatches: matches.slice(-8).reverse(),
    history: xp.history.slice(-12).reverse(),
  };
}

function queueXpUpgrade(state, key) {
  if (!VALID_KEYS.has(key)) throw new Error('Atributo no válido.');
  const xp = ensureXpState(state);
  const summary = computeXpSummary(state);
  const cur = summary.effectiveAbilities[key];
  if (!Number.isFinite(cur)) throw new Error('No se encontró ese atributo en tu perfil.');
  if (cur >= MAX_ABILITY) throw new Error('Ese atributo ya está al máximo (99).');
  const cost = upgradeCost(summary.projectedOvr, cur, xp.mode);
  if (summary.available < cost) {
    throw new Error(`Te faltan ${cost - summary.available} XP (necesitas ${cost} XP y tienes ${summary.available} XP).`);
  }
  xp.pending.push({ key, from: cur, to: cur + 1, cost, at: new Date().toISOString() });
  return computeXpSummary(state);
}

function unqueueXpUpgrade(state, key) {
  const xp = ensureXpState(state);
  // Quita la última mejora en cola de ese atributo y recalcula las posteriores por coherencia.
  let idx = -1;
  for (let i = xp.pending.length - 1; i >= 0; i--) {
    if (xp.pending[i].key === key) { idx = i; break; }
  }
  if (idx < 0) return computeXpSummary(state);
  xp.pending.splice(idx, 1);
  const prof = state?.snapshot?.player?.profile;
  const baseAbilities = { ...(prof?.abilities || {}) };
  const pos = prof?.position || 'AC';
  const { projectedOvr } = recalcPendingAbilities(xp, baseAbilities, pos, xp.mode);
  recalcPendingSkills(xp, ownedSkillsOf(state), projectedOvr, xp.mode);
  return computeXpSummary(state);
}

function resetXpPending(state) {
  const xp = ensureXpState(state);
  xp.pending = [];
  return computeXpSummary(state);
}

function commitXpPending(state, appliedResult) {
  const xp = ensureXpState(state);
  const totalCost = xp.pending.reduce((s, x) => s + (Number(x.cost) || 0), 0);
  const gameDate = state?.snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const applied = appliedResult?.applied || [];

  if (state?.snapshot?.player?.profile?.abilities) {
    for (const a of applied) {
      state.snapshot.player.profile.abilities[a.key] = a.to;
    }
  }
  if (state?.saveSnapshot?.player?.profile?.abilities) {
    for (const a of applied) {
      state.saveSnapshot.player.profile.abilities[a.key] = a.to;
    }
  }
  if (state?.syncedSnapshot?.player?.profile?.abilities) {
    for (const a of applied) {
      state.syncedSnapshot.player.profile.abilities[a.key] = a.to;
    }
  }

  // También lo registramos en progressLog para que la gráfica y los +N de Scoreline reflejen la subida.
  state.progressLog = [
    ...(state.progressLog || []),
    ...applied.map((a) => ({ ability: abilityLabel(a.key), from: a.from, to: a.to, gameDate, source: 'xp' })),
  ].slice(-200);

  recordHistorySpend(state, xp, {
    at: new Date().toISOString(),
    gameDate,
    cost: totalCost,
    changes: applied.map((a) => ({ key: a.key, label: a.label, from: a.from, to: a.to })),
    backup: appliedResult?.backup || null,
  });
  xp.pending = [];
  return computeXpSummary(state);
}

function queueSkillAdd(state, rawCode) {
  const code = Number(rawCode);
  if (!VALID_SKILL_CODES.has(code)) throw new Error('Habilidad no válida.');
  const xp = ensureXpState(state);
  const summary = computeXpSummary(state);

  // Si estaba marcada para quitar en este mismo lote, cancelamos la eliminación (0 XP).
  const removeIdx = xp.pendingSkills.findIndex((x) => x.action === 'remove' && Number(x.code) === code);
  if (removeIdx >= 0) {
    xp.pendingSkills.splice(removeIdx, 1);
    recalcPendingSkills(xp, ownedSkillsOf(state), summary.projectedOvr, xp.mode);
    return computeXpSummary(state);
  }
  if (summary.skills.effectiveOwned.includes(code)) {
    throw new Error('Ya tienes esa habilidad.');
  }
  if (!xp.allowOverCap && summary.skills.effectiveOwned.length >= SKILL_CAP) {
    throw new Error(`Tope oficial alcanzado (${SKILL_CAP}/${SKILL_CAP} habilidades). Quita una habilidad o activa «Permitir >10».`);
  }
  const cost = skillUpgradeCost(summary.projectedOvr, summary.skills.effectiveOwned.length, xp.mode);
  if (summary.available < cost) {
    throw new Error(`Te faltan ${cost - summary.available} XP (necesitas ${cost} XP y tienes ${summary.available} XP).`);
  }
  xp.pendingSkills.push({ action: 'add', code, cost, at: new Date().toISOString() });
  return computeXpSummary(state);
}

function queueSkillRemove(state, rawCode) {
  const code = Number(rawCode);
  if (!VALID_SKILL_CODES.has(code)) throw new Error('Habilidad no válida.');
  const xp = ensureXpState(state);
  const summary = computeXpSummary(state);

  // Si estaba en cola para aprender, simplemente la quitamos de la cola y recalculamos precios.
  const addIdx = xp.pendingSkills.findIndex((x) => x.action === 'add' && Number(x.code) === code);
  if (addIdx >= 0) {
    xp.pendingSkills.splice(addIdx, 1);
    recalcPendingSkills(xp, ownedSkillsOf(state), summary.projectedOvr, xp.mode);
    return computeXpSummary(state);
  }
  if (!summary.skills.owned.includes(code)) {
    throw new Error('El jugador no posee esa habilidad.');
  }
  if (summary.skills.pendingRemoves.includes(code)) {
    return summary;
  }
  xp.pendingSkills.push({ action: 'remove', code, cost: 0, at: new Date().toISOString() });
  recalcPendingSkills(xp, ownedSkillsOf(state), summary.projectedOvr, xp.mode);
  return computeXpSummary(state);
}

function unqueueSkill(state, rawCode) {
  const code = Number(rawCode);
  const xp = ensureXpState(state);
  xp.pendingSkills = xp.pendingSkills.filter((x) => Number(x.code) !== code);
  const summary = computeXpSummary(state);
  recalcPendingSkills(xp, ownedSkillsOf(state), summary.projectedOvr, xp.mode);
  return computeXpSummary(state);
}

function resetSkillPending(state) {
  const xp = ensureXpState(state);
  xp.pendingSkills = [];
  return computeXpSummary(state);
}

function setSkillCapMode(state, allowOverCap) {
  const xp = ensureXpState(state);
  xp.allowOverCap = Boolean(allowOverCap);
  return computeXpSummary(state);
}

function commitSkillPending(state, appliedResult) {
  const xp = ensureXpState(state);
  const totalCost = xp.pendingSkills.filter((x) => x.action === 'add').reduce((s, x) => s + (Number(x.cost) || 0), 0);
  const gameDate = state?.snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const added = (appliedResult?.added || xp.pendingSkills.filter((x) => x.action === 'add').map((x) => Number(x.code)));
  const removed = (appliedResult?.removed || xp.pendingSkills.filter((x) => x.action === 'remove').map((x) => Number(x.code)));

  let nextOwned = appliedResult?.skillsOwned ?? appliedResult?.after;
  if (!Array.isArray(nextOwned)) {
    const set = new Set(ownedSkillsOf(state));
    for (const c of removed) set.delete(Number(c));
    for (const c of added) set.add(Number(c));
    nextOwned = [...set].sort((a, b) => a - b);
  }
  for (const snap of [state?.snapshot, state?.saveSnapshot, state?.syncedSnapshot]) {
    if (snap?.player?.training) {
      snap.player.training.skillsOwned = [...nextOwned];
    }
  }

  recordHistorySpend(state, xp, {
    at: new Date().toISOString(),
    gameDate,
    kind: 'skills',
    cost: totalCost,
    changes: [
      ...added.map((code) => ({ action: 'add', code, label: SKILL_BY_CODE.get(Number(code))?.name || `Skill ${code}` })),
      ...removed.map((code) => ({ action: 'remove', code, label: SKILL_BY_CODE.get(Number(code))?.name || `Skill ${code}` })),
    ],
    backup: appliedResult?.backup || null,
  });
  xp.pendingSkills = [];
  return computeXpSummary(state);
}

function setXpMode(state, rawMode) {
  const nextMode = String(rawMode || '').trim().toLowerCase();
  if (!XP_MODES[nextMode]) {
    throw new Error('Modo de XP no válido. Usa: realista, normal o arcade.');
  }
  const xp = ensureXpState(state);
  const earnedByMode = syncSpentLedger(state, xp);
  xp.mode = nextMode;
  syncSpentLedger(state, xp, earnedByMode);

  const prof = state?.snapshot?.player?.profile;
  const baseAbilities = { ...(prof?.abilities || {}) };
  const position = prof?.position || 'AC';
  const owned = ownedSkillsOf(state);

  let { projectedOvr } = recalcPendingAbilities(xp, baseAbilities, position, xp.mode);
  recalcPendingSkills(xp, owned, projectedOvr, xp.mode);

  const earned = Number(earnedByMode[xp.mode]) || 0;
  const budget = Math.max(0, earned - (Number(xp.spent) || 0));
  const pendingTotal = () => (
    xp.pending.reduce((s, x) => s + (Number(x.cost) || 0), 0)
    + xp.pendingSkills.reduce((s, x) => s + (Number(x.cost) || 0), 0)
  );

  // Recorta primero skills 'add' desde el final y luego atributos desde el final para que available >= 0.
  while (pendingTotal() > budget) {
    let lastAddIdx = -1;
    for (let i = xp.pendingSkills.length - 1; i >= 0; i--) {
      if (xp.pendingSkills[i].action === 'add') { lastAddIdx = i; break; }
    }
    if (lastAddIdx >= 0) {
      xp.pendingSkills.splice(lastAddIdx, 1);
      recalcPendingSkills(xp, owned, projectedOvr, xp.mode);
    } else if (xp.pending.length > 0) {
      xp.pending.pop();
      projectedOvr = recalcPendingAbilities(xp, baseAbilities, position, xp.mode).projectedOvr;
      recalcPendingSkills(xp, owned, projectedOvr, xp.mode);
    } else {
      break;
    }
  }

  return computeXpSummary(state);
}

module.exports = {
  XP_MODES,
  XP_MODE_LIST,
  DEFAULT_XP_MODE,
  SKILL_CAP,
  SKILL_CATALOG,
  skillUpgradeCost,
  estimateOverall,
  upgradeCost,
  matchXp,
  collectPlayedMatches,
  ensureXpState,
  computeXpSummary,
  setXpMode,
  queueXpUpgrade,
  unqueueXpUpgrade,
  resetXpPending,
  commitXpPending,
  queueSkillAdd,
  queueSkillRemove,
  unqueueSkill,
  resetSkillPending,
  setSkillCapMode,
  commitSkillPending,
};
