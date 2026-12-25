'use strict';
// Mémoire des saisons. La sauvegarde ne garde que la saison en cours : LifeLegend archive un
// résumé de chaque saison (et de chaque club, en cas de transfert) à chaque synchro.

const PALIERS = {
  apps: [50, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800],
  goals: [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 900, 1000],
  assists: [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500],
};
const LIBELLES = { apps: 'match', goals: 'but', assists: 'passe décisive' };

const seasonKey = (s) => `${s.season}|${s.club.ref}`;

function summarize(s, previous = null) {
  const row = s.table.find((r) => r.mine) || null;
  return {
    season: s.season,
    club: s.club.name,
    league: s.league.name,
    position: row ? row.pos : null,
    teams: s.table.length,
    record: row ? { p: row.p, w: row.w, d: row.d, l: row.l, gf: row.gf, ga: row.ga, pts: row.pts } : null,
    stats: s.stats.total,
    byCompetition: s.stats.byCompetition,
    scorerRank: s.scorerRace.myRank,
    trophies: s.trophies || [],
    lastGameDate: s.gameDate,
    complete: Boolean(s.leagueComplete),
    // Ses matchs de la saison avec ce club : après un transfert, la sauvegarde ne les a plus, Scoreline si (courbe de
    // forme, minutes, liste des matchs de toute la saison).
    log: matchLog(s, previous?.log),
  };
}

function matchLog(s, prevLog = null) {
  const meName = s?.player?.name || '';
  const prevByKey = new Map();
  for (const m of prevLog || []) {
    if (m?.date) prevByKey.set(`${m.date}|${m.home}|${m.away}`, m);
  }
  return (s.fixtures || []).filter((f) => f.played && f.me).map((f) => {
    const prev = prevByKey.get(`${f.date}|${f.home}|${f.away}`);
    const motm = f.motm
      ? Boolean(meName && f.motm.name === meName)
      : Boolean(prev?.motm);
    return {
      date: f.date, competition: f.competition, home: f.home, away: f.away, score: f.score,
      minutes: f.me.minutes, starter: f.me.starter, rating: f.me.rating, goals: f.me.goals, assists: f.me.assists,
      motm,
    };
  });
}

/**
 * Backfill missing MOTM flags in archived current-season club logs from the
 * full save MATCH_TABLE so mid-season club transfers retain all earned MOTM XP.
 */
function reconcileSeasonLogsFromCareer(state, career, snapshot) {
  if (!state?.seasons || !career?.matches?.length) return 0;
  const playerId = career?.player?.id ?? snapshot?.player?.id;
  if (playerId == null) return 0;

  const motmByKey = new Map();
  for (const m of career.matches) {
    if (!m?.played) continue;
    const all = [...(m.homeLineup || []), ...(m.awayLineup || [])];
    if (!all.some((e) => e.playerId === playerId)) continue;
    let best = null;
    for (const e of all) {
      if (
        !best
        || e.ratingRaw > best.ratingRaw
        || (e.ratingRaw === best.ratingRaw && (e.goals > best.goals || (e.goals === best.goals && e.assists > best.assists)))
      ) {
        best = e;
      }
    }
    motmByKey.set(`${m.date}|${m.home?.name || ''}|${m.away?.name || ''}`, best?.playerId === playerId);
  }

  let updated = 0;
  const activeSeason = snapshot?.season;
  for (const [key, season] of Object.entries(state.seasons)) {
    if (activeSeason && !key.startsWith(`${activeSeason}|`) && season?.season !== activeSeason) continue;
    for (const entry of season?.log || []) {
      if (!entry?.date) continue;
      const isMotm = motmByKey.get(`${entry.date}|${entry.home || ''}|${entry.away || ''}`);
      if (isMotm === undefined) continue;
      if (entry.motm === undefined || (!entry.motm && isMotm)) {
        entry.motm = Boolean(isMotm);
        updated++;
      }
    }
  }
  return updated;
}

function totals(seasons) {
  const t = { seasons: 0, apps: 0, goals: 0, assists: 0, minutes: 0, trophies: 0 };
  for (const s of seasons) {
    t.seasons++;
    t.apps += s.stats.apps; t.goals += s.stats.goals; t.assists += s.stats.assists; t.minutes += s.stats.minutes;
    t.trophies += s.trophies.length;
  }
  return t;
}

// La carrière est suivie depuis le début si le premier match en club a eu lieu pendant une saison archivée.
function trackedFromStart(state) {
  const debut = state.snapshot?.player?.history?.debuts?.find((d) => d.kind === 'club');
  const first = Object.values(state.seasons || {}).sort((a, b) => String(a.season).localeCompare(String(b.season)))[0];
  if (!debut || !first) return false;
  return String(first.season).includes(debut.date.slice(0, 4));
}

// Met l'archive à jour avec l'instantané ; renvoie les nouveautés à signaler aux journalistes.
function archiveSeason(state, snapshot) {
  state.seasons ||= {};
  const before = totals(Object.values(state.seasons));
  const previous = state.seasons[seasonKey(snapshot)];
  // Une saison remplacée par la suivante dans la sauvegarde est close.
  for (const s of Object.values(state.seasons)) if (s.season !== snapshot.season) s.complete = true;
  const current = summarize(snapshot, previous);
  state.seasons[seasonKey(snapshot)] = current;
  const after = totals(Object.values(state.seasons));

  const news = { milestones: [], trophies: [] };
  const known = new Set((previous?.trophies || []).map((t) => t.competition));
  news.trophies = current.trophies.filter((t) => !known.has(t.competition));
  const combined = snapshot?.player?.careerRecords?.combinedTotals;
  if (combined) {
    if (state.prevCareerCombined) {
      for (const [k, steps] of Object.entries(PALIERS)) {
        for (const n of steps) {
          if ((state.prevCareerCombined[k] || 0) < n && (combined[k] || 0) >= n) {
            news.milestones.push(`${n}e ${LIBELLES[k]} en carrière`);
          }
        }
      }
    }
    state.prevCareerCombined = { apps: combined.apps || 0, goals: combined.goals || 0, assists: combined.assists || 0 };
  } else if (trackedFromStart(state)) {
    for (const [k, steps] of Object.entries(PALIERS)) {
      for (const n of steps) {
        if (before[k] < n && after[k] >= n) news.milestones.push(`${n}e ${LIBELLES[k]} en carrière`);
      }
    }
  }
  return news;
}

function resolveHistory(state) {
  const h = state?.snapshot?.player?.history;
  if (!h) return null;
  const aliases = state?.clubAliases || {};
  const clubs = state?.snapshot?.player?.careerRecords?.clubs || [];
  const firstRecName = clubs[0] ? aliases[String(clubs[0].clubRef)] || clubs[0].name : null;
  const prevClubEntry = clubs.length >= 2 ? clubs[clubs.length - 2] : null;
  const prevRecName = prevClubEntry ? aliases[String(prevClubEntry.clubRef)] || prevClubEntry.name : null;
  return {
    ...h,
    firstClub: h.firstClub || firstRecName || null,
    previousClub: h.previousClub || prevRecName || null,
    debuts: (h.debuts || []).map((d) => ({
      ...d,
      team: d.team || (d.kind === 'club' ? (h.firstClub || firstRecName) : state?.snapshot?.nationalTeam?.name) || null,
    })),
  };
}

function aggregateTrackedClubs(state, aliases) {
  const byKey = new Map();
  const entries = Object.entries(state?.seasons || {})
    .sort(([, a], [, b]) => {
      const sCmp = String(a?.season || '').localeCompare(String(b?.season || ''));
      if (sCmp !== 0) return sCmp;
      return String(a?.lastGameDate || '').localeCompare(String(b?.lastGameDate || ''));
    });

  for (const [k, s] of entries) {
    if (!s) continue;
    const rawRef = k.includes('|') ? Number(k.split('|')[1]) : null;
    const clubRef = Number.isFinite(rawRef) ? rawRef : null;
    const name = (clubRef != null && aliases[String(clubRef)]) || s.club || null;
    if (!name && clubRef == null) continue;
    const mapKey = clubRef != null ? `ref:${clubRef}` : `name:${String(name).toLowerCase()}`;

    const firstDate = s.log?.[0]?.date || s.lastGameDate || '';
    const inferredYear = /^\d{4}/.test(firstDate)
      ? Number(firstDate.slice(0, 4))
      : (/^\d{4}/.test(String(s.season || '')) ? Number(String(s.season).slice(0, 4)) : null);
    const inferredMonth = /^\d{4}-\d{2}/.test(firstDate) ? Number(firstDate.slice(5, 7)) : null;

    const apps = Number(s.stats?.apps) || 0;
    const goals = Number(s.stats?.goals) || 0;
    const assists = Number(s.stats?.assists) || 0;
    const avg = Number(s.stats?.avgRating);
    const ratingSumX10 = apps > 0 && Number.isFinite(avg) ? Math.round(avg * apps * 10) : 0;

    let acc = byKey.get(mapKey);
    if (!acc) {
      acc = {
        clubRef,
        name,
        startYear: inferredYear,
        startMonth: inferredMonth,
        endMonth: null,
        apps: 0,
        goals: 0,
        assists: 0,
        ratingSumX10: 0,
        avgRating: null,
      };
      byKey.set(mapKey, acc);
    }
    acc.apps += apps;
    acc.goals += goals;
    acc.assists += assists;
    acc.ratingSumX10 += ratingSumX10;
    acc.avgRating = acc.apps > 0 && acc.ratingSumX10 > 0 ? Math.round(acc.ratingSumX10 / acc.apps) / 10 : null;
  }
  return [...byKey.values()].filter((c) => c.apps > 0 || c.goals > 0 || c.assists > 0);
}

function sumRecordGroup(list) {
  let apps = 0;
  let goals = 0;
  let assists = 0;
  let ratingSumX10 = 0;
  for (const r of list) {
    apps += Number(r?.apps) || 0;
    goals += Number(r?.goals) || 0;
    assists += Number(r?.assists) || 0;
    ratingSumX10 += Number(r?.ratingSumX10) || ((Number(r?.apps) || 0) * (Number(r?.avgRating) || 0) * 10);
  }
  return {
    apps,
    goals,
    assists,
    avgRating: apps > 0 && ratingSumX10 > 0 ? Math.round(ratingSumX10 / apps) / 10 : null,
  };
}

function resolveCareerRecords(state) {
  const rec = state?.snapshot?.player?.careerRecords;
  if (!rec) return null;
  const aliases = state?.clubAliases || {};
  const baseClubs = (rec.clubs || []).map((c) => ({
    ...c,
    name: aliases[String(c.clubRef)] || c.name || null,
  }));
  const international = rec.international ? {
    ...rec.international,
    name: aliases[String(rec.international.teamRef)] || rec.international.name || state?.snapshot?.nationalTeam?.name || null,
  } : null;

  const trackedClubs = aggregateTrackedClubs(state, aliases);
  const sameClub = (a, b) => (
    (a?.clubRef != null && b?.clubRef != null && Number(a.clubRef) === Number(b.clubRef))
    || (a?.name && b?.name && String(a.name).toLowerCase() === String(b.name).toLowerCase())
  );
  const missingClubs = trackedClubs.filter((tc) => !baseClubs.some((bc) => sameClub(bc, tc)));

  // Cuando hubo un traspaso directo, el save puede acumular todo en el club previo en CLUB_REC:
  // reconstruimos el desglose por club a partir de las temporadas archivadas (state.seasons).
  if (!missingClubs.length) {
    return { ...rec, clubs: baseClubs, international };
  }

  const trackedGoals = trackedClubs.reduce((s, c) => s + c.goals, 0);
  const recGoals = Number(rec.clubTotals?.goals) || 0;
  let clubs;
  if ((trackedFromStart(state) || recGoals <= trackedGoals + 1) && baseClubs.length <= trackedClubs.length) {
    clubs = trackedClubs.map((tc) => {
      const match = baseClubs.find((bc) => sameClub(bc, tc));
      return {
        ...tc,
        clubRef: match?.clubRef ?? tc.clubRef,
        name: match?.name || tc.name,
        startYear: match?.startYear ?? tc.startYear,
        startMonth: match?.startMonth ?? tc.startMonth,
        endMonth: match?.endMonth ?? tc.endMonth,
      };
    });
  } else {
    const absorbed = sumRecordGroup(missingClubs);
    const absorbedRatingX10 = missingClubs.reduce((s, c) => s + (c.ratingSumX10 || 0), 0);
    clubs = baseClubs.map((bc, idx) => {
      if (idx !== baseClubs.length - 1) return bc;
      const trk = trackedClubs.find((tc) => sameClub(tc, bc));
      const apps = Math.max(trk?.apps || 0, (bc.apps || 0) - absorbed.apps);
      const goals = Math.max(trk?.goals || 0, (bc.goals || 0) - absorbed.goals);
      const assists = Math.max(trk?.assists || 0, (bc.assists || 0) - absorbed.assists);
      const ratingSumX10 = Math.max(trk?.ratingSumX10 || 0, (bc.ratingSumX10 || 0) - absorbedRatingX10);
      return {
        ...bc,
        apps,
        goals,
        assists,
        ratingSumX10,
        avgRating: apps > 0 && ratingSumX10 > 0 ? Math.round(ratingSumX10 / apps) / 10 : bc.avgRating,
      };
    }).concat(missingClubs);
  }

  const clubTotals = sumRecordGroup(clubs);
  const combinedTotals = sumRecordGroup(international ? [...clubs, international] : clubs);
  return { ...rec, clubs, international, clubTotals, combinedTotals };
}

// Pour les rédacteurs : le parcours avant le suivi, chaque saison archivée et les totaux.
function careerFacts(state) {
  const seasons = Object.values(state.seasons || {})
    .sort((a, b) => String(a.season).localeCompare(String(b.season)))
    .map(({ byCompetition, log, ...s }) => s);
  const rec = resolveCareerRecords(state);
  const seasonTotals = totals(seasons);
  const fullTotals = rec?.combinedTotals
    ? { ...seasonTotals, apps: rec.combinedTotals.apps, goals: rec.combinedTotals.goals, assists: rec.combinedTotals.assists, avgRating: rec.combinedTotals.avgRating }
    : seasonTotals;
  return {
    before_tracking: resolveHistory(state),
    seasons,
    totals: fullTotals,
    totals_cover_whole_career: Boolean(rec?.combinedTotals) || trackedFromStart(state),
    ...(rec ? {
      save_career_records: {
        clubs: rec.clubs.map((c) => ({ club: c.name || 'Unknown club', apps: c.apps, goals: c.goals, assists: c.assists, avg_rating: c.avgRating })),
        international: rec.international ? { team: rec.international.name || state?.snapshot?.nationalTeam?.name || state?.snapshot?.player?.nationality || null, apps: rec.international.apps, goals: rec.international.goals, assists: rec.international.assists, avg_rating: rec.international.avgRating } : null,
        clubs_only_totals: rec.clubTotals,   // NOT his career total (no national team)
        career_totals_clubs_and_country: rec.combinedTotals,
      },
    } : {}),
  };
}

module.exports = { archiveSeason, reconcileSeasonLogsFromCareer, careerFacts, resolveCareerRecords, resolveHistory, totals, trackedFromStart, matchLog };
