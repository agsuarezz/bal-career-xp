'use strict';
// Base de joueurs du jeu (noms des coéquipiers et adversaires), lue dans les fichiers de PES 2021
// ou d'un patch comme Football Life. La sauvegarde ne contient que les identifiants.

const fs = require('fs');
const path = require('path');
const { listCpk, readCpkEntry, unwrapWesys } = require('./cpk');
const { decryptSave } = require('./pesCrypt');
const { POSITIONS } = require('./playerProfile');

const PESDB = 'common/etc/pesdb/';
const PLAYER_STRIDE = 312;      // fiche joueur : id u32 à +0, nom affiché à +0xF3 (61 octets)
const PLAYER_FIRST = 8;
const NAME_OFFSET = 0xF3;
const NAME_ALT_OFFSET = 0x3C;   // nom principal (+0x44 depuis le début du bloc de 312 octets) si +0xF3 est vide
const NATIONALITY_OFFSET = 0x15; // 9 bits à +0x1D bits 1..9 (depuis le début du bloc ; 0x1D - 8 = 0x15)
const POSITION_BYTE = 46;      // poste officiel (code PES 0-12, bits 2-5) : colle au poste joué dans 99 % des compositions
const ASSIGN_STRIDE = 16;       // affectation : joueur u32 à +4, équipe u32 à +8
const EDIT_COUNT = 96;
const EDIT_FIRST = 0x7C;
const EDIT_STRIDE = 0x138;

// Mapa exacto de las 25 capacidades de Player.bin (6 bits + 40, LSB-first, en el registro de 312 bytes).
const PBIN_ABILITY_BITS = [
  ['placeKicking', 186],
  ['lowPass', 199],
  ['gkClearing', 205],
  ['defensiveAwareness', 211],
  ['ballControl', 217],
  ['heading', 224],
  ['jump', 230],
  ['gkReach', 236],
  ['speed', 242],
  ['ballWinning', 248],
  ['gkReflexes', 256],
  ['gkCatching', 262],
  ['curl', 268],
  ['stamina', 274],
  ['acceleration', 280],
  ['dribbling', 288],
  ['kickingPower', 294],
  ['gkAwareness', 300],
  ['finishing', 306],
  ['balance', 312],
  ['aggression', 320],
  ['physicalContact', 326],
  ['offensiveAwareness', 332],
  ['loftedPass', 338],
  ['tightPossession', 352],
];

const FL27_POS_WEIGHTS = {
  GB: { gkAwareness: 0.22, gkCatching: 0.18, gkClearing: 0.14, gkReflexes: 0.22, gkReach: 0.14, jump: 0.05, physicalContact: 0.05 },
  DC: { defensiveAwareness: 0.25, ballWinning: 0.24, physicalContact: 0.15, heading: 0.14, jump: 0.08, speed: 0.07, aggression: 0.04, lowPass: 0.03 },
  DG: { speed: 0.15, acceleration: 0.13, stamina: 0.14, defensiveAwareness: 0.14, ballWinning: 0.14, lowPass: 0.10, loftedPass: 0.10, ballControl: 0.05, dribbling: 0.05 },
  DD: { speed: 0.15, acceleration: 0.13, stamina: 0.14, defensiveAwareness: 0.14, ballWinning: 0.14, lowPass: 0.10, loftedPass: 0.10, ballControl: 0.05, dribbling: 0.05 },
  MDC: { defensiveAwareness: 0.19, ballWinning: 0.19, lowPass: 0.16, ballControl: 0.12, physicalContact: 0.10, stamina: 0.10, loftedPass: 0.08, aggression: 0.06 },
  MC: { lowPass: 0.20, ballControl: 0.17, tightPossession: 0.13, loftedPass: 0.12, stamina: 0.11, dribbling: 0.09, offensiveAwareness: 0.07, defensiveAwareness: 0.06, ballWinning: 0.05 },
  MG: { speed: 0.16, acceleration: 0.15, dribbling: 0.15, ballControl: 0.14, loftedPass: 0.13, lowPass: 0.10, stamina: 0.10, offensiveAwareness: 0.07 },
  MD: { speed: 0.16, acceleration: 0.15, dribbling: 0.15, ballControl: 0.14, loftedPass: 0.13, lowPass: 0.10, stamina: 0.10, offensiveAwareness: 0.07 },
  MOC: { ballControl: 0.19, lowPass: 0.18, dribbling: 0.15, tightPossession: 0.14, offensiveAwareness: 0.12, finishing: 0.09, loftedPass: 0.07, acceleration: 0.06 },
  AG: { speed: 0.17, acceleration: 0.16, dribbling: 0.17, ballControl: 0.14, finishing: 0.12, offensiveAwareness: 0.10, tightPossession: 0.08, loftedPass: 0.06 },
  AD: { speed: 0.17, acceleration: 0.16, dribbling: 0.17, ballControl: 0.14, finishing: 0.12, offensiveAwareness: 0.10, tightPossession: 0.08, loftedPass: 0.06 },
  SA: { offensiveAwareness: 0.18, finishing: 0.17, ballControl: 0.15, dribbling: 0.14, lowPass: 0.11, acceleration: 0.10, speed: 0.08, kickingPower: 0.07 },
  AC: { offensiveAwareness: 0.19, finishing: 0.22, kickingPower: 0.11, heading: 0.09, ballControl: 0.10, dribbling: 0.07, speed: 0.07, acceleration: 0.07, physicalContact: 0.05, jump: 0.03 },
};

const FL27_OVR_CURVES = {
  GB:  [1.55, -50.2],
  DC:  [1.62, -52.2],
  DG:  [1.65, -51.7],
  DD:  [1.65, -51.7],
  MDC: [1.60, -48.7],
  MC:  [1.62, -49.7],
  MG:  [1.60, -50.7],
  MD:  [1.60, -50.7],
  MOC: [1.58, -47.7],
  AG:  [1.58, -48.2],
  AD:  [1.58, -48.2],
  SA:  [1.36, -35.2],
  AC:  [1.70, -54.7],
};

function readBitsLE(buf, recOff, bitOff, len) {
  const byteOff = recOff + (bitOff >> 3);
  if (byteOff + 4 > buf.length) return 0;
  return (buf.readUInt32LE(byteOff) >>> (bitOff & 7)) & ((1 << len) - 1);
}

function estimateFl27Overall(abilities, pos = 'AC') {
  if (!abilities) return 70;
  const weights = FL27_POS_WEIGHTS[pos] || FL27_POS_WEIGHTS.AC;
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
  const [slope, intercept] = FL27_OVR_CURVES[pos] || FL27_OVR_CURVES.AC;
  return Math.max(40, Math.min(99, Math.round(slope * avg + intercept)));
}

function steamLibraries() {
  const roots = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'];
  for (const root of [...roots]) {
    try {
      const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) roots.push(m[1].replace(/\\\\/g, '\\'));
    } catch { /* pas de Steam ici */ }
  }
  return [...new Set(roots)];
}

// Un dossier de jeu : Data/ et download/, avec l'exécutable de PES 2021 ou celui d'un patch installé à part
// (Football Life : FL_2026.exe et Sider dans SiderAddons/).
function isGameDir(dir) {
  try {
    if (!fs.existsSync(path.join(dir, 'Data')) || !fs.existsSync(path.join(dir, 'download'))) return false;
    if (fs.existsSync(path.join(dir, 'PES2021.exe')) || fs.existsSync(path.join(dir, 'SiderAddons', 'sider.ini'))) return true;
    return fs.readdirSync(dir).some((f) => /^FL_?\d+\.exe$/i.test(f));
  } catch {
    return false;
  }
}

// Installations du jeu : PES 2021 de Steam, puis les patchs installés dans leur propre dossier (Football Life…) sur tous les disques.
const DRIVE_LETTERS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const SUB_BASES = ['Program Files (x86)', 'Program Files', 'Games', '_Games'];
function patchSearchBases() {
  const out = [];
  for (const l of DRIVE_LETTERS) {
    const root = `${l}:\\`;
    try { if (!fs.existsSync(root)) continue; } catch { continue; }
    out.push(root);
    for (const sub of SUB_BASES) {
      const p = path.join(root, sub);
      try { if (fs.existsSync(p)) out.push(p); } catch { /* dossier absent */ }
    }
  }
  return out;
}

function detectGameFolders() {
  const steam = steamLibraries().map((lib) => path.join(lib, 'steamapps', 'common', 'eFootball PES 2021'));
  const patches = [];
  for (const base of patchSearchBases()) {
    let dirs = [];
    try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    patches.push(...dirs.filter((d) => /football ?life|pes ?20\d\d|smoke ?patch/i.test(d)).map((d) => path.join(base, d)));
  }
  return [...new Set([...steam, ...patches])].filter(isGameDir);
}

// Dossiers « livecpk » déclarés à Sider (patchs installés en fichiers libres), par ordre de priorité. Le fichier
// sider.ini est à la racine du jeu, ou dans SiderAddons/ (Football Life) ; ses chemins relatifs partent de son dossier.
function siderRoots(gameDir) {
  const out = [];
  for (const ini of [path.join(gameDir, 'sider.ini'), path.join(gameDir, 'SiderAddons', 'sider.ini')]) {
    let text;
    try { text = fs.readFileSync(ini, 'utf8'); } catch { continue; }
    const base = path.dirname(ini);
    for (const m of text.matchAll(/^\s*cpk\.root\s*=\s*"?([^"\r\n]+?)"?\s*$/gim)) out.push(path.isAbsolute(m[1]) ? m[1] : path.join(base, m[1]));
  }
  return out;
}

// Cherche un fichier de la base dans l'ordre où le jeu le charge : Sider, puis download/, puis Data/.
function findDbFile(gameDir, fileName, cpkCache) {
  for (const root of siderRoots(gameDir)) {
    const loose = path.join(root, PESDB, fileName);
    if (fs.existsSync(loose)) return { source: loose, data: unwrapWesys(fs.readFileSync(loose)) };
  }
  for (const sub of ['download', 'Data']) {
    let files = [];
    try { files = fs.readdirSync(path.join(gameDir, sub)).filter((f) => f.toLowerCase().endsWith('.cpk')).sort().reverse(); } catch { continue; }
    for (const f of files) {
      const full = path.join(gameDir, sub, f);
      if (!cpkCache.has(full)) {
        try { cpkCache.set(full, listCpk(full)); } catch { cpkCache.set(full, []); }
      }
      const entry = cpkCache.get(full).find((e) => e.name === PESDB + fileName);
      if (entry) return { source: `${sub}\\${f}`, data: unwrapWesys(readCpkEntry(full, entry)) };
    }
  }
  return null;
}

const cstr = (buf, offset, len) => {
  const raw = buf.subarray(offset, offset + len);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? raw.length : end).toString('utf8').trim();
};

function parsePlayerBin(d) {
  const names = new Map(), positions = new Map(), nationalities = new Map(), ages = new Map(), ovrs = new Map();
  if (!d) return { names, positions, nationalities, ages, ovrs };
  for (let o = PLAYER_FIRST; o + PLAYER_STRIDE <= d.length; o += PLAYER_STRIDE) {
    const id = d.readUInt32LE(o);
    if (!id) continue;
    const name = cstr(d, o + NAME_OFFSET, 61) || cstr(d, o + NAME_ALT_OFFSET, 61);
    if (name) names.set(id, name);
    const posCode = (d[o + POSITION_BYTE] >> 2) & 0xF;
    positions.set(id, posCode);
    const nat = (d.readUInt16LE(o + NATIONALITY_OFFSET) >> 1) & 0x1FF;
    if (nat) nationalities.set(id, nat);
    const age = 15 + readBitsLE(d, o, 344, 5);
    if (age >= 15 && age <= 50) ages.set(id, age);
    const abilities = {};
    for (const [k, bit] of PBIN_ABILITY_BITS) {
      abilities[k] = 40 + readBitsLE(d, o, bit, 6);
    }
    const posLabel = POSITIONS[posCode] || 'AC';
    ovrs.set(id, estimateFl27Overall(abilities, posLabel));
  }
  return { names, positions, nationalities, ages, ovrs };
}

function parseEditPlayers(data) {
  if (!data || data.length < EDIT_FIRST) return [];
  const count = data.readUInt16LE(EDIT_COUNT);
  const list = [];
  for (let i = 0; i < count && EDIT_FIRST + (i + 1) * EDIT_STRIDE <= data.length; i++) {
    const r = data.subarray(EDIT_FIRST + i * EDIT_STRIDE, EDIT_FIRST + (i + 1) * EDIT_STRIDE);
    const id = r.readUInt32LE(0);
    if (!id) continue;
    const nationality = r.readUInt16LE(8);
    const pos = ((r[33] >> 5) | ((r[34] & 1) << 3)) & 0xF;
    const name = cstr(r, 0x36, 61);
    list.push({ id, name, position: pos <= 12 ? pos : null, nationality });
  }
  return list;
}

function loadEditPlayers(savePath) {
  if (!savePath) return [];
  const editPath = path.join(path.dirname(savePath), 'EDIT00000000');
  if (!fs.existsSync(editPath)) return [];
  try {
    return parseEditPlayers(decryptSave(fs.readFileSync(editPath)).data);
  } catch {
    return [];
  }
}

function mergeEditPlayers(db, edits = []) {
  const names = new Map(db?.names || []);
  const positions = new Map(db?.positions || []);
  const nationalities = new Map(db?.nationalities || []);
  const ages = new Map(db?.ages || []);
  const ovrs = new Map(db?.ovrs || []);
  const teams = db?.teams || new Map();
  for (const e of edits || []) {
    if (!e || !e.id) continue;
    if (e.name) names.set(e.id, e.name);
    if (e.position != null && e.position >= 0 && e.position <= 12) positions.set(e.id, e.position);
    if (e.nationality > 0) nationalities.set(e.id, e.nationality);
  }
  return { source: db?.source || (edits?.length ? 'EDIT00000000' : null), names, positions, nationalities, ages, ovrs, teams };
}

function computeClubStrengthFromDb(team, db, { userPlayerId = null, userOvr = null } = {}) {
  const roster = Array.isArray(team?.roster) ? team.roster : [];
  const xi = Array.isArray(team?.startingXiIds) ? team.startingXiIds.slice(0, 11) : [];
  const ovrMap = db?.ovrs;
  const hasValidUserOvr = userOvr != null && userOvr !== '' && Number.isFinite(Number(userOvr)) && Number(userOvr) >= 40;
  const resolveOvr = (pid) => {
    if (userPlayerId != null && Number(pid) === Number(userPlayerId) && hasValidUserOvr) {
      return Math.max(40, Math.min(99, Math.round(Number(userOvr))));
    }
    const v = ovrMap instanceof Map ? ovrMap.get(pid) : null;
    return Number.isFinite(v) ? v : null;
  };

  const xiOvrs = xi.map(resolveOvr).filter((v) => v != null);
  const rosterOvrs = roster.map(resolveOvr).filter((v) => v != null);
  let usedXi = xiOvrs;
  let xiTotal = xi.length || 11;
  if (usedXi.length < 6 && rosterOvrs.length > 0) {
    usedXi = [...rosterOvrs].sort((a, b) => b - a).slice(0, 11);
    xiTotal = Math.min(11, roster.length || 11);
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  const avg = (arr) => arr.reduce((s, x) => s + x, 0) / arr.length;
  const mediaXI = usedXi.length >= 6 ? round2(avg(usedXi)) : (usedXi.length > 0 ? round2(avg(usedXi)) : null);
  const mediaGlobal = rosterOvrs.length > 0 ? round2(avg(rosterOvrs)) : mediaXI;
  return {
    mediaXI,
    mediaGlobal,
    xiResolved: usedXi.length,
    xiTotal,
    rosterResolved: rosterOvrs.length,
    rosterTotal: roster.length,
    source: usedXi.length >= 6 ? 'Player.bin' : null,
  };
}

let cached = null;

function loadGameDb(gameDir) {
  if (!gameDir || !fs.existsSync(gameDir)) return null;
  const stamp = ['download', 'Data'].map((sub) => { try { return fs.statSync(path.join(gameDir, sub)).mtimeMs; } catch { return 0; } }).join('|');
  if (cached && cached.gameDir === gameDir && cached.stamp === stamp) return cached.db;

  const cpkCache = new Map();
  const playerFile = findDbFile(gameDir, 'Player.bin', cpkCache);
  const assignFile = findDbFile(gameDir, 'PlayerAssignment.bin', cpkCache);
  if (!playerFile) return null;

  const { names, positions, nationalities, ages, ovrs } = parsePlayerBin(playerFile.data);
  const teams = new Map();
  if (assignFile) {
    const a = assignFile.data;
    for (let o = 0; o + ASSIGN_STRIDE <= a.length; o += ASSIGN_STRIDE) {
      const player = a.readUInt32LE(o + 4), team = a.readUInt32LE(o + 8);
      if (!teams.has(team)) teams.set(team, new Set());
      teams.get(team).add(player);
    }
  }
  const db = { source: playerFile.source, names, positions, nationalities, ages, ovrs, teams };
  cached = { gameDir, stamp, db };
  return db;
}

// Une table de la base (ex. TacticsFormation.bin), telle que le jeu la charge, ou null.
const tables = new Map();
function loadDbTable(gameDir, fileName) {
  if (!gameDir || !fs.existsSync(gameDir)) return null;
  const stamp = ['download', 'Data'].map((sub) => { try { return fs.statSync(path.join(gameDir, sub)).mtimeMs; } catch { return 0; } }).join('|');
  const key = `${gameDir}|${fileName}`;
  if (tables.get(key)?.stamp !== stamp) tables.set(key, { stamp, file: findDbFile(gameDir, fileName, new Map()) });
  return tables.get(key).file;
}

// Part des joueurs alignés dans la sauvegarde que la base place dans la même équipe.
// Une base d'un autre patch (ex. vanilla pour une carrière Football Life) tombe vers 5 % ;
// la bonne base est proche de 100 % en début de carrière et reste haute malgré les transferts.
function matchRate(career, db) {
  if (!db || !db.teams.size) return 0;
  let ok = 0, total = 0;
  for (const m of career.matches) {
    if (!m.played) continue;
    for (const [team, lineup] of [[m.home, m.homeLineup], [m.away, m.awayLineup]]) {
      const squad = db.teams.get(team.id);
      for (const e of lineup) { total++; if (squad?.has(e.playerId)) ok++; }
    }
  }
  return total ? ok / total : 0;
}

module.exports = { detectGameFolders, isGameDir, loadGameDb, loadDbTable, matchRate, siderRoots, parsePlayerBin, parseEditPlayers, loadEditPlayers, mergeEditPlayers, estimateFl27Overall, computeClubStrengthFromDb, PBIN_ABILITY_BITS };
