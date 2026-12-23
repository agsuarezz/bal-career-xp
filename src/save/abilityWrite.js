'use strict';
// Escritura segura de atributos de jugador (capacidades de 7 bits) en la partida Become a Legend
// (juego cerrado obligatoriamente, copia de seguridad y relectura verificada vía writeInSave).

const { writeInSave } = require('./influenceWrite');
const { PLAYER_REC } = require('./blReader');
const { readPlayerProfile, ABILITIES, abilityLabel } = require('./playerProfile');

const PROFILE_BEFORE_ID = 48;
const PROFILE_SIZE = 376;
const MIN_ABILITY = 40;
const MAX_ABILITY = 99;

const ABILITY_BY_KEY = new Map(ABILITIES.map(([key, label, off, bit]) => [key, { key, label, off, bit }]));

// Escribe exactamente 7 bits en (off, bit) preservando el resto de bits de los 2 bytes afectados.
function writeBits7(d, off, bit, val) {
  const cur = d.readUInt16LE(off);
  const mask = 0x7F << bit;
  const next = (cur & ~mask) | ((val & 0x7F) << bit);
  d.writeUInt16LE(next & 0xFFFF, off);
}

// changes: objeto { [abilityKey]: deltaPositivoONegativo } o mapa de deltas.
function abilitiesInData(source, { playerId, deltas = {} } = {}) {
  const d = Buffer.from(source);
  const start = PLAYER_REC - PROFILE_BEFORE_ID;
  if (d.length < start + PROFILE_SIZE || d.readUInt32LE(PLAYER_REC) !== playerId) {
    throw new Error('No es la partida de tu jugador: no se ha modificado nada.');
  }
  const beforeProf = readPlayerProfile(d, PLAYER_REC);
  if (!beforeProf) {
    throw new Error('No se pudo leer la ficha del jugador en la partida: no se ha modificado nada.');
  }

  const applied = [];
  const expectedAbilities = { ...beforeProf.abilities };

  for (const [key, rawDelta] of Object.entries(deltas || {})) {
    const delta = Math.round(Number(rawDelta) || 0);
    if (!delta) continue;
    const spec = ABILITY_BY_KEY.get(key);
    if (!spec) throw new Error(`Atributo desconocido: ${key}`);
    const cur = beforeProf.abilities[key];
    const next = Math.max(MIN_ABILITY, Math.min(MAX_ABILITY, cur + delta));
    if (next === cur) continue;
    writeBits7(d, start + spec.off, spec.bit, next);
    expectedAbilities[key] = next;
    applied.push({ key, label: abilityLabel(key), from: cur, to: next, delta: next - cur });
  }

  if (!applied.length) {
    throw new Error('No hay cambios de atributos pendientes para escribir en la partida.');
  }

  // Verificación inmediata en memoria: el perfil sigue siendo válido y ningún campo ajeno cambió.
  const afterProf = readPlayerProfile(d, PLAYER_REC);
  if (!afterProf) throw new Error('Error interno al verificar la ficha modificada: no se ha guardado nada.');
  for (const field of ['height', 'weight', 'age', 'strongFoot', 'position', 'playingStyle', 'formArrowLevel', 'unavailableDays', 'affection', 'teamRole']) {
    if (afterProf[field] !== beforeProf[field]) {
      throw new Error(`Protección de integridad activada (${field}): no se ha guardado nada.`);
    }
  }
  for (const [k, v] of Object.entries(expectedAbilities)) {
    if (afterProf.abilities[k] !== v) {
      throw new Error(`Error al verificar el atributo ${k}: no se ha guardado nada.`);
    }
  }

  return {
    data: d,
    before: beforeProf.abilities,
    after: afterProf.abilities,
    applied,
    changes: applied.map((a) => `${a.label} ${a.from} -> ${a.to}`),
  };
}

function applyAbilityUpgrades({ savePath, backupDir, playerId, deltas, allowGameOpen = false, gameRunning } = {}) {
  let expected = null;
  return writeInSave({
    savePath,
    backupDir,
    tag: 'xpstats',
    allowGameOpen: Boolean(allowGameOpen),
    ...(typeof gameRunning === 'function' ? { gameRunning } : {}),
    edit: (data) => {
      const r = abilitiesInData(data, { playerId, deltas });
      expected = r.after;
      return r;
    },
    check: (d) => {
      if (d.readUInt32LE(PLAYER_REC) !== playerId || !expected) return false;
      const prof = readPlayerProfile(d, PLAYER_REC);
      if (!prof) return false;
      return Object.entries(expected).every(([k, v]) => prof.abilities[k] === v);
    },
  });
}

module.exports = { abilitiesInData, applyAbilityUpgrades, writeBits7, MIN_ABILITY, MAX_ABILITY };
