'use strict';
// Sujets d'interview (owner 2026-11-28 : « on ne peut pas tourner sur quelques questions »). Un grand catalogue de sujets,
// chacun avec la condition qui le rend possible d'après la sauvegarde (cap de buts, gros match à venir, ancien club,
// série, course au titre…) et la consigne donnée à l'IA (en anglais : c'est l'IA qui écrit la question dans la langue
// du joueur). Deux catalogues :
// - PRESS_TOPICS : la conférence de presse d'après-match (professionnelle : le match, la saison, le contexte) ;
// - PERSONAL_TOPICS : les interviews perso (podcast, plateau, magazine, chaîne du club, documentaire), plus humaines,
//   inspirées des vraies interviews de joueurs (idoles, sacrifices, rituels, famille, pression, héritage…).
// pickTopics choisit les sujets possibles, les plus marquants d'abord (un cap de 300 buts passe avant une question de
// tous les jours), au plus deux par groupe, en évitant ceux des dernières interviews.

const { derbyOf } = require('./derby');

const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const daysBetween = (a, b) => (isIso(a) && isIso(b) ? Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5) : null);
const sum = (list, k) => (list || []).reduce((n, x) => n + (Number(x?.[k]) || 0), 0);
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

function hashOf(str) {
  let h = 2166136261;
  for (const c of String(str || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

const GOAL_MARKS = [1, 10, 25, 50, 75, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
const APP_MARKS = [50, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 900, 1000];
const SEASON_GOAL_MARKS = [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 90, 100];
const ASSIST_MARKS = [25, 50, 100, 150, 200, 250, 300];

// Le cap qu'il vient de franchir (avant ce match : en dessous ; maintenant : au-dessus), ou le prochain s'il est proche.
function markInfo(now, gainedLastMatch, marks, near) {
  if (!Number.isFinite(now) || now <= 0) return {};
  const reached = marks.filter((m) => now >= m && now - (gainedLastMatch || 0) < m).pop() || null;
  const next = marks.find((m) => m > now) || null;
  // 'near': within `near`, or within 3 % of a big mark (15 goals before 500 is already news)
  return { reached, next, toNext: next ? next - now : null, near: next && next - now <= Math.max(near, Math.round(next * 0.03)) ? next : null };
}

function result(f, club) {
  if (!f?.played || !Array.isArray(f.score)) return null;
  const mine = f.home === club ? f.score[0] : f.score[1];
  const theirs = f.home === club ? f.score[1] : f.score[0];
  return { mine, theirs, r: mine > theirs ? 'W' : mine < theirs ? 'L' : 'D' };
}

/** Everything the topics look at, computed once from the save (snapshot) and the career state. */
function topicContext({ state = {}, snapshot: s = {} } = {}) {
  const club = s.club?.name || '';
  const me = s.player?.name || '';
  const today = s.gameDate || '';
  const fixtures = (s.fixtures || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const played = fixtures.filter((f) => f.played);
  const withMe = played.filter((f) => f.me);
  const last = s.last || played[played.length - 1] || null;
  const lastMe = last?.me || null;
  const lastRes = result(last, club);

  // carrière (tous ses clubs, d'après la sauvegarde) et saison
  // Totaux de carrière = clubs + sélection, comme le Panthéon (2026-11-29 : seuls les buts en club étaient comptés, et
  // la sélection était cherchée sous « national » alors que blReader la range sous « international »).
  const recs = s.player?.careerRecords || null;
  const nt = recs?.international || recs?.national || null;
  const clubGoals = recs?.clubs ? sum(recs.clubs, 'goals') : null;
  const clubApps = recs?.clubs ? sum(recs.clubs, 'apps') : null;
  const total = (key, clubPart) => recs?.combinedTotals?.[key] ?? (clubPart == null ? null : clubPart + (nt?.[key] || 0));
  const careerGoals = total('goals', clubGoals);
  const careerApps = total('apps', clubApps);
  const careerAssists = total('assists', recs?.clubs ? sum(recs.clubs, 'assists') : null);
  const season = s.stats?.total || {};
  const gained = lastMe?.goals || 0;

  // séries : buts d'affilée, matchs sans but, résultats du club
  let scoringRun = 0; for (let i = withMe.length - 1; i >= 0 && withMe[i].me.goals > 0; i--) scoringRun++;
  let drought = 0; for (let i = withMe.length - 1; i >= 0 && !(withMe[i].me.goals > 0); i--) drought++;
  const results = played.map((f) => result(f, club)?.r).filter(Boolean);
  const runOf = (ok) => { let n = 0; for (let i = results.length - 1; i >= 0 && ok(results[i]); i--) n++; return n; };

  // classement
  const table = s.table || [];
  const mineRow = table.find((r) => r.mine) || null;
  const leader = table[0] || null;
  const second = table[1] || null;
  const leagueName = s.league?.name || '';
  const leagueLeft = fixtures.filter((f) => !f.played && f.competition === leagueName).length;
  const leaguePlayed = played.filter((f) => f.competition === leagueName).length;

  // prochain match
  const next = s.next || fixtures.find((f) => !f.played && (!today || f.date >= today)) || null;
  const nextOpp = next ? (next.home === club ? next.away : next.home) : null;
  const oppRow = nextOpp ? table.find((r) => plain(r.team) === plain(nextOpp)) : null;
  const formerClubs = [...new Set([...(recs?.clubs || []).map((c) => c.name), s.player?.history?.previousClub, s.player?.history?.firstClub]
    .filter((n) => n && plain(n) !== plain(club)))];
  const nextIsFormer = nextOpp ? formerClubs.find((n) => plain(n) === plain(nextOpp)) || null : null;
  const lastOpp = last ? (last.home === club ? last.away : last.home) : null;
  const lastWasFormer = lastOpp ? formerClubs.find((n) => plain(n) === plain(lastOpp)) || null : null;
  const goalsVsNext = nextOpp ? withMe.filter((f) => plain(f.home === club ? f.away : f.home) === plain(nextOpp)).reduce((n, f) => n + (f.me.goals || 0), 0) : 0;

  // le dernier match : comment il s'est joué (minute des buts quand la sauvegarde la garde)
  const tl = s.lastTimeline && last && s.lastTimeline.matchId === last.id ? s.lastTimeline.goals || [] : [];
  const mySide = last ? (last.home === club ? 'home' : 'away') : null;
  let trailed = false; let h = 0; let a = 0;
  for (const g of tl.slice().sort((x, y) => x.minute - y.minute)) {
    if (g.side === 'home') h++; else a++;
    if ((mySide === 'home' ? a - h : h - a) > 0) trailed = true;
  }
  const decisive = tl.filter((g) => g.side === mySide).sort((x, y) => y.minute - x.minute)[0] || null;
  const lateWinner = Boolean(lastRes?.r === 'W' && lastRes.mine - lastRes.theirs === 1 && decisive && decisive.minute >= 85);
  const myLateGoal = Boolean(lateWinner && decisive?.scorer && plain(decisive.scorer) === plain(me));

  const ntNext = s.nationalTeam?.next || null;
  const contractDays = s.player?.contractUntil ? daysBetween(today, String(s.player.contractUntil).slice(0, 10)) : null;
  const race = s.scorerRace || {};
  const rival = state.rival?.name ? state.rival : null;

  return {
    club, me, today, coach: s.club?.coach || null, stadium: s.club?.stadium || null, leagueName,
    last, lastMe, lastRes, lastOpp, lastWasFormer, trailed, lateWinner, myLateGoal,
    lastMatch: last ? `${last.home} ${last.score?.[0] ?? ''}-${last.score?.[1] ?? ''} ${last.away}` : 'the last match',
    motm: Boolean(last?.motm && plain(last.motm.name || last.motm) === plain(me)),
    career: {
      goals: careerGoals, apps: careerApps, assists: careerAssists, clubGoals, clubApps,
      ntGoals: nt?.goals || 0, ntApps: nt?.apps || 0,
      // « 312 (270 for his clubs, 42 for his country) » : the AI gets the full tally and where it comes from
      goalsText: nt?.goals ? `${careerGoals} (${clubGoals} for his clubs, ${nt.goals} for his country)` : `${careerGoals}`,
      appsText: nt?.apps ? `${careerApps} (${clubApps} for his clubs, ${nt.apps} for his country)` : `${careerApps}`,
      goal: markInfo(careerGoals, gained, GOAL_MARKS, 3),
      app: markInfo(careerApps, lastMe ? 1 : 0, APP_MARKS, 2),
      assist: markInfo(careerAssists, lastMe?.assists || 0, ASSIST_MARKS, 2),
      clubs: (recs?.clubs || []).length,
    },
    nt: nt ? { name: nt.name || s.nationalTeam?.name || null, apps: nt.apps || 0, goals: nt.goals || 0, goal: markInfo(nt.goals || 0, 0, [1, 10, 20, 25, 50, 75, 100], 2), app: markInfo(nt.apps || 0, 0, [1, 25, 50, 75, 100, 150], 2) } : null,
    ntNext, ntNextDays: ntNext ? daysBetween(today, ntNext.date) : null, ntName: s.nationalTeam?.name || null,
    season: { apps: season.apps || 0, goals: season.goals || 0, assists: season.assists || 0, avg: season.avgRating || null, goal: markInfo(season.goals || 0, gained, SEASON_GOAL_MARKS, 2) },
    scoringRun, drought,
    unbeaten: runOf((r) => r !== 'L'), winless: runOf((r) => r !== 'W'), wins: runOf((r) => r === 'W'), losses: runOf((r) => r === 'L'),
    table, mineRow, leader, second, leagueLeft, leaguePlayed, size: table.length,
    gapTop: mineRow && leader ? leader.pts - mineRow.pts : null,
    gapBelow: mineRow?.pos === 1 && second ? mineRow.pts - second.pts : null,
    next, nextOpp, oppRow, nextIsFormer, goalsVsNext, nextDays: next ? daysBetween(today, next.date) : null,
    nextDerby: nextOpp ? derbyOf(club, nextOpp) : null,
    lastDerby: lastOpp ? derbyOf(club, lastOpp) : null,
    nextCup: Boolean(next && leagueName && next.competition && next.competition !== leagueName),
    formerClubs,
    race: { leader: race.leaderIsMe, rank: race.myRank || null, goals: race.myGoals || 0, leaderGoals: race.leaderGoals || 0, leaderTeam: race.leaderTeam || null },
    contractDays, offers: (s.player?.offers || []).length, interests: (s.player?.interests || []).length,
    trophies: s.trophies || [], rival, captain: s.squadIntel?.captain || null,
    nextOppCoach: s.coaches?.nextOpponent || null,
    persona: state.persona || null,
  };
}

const T = (id, group, priority, when, angle) => ({ id, group, priority, when, angle });
const has = (x) => Boolean(x); // 0, '', null, undefined, NaN, false: the topic does not fit

// ——— Conférence de presse d'après-match ———
const PRESS_TOPICS = [
  // le match
  T('match_moment', 'match', 2, (c) => c.last, (c) => `Ask about ONE specific decisive moment or tactical shift in ${c.lastMatch}, using the goal minutes or ratings in CONFERENCE.match when present. Never a generic "how do you feel" question.`),
  T('own_rating', 'match', 2, (c) => c.lastMe, (c) => `Ask him to judge his own performance in ${c.lastMatch} honestly (his rating ${c.lastMe?.rating ?? ''}): one thing he did well, one he would do differently.`),
  T('brace', 'match', 4, (c) => c.lastMe?.goals === 2, (c) => `He scored twice in ${c.lastMatch}: ask about the two goals, which one he preferred and why.`),
  T('hat_trick', 'match', 5, (c) => c.lastMe?.goals >= 3, (c) => `He scored a hat-trick (${c.lastMe.goals} goals) in ${c.lastMatch}: ask whether he is keeping the match ball, and what went through his head on the third.`),
  T('playmaker', 'match', 3, (c) => c.lastMe?.assists >= 2, (c) => `He made ${c.lastMe.assists} assists in ${c.lastMatch}: ask about creating for others rather than scoring.`),
  T('motm', 'match', 3, (c) => c.motm, (c) => `He was man of the match in ${c.lastMatch}: ask who he would give the award to instead, and why.`),
  T('poor_game', 'match', 3, (c) => c.lastMe && c.lastMe.rating && c.lastMe.rating < 6, (c) => `His rating in ${c.lastMatch} was low (${c.lastMe.rating}): ask, respectfully but directly, what went wrong for him personally.`),
  T('bench_role', 'match', 3, (c) => c.lastMe && c.lastMe.starter === false, (c) => `He started ${c.lastMatch} on the bench: ask how he took it and how he sees his role right now.`),
  T('early_sub', 'match', 3, (c) => c.lastMe?.starter && c.lastMe.minutes > 0 && c.lastMe.minutes < 65, (c) => `He was taken off after ${c.lastMe.minutes} minutes in ${c.lastMatch}: ask whether it was fatigue, tactics or frustration.`),
  T('late_winner', 'match', 5, (c) => c.lateWinner, (c) => `${c.club} won ${c.lastMatch} with a goal at the very end${c.myLateGoal ? ', and it was his' : ''}: ask about the feeling in that last minute and in the dressing room afterwards.`),
  T('comeback', 'match', 4, (c) => c.trailed && c.lastRes?.r === 'W', (c) => `${c.club} came back from behind to win ${c.lastMatch}: ask what changed and who spoke up when they were losing.`),
  T('thrashing', 'match', 3, (c) => c.lastRes && c.lastRes.mine - c.lastRes.theirs >= 3, (c) => `A big win (${c.lastMatch}): ask how the team stays humble and what they can still improve.`),
  T('heavy_defeat', 'match', 4, (c) => c.lastRes && c.lastRes.theirs - c.lastRes.mine >= 3, (c) => `A heavy defeat (${c.lastMatch}): ask what the players said to each other afterwards and how they react.`),
  T('draw_points', 'match', 2, (c) => c.lastRes?.r === 'D', (c) => `A draw in ${c.lastMatch}: ask whether it feels like a point gained or two dropped, and why.`),
  T('clean_sheet', 'match', 2, (c) => c.lastRes?.theirs === 0 && c.lastRes?.r === 'W', (c) => `${c.club} kept a clean sheet in ${c.lastMatch}: ask about the work without the ball from the front.`),
  T('former_club_match', 'match', 5, (c) => c.lastWasFormer, (c) => `He just played against his former club ${c.lastWasFormer}: ask what it felt like, and${c.lastMe?.goals ? ' whether he celebrated his goal' : ' how the old supporters treated him'}.`),
  T('derby_after', 'match', 5, (c) => c.lastDerby, (c) => `${c.lastMatch} was ${c.lastDerby}: ask what the derby means in the city and to him personally.`),
  T('teammate_link', 'match', 2, (c) => c.last, (c) => `Ask about his understanding on the pitch with a named team-mate from CONFERENCE.match (scorer, assister or partner), and what makes it work.`),
  // records et caps (carrière, saison, sélection)
  T('career_goal_mark', 'milestone', 6, (c) => c.career.goal.reached && c.career.goal.reached >= 25, (c) => `He has just reached ${c.career.goal.reached} career goals (${c.career.goalsText} now): ask what this number means to him and which of those goals he remembers most.`),
  T('career_goal_near', 'milestone', 4, (c) => c.career.goal.near && c.career.goal.near >= 50, (c) => `He is ${c.career.goal.toNext} goal(s) away from ${c.career.goal.near} career goals (${c.career.goalsText} now): ask whether he thinks about the mark or blocks it out.`),
  T('career_apps_mark', 'milestone', 5, (c) => c.career.app.reached && c.career.app.reached >= 100, (c) => `This was around his ${c.career.app.reached}th career appearance (${c.career.appsText} in total): ask him to look back on the road from his first match to this one.`),
  T('career_assists_mark', 'milestone', 4, (c) => c.career.assist.reached, (c) => `He has passed ${c.career.assist.reached} career assists: ask whether he gets as much joy from an assist as from a goal.`),
  T('first_goal', 'milestone', 6, (c) => c.career.goal.reached === 1, () => 'He has just scored his very first professional goal: ask him to describe it and who he called first.'),
  T('season_goal_mark', 'milestone', 4, (c) => c.season.goal.reached, (c) => `He has reached ${c.season.goal.reached} goals this season: ask what target he set himself in the summer and whether he is ahead of it.`),
  T('scoring_run', 'milestone', 4, (c) => c.scoringRun >= 3, (c) => `He has scored in ${c.scoringRun} matches in a row: ask whether he has a routine or a superstition that he does not want to change now.`),
  T('drought', 'milestone', 4, (c) => c.drought >= 4 && c.season.goals >= 3, (c) => `He has gone ${c.drought} matches without scoring: ask how a forward deals with a dry spell and the noise around it.`),
  T('nt_goal_mark', 'milestone', 4, (c) => c.nt?.goal.near, (c) => `He is close to ${c.nt.goal.near} goals for ${c.nt.name || 'his country'} (${c.nt.goals} now): ask what playing for his country means compared with his club.`),
  // la saison et le contexte
  T('title_race', 'season', 4, (c) => c.mineRow && c.mineRow.pos <= 2 && c.leaguePlayed >= 8, (c) => c.mineRow.pos === 1 ? `${c.club} lead ${c.leagueName} by ${c.gapBelow ?? 0} point(s): ask how the squad handles being the team everybody wants to beat.` : `${c.club} are ${c.gapTop} point(s) behind leaders ${c.leader?.team}: ask whether the title is still realistic and what has to change.`),
  T('run_in', 'season', 5, (c) => c.leagueLeft > 0 && c.leagueLeft <= 6 && c.mineRow, (c) => `Only ${c.leagueLeft} league match(es) left, ${c.club} are ${c.mineRow.pos}${['st', 'nd', 'rd'][c.mineRow.pos - 1] || 'th'}: ask how the team manages nerves in the run-in.`),
  T('relegation', 'season', 5, (c) => c.mineRow && c.size >= 10 && c.mineRow.pos > c.size - 4 && c.leaguePlayed >= 6, (c) => `${c.club} are ${c.mineRow.pos}th, near the relegation places: ask how a player with his profile carries that pressure for the club.`),
  T('europe_race', 'season', 3, (c) => c.mineRow && c.mineRow.pos >= 3 && c.mineRow.pos <= 8 && c.leaguePlayed >= 10, (c) => `${c.club} are fighting for the European places (${c.mineRow.pos}th): ask how important European football next season is to him.`),
  T('unbeaten_run', 'season', 3, (c) => c.unbeaten >= 6, (c) => `${c.club} are unbeaten in ${c.unbeaten} matches: ask what changed in the group and whether they fear the first defeat.`),
  T('losing_run', 'season', 4, (c) => c.losses >= 2 || c.winless >= 4, (c) => `${c.club} have ${c.losses >= 2 ? `lost ${c.losses} in a row` : `not won in ${c.winless}`}: ask whether the dressing room is still united and what the senior players are saying.`),
  T('win_streak', 'season', 3, (c) => c.wins >= 4, (c) => `${c.club} have won ${c.wins} in a row: ask about the mood at the training ground right now.`),
  T('season_start', 'season', 2, (c) => c.leaguePlayed > 0 && c.leaguePlayed <= 3, (c) => `The league season has just started (${c.leaguePlayed} match(es)): ask about his personal goals for the season ahead.`),
  T('scorer_race', 'season', 4, (c) => c.race.leader || (c.race.rank && c.race.rank <= 3 && c.race.goals >= 5), (c) => c.race.leader ? `He leads the scoring chart with ${c.race.goals} goals: ask whether the Golden Boot is a target or a distraction.` : `He is ${c.race.rank}${['st', 'nd', 'rd'][c.race.rank - 1] || 'th'} in the scorers' race (${c.race.goals}, leader on ${c.race.leaderGoals}${c.race.leaderTeam ? `, ${c.race.leaderTeam}` : ''}): ask whether he follows the race.`),
  T('trophy', 'season', 5, (c) => c.trophies.length, (c) => `${c.club} have won ${c.trophies.map((t) => t.competition).join(' and ')}: ask where this ranks among the moments of his career.`),
  T('coach_trust', 'season', 2, (c) => c.coach, (c) => `Ask about his relationship with the coach ${c.coach} and what the coach asks of him specifically.`),
  // ce qui arrive
  T('next_big_match', 'next', 4, (c) => c.oppRow && c.oppRow.pos <= 4 && c.nextDays !== null && c.nextDays <= 10, (c) => `Next up is ${c.nextOpp}, ${c.oppRow.pos}${['st', 'nd', 'rd'][c.oppRow.pos - 1] || 'th'} in the table, ${c.nextDays <= 0 ? 'very soon' : `in ${c.nextDays} day(s)`}: ask what makes them dangerous and what ${c.club} must do.`),
  T('next_derby', 'next', 5, (c) => c.nextDerby && c.nextDays !== null && c.nextDays <= 10, (c) => `${c.nextDerby} against ${c.nextOpp} is coming up: ask what the fans have been telling him in the streets this week.`),
  T('next_former_club', 'next', 5, (c) => c.nextIsFormer && c.nextDays !== null && c.nextDays <= 14, (c) => `Next he faces his former club ${c.nextIsFormer}: ask whether he would celebrate if he scored against them.`),
  T('next_cup', 'next', 4, (c) => c.nextCup && c.nextDays !== null && c.nextDays <= 10, (c) => `The next match is in ${c.next.competition} (${c.nextOpp}): ask how much the squad wants this competition and whether rotation worries him.`),
  T('next_opp_record', 'next', 3, (c) => c.goalsVsNext >= 2, (c) => `He has already scored ${c.goalsVsNext} against ${c.nextOpp} this season: ask whether they have a plan for him now.`),
  T('next_opp_coach', 'next', 2, (c) => c.nextOppCoach && c.nextDays !== null && c.nextDays <= 7, (c) => `Ask what he expects from ${c.nextOpp}'s coach ${c.nextOppCoach} and his way of playing.`),
  T('congested', 'next', 2, (c) => c.nextDays !== null && c.nextDays <= 3, (c) => `Another match in ${c.nextDays} day(s): ask how he recovers between games when the calendar is this tight.`),
  T('nt_callup', 'next', 4, (c) => c.ntNext && c.ntNextDays !== null && c.ntNextDays >= 0 && c.ntNextDays <= 21, (c) => `${c.ntName || 'His national team'} play soon (${c.ntNext.home} v ${c.ntNext.away}): ask about switching from club to country, and what the shirt means to him.`),
  // le marché, le contrat, les rivaux
  T('contract', 'future', 4, (c) => c.contractDays !== null && c.contractDays >= 0 && c.contractDays <= 400, (c) => `His contract with ${c.club} ends in about ${Math.max(1, Math.round(c.contractDays / 30))} month(s): ask, carefully, whether talks have started and where he sees his future.`),
  T('interest', 'future', 3, (c) => c.offers > 0 || c.interests > 1, () => 'Clubs are showing interest in him (FACTS lists them): ask how he keeps his focus with his name in the transfer talk.'),
  T('rival_duel', 'future', 3, (c) => c.rival, (c) => `Ask about the duel of numbers with ${c.rival.name} (${c.rival.team}) that the media keep comparing him to.`),
  T('leadership', 'future', 2, (c) => c.captain && !c.captain.me, (c) => `Ask about leadership in the dressing room next to the captain ${c.captain.name}, and whether he sees himself wearing the armband one day.`),
  T('legacy_club', 'future', 2, (c) => c.career.apps && c.career.apps >= 150, (c) => `With ${c.career.apps} club matches behind him, ask what he wants to leave at ${c.club} when he goes.`),
];

// ——— Interviews perso (podcast, plateau, magazine, chaîne du club, documentaire, live caritatif) ———
// shows : les émissions où le sujet a sa place ('*' = partout).
const P = (id, group, priority, shows, when, angle) => ({ id, group, priority, shows, when, angle });
const ALL = ['*'];
const PERSONAL_TOPICS = [
  // origines et parcours
  P('idols', 'roots', 2, ALL, () => true, () => 'Ask who his footballing idols were as a kid, and which poster was on his bedroom wall.'),
  P('first_club', 'roots', 2, ['podcast', 'documentary', 'magazine_cover'], (c) => c.formerClubs.length, (c) => `Ask about his early days at ${c.formerClubs[c.formerClubs.length - 1]} and the people there who believed in him.`),
  P('sacrifices', 'roots', 2, ['podcast', 'documentary'], () => true, () => 'Ask what he had to give up as a teenager to become a professional (friends, school, home), and whether he would do it again.'),
  P('leaving_home', 'roots', 2, ['podcast', 'documentary', 'magazine_cover'], () => true, () => 'Ask about the first time he left home for football: homesickness, the first apartment, calls with his family.'),
  P('first_contract', 'roots', 2, ['podcast', 'documentary'], () => true, () => 'Ask about the day he signed his first professional contract, and the first thing he bought.'),
  P('first_goal_memory', 'roots', 2, ['podcast', 'tv_show', 'documentary'], (c) => c.career.goals > 0, () => 'Ask him to tell the story of his first professional goal: the stadium, the celebration, the messages afterwards.'),
  P('if_not_football', 'roots', 1, ALL, () => true, () => 'Ask what he would be doing today if football had not worked out.'),
  P('advice_younger', 'roots', 2, ALL, () => true, () => 'Ask what advice he would give to the fifteen-year-old version of himself.'),
  P('hometown', 'roots', 2, ['podcast', 'documentary', 'magazine_cover', 'charity_stream'], (c) => c.persona?.roots, () => 'Ask about his hometown and roots (from FACTS.persona.roots): what he misses and what he goes back for.'),
  // le métier
  P('rituals', 'craft', 2, ALL, () => true, () => 'Ask about his match-day routine and any superstition he has never told anyone.'),
  P('toughest_opponent', 'craft', 2, ['podcast', 'tv_show', 'club_channel'], () => true, () => 'Ask who is the toughest opponent he has ever faced, and what made that player so hard to play against.'),
  P('favourite_goal', 'craft', 2, ['tv_show', 'club_channel', 'podcast'], (c) => c.career.goals >= 5, (c) => `Of his ${c.career.goalsText} career goals, ask which one is his favourite and which one people always remind him of.`),
  P('training_secret', 'craft', 2, ['tv_show', 'club_channel', 'documentary'], () => true, () => 'Ask what he does in training or after training that nobody sees: extra finishing, gym, video, recovery.'),
  P('body_care', 'craft', 1, ['magazine_cover', 'podcast', 'documentary'], () => true, () => 'Ask about sleep, diet and recovery: what changed in how he looks after his body since he turned professional.'),
  P('tactics_role', 'craft', 2, ['tv_show', 'club_channel'], (c) => c.coach, (c) => `Ask how ${c.coach} uses him tactically and which position he would choose for himself if he could.`),
  P('watching_back', 'craft', 1, ['tv_show', 'club_channel'], () => true, () => 'Ask whether he watches his matches back, and what he looks for when he does.'),
  P('dressing_room', 'craft', 2, ['club_channel', 'podcast', 'tv_show'], () => true, (c) => `Ask who is the joker in the ${c.club || 'team'} dressing room, who is the DJ and who is always late.`),
  P('best_friend_team', 'craft', 1, ['club_channel', 'podcast'], () => true, () => 'Ask which team-mate he is closest to off the pitch, and what they do together.'),
  // le mental
  P('pressure', 'mind', 3, ['podcast', 'documentary', 'tv_show'], () => true, () => 'Ask how he deals with pressure and criticism, and whether he reads what is written about him.'),
  P('bad_moments', 'mind', 3, ['podcast', 'documentary'], (c) => c.drought >= 3 || c.losses >= 2 || c.winless >= 3, () => 'Ask about a hard spell (FACTS shows a difficult run): who he talks to when things go badly, and what helps.'),
  P('social_media', 'mind', 2, ['podcast', 'magazine_cover', 'tv_show'], () => true, () => 'Ask about social media: how much he uses it, what he ignores, and the nicest message a fan ever sent him.'),
  P('mental_health', 'mind', 2, ['podcast', 'documentary'], () => true, () => 'Ask, gently, whether footballers talk enough about mental health, and how he looks after his.'),
  P('fame', 'mind', 2, ['magazine_cover', 'podcast'], () => true, () => 'Ask how fame changed his everyday life: going to the supermarket, eating out, his old friends.'),
  // la carrière, les rêves
  P('career_number', 'career', 5, ['tv_show', 'club_channel', 'documentary', 'podcast'], (c) => c.career.goal.reached && c.career.goal.reached >= 50, (c) => `He has just reached ${c.career.goal.reached} career goals (${c.career.goalsText} now): ask him to look back on that number and the people who helped him get there.`),
  P('career_near', 'career', 4, ['tv_show', 'club_channel', 'podcast'], (c) => c.career.goal.near && c.career.goal.near >= 100, (c) => `He is ${c.career.goal.toNext} goal(s) from ${c.career.goal.near}: ask whether he dreams about how that goal will be.`),
  P('trophy_dream', 'career', 3, ALL, () => true, () => 'Ask which trophy he dreams of lifting more than any other, and why that one.'),
  P('ballon_dor', 'career', 2, ['tv_show', 'magazine_cover', 'podcast'], (c) => c.season.goals >= 15 || c.race.leader, () => 'Ask whether individual awards like the Ballon d\'Or are in his head, or whether he only thinks about the team.'),
  P('legends', 'career', 2, ['tv_show', 'podcast', 'documentary'], () => true, () => 'Ask which legend of the game people compare him to, and whether the comparison is fair.'),
  P('country', 'career', 3, ALL, (c) => c.ntName, (c) => `Ask what it means to play for ${c.ntName}, the anthem, and his dream with the national team.`),
  P('world_cup', 'career', 2, ['tv_show', 'podcast', 'documentary'], (c) => c.ntName, (c) => `Ask about the World Cup: his first memory of watching one and his dream of playing one with ${c.ntName}.`),
  P('future_after', 'career', 2, ['podcast', 'documentary'], (c) => c.career.apps >= 150, () => 'Ask whether he thinks about life after football: coaching, business, a quiet life.'),
  P('club_love', 'career', 3, ['club_channel'], (c) => c.club, (c) => `Ask what ${c.club} means to him now, and the first time the stadium sang his name.`),
  P('fans_chant', 'career', 2, ['club_channel', 'podcast'], () => true, () => 'Ask about the fans: the chant that gives him goosebumps and a meeting with a supporter he will never forget.'),
  P('big_match_mood', 'career', 4, ['club_channel', 'tv_show'], (c) => (c.nextDerby || (c.oppRow && c.oppRow.pos <= 4)) && c.nextDays !== null && c.nextDays <= 10, (c) => `${c.nextDerby || `The match against ${c.nextOpp}`} is coming: ask how the week feels before a match like this.`),
  P('former_club_feel', 'career', 4, ['podcast', 'club_channel', 'tv_show'], (c) => c.nextIsFormer || c.lastWasFormer, (c) => `Ask about his feelings for his former club ${c.nextIsFormer || c.lastWasFormer}: what he kept from there and what he still owes them.`),
  // la vie
  P('family', 'life', 3, ['podcast', 'magazine_cover', 'documentary', 'charity_stream'], () => true, () => 'Ask about his family (only people FACTS lets the media name): who watches every match, who tells him the truth.'),
  P('day_off', 'life', 1, ['magazine_cover', 'podcast'], () => true, () => 'Ask what a perfect day off looks like for him.'),
  P('music', 'life', 1, ['magazine_cover', 'podcast', 'club_channel'], () => true, () => 'Ask what is on his playlist right now, and the song for the dressing-room speaker.'),
  P('style', 'life', 1, ['magazine_cover'], () => true, () => 'Ask about his style: clothes, tattoos or haircuts, and who influences him.'),
  P('games', 'life', 1, ['podcast', 'club_channel', 'magazine_cover'], () => true, () => 'Ask whether he plays video games, and whether he plays as himself.'),
  P('travel_food', 'life', 1, ['magazine_cover', 'podcast'], () => true, () => 'Ask about his favourite food, the dish from home he misses and the best place football has taken him.'),
  P('other_sports', 'life', 1, ['podcast', 'magazine_cover'], () => true, () => 'Ask which other sport or athlete he follows and admires.'),
  P('giving_back', 'life', 3, ['charity_stream', 'podcast', 'documentary'], () => true, () => 'Ask about giving back: the cause he cares about and why it matters to him personally.'),
  P('lifestyle_hub', 'life', 2, ['magazine_cover', 'podcast'], () => true, () => 'Ask about one thing from FACTS.off_pitch_hub (a purchase, a hobby, a recent off-pitch moment) and the story behind it.'),
  P('money', 'life', 2, ['podcast', 'magazine_cover'], () => true, () => 'Ask how he stays grounded with money and success, and what he would never spend money on.'),
];

/**
 * Picks `count` topics that fit (when(ctx) true), the most notable first, at most `perGroup` per group, skipping the ids in
 * `recent` when enough others fit. `show` filters personal topics by the kind of show.
 */
function pickTopics(catalog, ctx, { count = 5, recent = new Set(), seed = 0, show = null, perGroup = 2 } = {}) {
  const fits = catalog.filter((t) => {
    if (show && t.shows && !t.shows.includes('*') && !t.shows.includes(show)) return false;
    try { return has(t.when(ctx)); } catch { return false; }
  });
  // the most notable first; ties broken by a seeded shuffle so two conferences with the same facts still differ.
  // Topics used lately come only after every fresh one, whatever their priority.
  const rank = (list) => list.map((t) => ({ t, k: t.priority * 1000 + (hashOf(`${seed}|${t.id}`) % 1000) })).sort((a, b) => b.k - a.k).map((x) => x.t);
  const fresh = rank(fits.filter((t) => !recent.has(t.id)));
  const ranked = fresh.length >= count ? fresh : [...fresh, ...rank(fits.filter((t) => recent.has(t.id)))];
  const out = [];
  const groups = {};
  for (const t of ranked) {
    if (out.length >= count) break;
    if ((groups[t.group] || 0) >= perGroup) continue;
    groups[t.group] = (groups[t.group] || 0) + 1;
    out.push(t);
  }
  for (const t of ranked) { if (out.length >= count) break; if (!out.includes(t)) out.push(t); }
  return out.map((t) => {
    let angle = '';
    try { angle = t.angle(ctx); } catch { angle = ''; }
    return { id: t.id, group: t.group, angle };
  }).filter((t) => t.angle);
}

module.exports = { topicContext, pickTopics, PRESS_TOPICS, PERSONAL_TOPICS, markInfo };
