'use strict';
// Motor determinista de Retos Mensuales y Anuales (0 llamadas IA).
// Evalúa progreso a partir de snapshot y partidos jugados; registra recompensas/penalizaciones
// de forma idempotente en state.xpProgress y encola efectos en lifeHub.pendingSaveEffects.

const { loadCompetitionConfig, getCompetitionZones, fixtureKey } = require('./keyFixtures');
const { estimateOverall, collectPlayedMatches, ensureXpState } = require('./xpProgression');
const { ensureLifeHub, queueSaveEffects } = require('./lifeHub');

function hashStr(str) {
  let h = 2166136261;
  for (const c of String(str || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

function monthBounds(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  if (!y || !m) return { start: `${ym}-01`, end: `${ym}-28` };
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay)}` };
}

function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return 0;
  const a = Date.parse(`${fromIso}T12:00:00Z`);
  const b = Date.parse(`${toIso}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 864e5));
}

function ensureChallengesState(state) {
  state.challenges ||= {
    monthly: {},
    annual: {},
    history: [],
    lastEvalDate: null,
  };
  if (!state.challenges.monthly || typeof state.challenges.monthly !== 'object') state.challenges.monthly = {};
  if (!state.challenges.annual || typeof state.challenges.annual !== 'object') state.challenges.annual = {};
  if (!Array.isArray(state.challenges.history)) state.challenges.history = [];
  return state.challenges;
}

function playerMeta(snapshot) {
  const prof = snapshot?.player?.profile || {};
  const pos = prof.position || 'AC';
  const ovr = estimateOverall(prof.abilities, pos);
  const age = Number(prof.age) || 21;
  const isGk = pos === 'GB';
  const isDef = ['DC', 'DG', 'DD'].includes(pos);
  const isMid = ['MDC', 'MC', 'MG', 'MD', 'MOC'].includes(pos);
  const isFwd = !isGk && !isDef && !isMid;
  return { pos, ovr, age, isGk, isDef, isMid, isFwd };
}

function isClubWin(fixture, clubName) {
  if (!fixture?.played || !Array.isArray(fixture.score) || !clubName) return false;
  const [hg, ag] = fixture.score;
  if (fixture.home === clubName) return hg > ag;
  if (fixture.away === clubName) return ag > hg;
  return false;
}

function clubPointsInFixture(fixture, clubName) {
  if (!fixture?.played || !Array.isArray(fixture.score) || !clubName) return 0;
  const [hg, ag] = fixture.score;
  if (hg === ag) return 1;
  return isClubWin(fixture, clubName) ? 3 : 0;
}

function parseScore(score) {
  if (Array.isArray(score) && score.length === 2) return score;
  if (typeof score === 'string' && score.includes('-')) {
    const parts = score.split('-').map(Number);
    if (parts.length === 2 && parts.every(Number.isFinite)) return parts;
  }
  return null;
}

function archivedEntryToFixture(m, clubName = null) {
  return {
    date: m.date,
    home: m.home,
    away: m.away,
    competition: m.competition,
    played: true,
    score: parseScore(m.score),
    ...(clubName ? { _club: clubName } : {}),
    me: {
      minutes: m.minutes,
      starter: m.starter,
      rating: m.rating,
      goals: m.goals,
      assists: m.assists,
    },
  };
}

function collectClubFixturesForMonth(state, snapshot, month) {
  const byKey = new Map();
  for (const f of snapshot?.fixtures || []) {
    if (!f?.date || !f.date.startsWith(month)) continue;
    const key = fixtureKey(f);
    byKey.set(key, f);
  }
  // Complementa con el registro archivado por si un mes anterior ya salió del snapshot actual.
  for (const m of collectPlayedMatches(state)) {
    if (!m?.date || !m.date.startsWith(month)) continue;
    if (!byKey.has(m.key)) {
      byKey.set(m.key, archivedEntryToFixture(m));
    }
  }
  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

/**
 * Collect all club fixtures across the given season, combining current snapshot
 * fixtures with archived club logs so mid-season transfers keep season totals.
 */
function collectSeasonClubFixtures(state, snapshot, season) {
  const byKey = new Map();
  const targetSeason = season || snapshot?.season || '';
  for (const [k, s] of Object.entries(state?.seasons || {})) {
    if (targetSeason && !k.startsWith(`${targetSeason}|`) && s?.season !== targetSeason) continue;
    for (const m of s?.log || []) {
      if (!m?.date) continue;
      const fx = archivedEntryToFixture(m, s.club || null);
      byKey.set(fixtureKey(fx), fx);
    }
  }
  for (const f of snapshot?.fixtures || []) {
    if (!f?.date) continue;
    byKey.set(fixtureKey(f), { ...f, _club: snapshot?.club?.name || null });
  }
  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function buildMonthlyChallenges(state, snapshot, month) {
  const today = snapshot?.gameDate || `${month}-01`;
  const monthFixtures = collectClubFixturesForMonth(state, snapshot, month);
  const unplayed = monthFixtures.filter((f) => !f.played && f.date >= today);
  if (!monthFixtures.length || !unplayed.length) return [];

  const meta = playerMeta(snapshot);
  const nMatches = Math.max(1, monthFixtures.length);
  const scale = meta.ovr >= 82 ? 1.15 : meta.ovr >= 74 ? 1.0 : 0.85;
  const list = [];

  // 1. Reto individual de impacto (según posición / OVR)
  if (meta.isGk || meta.isDef) {
    const target = Math.max(1, Math.min(nMatches, Math.ceil(nMatches * 0.6)));
    const minRating = meta.ovr >= 80 ? 6.5 : 6.5;
    list.push({
      id: `m:${month}:solid_matches`,
      scope: 'monthly',
      period: month,
      kind: 'rating_matches',
      title: meta.isGk ? 'Muro bajo palos' : 'Solidez defensiva',
      description: `Logra una nota de ${minRating.toFixed(1)} o más en ${target} ${target === 1 ? 'partido' : 'partidos'} de ${month}.`,
      target,
      minRating,
      current: 0,
      unit: 'partidos',
      comparator: '>=',
      xpReward: 130 + target * 15,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  } else {
    const rate = meta.isFwd ? 0.55 : 0.38;
    const target = Math.max(1, Math.min(6, Math.round(nMatches * rate * scale)));
    list.push({
      id: `m:${month}:ga`,
      scope: 'monthly',
      period: month,
      kind: 'month_ga',
      title: meta.isFwd ? 'Aporte ofensivo del mes' : 'Motor creativo del mes',
      description: `Suma ${target} ${target === 1 ? 'gol o asistencia' : 'goles + asistencias'} durante ${month}.`,
      target,
      current: 0,
      unit: 'G+A',
      comparator: '>=',
      xpReward: 120 + target * 25,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  }

  // 2. Reto individual de regularidad / nota media
  const useStarts = meta.age <= 21 || meta.ovr < 74;
  if (useStarts) {
    const target = Math.max(1, Math.min(nMatches, Math.ceil(nMatches * 0.55)));
    list.push({
      id: `m:${month}:starts`,
      scope: 'monthly',
      period: month,
      kind: 'month_starts',
      title: 'Confianza en el once',
      description: `Sé titular en ${target} ${target === 1 ? 'partido' : 'partidos'} de ${month}.`,
      target,
      current: 0,
      unit: 'titularidades',
      comparator: '>=',
      xpReward: 110 + target * 15,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  } else {
    const targetAvg = meta.ovr >= 82 ? 6.8 : 6.6;
    const minApps = Math.max(1, Math.min(nMatches, Math.ceil(nMatches * 0.5)));
    list.push({
      id: `m:${month}:avg_rating`,
      scope: 'monthly',
      period: month,
      kind: 'month_avg_rating',
      title: 'Regularidad de nivel',
      description: `Mantén una nota media ≥ ${targetAvg.toFixed(1)} en ${month} (mín. ${minApps} PJ).`,
      target: targetAvg,
      minApps,
      current: 0,
      apps: 0,
      unit: 'nota',
      comparator: '>=',
      xpReward: 140,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  }

  // 3. Reto colectivo o partido clave del mes
  const kfMap = state?.keyFixtures || {};
  const keyInMonth = unplayed.find((f) => (kfMap[fixtureKey(f)]?.multiplier ?? 1) > 1);
  if (keyInMonth) {
    const myClub = snapshot?.club?.name || '';
    const opp = keyInMonth.home === myClub ? keyInMonth.away : keyInMonth.home;
    const mKey = fixtureKey(keyInMonth);
    list.push({
      id: `m:${month}:key_match`,
      scope: 'monthly',
      period: month,
      kind: 'month_key_match',
      matchKey: mKey,
      title: 'Responder en la gran cita',
      description: `Puntúa (victoria o empate) en el partido clave ante ${opp} (${keyInMonth.date}).`,
      target: 1,
      current: 0,
      unit: 'cita',
      comparator: '>=',
      xpReward: 175,
      affectionDelta: 3,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  } else if (nMatches >= 2) {
    const targetPts = Math.max(3, Math.min(nMatches * 3, Math.round(nMatches * 1.6)));
    list.push({
      id: `m:${month}:club_pts`,
      scope: 'monthly',
      period: month,
      kind: 'month_club_pts',
      title: 'Cosecha del mes',
      description: `Consigue ${targetPts} puntos colectivos con el equipo en ${month}.`,
      target: targetPts,
      current: 0,
      unit: 'pts',
      comparator: '>=',
      xpReward: 130,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  }

  return list;
}

function buildAnnualChallenges(state, snapshot, season, config) {
  const today = snapshot?.gameDate || '';
  const meta = playerMeta(snapshot);
  const table = Array.isArray(snapshot?.table) ? snapshot.table : [];
  const zones = getCompetitionZones(config, snapshot);
  const myClubRef = snapshot?.club?.ref;
  const myClubName = snapshot?.club?.name || '';
  const myRow = table.find((r) => r.mine || (myClubRef != null && r.ref === myClubRef) || r.team === myClubName);
  const list = [];

  // 1. Objetivo de liga basado en la tabla y config_competiciones.json
  if (table.length >= 4 && myRow) {
    const pos = myRow.pos;
    let targetPos = Math.max(1, Math.min(table.length, zones.relegationStartPos - 1));
    let title = 'Permanencia en la categoría';
    let desc = `Termina fuera de descenso (Top ${targetPos}) en liga.`;

    if (zones.directPromotion > 0) {
      if (pos <= zones.directPromotion + 2) {
        targetPos = zones.directPromotion;
        title = 'Ascenso directo';
        desc = `Acaba en puestos de ascenso directo (Top ${targetPos}).`;
      } else if (zones.playoffSpots > 0 && pos <= zones.playoffCutoffPos + 4) {
        targetPos = zones.playoffCutoffPos;
        title = 'Billete al Playoff';
        desc = `Clasifica al playoff de ascenso (Top ${targetPos}).`;
      } else if (pos < zones.relegationStartPos - 2) {
        targetPos = Math.max(zones.playoffCutoffPos + 1, Math.ceil(table.length / 2));
        title = 'Mitad de tabla sólida';
        desc = `Finaliza la liga en el Top ${targetPos}.`;
      }
    } else {
      if (pos <= 2) {
        targetPos = 1;
        title = 'Título de liga';
        desc = 'Conquista el campeonato de liga (1.º puesto).';
      } else if (pos <= 7) {
        targetPos = Math.min(table.length - 1, pos <= 4 ? 4 : 6);
        title = `Plazas europeas (Top ${targetPos})`;
        desc = `Clasifica entre los ${targetPos} primeros de la liga.`;
      } else if (pos < zones.relegationStartPos - 2) {
        targetPos = Math.min(10, Math.max(6, zones.relegationStartPos - 2));
        title = `Top ${targetPos} liguero`;
        desc = `Termina entre los ${targetPos} mejores del campeonato.`;
      }
    }

    list.push({
      id: `y:${season}:league_goal`,
      scope: 'annual',
      period: season,
      kind: 'season_league_pos',
      title,
      description: desc,
      target: targetPos,
      current: pos,
      tableSize: table.length,
      unit: 'pos',
      comparator: '<=',
      xpReward: 400,
      affectionDelta: 3,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  }

  // 2. Hito personal de temporada (G+A o partidos sólidos)
  const totalFixtures = Math.max(20, (snapshot?.fixtures || []).length || 38);
  if (meta.isGk || meta.isDef) {
    const target = Math.max(10, Math.round(totalFixtures * 0.45));
    list.push({
      id: `y:${season}:personal_solid`,
      scope: 'annual',
      period: season,
      kind: 'season_rating_matches',
      title: 'Muralla de la temporada',
      description: `Firma ${target} partidos con nota ≥ 6.5 durante la temporada ${season}.`,
      target,
      minRating: 6.5,
      current: 0,
      unit: 'partidos',
      comparator: '>=',
      xpReward: 320,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  } else {
    const mult = meta.isFwd ? 0.65 : 0.42;
    const target = Math.max(8, Math.round(Math.max(14, meta.ovr - 55) * mult));
    list.push({
      id: `y:${season}:personal_ga`,
      scope: 'annual',
      period: season,
      kind: 'season_ga',
      title: 'Temporada decisiva (G+A)',
      description: `Alcanza ${target} goles + asistencias en la temporada ${season}.`,
      target,
      current: 0,
      unit: 'G+A',
      comparator: '>=',
      xpReward: 350,
      affectionDelta: 2,
      status: 'active',
      createdAt: today,
      headline: null,
    });
  }

  // 3. Regularidad anual (nota media con mínimo de partidos)
  const targetAvg = meta.ovr >= 82 ? 6.9 : meta.ovr >= 75 ? 6.7 : 6.5;
  const minApps = 18;
  list.push({
    id: `y:${season}:season_rating`,
    scope: 'annual',
    period: season,
    kind: 'season_avg_rating',
    title: 'Temporada de élite',
    description: `Mantén una nota media ≥ ${targetAvg.toFixed(1)} tras al menos ${minApps} partidos.`,
    target: targetAvg,
    minApps,
    current: 0,
    apps: 0,
    unit: 'nota',
    comparator: '>=',
    xpReward: 280,
    affectionDelta: 2,
    status: 'active',
    createdAt: today,
    headline: null,
  });

  // 4. Rendimiento en partidos clave de la temporada
  const keyTarget = 3;
  list.push({
    id: `y:${season}:key_matches`,
    scope: 'annual',
    period: season,
    kind: 'season_key_performances',
    title: 'Hombre de las grandes citas',
    description: `Gana o aporta gol/asistencia en ${keyTarget} partidos clave de la temporada.`,
    target: keyTarget,
    current: 0,
    unit: 'citas',
    comparator: '>=',
    xpReward: 320,
    affectionDelta: 3,
    status: 'active',
    createdAt: today,
    headline: null,
  });

  return list;
}

function evaluateChallengeProgress(ch, state, snapshot) {
  const myClub = snapshot?.club?.name || '';
  if (ch.scope === 'monthly') {
    const mFixtures = collectClubFixturesForMonth(state, snapshot, ch.period);
    const playedMe = mFixtures.filter((f) => f.played && f.me && (f.me.minutes > 0 || f.me.starter || Number.isFinite(f.me.rating)));

    if (ch.kind === 'rating_matches') {
      const minR = Number(ch.minRating) || 6.5;
      ch.current = playedMe.filter((f) => Number(f.me.rating) >= minR).length;
      ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
      return { met: ch.current >= ch.target };
    }
    if (ch.kind === 'month_ga') {
      ch.current = playedMe.reduce((s, f) => s + (Number(f.me.goals) || 0) + (Number(f.me.assists) || 0), 0);
      ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
      return { met: ch.current >= ch.target };
    }
    if (ch.kind === 'month_starts') {
      ch.current = playedMe.filter((f) => f.me.starter).length;
      ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
      return { met: ch.current >= ch.target };
    }
    if (ch.kind === 'month_avg_rating') {
      const rated = playedMe.filter((f) => Number.isFinite(Number(f.me.rating)));
      ch.apps = rated.length;
      const avg = rated.length ? rated.reduce((s, f) => s + Number(f.me.rating), 0) / rated.length : 0;
      ch.current = Math.round(avg * 100) / 100;
      const appPct = Math.min(1, ch.apps / Math.max(1, ch.minApps || 1));
      const ratPct = Math.min(1, ch.current / Math.max(1, ch.target));
      ch.progressPct = Math.round(appPct * ratPct * 100);
      return { met: ch.apps >= (ch.minApps || 1) && ch.current >= ch.target };
    }
    if (ch.kind === 'month_key_match') {
      const targetFix = mFixtures.find((f) => fixtureKey(f) === ch.matchKey);
      if (!targetFix || !targetFix.played) {
        ch.current = 0;
        ch.progressPct = 0;
        return { met: false, matchUnplayed: true };
      }
      const pts = clubPointsInFixture(targetFix, myClub);
      const playedIt = Boolean(targetFix.me && (targetFix.me.minutes > 0 || targetFix.me.starter));
      const ok = pts >= 1 && playedIt;
      ch.current = ok ? 1 : 0;
      ch.progressPct = ok ? 100 : 0;
      return { met: ok, settledEarly: !ok };
    }
    if (ch.kind === 'month_club_pts') {
      ch.current = mFixtures.filter((f) => f.played).reduce((s, f) => s + clubPointsInFixture(f, myClub), 0);
      ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
      return { met: ch.current >= ch.target };
    }
  }

  // Retos anuales (agrega todos los clubes jugados en la misma temporada para no perder progreso tras un traspaso)
  const seasonFixtures = collectSeasonClubFixtures(state, snapshot, ch.period || snapshot?.season);
  const playedWithMe = seasonFixtures.filter((f) => f.played && f.me);
  const statsTotal = snapshot?.stats?.total || {};

  if (ch.kind === 'season_league_pos') {
    const table = Array.isArray(snapshot?.table) ? snapshot.table : [];
    const myClubRef = snapshot?.club?.ref;
    const myRow = table.find((r) => r.mine || (myClubRef != null && r.ref === myClubRef) || r.team === myClub);
    if (myRow) {
      ch.current = myRow.pos;
      ch.tableSize = table.length;
    }
    const n = Math.max(2, ch.tableSize || 20);
    if (ch.current <= ch.target) {
      ch.progressPct = 100;
    } else {
      ch.progressPct = Math.max(8, Math.round((1 - (ch.current - ch.target) / Math.max(1, n - ch.target)) * 85));
    }
    const leagueDone = Boolean(snapshot?.leagueComplete);
    return {
      met: leagueDone && ch.current <= ch.target,
      failedEarly: leagueDone && ch.current > ch.target,
    };
  }

  if (ch.kind === 'season_ga') {
    const g = playedWithMe.length
      ? playedWithMe.reduce((s, f) => s + (Number(f.me.goals) || 0), 0)
      : (Number(statsTotal.goals) || 0);
    const a = playedWithMe.length
      ? playedWithMe.reduce((s, f) => s + (Number(f.me.assists) || 0), 0)
      : (Number(statsTotal.assists) || 0);
    ch.current = g + a;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_rating_matches') {
    const minR = Number(ch.minRating) || 6.5;
    ch.current = playedWithMe.filter((f) => Number(f.me.rating) >= minR).length;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_avg_rating') {
    const apps = playedWithMe.length || (Number(statsTotal.apps) || 0);
    const avg = playedWithMe.length
      ? Math.round((playedWithMe.reduce((s, f) => s + (Number(f.me.rating) || 0), 0) / playedWithMe.length) * 100) / 100
      : (Number(statsTotal.avgRating) || 0);
    ch.apps = apps;
    ch.current = avg;
    const appPct = Math.min(1, ch.apps / Math.max(1, ch.minApps || 18));
    const ratPct = Math.min(1, ch.current / Math.max(1, ch.target));
    ch.progressPct = Math.round(appPct * ratPct * 100);
    return { met: ch.apps >= (ch.minApps || 18) && ch.current >= ch.target };
  }

  if (ch.kind === 'season_key_performances') {
    const kfMap = state?.keyFixtures || {};
    let hits = 0;
    for (const f of playedWithMe) {
      const key = fixtureKey(f);
      if ((kfMap[key]?.multiplier ?? 1) <= 1) continue;
      const ga = (Number(f.me.goals) || 0) + (Number(f.me.assists) || 0);
      if (isClubWin(f, f._club || myClub) || ga >= 1) hits++;
    }
    ch.current = hits;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  return { met: false };
}

function recordHistory(challengesState, entry) {
  const idx = challengesState.history.findIndex((h) => h.id === entry.id);
  if (idx >= 0) return false;
  challengesState.history.unshift(entry);
  if (challengesState.history.length > 80) challengesState.history.length = 80;
  return true;
}

function grantCompletionRewards(state, snapshot, ch, today) {
  const xp = ensureXpState(state);
  xp.challengeBonuses ||= {};
  if (!xp.challengeBonuses[ch.id]) {
    xp.challengeBonuses[ch.id] = {
      id: ch.id,
      xp: Math.max(0, Number(ch.xpReward) || 0),
      date: today,
      title: ch.title,
      scope: ch.scope,
    };
  }
  if (ch.affectionDelta > 0) {
    const hub = ensureLifeHub(state, snapshot);
    queueSaveEffects(hub, { affectionDelta: ch.affectionDelta }, `Reto cumplido: ${ch.title}`);
  }
}

function applyFailureConsequences(state, snapshot, ch, settings, today) {
  if (!settings?.strictChallengeMode) return 0;
  const xp = ensureXpState(state);
  xp.challengePenalties ||= {};
  const penalty = ch.scope === 'annual' ? 100 : 50;
  if (!xp.challengePenalties[ch.id]) {
    xp.challengePenalties[ch.id] = {
      id: ch.id,
      xp: penalty,
      date: today,
      title: ch.title,
      scope: ch.scope,
    };
  }
  const hub = ensureLifeHub(state, snapshot);
  queueSaveEffects(hub, { affectionDelta: -2 }, `Reto fallado: ${ch.title}`);
  return penalty;
}

function computeMonthMeta(state, snapshot, month) {
  if (!month) return { month: null, daysLeft: 0, matchesLeft: 0, totalMonthMatches: 0 };
  const today = snapshot?.gameDate || `${month}-01`;
  const { end } = monthBounds(month);
  const daysLeft = daysBetween(today, end);
  const monthFixtures = collectClubFixturesForMonth(state, snapshot, month);
  const matchesLeft = monthFixtures.filter((f) => !f.played && f.date >= today).length;
  return {
    month,
    daysLeft,
    matchesLeft,
    totalMonthMatches: monthFixtures.length,
  };
}

function transitionChallenge(state, snapshot, cs, ch, nextStatus, settings, today, newlyCompleted, newlyFailed) {
  if (ch.status !== 'active') return;
  ch.status = nextStatus;
  ch.resolvedAt = today;

  if (nextStatus === 'completed') {
    grantCompletionRewards(state, snapshot, ch, today);
    const histEntry = {
      id: ch.id,
      scope: ch.scope,
      period: ch.period,
      title: ch.title,
      description: ch.description,
      status: 'completed',
      date: today,
      xpDelta: ch.xpReward,
      affectionDelta: ch.affectionDelta || 0,
      current: ch.current,
      target: ch.target,
      unit: ch.unit,
      headline: ch.headline || null,
    };
    recordHistory(cs, histEntry);
    newlyCompleted.push(histEntry);
  } else if (nextStatus === 'failed') {
    const pen = applyFailureConsequences(state, snapshot, ch, settings, today);
    const histEntry = {
      id: ch.id,
      scope: ch.scope,
      period: ch.period,
      title: ch.title,
      description: ch.description,
      status: 'failed',
      date: today,
      xpDelta: pen ? -pen : 0,
      affectionDelta: settings?.strictChallengeMode ? -2 : 0,
      current: ch.current,
      target: ch.target,
      unit: ch.unit,
      strictModeApplied: Boolean(settings?.strictChallengeMode),
      headline: ch.headline || null,
    };
    recordHistory(cs, histEntry);
    newlyFailed.push(histEntry);
  }
}

function syncChallenges(state, snapshot, settings = {}, { dataDir = null } = {}) {
  const cs = ensureChallengesState(state);
  const config = loadCompetitionConfig(dataDir);
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const currentSeason = String(snapshot?.season || today.slice(0, 4));

  const newlyCompleted = [];
  const newlyFailed = [];

  // 1. Cerrar meses anteriores que quedaron activos
  for (const [m, list] of Object.entries(cs.monthly)) {
    if (m >= currentMonth || !Array.isArray(list)) continue;
    for (const ch of list) {
      if (ch.status !== 'active') continue;
      const ev = evaluateChallengeProgress(ch, state, snapshot);
      transitionChallenge(state, snapshot, cs, ch, ev.met ? 'completed' : 'failed', settings, today, newlyCompleted, newlyFailed);
    }
  }

  // 2. Cerrar temporadas anteriores si cambió la temporada
  for (const [sKey, list] of Object.entries(cs.annual)) {
    if (sKey === currentSeason || sKey > currentSeason || !Array.isArray(list)) continue;
    for (const ch of list) {
      if (ch.status !== 'active') continue;
      const ev = evaluateChallengeProgress(ch, state, snapshot);
      transitionChallenge(state, snapshot, cs, ch, ev.met ? 'completed' : 'failed', settings, today, newlyCompleted, newlyFailed);
    }
  }

  // 3. Crear retos del mes actual si aún no existen (solo si hay partidos pendientes este mes)
  if (!Array.isArray(cs.monthly[currentMonth]) || cs.monthly[currentMonth].length === 0) {
    const generated = buildMonthlyChallenges(state, snapshot, currentMonth);
    if (generated.length) cs.monthly[currentMonth] = generated;
  }

  // 4. Crear retos de la temporada actual si aún no existen
  if (!Array.isArray(cs.annual[currentSeason]) || cs.annual[currentSeason].length === 0) {
    cs.annual[currentSeason] = buildAnnualChallenges(state, snapshot, currentSeason, config);
  }

  // 5. Evaluar retos activos del mes y temporada actuales
  const monthMeta = computeMonthMeta(state, snapshot, currentMonth);

  for (const ch of cs.monthly[currentMonth] || []) {
    ch.daysLeft = monthMeta.daysLeft;
    ch.matchesLeft = monthMeta.matchesLeft;
    if (ch.status !== 'active') continue;
    const ev = evaluateChallengeProgress(ch, state, snapshot);
    if (ev.met) {
      transitionChallenge(state, snapshot, cs, ch, 'completed', settings, today, newlyCompleted, newlyFailed);
    } else if (ev.settledEarly) {
      transitionChallenge(state, snapshot, cs, ch, 'failed', settings, today, newlyCompleted, newlyFailed);
    }
  }

  for (const ch of cs.annual[currentSeason] || []) {
    if (ch.status !== 'active') continue;
    const ev = evaluateChallengeProgress(ch, state, snapshot);
    if (ev.met) {
      transitionChallenge(state, snapshot, cs, ch, 'completed', settings, today, newlyCompleted, newlyFailed);
    } else if (ev.failedEarly) {
      transitionChallenge(state, snapshot, cs, ch, 'failed', settings, today, newlyCompleted, newlyFailed);
    }
  }

  cs.lastEvalDate = today;

  return {
    newlyCompleted,
    newlyFailed,
    activeMonthly: (cs.monthly[currentMonth] || []).map((c) => ({ ...c, daysLeft: monthMeta.daysLeft, matchesLeft: monthMeta.matchesLeft })),
    activeAnnual: [...(cs.annual[currentSeason] || [])],
    history: [...cs.history],
    monthMeta,
  };
}

function getChallengesView(state, snapshot, settings = {}, { dataDir = null } = {}) {
  const cs = ensureChallengesState(state);
  const today = snapshot?.gameDate || new Date().toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const currentSeason = String(snapshot?.season || today.slice(0, 4));
  const monthMeta = computeMonthMeta(state, snapshot, currentMonth);

  const activeMonthly = (cs.monthly[currentMonth] || []).map((c) => ({
    ...c,
    daysLeft: monthMeta.daysLeft,
    matchesLeft: monthMeta.matchesLeft,
  }));
  const activeAnnual = [...(cs.annual[currentSeason] || [])];
  const history = [...cs.history];

  const xp = ensureXpState(state);
  const totalBonusXp = Object.values(xp.challengeBonuses || {}).reduce((s, b) => s + (Number(b?.xp) || 0), 0);

  return {
    activeMonthly,
    activeAnnual,
    history,
    monthMeta,
    strictMode: Boolean(settings?.strictChallengeMode),
    stats: {
      completedCount: history.filter((h) => h.status === 'completed').length,
      failedCount: history.filter((h) => h.status === 'failed').length,
      totalBonusXp,
    },
    config: loadCompetitionConfig(dataDir),
  };
}

module.exports = {
  ensureChallengesState,
  syncChallenges,
  getChallengesView,
};
