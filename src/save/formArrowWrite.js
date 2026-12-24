'use strict';
// Safe writer for player Condition / Form Arrow (bits 0..2 at profile + 327) in Become a Legend saves.
// Preserves bits 3..7 of byte +327, all other profile fields, and all 25 abilities.
// Uses writeInSave (backups, lossless round-trip check, atomic write, post-write read-back).

const { writeInSave } = require('./influenceWrite');
const { PLAYER_REC } = require('./blReader');
const { readPlayerProfile, FORM_ARROWS } = require('./playerProfile');

const PROFILE_BEFORE_ID = 48;
const FORM_ARROW_REL = 327;
const PROFILE_SIZE = 376;

const FORM_ARROW_CATALOG = [
  { level: 0, label: 'Muy mala', arrow: '↓', tone: 'down' },
  { level: 1, label: 'Mala', arrow: '↘', tone: 'down-mid' },
  { level: 2, label: 'Normal', arrow: '→', tone: 'flat' },
  { level: 3, label: 'Buena', arrow: '↗', tone: 'up-mid' },
  { level: 4, label: 'Excelente', arrow: '↑', tone: 'up' },
];

function formArrowLabelEs(level) {
  const item = FORM_ARROW_CATALOG[Number(level)];
  return item ? `${item.label} ${item.arrow}` : `Nivel ${level}`;
}

function formArrowInData(source, { playerId, level } = {}) {
  const target = Number(level);
  if (!Number.isInteger(target) || target < 0 || target > 4) {
    throw new Error('Estado de forma no válido (debe estar entre 0 y 4).');
  }

  const d = Buffer.from(source);
  const start = PLAYER_REC - PROFILE_BEFORE_ID;
  if (d.length < start + PROFILE_SIZE || d.readUInt32LE(PLAYER_REC) !== playerId) {
    throw new Error('No es la partida de tu jugador: no se ha modificado nada.');
  }

  const beforeProf = readPlayerProfile(d, PLAYER_REC);
  if (!beforeProf) {
    throw new Error('No se pudo leer la ficha del jugador en la partida: no se ha modificado nada.');
  }

  const arrowOff = start + FORM_ARROW_REL;
  const beforeByte = d[arrowOff];
  const beforeLevel = beforeByte & 0x07;
  if (beforeLevel === target) {
    throw new Error(`Tu jugador ya tiene el estado de forma «${formArrowLabelEs(target)}» en la partida.`);
  }

  // Strictly preserve upper 5 bits (bits 3..7) of byte +327.
  d[arrowOff] = (beforeByte & ~0x07) | (target & 0x07);

  const afterProf = readPlayerProfile(d, PLAYER_REC);
  if (!afterProf) {
    throw new Error('Error interno al verificar la ficha modificada: no se ha guardado nada.');
  }
  if ((d[arrowOff] & ~0x07) !== (beforeByte & ~0x07)) {
    throw new Error('Protección de integridad activada (bits superiores de forma): no se ha guardado nada.');
  }
  for (const field of ['height', 'weight', 'age', 'strongFoot', 'position', 'playingStyle', 'unavailableDays', 'affection', 'teamRole']) {
    if (afterProf[field] !== beforeProf[field]) {
      throw new Error(`Protección de integridad activada (${field}): no se ha guardado nada.`);
    }
  }
  for (const [k, v] of Object.entries(beforeProf.abilities)) {
    if (afterProf.abilities[k] !== v) {
      throw new Error(`Protección de integridad activada (${k}): no se ha guardado nada.`);
    }
  }
  if (afterProf.formArrowLevel !== target) {
    throw new Error('Error al verificar la flecha de forma: no se ha guardado nada.');
  }

  return {
    data: d,
    before: beforeLevel,
    after: target,
    afterLabel: FORM_ARROWS[target],
    changes: [`Forma ${formArrowLabelEs(beforeLevel)} -> ${formArrowLabelEs(target)}`],
  };
}

function applyFormArrow({ savePath, backupDir, playerId, level, allowGameOpen = false, gameRunning } = {}) {
  const target = Number(level);
  return writeInSave({
    savePath,
    backupDir,
    tag: 'formarrow',
    allowGameOpen: Boolean(allowGameOpen),
    ...(typeof gameRunning === 'function' ? { gameRunning } : {}),
    edit: (data) => formArrowInData(data, { playerId, level: target }),
    check: (d) => {
      if (d.readUInt32LE(PLAYER_REC) !== playerId) return false;
      const prof = readPlayerProfile(d, PLAYER_REC);
      return Boolean(prof && prof.formArrowLevel === target);
    },
  });
}

module.exports = {
  FORM_ARROW_CATALOG,
  FORM_ARROW_REL,
  formArrowLabelEs,
  formArrowInData,
  applyFormArrow,
};
