'use strict';
// Catálogo y evaluador determinista de Récords de Carrera ("Récords").
// Calcula el progreso histórico real desde la partida (careerRecords, temporadas archivadas,
// premios individuales y palmarés) y recompensa con grandes cantidades de XP según dificultad.

const normName = (s) => String(s || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\b(fc|cf|sc|ac|as|ss|afc|ssc|cd|ud|rcd|real club|club)\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

// Récords históricos reales de máximos goleadores por club (se suma +1 para superar al poseedor).
const CLUB_TOP_SCORERS = [
  { match: /\bjuventus\b/, legend: 'Alessandro Del Piero', record: 290, xp: 6000 },
  { match: /\breal madrid\b/, legend: 'Cristiano Ronaldo', record: 450, xp: 7500 },
  { match: /\bbarcelona\b/, legend: 'Leo Messi', record: 672, xp: 9000 },
  { match: /\batletico\b.*\bmadrid\b|\batletico\b/, legend: 'Antoine Griezmann', record: 200, xp: 5200 },
  { match: /\bac milan\b|\bmilan\b/, legend: 'Gunnar Nordahl', record: 221, xp: 5500 },
  { match: /\binter\b/, legend: 'Giuseppe Meazza', record: 284, xp: 6000 },
  { match: /\bnapoli\b/, legend: 'Dries Mertens', record: 148, xp: 4800 },
  { match: /\broma\b/, legend: 'Francesco Totti', record: 307, xp: 6200 },
  { match: /\blazio\b/, legend: 'Ciro Immobile', record: 207, xp: 5200 },
  { match: /\bbayern\b/, legend: 'Gerd Müller', record: 565, xp: 8500 },
  { match: /\bdortmund\b/, legend: 'Adi Preißler', record: 177, xp: 5000 },
  { match: /\bmanchester united\b|\bman united\b/, legend: 'Wayne Rooney', record: 253, xp: 5800 },
  { match: /\bmanchester city\b|\bman city\b/, legend: 'Sergio Agüero', record: 260, xp: 5800 },
  { match: /\bliverpool\b/, legend: 'Ian Rush', record: 346, xp: 6500 },
  { match: /\barsenal\b/, legend: 'Thierry Henry', record: 228, xp: 5500 },
  { match: /\bchelsea\b/, legend: 'Frank Lampard', record: 211, xp: 5400 },
  { match: /\btottenham\b/, legend: 'Harry Kane', record: 280, xp: 6000 },
  { match: /\bparis\b|\bpsg\b/, legend: 'Kylian Mbappé', record: 256, xp: 5800 },
  { match: /\blyon\b|\bolympique lyonnais\b/, legend: 'Fleury Di Nallo', record: 222, xp: 5400 },
  { match: /\bmarseille\b/, legend: 'Gunnar Andersson', record: 194, xp: 5200 },
  { match: /\bbenfica\b/, legend: 'Eusébio', record: 473, xp: 7500 },
  { match: /\bporto\b/, legend: 'Fernando Gomes', record: 355, xp: 6500 },
  { match: /\bsporting\b.*\b(cp|portugal|lisbon)\b/, legend: 'Fernando Peyroteo', record: 544, xp: 8000 },
  { match: /\bajax\b/, legend: 'Piet van Reenen', record: 273, xp: 5800 },
  { match: /\bathletic\b/, legend: 'Telmo Zarra', record: 335, xp: 6400 },
  { match: /\bsevilla\b/, legend: 'Guillermo Campanal', record: 214, xp: 5400 },
  { match: /\bvalencia\b/, legend: 'Mundo Suárez', record: 238, xp: 5500 },
  { match: /\bmalaga\b/, legend: 'la marca histórica del Málaga', record: 100, xp: 4000, generic: true },
];

const NT_TOP_SCORERS = [
  { match: /\b(brasil|brazil)\b/, legend: 'Neymar Jr.', record: 79, xp: 5500 },
  { match: /\bargentina\b/, legend: 'Leo Messi', record: 112, xp: 6500 },
  { match: /\bportugal\b/, legend: 'Cristiano Ronaldo', record: 135, xp: 7000 },
  { match: /\b(espana|spain)\b/, legend: 'David Villa', record: 59, xp: 4800 },
  { match: /\b(francia|france)\b/, legend: 'Olivier Giroud', record: 57, xp: 4800 },
  { match: /\b(inglaterra|england)\b/, legend: 'Harry Kane', record: 69, xp: 5200 },
  { match: /\b(alemania|germany|deutschland)\b/, legend: 'Miroslav Klose', record: 71, xp: 5200 },
  { match: /\b(italia|italy)\b/, legend: 'Luigi Riva', record: 35, xp: 4000 },
  { match: /\b(paises bajos|holanda|netherlands)\b/, legend: 'Robin van Persie', record: 50, xp: 4500 },
  { match: /\b(belgica|belgium)\b/, legend: 'Romelu Lukaku', record: 85, xp: 5800 },
  { match: /\buruguay\b/, legend: 'Luis Suárez', record: 69, xp: 5200 },
  { match: /\bcolombia\b/, legend: 'Radamel Falcao', record: 36, xp: 4000 },
];

function resolveClubScoringRecord(clubName) {
  const n = normName(clubName);
  const hit = CLUB_TOP_SCORERS.find((x) => x.match.test(n));
  if (hit) return { ...hit, target: hit.record + 1 };
  return { legend: `la marca histórica de ${clubName || 'tu club'}`, record: 120, target: 121, xp: 4500, generic: true };
}

function resolveNtScoringRecord(ntName) {
  const n = normName(ntName);
  const hit = NT_TOP_SCORERS.find((x) => x.match.test(n));
  if (hit) return { ...hit, target: hit.record + 1 };
  return { legend: `la marca histórica de ${ntName || 'tu selección'}`, record: 60, target: 61, xp: 4500, generic: true };
}

const POTY_SLOTS = ['world', 'europe', 'south_america', 'asia'];

function collectIndividualAwardCounts(state, snapshot) {
  const pid = snapshot?.player?.id;
  const byAward = { world: new Set(), europe: new Set(), south_america: new Set(), asia: new Set() };
  for (const w of state?.awards?.potyWins || []) {
    if (!w?.year) continue;
    const key = w.award || POTY_SLOTS[w.slot] || 'world';
    (byAward[key] ||= new Set()).add(w.year);
  }
  const liveList = Array.isArray(snapshot?.playerOfYear) ? snapshot.playerOfYear : [];
  for (let i = 0; i < liveList.length; i++) {
    const entry = liveList[i];
    if (!entry?.year || pid == null || entry.podium?.[0]?.id !== pid) continue;
    const slot = Number.isInteger(entry.slot) ? entry.slot : i;
    const key = entry.award || POTY_SLOTS[slot] || 'world';
    (byAward[key] ||= new Set()).add(entry.year);
  }
  return {
    world: byAward.world.size,
    europe: byAward.europe.size,
    south_america: byAward.south_america.size,
    asia: byAward.asia.size,
  };
}

function computeCareerMetrics(state, snapshot) {
  const clubName = snapshot?.club?.name || '';
  const clubRef = snapshot?.club?.ref;
  const ntName = snapshot?.nationalTeam?.name || '';
  const curSeasonKey = snapshot?.season && clubRef != null ? `${snapshot.season}|${clubRef}` : null;

  // Totales acumulados por club desde temporadas archivadas + temporada en curso si no archivada aún.
  let clubAppsSum = 0, clubGoalsSum = 0, clubAssistsSum = 0;
  let currentClubApps = 0, currentClubGoals = 0, currentClubAssists = 0;
  const curClubNorm = normName(clubName);

  for (const [key, s] of Object.entries(state?.seasons || {})) {
    const a = Number(s?.stats?.apps) || 0;
    const g = Number(s?.stats?.goals) || 0;
    const as = Number(s?.stats?.assists) || 0;
    clubAppsSum += a;
    clubGoalsSum += g;
    clubAssistsSum += as;
    const sClubRef = key.includes('|') ? Number(key.split('|')[1]) : null;
    if ((clubRef != null && sClubRef === clubRef) || (curClubNorm && normName(s?.club) === curClubNorm)) {
      currentClubApps += a;
      currentClubGoals += g;
      currentClubAssists += as;
    }
  }
  if (curSeasonKey && !state?.seasons?.[curSeasonKey] && snapshot?.stats?.total) {
    const liveA = Number(snapshot.stats.total.apps) || 0;
    const liveG = Number(snapshot.stats.total.goals) || 0;
    const liveAs = Number(snapshot.stats.total.assists) || 0;
    clubAppsSum += liveA; clubGoalsSum += liveG; clubAssistsSum += liveAs;
    currentClubApps += liveA; currentClubGoals += liveG; currentClubAssists += liveAs;
  }

  // Totales selección nacional desde nationalSeasons (+ snapshot si falta temporada actual)
  let ntAppsSum = 0, ntGoalsSum = 0, ntAssistsSum = 0;
  for (const ns of Object.values(state?.nationalSeasons || {})) {
    ntAppsSum += Number(ns?.stats?.apps) || 0;
    ntGoalsSum += Number(ns?.stats?.goals) || 0;
    ntAssistsSum += Number(ns?.stats?.assists) || 0;
  }
  const curNtKey = snapshot?.season ? String(snapshot.season) : null;
  if (curNtKey && !state?.nationalSeasons?.[curNtKey] && snapshot?.nationalTeam?.stats) {
    ntAppsSum += Number(snapshot.nationalTeam.stats.apps) || 0;
    ntGoalsSum += Number(snapshot.nationalTeam.stats.goals) || 0;
    ntAssistsSum += Number(snapshot.nationalTeam.stats.assists) || 0;
  }

  // El bloque binario careerRecords de BL00000001 incluye partidos jugados antes de empezar la app si los hubiera.
  const rec = snapshot?.player?.careerRecords;
  const ntRec = rec?.international;
  const ntApps = Math.max(ntAppsSum, Number(ntRec?.apps) || 0);
  const ntGoals = Math.max(ntGoalsSum, Number(ntRec?.goals) || 0);
  const ntAssists = Math.max(ntAssistsSum, Number(ntRec?.assists) || 0);

  const combinedApps = Math.max(clubAppsSum + ntAppsSum, Number(rec?.combinedTotals?.apps) || 0);
  const combinedGoals = Math.max(clubGoalsSum + ntGoalsSum, Number(rec?.combinedTotals?.goals) || 0);
  const combinedAssists = Math.max(clubAssistsSum + ntAssistsSum, Number(rec?.combinedTotals?.assists) || 0);

  // Si todo el historial de carrera viene de un único club (sin traspaso previo), también usamos clubTotals como suelo seguro.
  const distinctArchiveClubs = new Set(Object.values(state?.seasons || {}).map((x) => normName(x?.club)).filter(Boolean));
  if (distinctArchiveClubs.size <= 1 && rec?.clubTotals) {
    currentClubApps = Math.max(currentClubApps, Number(rec.clubTotals.apps) || 0);
    currentClubGoals = Math.max(currentClubGoals, Number(rec.clubTotals.goals) || 0);
    currentClubAssists = Math.max(currentClubAssists, Number(rec.clubTotals.assists) || 0);
  }

  // Trofeos oficiales deduplicados (club + selección)
  const trophyKeys = new Set();
  let worldCups = 0;
  let continentalClubCups = 0;
  let continentalNtCups = 0;
  let leagueTitles = 0;

  const registerTrophy = (comp, seasonLabel, kind = null, isNational = false) => {
    const c = String(comp || '').trim();
    if (!c) return;
    const low = c.toLowerCase();
    const s = String(seasonLabel || '').trim();
    const key = `${low}|${s}`;
    if (trophyKeys.has(key)) return;
    trophyKeys.add(key);
    if (kind === 'league') leagueTitles++;
    if (/world\s*cup|copa\s*del\s*mundo|mundial|coupe\s*du\s*monde/.test(low) && !/club/.test(low)) worldCups++;
    if (/champions\s*league|libertadores/.test(low) && !isNational) continentalClubCups++;
    if (/copa\s*am[eé]rica|uefa\s*euro|eurocopa|africa\s*cup|afcon|asian\s*cup/.test(low)) continentalNtCups++;
  };

  for (const s of Object.values(state?.seasons || {})) {
    for (const t of s?.trophies || []) registerTrophy(t?.competition, s.season, t?.kind, false);
  }
  for (const t of snapshot?.trophies || []) {
    if (!t?.isNational) registerTrophy(t?.competition, snapshot?.season, t?.kind, false);
  }
  for (const ns of Object.values(state?.nationalSeasons || {})) {
    for (const t of ns?.trophies || []) registerTrophy(t?.competition, t?.season || ns.season, t?.kind, true);
  }
  for (const t of snapshot?.nationalTeam?.trophies || []) {
    registerTrophy(t?.competition, t?.season || snapshot?.season, t?.kind, true);
  }

  const awards = collectIndividualAwardCounts(state, snapshot);

  return {
    clubName,
    clubRef,
    ntName,
    combinedApps,
    combinedGoals,
    combinedAssists,
    combinedGA: combinedGoals + combinedAssists,
    currentClubApps,
    currentClubGoals,
    currentClubAssists,
    ntApps,
    ntGoals,
    ntAssists,
    totalTrophies: trophyKeys.size,
    worldCups,
    continentalClubCups,
    continentalNtCups,
    leagueTitles,
    awards,
  };
}

function buildCareerRecordsCatalog(state, snapshot, savedRecords = {}) {
  const m = computeCareerMetrics(state, snapshot);
  const clubRec = resolveClubScoringRecord(m.clubName);
  const ntRec = resolveNtScoringRecord(m.ntName);
  const clubIdKey = m.clubRef != null ? String(m.clubRef) : normName(m.clubName) || 'club';
  const clubRecordId = `r:club_top_scorer:${clubIdKey}`;
  const ntIdKey = normName(m.ntName) || 'nt';
  const ntRecordId = `r:nt_top_scorer:${ntIdKey}`;

  const defs = [
    // --- Míticos (9,000 - 15,000 XP) ---
    {
      id: 'r:goat',
      title: 'GOAT',
      tier: 'mythic',
      category: 'premios',
      description: 'Supera a Leo Messi (8) conquistando 9 Balones de Oro en tu carrera.',
      target: 9,
      current: m.awards.world,
      unit: 'Balones de Oro',
      xpReward: 15000,
      affectionDelta: 5,
    },
    {
      id: 'r:cr7_900',
      title: 'El Bicho',
      tier: 'mythic',
      category: 'goles',
      description: 'Supera la barrera histórica de Cristiano Ronaldo (900) marcando 901 goles oficiales.',
      target: 901,
      current: m.combinedGoals,
      unit: 'goles',
      xpReward: 12000,
      affectionDelta: 5,
    },
    {
      id: 'r:museo_25',
      title: 'Museo Viviente',
      tier: 'mythic',
      category: 'palmares',
      description: 'Alcanza los 25 títulos oficiales entre clubes y selección.',
      target: 25,
      current: m.totalTrophies,
      unit: 'títulos',
      xpReward: 10000,
      affectionDelta: 5,
    },
    {
      id: 'r:world_cup',
      title: 'Tocar el Cielo',
      tier: 'mythic',
      category: 'palmares',
      description: `Conquista la Copa del Mundo con ${m.ntName || 'tu selección'}.`,
      target: 1,
      current: m.worldCups,
      unit: 'Mundial',
      xpReward: 8000,
      affectionDelta: 5,
    },

    // --- Legendarios (4,000 - 7,500 XP) ---
    {
      id: 'r:olympus_5',
      title: 'Olimpo Dorado',
      tier: 'legendary',
      category: 'premios',
      description: 'Gana 5 Balones de Oro (Mejor futbolista del mundo) en tu carrera.',
      target: 5,
      current: m.awards.world,
      unit: 'Balones de Oro',
      xpReward: 7500,
      affectionDelta: 4,
    },
    {
      id: clubRecordId,
      title: `Leyenda de ${m.clubName || 'tu club'}`,
      tier: 'legendary',
      category: 'club',
      description: clubRec.generic
        ? `Supera ${clubRec.legend} (${clubRec.record} goles) vistiendo la camiseta de ${m.clubName || 'tu club'}.`
        : `Supera a ${clubRec.legend} (${clubRec.record} goles) como máximo goleador histórico de ${m.clubName}.`,
      target: clubRec.target,
      current: m.currentClubGoals,
      unit: `goles en ${m.clubName || 'club'}`,
      xpReward: clubRec.xp,
      affectionDelta: 4,
    },
    {
      id: 'r:king_of_europe',
      title: 'Rey de Europa',
      tier: 'legendary',
      category: 'premios',
      description: 'Supera a Cristiano Ronaldo (3) ganando 4 premios al Mejor Futbolista de Europa.',
      target: 4,
      current: m.awards.europe,
      unit: 'premios Europa',
      xpReward: 6000,
      affectionDelta: 4,
    },
    {
      id: 'r:goals_500',
      title: 'Medio Millar',
      tier: 'legendary',
      category: 'goles',
      description: 'Alcanza los 500 goles oficiales sumando clubes y selección.',
      target: 500,
      current: m.combinedGoals,
      unit: 'goles',
      xpReward: 6000,
      affectionDelta: 4,
    },
    {
      id: 'r:caps_700',
      title: 'Incombustible',
      tier: 'legendary',
      category: 'trayectoria',
      description: 'Disputa 700 partidos oficiales a lo largo de toda tu carrera.',
      target: 700,
      current: m.combinedApps,
      unit: 'partidos',
      xpReward: 5500,
      affectionDelta: 4,
    },
    {
      id: 'r:assists_250',
      title: 'Visión Total',
      tier: 'legendary',
      category: 'goles',
      description: 'Firma 250 asistencias oficiales en toda tu carrera.',
      target: 250,
      current: m.combinedAssists,
      unit: 'asistencias',
      xpReward: 5000,
      affectionDelta: 4,
    },
    {
      id: 'r:orejona',
      title: 'Señor de las Noches Mágicas',
      tier: 'legendary',
      category: 'palmares',
      description: 'Levanta una UEFA Champions League o una Copa Libertadores.',
      target: 1,
      current: m.continentalClubCups,
      unit: 'título continental',
      xpReward: 5000,
      affectionDelta: 4,
    },
    ...(m.ntName ? [{
      id: ntRecordId,
      title: `Héroe de ${m.ntName}`,
      tier: 'legendary',
      category: 'seleccion',
      description: ntRec.generic
        ? `Supera ${ntRec.legend} (${ntRec.record} goles) con ${m.ntName}.`
        : `Supera a ${ntRec.legend} (${ntRec.record} goles) como máximo goleador histórico de ${m.ntName}.`,
      target: ntRec.target,
      current: m.ntGoals,
      unit: `goles con ${m.ntName}`,
      xpReward: ntRec.xp,
      affectionDelta: 4,
    }] : []),
    {
      id: 'r:golden_boy_first',
      title: 'El Dorado',
      tier: 'legendary',
      category: 'premios',
      description: 'Conquista tu primer Balón de Oro (Mejor futbolista del mundo).',
      target: 1,
      current: m.awards.world,
      unit: 'Balón de Oro',
      xpReward: 4500,
      affectionDelta: 4,
    },

    // --- Épicos (1,500 - 3,000 XP) ---
    {
      id: 'r:goals_250',
      title: 'Máquina Imparable',
      tier: 'epic',
      category: 'goles',
      description: 'Alcanza los 250 goles oficiales en tu carrera.',
      target: 250,
      current: m.combinedGoals,
      unit: 'goles',
      xpReward: 3000,
      affectionDelta: 3,
    },
    {
      id: 'r:double_threat',
      title: 'Doble Amenaza',
      tier: 'epic',
      category: 'goles',
      description: 'Supera las 250 participaciones directas de gol (goles + asistencias).',
      target: 250,
      current: m.combinedGA,
      unit: 'G+A',
      xpReward: 2800,
      affectionDelta: 3,
    },
    {
      id: 'r:silverware_10',
      title: 'Coleccionista de Plata',
      tier: 'epic',
      category: 'palmares',
      description: 'Conquista 10 títulos oficiales en tu carrera.',
      target: 10,
      current: m.totalTrophies,
      unit: 'títulos',
      xpReward: 2500,
      affectionDelta: 3,
    },
    {
      id: 'r:prince_europe',
      title: 'Príncipe de Europa',
      tier: 'epic',
      category: 'premios',
      description: 'Gana el premio al Mejor Futbolista de Europa de la UEFA.',
      target: 1,
      current: m.awards.europe,
      unit: 'premio Europa',
      xpReward: 2000,
      affectionDelta: 3,
    },
    {
      id: 'r:assists_100',
      title: 'Arquitecto del Juego',
      tier: 'epic',
      category: 'goles',
      description: 'Reparte 100 asistencias oficiales a lo largo de tu carrera.',
      target: 100,
      current: m.combinedAssists,
      unit: 'asistencias',
      xpReward: 2000,
      affectionDelta: 2,
    },
    {
      id: 'r:caps_300',
      title: 'Centenario de Élite',
      tier: 'epic',
      category: 'trayectoria',
      description: 'Alcanza los 300 partidos oficiales entre club y selección.',
      target: 300,
      current: m.combinedApps,
      unit: 'partidos',
      xpReward: 2000,
      affectionDelta: 2,
    },
    {
      id: 'r:goals_100',
      title: 'Club de los 100',
      tier: 'epic',
      category: 'goles',
      description: 'Llega a 100 goles oficiales en tu carrera.',
      target: 100,
      current: m.combinedGoals,
      unit: 'goles',
      xpReward: 1500,
      affectionDelta: 2,
    },
  ];

  // Conservar también cualquier récord de un club/selección anterior ya completado.
  const activeIds = new Set(defs.map((d) => d.id));
  for (const [id, prev] of Object.entries(savedRecords || {})) {
    if (!activeIds.has(id) && prev?.status === 'completed') {
      defs.push({ ...prev, archivedClubRecord: true });
    }
  }

  return {
    metrics: m,
    records: defs.map((d) => {
      const saved = savedRecords?.[d.id];
      const doneBefore = saved?.status === 'completed';
      const cur = doneBefore ? Math.max(Number(d.current) || 0, Number(d.target) || 0) : (Number(d.current) || 0);
      const tgt = Math.max(1, Number(d.target) || 1);
      const met = doneBefore || cur >= tgt;
      return {
        ...d,
        scope: 'record',
        period: 'Carrera',
        current: cur,
        progressPct: met ? 100 : Math.min(99, Math.round((cur / tgt) * 100)),
        status: met ? 'completed' : 'active',
        resolvedAt: saved?.resolvedAt || null,
        headline: saved?.headline || null,
      };
    }),
  };
}

module.exports = {
  buildCareerRecordsCatalog,
  computeCareerMetrics,
  resolveClubScoringRecord,
  resolveNtScoringRecord,
};
