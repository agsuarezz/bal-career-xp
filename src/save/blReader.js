'use strict';
// Lecture d'une sauvegarde Become a Legend (BL00000000) de PES 2021 / Football Life.
// Offsets établis par rétro-ingénierie ; identiques en vanilla et en Football Life 2026/2027. Une sauvegarde agrandie
// par des modules Lua (FL Mod Studio) a ses tables ailleurs : src/save/layout.js les retrouve, et les lecteurs prennent
// ses places (L) ; les écarts à la fiche du joueur restent les mêmes.

const fs = require('fs');
const { decryptSave } = require('./pesCrypt');
const { readPlayerProfile } = require('./playerProfile');
const { readPhase } = require('./formations');
const { readTraining } = require('./training');
const { saveLayout, plausibleId } = require('./layout');

const TEAM_STRIDE = 0x690;      // bloc équipe : ref u32 à +0x50, nom à +0x54, sigle à +0x9A, stade à +0xA0
const ROSTER_OFFSET = 0x19C;    // effectif : paires [u32 numéro interne][u32 id joueur], 40 places au plus
const ROSTER_MAX = 40;
const SHIRTS_OFFSET = 0x2EA;    // numéros de maillot : 40 × u16LE parallèles au roster
const TACTICS_LINEUP = 544;     // ordre du onze de départ (slots de l'effectif, u8 × 40) depuis rec (= coach - 8)
const TACTICS_SET_PIECES = 584; // tireurs : coup franc long, court, n°2, corner G, corner D, penalty
const TACTICS_CAPTAIN = 593;    // capitaine (slot dans l'effectif ; 255 = aucun)
const TACTIC_A = 0x4B0;         // tactiques A et B du club (+0x4B0, +0x550) : 3 phases de 33 octets puis 61 octets de réglages
const COACH_TABLE = 0x133A38;   // nom de l'entraîneur de l'équipe 0 ; slot u32 à nom-8
const COACH_STRIDE = 0x258;
const COMP_TABLE = 0x1F1DFE;    // nom de la 1re compétition ; id u16 à nom-2
const COMP_STRIDE = 0x314;
const MATCH_TABLE = 0x329B08;    // 1er match (même numérotation que le jeu)
const MATCH_STRIDE = 0x254;
const MATCH_COUNT = 13001;
const PLAYER_REC = 0xB7E2C4;    // u32 id du joueur, nom à +8
const PLAYER_CLUB = 0xB7E3C0;   // ref d'équipe du club actuel ; ref de la sélection nationale juste après ;
                                // fin de contrat à +0x0C, salaire / 100 € à +0x30
const LAST_MATCH = 0xBE6388;    // compte rendu du dernier match joué : u32 numéro dans la table des matchs, puis date
const LAST_MATCH_SPAN = 0x2000; // compositions puis journal des buts (enregistrements de 40 octets)
const SLOTS_PER_SIDE = 17;      // 11 titulaires + 6 remplaçants
const CALENDAR = 0xA8D6CC;      // 365 cases d'un jour (0x2C4 octets) à partir du 1er janvier : u32 0xFFFFFFFF, u32, puis
const CALENDAR_DAY = 0x2C4;      // événements de 8 octets [u16 type][i16 param][date], type 0x3F = fin de liste
const CAREER_START_REC = 0x10C0078; // date de début de carrière à +4, id du joueur à +0x1C (vu sur les carrières vanilla en 1re saison)

const cstr = (buf, start, len) => {
  const b = buf.subarray(start, start + len);
  const end = b.indexOf(0);
  return b.subarray(0, end < 0 ? b.length : end).toString('utf8');
};
const pad = (n) => String(n).padStart(2, '0');

// Le jeu vanilla écrit beaucoup de noms en capitales (« M. DEPAY », « STADE DE REIMS »).
// On les remet en casse normale, en gardant les sigles (PSG, RC, OL…) et les particules en minuscules.
const ABBREVIATIONS = new Set(['AS', 'AC', 'OL', 'OM', 'US', 'AZ', 'AEK', 'AFC', 'CA', 'SE', 'EC', 'IF', 'IK', 'UD', 'CD', 'AD', 'AA', 'OGC', 'AJ', 'AJA', 'UE', 'CE', 'SL', 'UC', 'RB', 'WB', 'LB', 'CB', 'RN', 'II', 'III']);
const PARTICLES = new Set(['DE', 'DU', 'DES', 'LA', 'LE', 'LES', 'ET', 'DI', 'DA', 'DEL', 'DELLA', 'VAN', 'VON', 'DEN', 'DER', 'Y', 'E', 'D', 'L']);
function prettyName(raw) {
  const s = raw && raw.trim();
  if (!s || !/\p{Lu}/u.test(s) || /\p{Ll}/u.test(s)) return s;
  let prev = null;
  return s.replace(/[\p{L}.]+/gu, (word) => {
    const before = prev;
    prev = word;
    const letters = word.replace(/\./g, '');
    if (word.endsWith('.') && letters.length <= 2) return word;                   // initiale : « M. »
    // Particule en minuscule au milieu d'un nom (« Stade de Reims »), mais pas juste après
    // une initiale où elle commence le nom de famille (« M. Der Zakarian »).
    if (before && !before.endsWith('.') && PARTICLES.has(letters)) return word.toLowerCase();
    if (ABBREVIATIONS.has(letters) || (letters.length <= 3 && !/[AEIOUYÀ-ÖØ-Ý]/.test(letters))) return word;
    return word.charAt(0) + word.slice(1).toLowerCase();
  });
}

function readDescription(desc) {
  const parts = desc.toString('utf8').split(/[\0\n]+/).map((s) => s.trim()).filter(Boolean);
  const info = { slot: parts[0] || null };
  if (parts.length >= 4) {
    info.player = prettyName(parts[1]);
    const [club, ...league] = parts[2].split(' / ');
    info.club = prettyName(club);
    info.league = league.join(' / ');
    const [d, m, y] = parts[3].split('/').map(Number);
    if (y) info.date = `${y}-${pad(m)}-${pad(d)}`;
  }
  return info;
}

// Équipes d'une carrière créée sous Football Life 2026 / SmokePatch puis sauvegardée sous FL 2027 : quand l'ID a quitté
// Team.bin, le jeu écrit '\0' sur le 1er octet (+0x54, +0x9A, +0xA0) en laissant le reste de la chaîne (+0x55…) intact.
const LEGACY_PATCH_TEAMS = {
  164: ['Yokohama FC', 'YFC'], 165: ['Shonan Bellmare', 'SHN'], 167: ['Albirex Niigata', 'NGT'],
  204: ['Leicester City', 'LEI'], 210: ['SC Bastia', 'SCB'], 232: ['VfL Wolfsburg', 'WOL'],
  246: ['NAC Breda', 'NAC'], 253: ['FC Volendam', 'VOL'], 268: ['Real Zaragoza', 'ZAR'],
  302: ['Changchun Yatai', 'CCY'], 319: ['SSC Bari', 'BAR'], 328: ['Delfino Pescara', 'PES'],
  349: ['Heracles Almelo', 'HER'], 394: ['Sheffield Wednesday', 'SHW'], 405: ['Stade Malherbe Caen', 'SMC'],
  1528: ['Valenciennes FC', 'VA'], 1600: ['Spezia Calcio', 'SPE'], 1695: ['Wisła Kraków', 'WIS'],
  1746: ['CFR Cluj', 'CLJ'], 1924: ['Godoy Cruz', 'GOD'], 1925: ['CA San Martín SJ', 'CSM'],
  1989: ['Antalyaspor', 'ANT'], 1996: ['Kayserispor', 'KYS'], 2178: ['APOEL Nicosia', 'APO'],
  2188: ['SD Huesca', 'HUE'], 2218: ['Deportivo Táchira', 'DEP'], 2360: ['Unión Española', 'UE'],
  2543: ['Deportes Iquique', 'IQU'], 2614: ['CD Tondela', 'TON'], 2616: ['CD Mirandés', 'MIR'],
  2652: ['Envigado FC', 'ENV'], 3099: ['FCV Dender', 'DEN'], 4115: ['Tampines Rovers', 'BSC'],
  4139: ['FC St. Pauli', 'STP'], 4171: ['Al Kuwait SC', 'SGF'], 4200: ['Amiens SC', 'ASC'],
  4225: ['AC Reggiana 1919', 'REG'], 4252: ['Cultural Leonesa', 'CDL'], 4941: ['BG Pathum United', 'BGP'],
  4959: ['Paysandu SC', 'PAY'], 5009: ['FC Heidenheim 1846', 'FCH'], 5086: ['Oxford United', 'OXF'],
  5148: ['Volta Redonda', 'VRE'], 5229: ['FC Fredericia', 'FCF'], 5235: ['Vejle Boldklub', 'VB'],
  5296: ['FC Sochi', 'SOC'], 5319: ['Livingston FC', 'LIV'], 5376: ['Union Magdalena', 'UMG'],
  5573: ['Ferroviário AC', 'AFE'], 5652: ['Fatih Karagümrük', 'KAR'], 5909: ['Amazonas FC', 'AMA'],
  5912: ['Daejeon Hana Citizen', 'DJO'], 5954: ['Avs Futebol SAD', 'AVS'], 6044: ['Thep Xanh Nam Dinh FC', 'EBS'],
  6052: ['Timor-Leste', 'TLS'], 65817: ['Pohang Steelers', 'POH'], 68179: ['Muangthong United FC', 'ADS'],
  70923: ['Air Force Club', 'MAG'], 70924: ['Al Wasl FC', 'WAS'], 71311: ['Kaya FC-Iloilo', 'KAY'],
};

function readTeams(d, L) {
  const teams = new Map();
  const maxTeams = L?.coach ? Math.min(4096, Math.floor((L.coach - 8) / TEAM_STRIDE)) : Math.min(750, Math.ceil(d.length / TEAM_STRIDE));
  for (let k = 0; k < maxTeams; k++) {
    const o = TEAM_STRIDE * k;
    if (o + 0x9A > d.length) break;
    const ref = d.readUInt32LE(o + 0x50);
    if ((ref & 0x3FFF) !== k || !(ref >>> 14)) continue;
    const id = ref >>> 14;
    const legacy = (d[o + 0x54] === 0 || d[o + 0x54] === 0xFF) ? LEGACY_PATCH_TEAMS[id] : null;
    if ((d[o + 0x54] === 0 || d[o + 0x54] === 0xFF) && !legacy) continue;
    const rawName = legacy ? legacy[0] : prettyName(cstr(d, o + 0x54, 0x46));
    const rawShort = legacy ? legacy[1] : (cstr(d, o + 0x9A, 4) || null);
    const team = {
      ref,
      id,
      slot: ref & 0x3FFF,
      name: rawName,
      short: rawShort,
      stadium: cstr(d, o + 0xA0, 0x80) || null,
      coach: null,
    };
    // Écusson importé par l'option file : numéro du fichier TEMBLEM de la sauvegarde (0xFFFF = aucun).
    const slot = d.readUInt16LE(o + 0x2E8);
    team.emblemSlot = slot === 0xFFFF ? null : slot;
    team.roster = [];
    team.shirts = {};
    team.captainId = null;
    team.penaltyTakerId = null;
    team.freeKickTakerId = null;
    team.setPieces = null;
    team.startingXiIds = [];
    for (let r = 0; r < ROSTER_MAX; r++) {
      const e = o + ROSTER_OFFSET + 8 * r;
      const rSlot = d.readUInt32LE(e) & 0xFFFF, pid = d.readUInt32LE(e + 4);
      if (rSlot === 0xFFFF || !plausibleId(pid)) break;
      team.roster.push(pid);
      const shirt = o + SHIRTS_OFFSET + 2 * r + 2 <= d.length ? d.readUInt16LE(o + SHIRTS_OFFSET + 2 * r) : 0;
      if (shirt >= 1 && shirt <= 99) team.shirts[pid] = shirt;
    }
    team.index = k;
    // Formation de la tactique A (1re phase), celle du plan de jeu : voir formations.js.
    team.formation = readPhase(d, o + TACTIC_A);
    team.tactics = readTeamTactics(d, o + TACTIC_A);
    const c = L.coach == null ? -1 : L.coach + COACH_STRIDE * team.slot;
    if (c >= 8 && c + 0x40 < d.length && d.readUInt32LE(c - 8) === team.slot) {
      team.coach = prettyName(cstr(d, c, 0x40)) || null;
      const rec = c - 8;
      if (rec + COACH_STRIDE <= d.length) {
        const slotPid = (idx) => (idx < team.roster.length ? team.roster[idx] : null);
        team.captainId = slotPid(d[rec + TACTICS_CAPTAIN]);
        team.setPieces = {
          longFk: slotPid(d[rec + TACTICS_SET_PIECES]),
          shortFk: slotPid(d[rec + TACTICS_SET_PIECES + 1]),
          fk2: slotPid(d[rec + TACTICS_SET_PIECES + 2]),
          leftCorner: slotPid(d[rec + TACTICS_SET_PIECES + 3]),
          rightCorner: slotPid(d[rec + TACTICS_SET_PIECES + 4]),
          penalty: slotPid(d[rec + TACTICS_SET_PIECES + 5]),
        };
        team.penaltyTakerId = team.setPieces.penalty;
        team.freeKickTakerId = team.setPieces.shortFk || team.setPieces.longFk;
        const seenXi = new Set();
        for (let i = 0; i < ROSTER_MAX && team.startingXiIds.length < 11; i++) {
          const idx = d[rec + TACTICS_LINEUP + i];
          if (idx === 0xFF) break;
          const pid = slotPid(idx);
          if (pid && !seenXi.has(pid)) { seenXi.add(pid); team.startingXiIds.push(pid); }
        }
      }
    }
    teams.set(ref, team);
  }
  return teams;
}

function readCompetitions(d, L) {
  const comps = new Map();
  for (let o = L.comp ?? d.length; o < d.length && d[o] >= 0x20 && d[o] < 0xF8; o += COMP_STRIDE) {
    const id = d.readUInt16LE(o - 2);
    if (!comps.has(id)) comps.set(id, cstr(d, o, 0x46));
  }
  return comps;
}

// Logo de chaque compétition : numéro du fichier emblemLc du jeu (u16 à nom+0x7E).
function readCompetitionLogos(d, L) {
  const logos = new Map();
  for (let o = L.comp ?? d.length; o < d.length && d[o] >= 0x20 && d[o] < 0xF8; o += COMP_STRIDE) {
    const id = d.readUInt16LE(o - 2);
    if (!logos.has(id)) logos.set(id, d.readUInt16LE(o + 0x7E));
  }
  return logos;
}

function readLineup(d, o) {
  const out = [];
  for (let k = 0; k < SLOTS_PER_SIDE; k++) {
    const e = o + 16 * k;
    const slot = d.readUInt32LE(e), playerId = d.readUInt32LE(e + 4);
    if (slot === 0xFFFF || playerId === 0) continue;
    const events = d.readUInt32LE(e + 8), packed = d.readUInt32LE(e + 12);
    out.push({
      playerId,
      // Titulaire : bit 21. Les 11 premières places de la feuille de match ne sont pas toujours les titulaires
      // (vérifié sur 1 032 compositions : 11 titulaires à chaque fois avec ce bit, la moitié fausses avec les places).
      starter: ((packed >>> 21) & 1) === 1,
      // Poste joué dans ce match (bits 14-17) : 0 gardien, 1 défenseur central, 2 latéral, 3 milieu défensif,
      // 4 milieu central, 5 milieu latéral, 6 milieu offensif, 7 second attaquant, 8 ailier, 9 avant-centre.
      // Le côté (gauche, droite) n'est pas dans ce champ.
      pos: (packed >>> 14) & 0xF,
      minutes: packed & 0x7F,
      ratingRaw: (packed >>> 8) & 0x3F, // échelle encore à calibrer
      goals: events & 0xFF,
      assists: (events >>> 8) & 0xFF,
    });
  }
  return out;
}

function readMatches(d, teams, comps, L) {
  const matches = [];
  for (let i = 0; L.match != null && i < L.matchCount; i++) {
    const o = L.match + i * MATCH_STRIDE;
    if (o + MATCH_STRIDE > d.length) break;
    const year = d.readUInt16LE(o);
    if (year < 2000 || year > 2100) continue;
    // Compétition (16 bits bas) et journée (8 bits suivants) : le u32 juste AVANT la date. Lu autrefois en fin de fiche
    // (+0x250), c'est-à-dire celui du match suivant : une journée sur deux héritait d'un match de la précédente.
    const comp = d.readUInt32LE(o - 4);
    const homeRef = d.readUInt32LE(o + 0x0C), awayRef = d.readUInt32LE(o + 0x10);
    const teamOf = (ref) => teams.get(ref) || { ref, id: ref >>> 14, slot: ref & 0x3FFF, name: null, coach: null };
    const m = {
      key: i,
      date: `${year}-${pad(d[o + 2])}-${pad(d[o + 3])}`,
      hour: d.readUInt32LE(o + 8),
      competitionId: comp & 0xFFFF,
      competition: comps.get(comp & 0xFFFF) || null,
      round: (comp >>> 16) & 0xFF,
      home: teamOf(homeRef),
      away: teamOf(awayRef),
    };
    // Match joué = compositions enregistrées des deux côtés. Le bit 30 du champ compétition, utilisé avant,
    // n'est pas fiable : absent sur des matchs joués (matchs aller des barrages de Ligue des champions) et
    // présent sur des matchs retour encore à jouer (lus alors comme des 0-0 sans joueurs).
    const homeLineup = readLineup(d, o + 0x1C), awayLineup = readLineup(d, o + 0x1C + 16 * SLOTS_PER_SIDE);
    m.played = homeLineup.length >= 7 && awayLineup.length >= 7;
    if (m.played) {
      // 0x14/0x17 = goles 90 min, 0x15/0x18 = goles prórroga, 0x16/0x19 = tanda de penaltis.
      m.score = [d[o + 0x14] + d[o + 0x15], d[o + 0x17] + d[o + 0x18]];
      const penH = d[o + 0x16], penA = d[o + 0x19];
      if (penH || penA) m.penalties = [penH, penA];
      m.homeLineup = homeLineup;
      m.awayLineup = awayLineup;
    }
    matches.push(m);
  }
  matches.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.hour - b.hour));
  return matches;
}

// Matchs d'une compétition entre ses vraies équipes. La sauvegarde contient parfois un
// enregistrement isolé qui porte l'identifiant du championnat avec deux équipes étrangères
// (ex. Levante en Ligue 1) : on ne garde que les équipes présentes dans au moins la moitié
// des matchs de l'équipe la plus présente.
function competitionMatches(matches, competitionId) {
  const ms = matches.filter((m) => m.competitionId === competitionId);
  const count = new Map();
  for (const m of ms) for (const t of [m.home.ref, m.away.ref]) count.set(t, (count.get(t) || 0) + 1);
  const max = Math.max(0, ...count.values());
  return ms.filter((m) => count.get(m.home.ref) * 2 >= max && count.get(m.away.ref) * 2 >= max);
}

function leagueTable(matches, competitionId) {
  const rows = new Map();
  const row = (team) => {
    if (!rows.has(team.ref)) rows.set(team.ref, { ref: team.ref, team: team.name, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, form: [] });
    return rows.get(team.ref);
  };
  for (const m of competitionMatches(matches, competitionId)) {
    row(m.home); row(m.away);
    if (!m.played) continue;
    for (const [team, gf, ga] of [[m.home, m.score[0], m.score[1]], [m.away, m.score[1], m.score[0]]]) {
      const r = row(team);
      r.p++; r.gf += gf; r.ga += ga;
      if (gf > ga) { r.w++; r.pts += 3; r.form.push('V'); }
      else if (gf === ga) { r.d++; r.pts += 1; r.form.push('N'); }
      else { r.l++; r.form.push('D'); }
    }
  }
  const table = [...rows.values()].sort((a, b) =>
    b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || String(a.team).localeCompare(String(b.team)));
  table.forEach((r, i) => { r.pos = i + 1; r.form = r.form.slice(-5); });
  return table;
}

// Classement des buteurs par identifiant (les noms des autres joueurs ne sont pas dans la sauvegarde).
function scorers(matches, competitionId) {
  const goals = new Map();
  for (const m of competitionMatches(matches, competitionId)) {
    if (!m.played) continue;
    for (const [team, lineup] of [[m.home, m.homeLineup], [m.away, m.awayLineup]]) {
      for (const e of lineup) {
        if (!e.goals) continue;
        const g = goals.get(e.playerId) || { playerId: e.playerId, team: team.name, goals: 0 };
        g.goals += e.goals;
        g.team = team.name;
        goals.set(e.playerId, g);
      }
    }
  }
  return [...goals.values()].sort((a, b) => b.goals - a.goals);
}

// Journal des buts du dernier match joué (le jeu n'en garde qu'un). Enregistrement de 40 octets :
// u32 ?, u32 minute, u32 ?, u32 type, u32 slot+u32 id du buteur, u32 slot+u32 id du passeur (0xFFFF/0 si aucun),
// f32 distance du tir en mètres, u32 drapeaux.
function readLastMatchEvents(d, L) {
  const LAST = L.player + (LAST_MATCH - PLAYER_REC);
  if (LAST + LAST_MATCH_SPAN > d.length) return null;
  const matchKey = d.readUInt32LE(LAST);
  const year = d.readUInt16LE(LAST + 4);
  if (matchKey >= L.matchCount || year < 2000 || year > 2100) return null;
  const goals = [];
  for (let o = LAST + 8; o + 40 <= LAST + LAST_MATCH_SPAN; o += 4) {
    const [first, minute, third, type, sSlot, sId, aSlot, aId] = [0, 4, 8, 12, 16, 20, 24, 28].map((k) => d.readUInt32LE(o + k));
    const distance = d.readFloatLE(o + 32);
    if (first > 1 || minute > 130 || third > 5 || type > 15) continue;
    if (sSlot < 0x900 || sSlot > 0x2FFF || sId < 1000 || sId > 1000000) continue;
    const noAssist = aSlot === 0xFFFF && aId === 0;
    if (!noAssist && (aSlot < 0x900 || aSlot > 0x2FFF || aId < 1000 || aId > 1000000)) continue;
    if (!(distance > 0.3 && distance < 80)) continue;
    goals.push({ minute, scorerId: sId, assistId: noAssist ? null : aId, distance: Math.round(distance), type });
    o += 36; // enregistrement suivant
  }
  goals.sort((a, b) => a.minute - b.minute);
  return { matchKey, goals };
}

// Parcours du joueur avant la saison en cours : premier club, club précédent, date d'arrivée,
// et débuts (en club puis en sélection). Enregistrements de débuts tous les 0x30 octets :
// u32 type (0 club, 2 sélection), u32 année, u32 mois, u32 compétition, u32 équipe, u32 adversaire.
function readDate(d, o) {
  const y = d.readUInt16LE(o), m = d[o + 2], day = d[o + 3];
  return y > 2000 && y < 2100 && m >= 1 && m <= 12 && day >= 1 && day <= 31 ? `${y}-${pad(m)}-${pad(day)}` : null;
}

function readPlayerHistory(d, teams, comps, PC = PLAYER_CLUB) {
  const team = (ref) => (ref === 0xFFFFFFFF ? null : teams.get(ref)?.name || null);
  const year = d.readUInt16LE(PC + 0x3C);
  const history = {
    firstClub: team(d.readUInt32LE(PC + 0x38)),
    previousClub: team(d.readUInt32LE(PC + 0x34)),
    joinedClub: year > 2000 && year < 2100 ? `${year}-${pad(d[PC + 0x3E])}-${pad(d[PC + 0x3F])}` : null,
    debuts: [],
  };
  for (let o = PC + 0x70; o <= PC + 0xA0; o += 0x30) {
    const kind = d.readUInt32LE(o), y = d.readUInt32LE(o + 4), m = d.readUInt32LE(o + 8);
    if ((kind !== 0 && kind !== 2) || y < 2000 || y > 2100 || m < 1 || m > 12) continue;
    history.debuts.push({
      kind: kind === 0 ? 'club' : 'national_team',
      date: `${y}-${pad(m)}`,
      competition: comps.get(d.readUInt32LE(o + 12)) || null,
      team: team(d.readUInt32LE(o + 16)),
      opponent: team(d.readUInt32LE(o + 20)),
    });
  }
  return history;
}

const CLUB_REC_OFFSET = 0x3AC;
const CLUB_REC_STRIDE = 0x30;
const CLUB_REC_MAX = 16;
const NT_REC_OFFSET = 0xEEC;

function decodeRecordStats(d, o) {
  const w2 = d.readUInt32LE(o + 8);
  const w3 = d.readUInt32LE(o + 12);
  const w4 = d.readUInt32LE(o + 16);
  const apps = w2 & 0xFFF;
  const goals = (w2 >>> 12) & 0xFFF;
  const assists = (w4 >>> 12) & 0xFFF;
  const avgRating = apps > 0 && w3 > 0 ? Math.round(w3 / apps) / 10 : null;
  return { apps, goals, assists, ratingSumX10: w3, avgRating };
}

function readCareerRecords(d, teams, P) {
  if (P + NT_REC_OFFSET + 0x20 > d.length) return null;
  const clubs = [];
  for (let i = 0; i < CLUB_REC_MAX; i++) {
    const o = P + CLUB_REC_OFFSET + i * CLUB_REC_STRIDE;
    if (o + CLUB_REC_STRIDE > d.length) break;
    const clubRef = d.readUInt32LE(o);
    if (clubRef === 0xFFFFFFFF || clubRef === 0) break;
    const stats = decodeRecordStats(d, o);
    const startYearRaw = d.readUInt16LE(o + 20) & 0x7FF;
    const startYear = startYearRaw >= 2000 && startYearRaw <= 2100 ? startYearRaw : null;
    const startMonth = d[o + 0x2C] >= 1 && d[o + 0x2C] <= 12 ? d[o + 0x2C] : null;
    const endMonth = d[o + 0x2D] >= 1 && d[o + 0x2D] <= 12 ? d[o + 0x2D] : null;
    const clubName = teams.get(clubRef)?.name || null;
    clubs.push({ clubRef, name: clubName, startYear, startMonth, endMonth, ...stats });
  }
  let international = null;
  const ntRef = d.readUInt32LE(P + NT_REC_OFFSET);
  if (ntRef !== 0xFFFFFFFF && ntRef !== 0) {
    international = {
      teamRef: ntRef,
      name: teams.get(ntRef)?.name || null,
      ...decodeRecordStats(d, P + NT_REC_OFFSET),
    };
  }
  const sumGroup = (list) => {
    let apps = 0, goals = 0, assists = 0, ratingSumX10 = 0;
    for (const r of list) { apps += r.apps; goals += r.goals; assists += r.assists; ratingSumX10 += r.ratingSumX10 || 0; }
    return { apps, goals, assists, avgRating: apps > 0 && ratingSumX10 > 0 ? Math.round(ratingSumX10 / apps) / 10 : null };
  };
  const clubTotals = sumGroup(clubs);
  const combinedTotals = sumGroup(international ? [...clubs, international] : clubs);
  return { clubs, international, clubTotals, combinedTotals };
}

// Offres de contrat reçues par le joueur. La table n'a pas d'adresse fixe (vers 0x1217D8D en vanilla, 0x1282C02 en
// Football Life) : elle suit OFFER_MARKER, premier enregistrement à marqueur + 0x10.
// Enregistrements de 0x30 octets : u16 numéro à +0 (0xFFFF = emplacement libre : le jeu ignore ou efface l'offre),
// u32 ref du club à +4, état à +8 (1 = offre faite au joueur ; 2 = close ; 3 = acceptée, « Contrat planifié » dans le
// jeu : vu pour le Paris FC accepté le dernier jour du mercato, le 31/08/2021), u32 clé de
// carrière à +0x1C, id du joueur à +0x20, salaire / 100 € à +0x24, valeur de transfert du joueur / 100 € à +0x28
// (la même pour tous les clubs), fin du contrat proposé à +0x2C.
// Offres et négociations entre clubs partagent une suite de numéros : le jeu prend le plus petit numéro libre
// (Barry : négo Middlesbrough 0, offre 1, négo Heerenveen 2, offre 4…).
// L'offre d'un autre club n'est affichée par le jeu que si elle a aussi sa négociation (effacée à la fermeture du
// mercato, comme pour Nantes chez Augustin le 03/01/2021) et son bloc de date limite (voir DEADLINES). Une prolongation
// (offre du club actuel) n'a ni l'une ni l'autre ; acceptée, elle disparaît de la table. Acceptée hors mercato
// (Leeds pour Barry), une offre de transfert garde l'état 1 : cette acceptation-là ne se lit pas, seul le transfert
// se voit, au changement de club.
const OFFER_STRIDE = 0x30;
const OFFER_MARKER = Buffer.concat([Buffer.from('74450700', 'hex'), Buffer.alloc(12)]);
const OFFER_MAX = 40;
const OFFER_SEARCH_FROM = 0x1000000;
// Négociations entre clubs : 0xD5B8 octets après la ref du club de la 1re offre, enregistrements de 0x3C :
// u16 numéro à +4, ref du club acheteur à +8, ref du club vendeur à +0x20, id du joueur à +0x28.
const NEGO_FROM_OFFERS = 0xD5B8;
const NEGO_SIZE = 0x3C;
const NEGO_MAX = 64;
// Dates limites des offres d'autres clubs : 0x57F70 octets après le marqueur, 20 blocs de 100 octets
// [00][N][ff ff] puis 8 lignes de 12 octets [u16 numéro d'offre][01][x][date d'arrivée][date limite].
// La date limite est la fermeture du mercato en cours, ou du suivant pour une offre reçue hors mercato
// (Forest le 09/09/2020 : 31/01/2021). Vérifié en jeu le 16/10/2026 : une offre créée n'apparaît qu'avec ce bloc.
const DEADLINES = 0x57F70;
const DEADLINE_BLOCK = 100;
const DEADLINE_BLOCKS = 20;

function readOffers(d, teams, playerId, clubRef, from = OFFER_SEARCH_FROM) {
  const m = d.indexOf(OFFER_MARKER, from);
  if (m < 0) return [];
  const negotiating = new Set();
  for (let k = 0; k < NEGO_MAX; k++) {
    const o = m + 0x14 + NEGO_FROM_OFFERS + k * NEGO_SIZE;
    if (o + NEGO_SIZE > d.length) break;
    if (d.readUInt16LE(o + 4) !== 0xFFFF && d.readUInt32LE(o + 0x28) === playerId) negotiating.add(d.readUInt32LE(o + 8));
  }
  const deadlines = new Map();
  for (let b = 0; b < DEADLINE_BLOCKS; b++) {
    const o = m + DEADLINES + b * DEADLINE_BLOCK;
    if (o + DEADLINE_BLOCK > d.length || d[o] !== 0 || d[o + 2] !== 0xFF || d[o + 3] !== 0xFF) break;
    for (let k = 0; k < 8; k++) {
      const r = o + 4 + k * 12, id = d.readUInt16LE(r);
      if (id !== 0xFFFF && d[r + 2] === 1) deadlines.set(id, { receivedOn: readDate(d, r + 4), deadline: readDate(d, r + 8), dossier: d[o + 1] });
    }
  }
  const offers = [];
  for (let k = 0; k < OFFER_MAX; k++) {
    const o = m + 0x10 + k * OFFER_STRIDE;
    if (o + OFFER_STRIDE > d.length) break;
    const ref = d.readUInt32LE(o + 4);
    if (ref !== 0xFFFFFFFF && !teams.has(ref)) break; // fin de la table
    const id = d.readUInt16LE(o);
    if (id === 0xFFFF || ref === 0xFFFFFFFF || d.readUInt32LE(o + 0x20) !== playerId) continue;
    const open = d[o + 8] === 1 && (ref === clubRef || (negotiating.has(ref) && deadlines.has(id)));
    const planned = d[o + 8] === 3 && ref !== clubRef;
    offers.push({
      slot: k,
      id,
      clubRef: ref,
      club: teams.get(ref).name,
      status: planned ? 'accepted' : open ? 'pending' : 'closed',
      salary: d.readUInt32LE(o + 0x24) * 100,
      amount2: d.readUInt32LE(o + 0x28) * 100,
      contractUntil: readDate(d, o + 0x2C),
      receivedOn: deadlines.get(id)?.receivedOn || null,
      deadline: deadlines.get(id)?.deadline || null,
      // Dossier interne du jeu (N du bloc) : seules les vraies offres en ont un (255 = aucun). Sans dossier,
      // une offre acceptée ne mène jamais au transfert ; avec, on peut la réorienter vers un autre club.
      hasDossier: (deadlines.get(id)?.dossier ?? 0xFF) !== 0xFF,
    });
  }
  return offers;
}

// Salaire du contrat en cours (vérifié : passe de 4 041 500 € à 6 774 900 € quand Depay accepte la prolongation de l'OL).
function readSalary(d, PC = PLAYER_CLUB) {
  const raw = d.readUInt32LE(PC + 0x30);
  return raw > 0 && raw < 10000000 ? raw * 100 : null;
}

// Périodes de mercato du calendrier du jeu : types 3/4/5 = ouverture, veille de la fermeture, fermeture (été) ;
// 6/7/8 = la même chose en hiver. Même place en vanilla et en Football Life.
const WINDOW_EVENTS = { 3: ['ete', 'open'], 4: ['ete', 'eve'], 5: ['ete', 'close'], 6: ['hiver', 'open'], 7: ['hiver', 'eve'], 8: ['hiver', 'close'] };

function readTransferWindows(d, L = { calendar: CALENDAR, calendarDay: CALENDAR_DAY }) {
  const windows = new Map();
  if (L.calendar == null) return [];
  for (let k = 0; k < 365; k++) {
    const o = L.calendar + k * L.calendarDay;
    if (o + L.calendarDay > d.length || d.readUInt32LE(o) !== 0xFFFFFFFF) return [];
    for (let e = o + 8; e + 8 <= o + L.calendarDay; e += 8) {
      const type = d.readUInt16LE(e);
      if (type === 0x3F) break;
      const ev = WINDOW_EVENTS[type];
      const date = ev && readDate(d, e + 4);
      if (!date) continue;
      const key = `${ev[0]}-${date.slice(0, 4)}`;
      const w = windows.get(key) || { kind: ev[0] === 'ete' ? 'été' : 'hiver' };
      w[ev[1]] = date;
      windows.set(key, w);
    }
  }
  return [...windows.values()].filter((w) => w.open && w.close).sort((a, b) => a.open.localeCompare(b.open));
}

// Clubs qui suivent le joueur (liste cachée du jeu, ~« Clubs intéressés ») : 0x56294 octets après la table des
// offres, enregistrements de 0x2C : u32 clé de carrière, u32 id du joueur, u32 ref du club, …, u8 à +0x1D (niveau ?),
// date de début de l'intérêt à +0x20, valeur du joueur pour ce club / 100 € à +0x24, u8 « offre faite » à +0x28.
// Le jeu vide la liste quand le joueur change de club. Vu sur Barry (Forest, Mouqabaram, Guingamp, Twente, Middlesbrough).
const INTERESTS_FROM_OFFERS = 0x56294;
const INTEREST_SIZE = 0x2C;

function readInterests(d, teams, playerId, from = OFFER_SEARCH_FROM) {
  const m = d.indexOf(OFFER_MARKER, from);
  if (m < 0) return [];
  const base = m + 0x14 + INTERESTS_FROM_OFFERS;
  const out = [];
  for (let k = 0; k < 64; k++) {
    const o = base + k * INTEREST_SIZE;
    if (o + INTEREST_SIZE > d.length) break;
    if (d.readUInt32LE(o + 4) !== playerId) continue;
    const club = teams.get(d.readUInt32LE(o + 8));
    if (!club) continue;
    out.push({
      clubRef: club.ref,
      club: club.name,
      since: readDate(d, o + 0x20),
      valuation: d.readUInt32LE(o + 0x24) * 100,
      offerMade: d[o + 0x28] === 1,
      level: d[o + 0x1D],
    });
  }
  return out;
}

// Footballeur de l'année, la récompense du jeu (vue dans Football Life 2027 le 2026-11-09 : Mbappé, 828 points, devant
// Haaland et Vinícius Júnior). Le jeu garde les dernières années dans des emplacements de 0x17D8 octets : u32 numéro de
// l'emplacement (0, 1, 2…), u32 année (0 tant qu'elle n'est pas décernée), puis le podium en enregistrements de 16 octets
// [u32 ?, u32 id du joueur, u32 ref de son club au moment du vote, u32 points], écrit deux fois. L'année de la carrière va
// dans l'emplacement 0, la précédente (créée au début de la carrière) dans le 1.
const POTY_TABLE = 0xBEE290;
const POTY_STRIDE = 0x17D8;
const POTY_SLOTS = 6;
const POTY_PODIUM = 3;
// En PES 2021 / FL27, la tabla almacena los 4 premios individuales continentales/mundiales por índice de ranura:
// 0 = Balón de Oro / Mundial, 1 = Mejor en Europa (UEFA), 2 = Sudamérica, 3 = Asia.
const POTY_AWARDS = ['world', 'europe', 'south_america', 'asia'];
function readPlayerOfYear(d, L = null) {
  const out = [];
  const base = L ? L.player + (POTY_TABLE - PLAYER_REC) : POTY_TABLE;
  for (let k = 0; k < POTY_SLOTS; k++) {
    const o = base + k * POTY_STRIDE;
    if (o + 8 + POTY_PODIUM * 16 > d.length || d.readUInt32LE(o) !== k) break;
    const year = d.readUInt32LE(o + 4);
    if (year < 1990 || year > 2100) continue;
    const podium = [];
    for (let i = 0; i < POTY_PODIUM; i++) {
      const r = o + 8 + i * 16;
      const id = d.readUInt32LE(r + 4);
      if (!id || id === 0xFFFFFFFF) break;
      podium.push({ id, teamRef: d.readUInt32LE(r + 8), points: d.readUInt32LE(r + 12) });
    }
    if (podium.length) out.push({ slot: k, award: POTY_AWARDS[k] || 'world', year, podium });
  }
  return out.sort((a, b) => b.year - a.year || a.slot - b.slot);
}

function readCareer(savePath) {
  const file = decryptSave(fs.readFileSync(savePath));
  if (file.fileType !== 'BL') throw new Error(`Ce fichier est une sauvegarde « ${file.fileType} », pas Become a Legend (BL00000000).`);
  const d = file.data;
  const save = readDescription(file.description);
  // Les places des tables : celles du jeu, ou retrouvées dans une sauvegarde agrandie par des modules (layout.js).
  const L = saveLayout(d, { playerName: save.player || null });
  const P = L.player, PC = P + (PLAYER_CLUB - PLAYER_REC);
  const teams = readTeams(d, L);
  const competitions = readCompetitions(d, L);
  const competitionLogos = readCompetitionLogos(d, L);
  const matches = readMatches(d, teams, competitions, L);
  const clubRef = d.readUInt32LE(PC);
  const nationalTeam = teams.get(d.readUInt32LE(PC + 4));
  return {
    game: file.gameVersion,
    save,
    // Sauvegarde du jeu sans modules (standard) ou agrandie, et ses places (rapport de problème).
    layout: { standard: L.standard, ...(L.standard ? {} : Object.fromEntries(Object.entries(L).filter(([k]) => k !== 'standard').map(([k, v]) => [k, typeof v === 'number' && v > 0xFFFF ? `0x${v.toString(16)}` : v]))) },
    player: {
      id: d.readUInt32LE(P),
      name: prettyName(cstr(d, P + 8, 61)),
      nationality: nationalTeam?.name || null,
      contractUntil: readDate(d, PC + 0x0C),
      salary: readSalary(d, PC),
      history: readPlayerHistory(d, teams, competitions, PC),
      offers: readOffers(d, teams, d.readUInt32LE(P), clubRef, Math.min(OFFER_SEARCH_FROM, P)),
      interests: readInterests(d, teams, d.readUInt32LE(P), Math.min(OFFER_SEARCH_FROM, P)),
      profile: readPlayerProfile(d, P),
      training: readTraining(d, P - 48),
      careerStart: L.careerStart != null && d.readUInt32LE(L.careerStart + 0x1C) === d.readUInt32LE(P) ? readDate(d, L.careerStart + 4) : null,
      careerRecords: readCareerRecords(d, teams, P),
    },
    club: teams.get(clubRef) || { ref: clubRef, name: null },
    // Sélection : son effectif est le groupe convoqué en cours (le jeu le met à jour à chaque rassemblement).
    nationalTeam: nationalTeam || null,
    teams,
    competitions,
    competitionLogos,
    matches,
    lastMatchEvents: readLastMatchEvents(d, L),
    transferWindows: readTransferWindows(d, L),
    playerOfYear: readPlayerOfYear(d, L),
  };
}

// Aperçu rapide d'une sauvegarde (joueur, club, date) sans tout déchiffrer.
function peekSave(savePath) {
  const file = decryptSave(fs.readFileSync(savePath), { descriptionOnly: true });
  return { fileType: file.fileType, game: file.gameVersion, ...readDescription(file.description) };
}

/**
 * Lee las instrucciones tácticas y deslizadores de la Táctica A (bloque +99 desde TACTIC_A).
 * @param {Buffer|Uint8Array} d
 * @param {number} tacticOffset
 * @returns {object|null}
 */
function readTeamTactics(d, tacticOffset) {
  const base = tacticOffset + 99;
  if (!d || base < 0 || base + 45 > d.length) return null;
  for (let i = 0; i <= 6; i++) {
    if (d[base + i] !== 0 && d[base + i] !== 1) return null;
  }
  const supportRange = d[base + 41];
  const defensiveLine = d[base + 43];
  const compactness = d[base + 44];
  if (
    supportRange < 1 || supportRange > 10 ||
    defensiveLine < 1 || defensiveLine > 10 ||
    compactness < 1 || compactness > 10
  ) {
    return null;
  }
  return {
    attackStyle: d[base + 0] === 1 ? 'posesion' : 'contraataque',
    buildUp: d[base + 1] === 1 ? 'corto' : 'largo',
    attackArea: d[base + 2] === 1 ? 'centro' : 'bandas',
    positioning: d[base + 3] === 1 ? 'flexible' : 'mantener',
    defensiveStyle: d[base + 4] === 1 ? 'repliegue' : 'presion_alta',
    containment: d[base + 5] === 1 ? 'bandas' : 'centro',
    pressing: d[base + 6] === 1 ? 'conservadora' : 'agresiva',
    supportRange,
    defensiveLine,
    compactness,
  };
}

/**
 * Devuelve el lado ganador de un partido (0 = local, 1 = visitante, -1 = empate/no jugado),
 * teniendo en cuenta la tanda de penaltis si existe.
 */
function matchWinnerSide(m) {
  if (!m || !m.played || !Array.isArray(m.score) || m.score.length < 2) return -1;
  if (Array.isArray(m.penalties) && m.penalties.length === 2 && m.penalties[0] !== m.penalties[1]) {
    return m.penalties[0] > m.penalties[1] ? 0 : 1;
  }
  if (m.score[0] !== m.score[1]) return m.score[0] > m.score[1] ? 0 : 1;
  return -1;
}

/**
 * Formatea el resultado de un partido incluyendo los penaltis cuando los hay.
 */
function formatMatchResult(m) {
  const homeName = typeof m?.home === 'string' ? m.home : (m?.home?.name || '');
  const awayName = typeof m?.away === 'string' ? m.away : (m?.away?.name || '');
  const base = `${homeName} ${m.score[0]}-${m.score[1]} ${awayName}`;
  return Array.isArray(m?.penalties) && m.penalties.length === 2
    ? `${base} (${m.penalties[0]}-${m.penalties[1]} pen.)`
    : base;
}

module.exports = { readCareer, peekSave, readTeams, readTeamTactics, competitionMatches, leagueTable, scorers, prettyName, readPlayerOfYear, matchWinnerSide, formatMatchResult, PLAYER_REC };
