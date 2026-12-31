'use strict';
// Motor determinista de Retos Mensuales y Anuales (0 llamadas IA).
// Evalúa progreso a partir de snapshot y partidos jugados; registra recompensas/penalizaciones
// de forma idempotente en state.xpProgress y encola efectos en lifeHub.pendingSaveEffects.

const { matchWinnerSide } = require('../save/blReader');
const { loadCompetitionConfig, getCompetitionZones, fixtureKey } = require('./keyFixtures');
const { estimateOverall, collectPlayedMatches, ensureXpState } = require('./xpProgression');
const { ensureLifeHub, queueSaveEffects } = require('./lifeHub');
const { buildCareerRecordsCatalog } = require('./careerRecords');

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
    records: {},
    history: [],
    lastEvalDate: null,
  };
  if (!state.challenges.monthly || typeof state.challenges.monthly !== 'object') state.challenges.monthly = {};
  if (!state.challenges.annual || typeof state.challenges.annual !== 'object') state.challenges.annual = {};
  if (!state.challenges.records || typeof state.challenges.records !== 'object' || Array.isArray(state.challenges.records)) {
    state.challenges.records = {};
  }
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

function teamNameForFixture(fixture, snapshot) {
  if (fixture?.isNational) {
    return fixture.team || snapshot?.nationalTeam?.name || '';
  }
  return fixture?.team || snapshot?.club?.name || '';
}

function isTeamWin(fixture, teamName) {
  if (!fixture?.played || !Array.isArray(fixture.score) || !teamName) return false;
  const side = fixture.home === teamName ? 0 : fixture.away === teamName ? 1 : -1;
  if (side < 0) return false;
  return matchWinnerSide(fixture) === side;
}

function teamPointsInFixture(fixture, teamName) {
  if (!fixture?.played || !Array.isArray(fixture.score) || !teamName) return 0;
  const [hg, ag] = fixture.score;
  if (hg === ag) return 1;
  return isTeamWin(fixture, teamName) ? 3 : 0;
}

function teamConcededGoals(fixture, teamName) {
  if (!fixture?.played || !Array.isArray(fixture.score) || !teamName) return null;
  const [hg, ag] = fixture.score;
  if (!Number.isFinite(hg) || !Number.isFinite(ag)) return null;
  if (fixture.home === teamName) return ag;
  if (fixture.away === teamName) return hg;
  return null;
}

function seasonDateSpan(season, snapshot) {
  const s = String(season || '');
  let start = null;
  let end = null;
  const mDual = /^(\d{4})-(\d{4})$/.exec(s);
  const mSingle = /^(\d{4})$/.exec(s);
  if (mDual) {
    start = `${mDual[1]}-07-01`;
    end = `${mDual[2]}-06-30`;
  } else if (mSingle) {
    start = `${mSingle[1]}-01-01`;
    end = `${mSingle[1]}-12-31`;
  }
  const clubDates = (snapshot?.fixtures || []).map((f) => f?.date).filter(Boolean).sort();
  if (clubDates.length) {
    if (!start || clubDates[0] < start) start = clubDates[0];
    if (!end || clubDates[clubDates.length - 1] > end) end = clubDates[clubDates.length - 1];
  }
  return { start, end };
}

function parseScoreField(rawScore, hg = null, ag = null) {
  if (Array.isArray(rawScore) && rawScore.length === 2 && rawScore.every((n) => Number.isFinite(Number(n)))) {
    return [Number(rawScore[0]), Number(rawScore[1])];
  }
  if (typeof rawScore === 'string' && rawScore.includes('-')) {
    const parts = rawScore.split('-').map(Number);
    if (parts.length === 2 && parts.every(Number.isFinite)) return parts;
  }
  if (Number.isFinite(Number(hg)) && Number.isFinite(Number(ag))) return [Number(hg), Number(ag)];
  return null;
}

function collectSeasonNtFixtures(state, snapshot, season) {
  const { start, end } = seasonDateSpan(season, snapshot);
  const inSpan = (d) => (!start || d >= start) && (!end || d <= end);
  const ntName = snapshot?.nationalTeam?.name || state?.nationalSeasons?.[season]?.team || '';
  const byKey = new Map();

  for (const f of snapshot?.nationalTeam?.fixtures || []) {
    if (!f?.date || !inSpan(f.date)) continue;
    const key = fixtureKey(f);
    if (!key) continue;
    byKey.set(key, {
      ...f,
      isNational: true,
      team: ntName,
    });
  }

  const archived = state?.nationalSeasons?.[season];
  for (const m of archived?.log || []) {
    if (!m?.date || !inSpan(m.date)) continue;
    const me = m.me || m;
    const entry = {
      date: m.date,
      home: m.home,
      away: m.away,
      competition: m.comp || m.competition || ntName,
      played: true,
      score: parseScoreField(m.score, m.hg, m.ag),
      isNational: true,
      team: m.team || ntName,
      me: {
        minutes: Number(me.minutes) || 0,
        starter: Boolean(me.starter),
        rating: Number.isFinite(Number(me.rating)) ? Number(me.rating) : null,
        goals: Number(me.goals) || 0,
        assists: Number(me.assists) || 0,
      },
    };
    const key = fixtureKey(entry);
    if (key && !byKey.has(key)) byKey.set(key, entry);
  }

  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function collectSeasonFixtures(state, snapshot, season) {
  const byKey = new Map();
  const clubName = snapshot?.club?.name || '';
  for (const f of snapshot?.fixtures || []) {
    const key = fixtureKey(f);
    if (!key) continue;
    byKey.set(key, { ...f, isNational: Boolean(f?.isNational), team: f?.team || clubName });
  }
  for (const f of collectSeasonNtFixtures(state, snapshot, season)) {
    const key = fixtureKey(f);
    if (key && !byKey.has(key)) byKey.set(key, f);
  }
  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function collectTeamFixturesForMonth(state, snapshot, month) {
  const byKey = new Map();
  const clubName = snapshot?.club?.name || '';
  const ntName = snapshot?.nationalTeam?.name || '';
  const inSquad = Boolean(snapshot?.nationalTeam?.inSquad);

  for (const f of snapshot?.fixtures || []) {
    if (!f?.date || !f.date.startsWith(month)) continue;
    const key = fixtureKey(f);
    if (key) byKey.set(key, { ...f, isNational: Boolean(f?.isNational), team: f?.team || clubName });
  }

  for (const f of snapshot?.nationalTeam?.fixtures || []) {
    if (!f?.date || !f.date.startsWith(month)) continue;
    // Solo incluimos partidos pendientes de selección si el jugador está convocado en el grupo actual.
    if (!f.played && !inSquad) continue;
    const key = fixtureKey(f);
    if (key && !byKey.has(key)) {
      byKey.set(key, { ...f, isNational: true, team: ntName });
    }
  }

  // Complementa con el registro archivado por si un mes anterior ya salió del snapshot actual.
  for (const m of collectPlayedMatches(state)) {
    if (!m?.date || !m.date.startsWith(month)) continue;
    if (!byKey.has(m.key)) {
      byKey.set(m.key, {
        date: m.date,
        home: m.home,
        away: m.away,
        competition: m.competition,
        isNational: Boolean(m.isNational),
        team: m.team || (m.isNational ? ntName : clubName),
        played: true,
        score: parseScoreField(m.score),
        me: {
          minutes: m.minutes,
          starter: m.starter,
          rating: m.rating,
          goals: m.goals,
          assists: m.assists,
        },
      });
    }
  }
  return [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function buildMonthlyChallenges(state, snapshot, month) {
  const today = snapshot?.gameDate || `${month}-01`;
  const monthFixtures = collectTeamFixturesForMonth(state, snapshot, month);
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
    const targetMin = Math.max(90, Math.round(nMatches * (meta.ovr >= 78 ? 65 : 55)));
    list.push({
      id: `m:${month}:minutes`,
      scope: 'monthly',
      period: month,
      kind: 'month_minutes',
      title: 'Protagonismo en el campo',
      description: `Acumula al menos ${targetMin} minutos jugados en ${month}.`,
      target: targetMin,
      current: 0,
      unit: 'min',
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
    const myTeam = teamNameForFixture(keyInMonth, snapshot);
    const opp = keyInMonth.home === myTeam ? keyInMonth.away : keyInMonth.home;
    const mKey = fixtureKey(keyInMonth);
    list.push({
      id: `m:${month}:key_match`,
      scope: 'monthly',
      period: month,
      kind: 'month_key_match',
      matchKey: mKey,
      title: keyInMonth.isNational ? 'Responder con la selección' : 'Responder en la gran cita',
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
    const allNt = monthFixtures.every((f) => f.isNational);
    const hasNt = monthFixtures.some((f) => f.isNational);
    list.push({
      id: `m:${month}:club_pts`,
      scope: 'monthly',
      period: month,
      kind: 'month_club_pts',
      title: allNt ? 'Cosecha internacional del mes' : 'Cosecha del mes',
      description: allNt
        ? `Consigue ${targetPts} puntos colectivos con ${snapshot?.nationalTeam?.name || 'la selección'} en ${month}.`
        : hasNt
          ? `Consigue ${targetPts} puntos colectivos entre club y selección en ${month}.`
          : `Consigue ${targetPts} puntos colectivos con el equipo en ${month}.`,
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

  // 2. Hito personal de temporada (G+A o partidos sólidos / porterías a cero)
  const totalFixtures = Math.max(20, (snapshot?.fixtures || []).length || 38);
  if (meta.isGk || meta.isDef) {
    const target = Math.max(10, Math.round(totalFixtures * 0.45));
    list.push({
      id: `y:${season}:personal_solid`,
      scope: 'annual',
      period: season,
      kind: 'season_rating_matches',
      title: 'Muralla de la temporada',
      description: `Firma ${target} partidos con nota ≥ 6.5 durante la temporada ${season} (club y selección).`,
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
    const csTarget = Math.max(6, Math.round(totalFixtures * 0.25));
    list.push({
      id: `y:${season}:clean_sheets`,
      scope: 'annual',
      period: season,
      kind: 'season_clean_sheets',
      title: 'Cerrojo defensivo',
      description: `Deja la portería a cero en ${csTarget} partidos (≥ 60 min) en la temporada ${season}.`,
      target: csTarget,
      current: 0,
      unit: 'imbatido',
      comparator: '>=',
      xpReward: 340,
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
      description: `Alcanza ${target} goles + asistencias en la temporada ${season} (club y selección).`,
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

  // 3. Regularidad anual (minutos acumulados)
  const targetMin = Math.max(900, Math.round(totalFixtures * 50));
  list.push({
    id: `y:${season}:season_minutes`,
    scope: 'annual',
    period: season,
    kind: 'season_minutes',
    title: 'Pilar del vestuario',
    description: `Acumula al menos ${targetMin} minutos jugados en la temporada ${season} (club y selección).`,
    target: targetMin,
    current: 0,
    unit: 'min',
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
    description: `Gana o aporta gol/asistencia en ${keyTarget} partidos clave de la temporada (club o selección).`,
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

  // 5. Conquistar un trofeo oficial (club o selección)
  list.push(buildTrophyChallenge(season, today));

  // 6. Hito internacional con la selección (si hay convocatoria o partidos en la temporada)
  const ntCh = buildNtCapsChallenge(state, snapshot, season, today);
  if (ntCh) list.push(ntCh);

  return list;
}

function buildTrophyChallenge(season, today) {
  return {
    id: `y:${season}:trophy`,
    scope: 'annual',
    period: season,
    kind: 'season_trophies',
    title: 'Campeón de la temporada',
    description: `Levanta al menos 1 título oficial con tu club o selección en ${season}.`,
    target: 1,
    current: 0,
    unit: 'título',
    comparator: '>=',
    xpReward: 450,
    affectionDelta: 3,
    status: 'active',
    createdAt: today,
    headline: null,
  };
}

function buildNtCapsChallenge(state, snapshot, season, today) {
  const nt = snapshot?.nationalTeam;
  if (!nt?.name) return null;
  const seasonNt = collectSeasonNtFixtures(state, snapshot, season);
  if (!nt.inSquad && seasonNt.length === 0) return null;
  const playedNt = seasonNt.filter((f) => f.played && f.me && (f.me.minutes > 0 || f.me.starter)).length;
  const upcomingNt = seasonNt.filter((f) => !f.played && (!today || f.date >= today)).length;
  const target = Math.max(3, Math.min(8, playedNt + (nt.inSquad ? Math.max(1, upcomingNt) : 0)));
  return {
    id: `y:${season}:nt_caps`,
    scope: 'annual',
    period: season,
    kind: 'season_nt_caps',
    title: `Peso internacional (${nt.name})`,
    description: `Disputa ${target} partidos oficiales o internacionales con ${nt.name} en ${season}.`,
    target,
    current: 0,
    unit: 'partidos sel.',
    comparator: '>=',
    xpReward: 260,
    affectionDelta: 2,
    status: 'active',
    createdAt: today,
    headline: null,
  };
}

function evaluateChallengeProgress(ch, state, snapshot) {
  if (ch.scope === 'monthly') {
    const mFixtures = collectTeamFixturesForMonth(state, snapshot, ch.period);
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
    if (ch.kind === 'month_minutes') {
      ch.current = playedMe.reduce((s, f) => s + (Number(f.me.minutes) || 0), 0);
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
      const pts = teamPointsInFixture(targetFix, teamNameForFixture(targetFix, snapshot));
      const playedIt = Boolean(targetFix.me && (targetFix.me.minutes > 0 || targetFix.me.starter));
      const ok = pts >= 1 && playedIt;
      ch.current = ok ? 1 : 0;
      ch.progressPct = ok ? 100 : 0;
      return { met: ok, settledEarly: !ok };
    }
    if (ch.kind === 'month_club_pts') {
      ch.current = mFixtures
        .filter((f) => f.played)
        .reduce((s, f) => s + teamPointsInFixture(f, teamNameForFixture(f, snapshot)), 0);
      ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
      return { met: ch.current >= ch.target };
    }
  }

  // Retos anuales
  const season = ch.period;
  const clubFixtures = Array.isArray(snapshot?.fixtures) ? snapshot.fixtures : [];
  const seasonNtFixtures = collectSeasonNtFixtures(state, snapshot, season);
  const seasonFixtures = collectSeasonFixtures(state, snapshot, season);
  const statsTotal = snapshot?.stats?.total || {};
  const playedNtMe = seasonNtFixtures.filter((f) => f.played && f.me && (f.me.minutes > 0 || f.me.starter || Number.isFinite(Number(f.me.rating))));
  const ntFallback = (!snapshot?.nationalTeam?.fixtures?.length && state?.nationalSeasons?.[season]?.stats) ? state.nationalSeasons[season].stats : null;
  const ntApps = playedNtMe.length || Number(ntFallback?.apps) || 0;
  const ntGoals = playedNtMe.length ? playedNtMe.reduce((s, f) => s + (Number(f.me.goals) || 0), 0) : (Number(ntFallback?.goals) || 0);
  const ntAssists = playedNtMe.length ? playedNtMe.reduce((s, f) => s + (Number(f.me.assists) || 0), 0) : (Number(ntFallback?.assists) || 0);
  const ntMinutes = playedNtMe.length ? playedNtMe.reduce((s, f) => s + (Number(f.me.minutes) || 0), 0) : (Number(ntFallback?.minutes) || 0);

  if (ch.kind === 'season_league_pos') {
    const myClub = snapshot?.club?.name || '';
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
    const g = (Number(statsTotal.goals) || 0) + ntGoals;
    const a = (Number(statsTotal.assists) || 0) + ntAssists;
    ch.current = g + a;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_rating_matches') {
    const minR = Number(ch.minRating) || 6.5;
    ch.current = seasonFixtures.filter((f) => f.played && f.me && Number(f.me.rating) >= minR).length;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_clean_sheets') {
    ch.current = seasonFixtures.filter((f) => {
      if (!f.played || !f.me || (Number(f.me.minutes) || 0) < 60) return false;
      return teamConcededGoals(f, teamNameForFixture(f, snapshot)) === 0;
    }).length;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_minutes') {
    const clubFixMins = clubFixtures.reduce((s, f) => s + (f?.played && f?.me ? (Number(f.me.minutes) || 0) : 0), 0);
    ch.current = Math.max(Number(statsTotal.minutes) || 0, clubFixMins) + ntMinutes;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_avg_rating') {
    const clubApps = Number(statsTotal.apps) || 0;
    const clubAvg = Number(statsTotal.avgRating) || 0;
    const ntRated = playedNtMe.filter((f) => Number.isFinite(Number(f.me.rating)));
    const ntSum = ntRated.length
      ? ntRated.reduce((s, f) => s + Number(f.me.rating), 0)
      : (ntFallback?.avgRating != null && ntApps > 0 ? Number(ntFallback.avgRating) * ntApps : 0);
    const ntRatedCount = ntRated.length || (ntFallback?.avgRating != null ? ntApps : 0);
    const totalRated = clubApps + ntRatedCount;
    ch.apps = clubApps + ntApps;
    ch.current = totalRated > 0
      ? Math.round(((clubAvg * clubApps + ntSum) / totalRated) * 100) / 100
      : 0;
    const appPct = Math.min(1, ch.apps / Math.max(1, ch.minApps || 18));
    const ratPct = Math.min(1, ch.current / Math.max(1, ch.target));
    ch.progressPct = Math.round(appPct * ratPct * 100);
    return { met: ch.apps >= (ch.minApps || 18) && ch.current >= ch.target };
  }

  if (ch.kind === 'season_key_performances') {
    const kfMap = state?.keyFixtures || {};
    let hits = 0;
    for (const f of seasonFixtures) {
      if (!f.played || !f.me) continue;
      const key = fixtureKey(f);
      if ((kfMap[key]?.multiplier ?? 1) <= 1) continue;
      const ga = (Number(f.me.goals) || 0) + (Number(f.me.assists) || 0);
      if (isTeamWin(f, teamNameForFixture(f, snapshot)) || ga >= 1) hits++;
    }
    ch.current = hits;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_trophies') {
    const seenT = new Set();
    const allTrophies = [
      ...(Array.isArray(snapshot?.trophies) ? snapshot.trophies : []),
      ...(Array.isArray(snapshot?.nationalTeam?.trophies) ? snapshot.nationalTeam.trophies : []),
      ...Object.values(state?.seasons || {}).filter((x) => x?.season === season).flatMap((x) => x.trophies || []),
      ...(Array.isArray(state?.nationalSeasons?.[season]?.trophies) ? state.nationalSeasons[season].trophies : []),
    ];
    for (const t of allTrophies) {
      const comp = String(t?.competition || t?.name || '').trim();
      if (!comp) continue;
      seenT.add(`${comp.toLowerCase()}|${Boolean(t?.isNational)}`);
    }
    ch.current = seenT.size;
    ch.progressPct = Math.min(100, Math.round((ch.current / Math.max(1, ch.target)) * 100));
    return { met: ch.current >= ch.target };
  }

  if (ch.kind === 'season_nt_caps') {
    ch.current = ntApps;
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
  const monthFixtures = collectTeamFixturesForMonth(state, snapshot, month);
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

  // 4. Crear retos de la temporada actual si aún no existen (o completar retos internacionales/título en temporadas ya iniciadas)
  if (!Array.isArray(cs.annual[currentSeason]) || cs.annual[currentSeason].length === 0) {
    cs.annual[currentSeason] = buildAnnualChallenges(state, snapshot, currentSeason, config);
  } else {
    const existingAnnual = cs.annual[currentSeason];
    const hasId = (id) => existingAnnual.some((c) => c.id === id) || cs.history.some((h) => h.id === id);
    if (!hasId(`y:${currentSeason}:trophy`)) {
      existingAnnual.push(buildTrophyChallenge(currentSeason, today));
    }
    if (!hasId(`y:${currentSeason}:nt_caps`)) {
      const ntCh = buildNtCapsChallenge(state, snapshot, currentSeason, today);
      if (ntCh) existingAnnual.push(ntCh);
    }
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

  // 6. Evaluar Récords de Carrera (nunca fallan por modo exigente; otorgan XP al completarse por primera vez)
  const recordEval = buildCareerRecordsCatalog(state, snapshot, cs.records);
  for (const r of recordEval.records) {
    const prevSaved = cs.records[r.id];
    if (r.status === 'completed' && prevSaved?.status !== 'completed') {
      const chObj = {
        ...r,
        status: 'active',
        headline: `¡Récord histórico desbloqueado (${r.title})! Sumas +${r.xpReward} XP.`,
      };
      transitionChallenge(state, snapshot, cs, chObj, 'completed', settings, today, newlyCompleted, newlyFailed);
      r.resolvedAt = chObj.resolvedAt;
      r.headline = chObj.headline;
    }
    if (r.status === 'completed' || prevSaved?.status === 'completed') {
      cs.records[r.id] = {
        ...r,
        status: 'completed',
        resolvedAt: r.resolvedAt || prevSaved?.resolvedAt || today,
        headline: r.headline || prevSaved?.headline || `¡Récord histórico desbloqueado (${r.title})!`,
      };
    } else {
      cs.records[r.id] = { ...r };
    }
  }

  cs.lastEvalDate = today;

  return {
    newlyCompleted,
    newlyFailed,
    activeMonthly: (cs.monthly[currentMonth] || []).map((c) => ({ ...c, daysLeft: monthMeta.daysLeft, matchesLeft: monthMeta.matchesLeft })),
    activeAnnual: [...(cs.annual[currentSeason] || [])],
    records: recordEval.records,
    recordMetrics: recordEval.metrics,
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
  const recordEval = buildCareerRecordsCatalog(state, snapshot, cs.records);
  const records = recordEval.records;
  const recordMetrics = recordEval.metrics;
  const history = [...cs.history];

  const xp = ensureXpState(state);
  const totalBonusXp = Object.values(xp.challengeBonuses || {}).reduce((s, b) => s + (Number(b?.xp) || 0), 0);
  const recordBonusXp = records.filter((r) => r.status === 'completed').reduce((s, r) => s + (Number(r.xpReward) || 0), 0);

  return {
    activeMonthly,
    activeAnnual,
    records,
    recordMetrics,
    history,
    monthMeta,
    strictMode: Boolean(settings?.strictChallengeMode),
    stats: {
      completedCount: history.filter((h) => h.status === 'completed').length,
      failedCount: history.filter((h) => h.status === 'failed').length,
      totalBonusXp,
      recordsCompleted: records.filter((r) => r.status === 'completed').length,
      recordsTotal: records.length,
      recordBonusXp,
    },
    config: loadCompetitionConfig(dataDir),
  };
}

module.exports = {
  ensureChallengesState,
  syncChallenges,
  getChallengesView,
};
