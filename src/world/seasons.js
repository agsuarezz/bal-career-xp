'use strict';
// Mémoire des saisons. La sauvegarde ne garde que la saison en cours : LifeLegend archive un
// résumé de chaque saison (et de chaque club, en cas de transfert) à chaque synchro.

const { normalizeNtCompName, seasonOfDate } = require('./snapshot');

const PALIERS = {
  apps: [50, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800],
  goals: [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 900, 1000],
  assists: [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500],
};
const LIBELLES = { apps: 'match', goals: 'but', assists: 'passe décisive' };

const seasonKey = (s) => `${s.season}|${s.club.ref}`;

function summarize(s) {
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
    trophies: (s.trophies || []).filter((t) => !t.isNational),
    lastGameDate: s.gameDate,
    complete: Boolean(s.leagueComplete),
    // Ses matchs de la saison avec ce club : après un transfert, la sauvegarde ne les a plus, Scoreline si (courbe de
    // forme, minutes, liste des matchs de toute la saison).
    log: matchLog(s),
  };
}

function matchLog(s) {
  const meName = s?.player?.name || '';
  return (s.fixtures || []).filter((f) => f.played && f.me).map((f) => ({
    date: f.date, competition: f.competition, home: f.home, away: f.away, score: f.score,
    minutes: f.me.minutes, starter: f.me.starter, rating: f.me.rating, goals: f.me.goals, assists: f.me.assists,
    motm: Boolean(f.motm?.name && meName && f.motm.name === meName),
  }));
}

function aggregateMatchLogs(logs) {
  const blank = () => ({ apps: 0, starts: 0, minutes: 0, goals: 0, assists: 0, avgRating: null, ratingSum: 0, rated: 0 });
  const total = blank();
  const byCompetition = {};
  const finish = (x) => {
    const avgRating = x.rated ? Math.round((x.ratingSum / x.rated) * 100) / 100 : null;
    return { apps: x.apps, starts: x.starts, minutes: x.minutes, goals: x.goals, assists: x.assists, avgRating };
  };
  for (const m of logs || []) {
    const comp = m.comp || m.competition || 'Sélection';
    const min = Number(m.minutes ?? m.me?.minutes ?? 0);
    const starter = Boolean(m.starter ?? m.me?.starter);
    const goals = Number(m.goals ?? m.me?.goals ?? 0);
    const assists = Number(m.assists ?? m.me?.assists ?? 0);
    const rating = Number(m.rating ?? m.me?.rating);
    for (const acc of [total, (byCompetition[comp] ||= blank())]) {
      acc.apps++;
      if (starter) acc.starts++;
      acc.minutes += min;
      acc.goals += goals;
      acc.assists += assists;
      if (Number.isFinite(rating) && rating > 0) {
        acc.ratingSum += rating;
        acc.rated++;
      }
    }
  }
  const outByComp = {};
  for (const [k, v] of Object.entries(byCompetition)) outByComp[k] = finish(v);
  return { stats: finish(total), byCompetition: outByComp };
}

function nationalMatchKey(m) {
  return `${m.date || ''}|${m.home || ''}|${m.away || ''}`;
}

function archiveNationalSeasons(state, snapshot) {
  state.nationalSeasons ||= {};
  const nt = snapshot?.nationalTeam;
  if (!nt) return { newTrophies: [] };
  const refSeason = snapshot.season || seasonOfDate(snapshot.gameDate || '');
  const meName = snapshot.player?.name || '';

  const ensureBucket = (sKey) => {
    const cur = state.nationalSeasons[sKey] || {
      season: sKey,
      team: nt.name,
      teamRef: nt.ref ?? null,
      stats: { apps: 0, starts: 0, minutes: 0, goals: 0, assists: 0, avgRating: null },
      byCompetition: {},
      trophies: [],
      participations: [],
      log: [],
    };
    if (!cur.team && nt.name) cur.team = nt.name;
    if (cur.teamRef == null && nt.ref != null) cur.teamRef = nt.ref;
    state.nationalSeasons[sKey] = cur;
    return cur;
  };

  const touched = new Set();
  for (const f of nt.fixtures || []) {
    if (!f?.played || !f.me) continue;
    const sKey = seasonOfDate(f.date, refSeason) || refSeason || 'unknown';
    const bucket = ensureBucket(sKey);
    const comp = normalizeNtCompName(f.competitionId, f.competition);
    const hg = Array.isArray(f.score) ? f.score[0] : null;
    const ag = Array.isArray(f.score) ? f.score[1] : null;
    const entry = {
      date: f.date,
      home: f.home,
      away: f.away,
      hg,
      ag,
      score: f.score || null,
      comp,
      competition: comp,
      isNational: true,
      team: nt.name,
      minutes: f.me.minutes,
      starter: Boolean(f.me.starter),
      rating: f.me.rating,
      goals: f.me.goals,
      assists: f.me.assists,
      me: { ...f.me },
      motm: Boolean(f.motm?.name && meName && f.motm.name === meName),
    };
    const key = nationalMatchKey(entry);
    const idx = bucket.log.findIndex((x) => nationalMatchKey(x) === key);
    if (idx >= 0) bucket.log[idx] = entry;
    else bucket.log.push(entry);
    touched.add(sKey);
  }

  const newTrophies = [];
  for (const t of nt.trophies || []) {
    const sKey = t.season || seasonOfDate(t.date, refSeason) || refSeason || 'unknown';
    const bucket = ensureBucket(sKey);
    if (!bucket.trophies.some((x) => x.competition === t.competition)) {
      const trEntry = { ...t, isNational: true, team: t.team || nt.name };
      bucket.trophies.push(trEntry);
      newTrophies.push(trEntry);
    }
    touched.add(sKey);
  }

  for (const p of nt.participations || []) {
    const sKey = p.season || refSeason || 'unknown';
    const bucket = ensureBucket(sKey);
    const pKey = `${p.competition}|${p.year || sKey}`;
    const idx = bucket.participations.findIndex((x) => `${x.competition}|${x.year || sKey}` === pKey);
    if (idx >= 0) bucket.participations[idx] = { ...p };
    else bucket.participations.push({ ...p });
    touched.add(sKey);
  }

  for (const sKey of touched) {
    const bucket = state.nationalSeasons[sKey];
    bucket.log.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const agg = aggregateMatchLogs(bucket.log);
    bucket.stats = agg.stats;
    bucket.byCompetition = agg.byCompetition;
  }

  return { newTrophies };
}

function totals(seasons, nationalSeasons = []) {
  const t = { seasons: 0, apps: 0, goals: 0, assists: 0, minutes: 0, trophies: 0 };
  for (const s of seasons || []) {
    t.seasons++;
    t.apps += s.stats?.apps || 0;
    t.goals += s.stats?.goals || 0;
    t.assists += s.stats?.assists || 0;
    t.minutes += s.stats?.minutes || 0;
    t.trophies += s.trophies?.length || 0;
  }
  for (const ns of nationalSeasons || []) {
    t.apps += ns.stats?.apps || 0;
    t.goals += ns.stats?.goals || 0;
    t.assists += ns.stats?.assists || 0;
    t.minutes += ns.stats?.minutes || 0;
    t.trophies += ns.trophies?.length || 0;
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

const POTY_SLOTS = ['world', 'europe', 'south_america', 'asia'];

function archiveIndividualAwards(state, snapshot) {
  const pid = snapshot?.player?.id;
  if (pid == null) return;
  const list = Array.isArray(snapshot?.playerOfYear) ? snapshot.playerOfYear : [];
  if (!list.length) return;
  state.awards ||= { last: null, rounds: [], seasons: {}, byCompetition: {} };
  const saved = (state.awards.potyWins ||= []);
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry?.year || entry.podium?.[0]?.id !== pid) continue;
    const slot = Number.isInteger(entry.slot) ? entry.slot : i;
    const award = entry.award || POTY_SLOTS[slot] || 'world';
    if (!saved.some((w) => w.award === award && w.year === entry.year)) {
      saved.push({
        award,
        slot,
        year: entry.year,
        teamRef: entry.podium[0].teamRef ?? null,
        points: entry.podium[0].points ?? null,
      });
    }
  }
}

// Met l'archive à jour avec l'instantané ; renvoie les nouveautés à signaler aux journalistes.
function archiveSeason(state, snapshot) {
  state.seasons ||= {};
  state.nationalSeasons ||= {};
  const before = totals(Object.values(state.seasons), Object.values(state.nationalSeasons));
  const previous = state.seasons[seasonKey(snapshot)];
  // Une saison remplacée par la suivante dans la sauvegarde est close.
  for (const s of Object.values(state.seasons)) if (s.season !== snapshot.season) s.complete = true;
  const current = summarize(snapshot);
  state.seasons[seasonKey(snapshot)] = current;
  const ntArchive = archiveNationalSeasons(state, snapshot);
  archiveIndividualAwards(state, snapshot);
  const after = totals(Object.values(state.seasons), Object.values(state.nationalSeasons));

  const news = { milestones: [], trophies: [] };
  const known = new Set((previous?.trophies || []).map((t) => t.competition));
  news.trophies = [
    ...current.trophies.filter((t) => !known.has(t.competition)),
    ...(ntArchive.newTrophies || []),
  ];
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

function resolveCareerRecords(state) {
  const rec = state?.snapshot?.player?.careerRecords;
  if (!rec) return null;
  const aliases = state?.clubAliases || {};
  const clubs = (rec.clubs || []).map((c) => ({
    ...c,
    name: aliases[String(c.clubRef)] || c.name || null,
  }));
  const international = rec.international ? {
    ...rec.international,
    name: aliases[String(rec.international.teamRef)] || rec.international.name || state?.snapshot?.nationalTeam?.name || null,
  } : null;
  return { ...rec, clubs, international };
}

// Pour les rédacteurs : le parcours avant le suivi, chaque saison archivée et les totaux.
function careerFacts(state) {
  const seasons = Object.values(state.seasons || {})
    .sort((a, b) => String(a.season).localeCompare(String(b.season)))
    .map(({ byCompetition, log, ...s }) => s);
  const nationalSeasons = Object.values(state.nationalSeasons || {})
    .sort((a, b) => String(a.season).localeCompare(String(b.season)))
    .map(({ byCompetition, log, ...s }) => s);
  const rec = resolveCareerRecords(state);
  const clubTotals = totals(seasons);
  const internationalTotals = totals(nationalSeasons);
  const seasonTotals = totals(seasons, nationalSeasons);
  const fullTotals = rec?.combinedTotals
    ? { ...seasonTotals, apps: rec.combinedTotals.apps, goals: rec.combinedTotals.goals, assists: rec.combinedTotals.assists, avgRating: rec.combinedTotals.avgRating }
    : seasonTotals;
  return {
    before_tracking: resolveHistory(state),
    seasons,
    national_seasons: nationalSeasons,
    club_totals: clubTotals,
    international_totals: internationalTotals,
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

module.exports = { archiveSeason, archiveNationalSeasons, careerFacts, resolveCareerRecords, resolveHistory, totals, trackedFromStart, matchLog, aggregateMatchLogs, seasonOfDate };
