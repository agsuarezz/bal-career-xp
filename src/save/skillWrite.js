'use strict';
// Escritura segura de habilidades especiales (Player Skills, códigos 67..107) en Football Life 2027 (BL00000000).
//
// Mapa verificado en `src/save/training.js`:
// - Cada habilidad especial es 1 bit en la ficha del jugador (`profileAt = PLAYER_REC - 48`),
//   contado desde `SKILL_BITS_FROM = 28`: byte `profileAt + 28 + (code >> 3)`, bit `code & 7`.
// - Códigos válidos: 67..107 (41 habilidades), ocupando bits 3..7 de `profile+36`, bytes `37..40`,
//   y bits 0..3 de `profile+41`. Los bits ajenos (`profile+36` bits 0..2 y `profile+41` bits 4..7),
//   las 25 capacidades y la zona `TRAINING` (0xC7DCEC: barras, puntos) se preservan intactos.
// - Soporta >10 habilidades (los 41 bits son independientes; el menú de FL27 muestra hasta 10 pero
//   los bits quedan activos en la partida).
//
// Toda escritura pasa obligatoriamente por `safeSaveWrite`: juego cerrado, bloqueo compartido,
// verificación de rechifrado sin pérdidas, copia de seguridad (`avant-xpskills`) y relectura verificada.

const { safeSaveWrite } = require('./safeWrite');
const { PLAYER_REC } = require('./blReader');
const { readPlayerProfile } = require('./playerProfile');
const { readTraining, skillName } = require('./training');
const { findWesysPlayerRecord, commitWesysRecord } = require('./abilityWrite');
const { gameRunning: defaultGameRunning } = require('./offerRedirect');

const PROFILE_BEFORE_ID = 48;
const PROFILE_SIZE = 376;
const SKILL_BITS_FROM = 28;
const SKILL_MIN = 67;
const SKILL_MAX = 107;
const WESYS_SKILL_BIT_BASE = 136; // bitOff = 136 + code -> byte 25 bit 3 (code 67) .. byte 30 bit 3 (code 107)
const OFFICIAL_SKILL_CAP = 10;

const PROFILE_GUARD_FIELDS = [
  'height', 'weight', 'age', 'strongFoot', 'position', 'playingStyle',
  'formArrowLevel', 'unavailableDays', 'affection', 'teamRole',
];

function isValidSkillCode(code) {
  return Number.isInteger(code) && code >= SKILL_MIN && code <= SKILL_MAX;
}

function readSkillBit(d, profileAt, code) {
  return Boolean(d[profileAt + SKILL_BITS_FROM + (code >> 3)] & (1 << (code & 7)));
}

function writeSkillBit(d, profileAt, code, on) {
  const off = profileAt + SKILL_BITS_FROM + (code >> 3);
  const mask = 1 << (code & 7);
  d[off] = on ? (d[off] | mask) : (d[off] & ~mask);
}

function readOwnedSkills(d, profileAt) {
  const out = [];
  for (let c = SKILL_MIN; c <= SKILL_MAX; c++) {
    if (readSkillBit(d, profileAt, c)) out.push(c);
  }
  return out;
}

function readWesysSkillsFromRec(recBuf) {
  const out = [];
  for (let c = SKILL_MIN; c <= SKILL_MAX; c++) {
    const bitOff = WESYS_SKILL_BIT_BASE + c;
    if ((recBuf[bitOff >> 3] >> (bitOff & 7)) & 1) out.push(c);
  }
  return out;
}

function readWesysPlayerSkills(d, playerId) {
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return null;
  return readWesysSkillsFromRec(found.recBuf);
}

function writeWesysPlayerSkills(d, playerId, expectedOwned) {
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return false;
  const patchedRec = Buffer.from(found.recBuf);
  const firstOff = (WESYS_SKILL_BIT_BASE + SKILL_MIN) >> 3; // 25
  const lastOff = (WESYS_SKILL_BIT_BASE + SKILL_MAX) >> 3;  // 30
  const firstNonSkillBefore = patchedRec[firstOff] & 0x07;
  const lastNonSkillBefore = patchedRec[lastOff] & 0xF0;
  const ownedSet = new Set(expectedOwned);

  for (let c = SKILL_MIN; c <= SKILL_MAX; c++) {
    const bitOff = WESYS_SKILL_BIT_BASE + c;
    const byteOff = bitOff >> 3;
    const mask = 1 << (bitOff & 7);
    patchedRec[byteOff] = ownedSet.has(c) ? (patchedRec[byteOff] | mask) : (patchedRec[byteOff] & ~mask);
  }

  if ((patchedRec[firstOff] & 0x07) !== firstNonSkillBefore || (patchedRec[lastOff] & 0xF0) !== lastNonSkillBefore) {
    throw new Error('Protección de integridad activada en bits adyacentes WESYS: no se ha guardado nada.');
  }
  const verifyRec = readWesysSkillsFromRec(patchedRec);
  if (verifyRec.length !== expectedOwned.length || verifyRec.some((c, i) => c !== expectedOwned[i])) {
    throw new Error('Error al verificar los bits de habilidades WESYS: no se ha guardado nada.');
  }
  return commitWesysRecord(d, found, patchedRec, 'habilidades');
}

function normalizeCodeList(list, label) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const raw of list) {
    const code = Number(raw);
    if (!isValidSkillCode(code)) {
      throw new Error(`Código de habilidad inválido en ${label}: ${raw} (válidos: ${SKILL_MIN}..${SKILL_MAX}).`);
    }
    seen.add(code);
  }
  return [...seen].sort((a, b) => a - b);
}

function assertProfileUnchanged(beforeProf, afterProf) {
  if (!beforeProf || !afterProf) {
    throw new Error('Error interno al verificar la ficha del jugador: no se ha guardado nada.');
  }
  for (const field of PROFILE_GUARD_FIELDS) {
    if (afterProf[field] !== beforeProf[field]) {
      throw new Error(`Protección de integridad activada (${field}): no se ha guardado nada.`);
    }
  }
  for (const [k, v] of Object.entries(beforeProf.abilities || {})) {
    if (afterProf.abilities?.[k] !== v) {
      throw new Error(`Protección de integridad activada en atributo (${k}): no se ha guardado nada.`);
    }
  }
}

function assertTrainingConsistent(beforeTraining, afterTraining, expectedOwned) {
  if (!beforeTraining) return;
  if (!afterTraining) {
    throw new Error('Protección de integridad activada (zona de entrenamiento): no se ha guardado nada.');
  }
  if (
    afterTraining.remaining !== beforeTraining.remaining
    || afterTraining.total !== beforeTraining.total
    || JSON.stringify(afterTraining.focus) !== JSON.stringify(beforeTraining.focus)
    || JSON.stringify(afterTraining.skill) !== JSON.stringify(beforeTraining.skill)
    || JSON.stringify(afterTraining.position) !== JSON.stringify(beforeTraining.position)
  ) {
    throw new Error('Protección de integridad activada en entrenamiento: no se ha guardado nada.');
  }
  if (
    afterTraining.skillsOwned.length !== expectedOwned.length
    || afterTraining.skillsOwned.some((c, i) => c !== expectedOwned[i])
  ) {
    throw new Error('Error al verificar los bits de habilidades escritos: no se ha guardado nada.');
  }
}

// Modifica los bits de habilidades especiales sobre una copia del buffer descifrado.
function skillsInData(source, { playerId, add = [], remove = [] } = {}) {
  const d = Buffer.from(source);
  const profileAt = PLAYER_REC - PROFILE_BEFORE_ID;
  if (d.length < profileAt + PROFILE_SIZE || d.readUInt32LE(PLAYER_REC) !== playerId) {
    throw new Error('No es la partida de tu jugador: no se ha modificado nada.');
  }
  const beforeProf = readPlayerProfile(d, PLAYER_REC);
  if (!beforeProf) {
    throw new Error('No se pudo leer la ficha del jugador en la partida: no se ha modificado nada.');
  }
  const beforeTraining = readTraining(d, profileAt);

  const addList = normalizeCodeList(add, 'add');
  const removeList = normalizeCodeList(remove, 'remove');
  const removeSet = new Set(removeList);
  for (const c of addList) {
    if (removeSet.has(c)) {
      throw new Error(`Conflicto de cambios: la habilidad ${c} aparece en añadir y quitar a la vez.`);
    }
  }

  // Preservar los bits ajenos en el primer y último byte de la zona de habilidades.
  const firstByteOff = profileAt + SKILL_BITS_FROM + (SKILL_MIN >> 3); // profileAt + 36
  const lastByteOff = profileAt + SKILL_BITS_FROM + (SKILL_MAX >> 3);  // profileAt + 41
  const firstNonSkillBefore = d[firstByteOff] & 0x07; // bits 0..2 (códigos 64..66)
  const lastNonSkillBefore = d[lastByteOff] & 0xF0;   // bits 4..7 (códigos 108..111)

  const beforeOwned = readOwnedSkills(d, profileAt);
  const ownedSet = new Set(beforeOwned);
  const added = [];
  const removed = [];

  for (const c of removeList) {
    if (!ownedSet.has(c)) continue;
    writeSkillBit(d, profileAt, c, false);
    ownedSet.delete(c);
    removed.push(c);
  }
  for (const c of addList) {
    if (ownedSet.has(c)) continue;
    writeSkillBit(d, profileAt, c, true);
    ownedSet.add(c);
    added.push(c);
  }

  const expectedOwned = [...ownedSet].sort((a, b) => a - b);
  const beforeWesys = readWesysPlayerSkills(d, playerId);
  const wesysNeedsSync = Boolean(
    beforeWesys
    && (beforeWesys.length !== expectedOwned.length || beforeWesys.some((c, i) => c !== expectedOwned[i])),
  );

  if (!added.length && !removed.length && !wesysNeedsSync) {
    throw new Error('No hay cambios de habilidades pendientes para escribir en la partida.');
  }

  // Sincroniza también la tabla comprimida WESYS para que FL27 muestre y conserve las habilidades en el juego.
  const wesysUpdated = writeWesysPlayerSkills(d, playerId, expectedOwned);

  // Verificación inmediata en memoria: bits ajenos, perfil completo (25 capacidades), WESYS y entrenamiento intactos.
  if ((d[firstByteOff] & 0x07) !== firstNonSkillBefore || (d[lastByteOff] & 0xF0) !== lastNonSkillBefore) {
    throw new Error('Protección de integridad activada en bits adyacentes: no se ha guardado nada.');
  }
  const afterOwned = readOwnedSkills(d, profileAt);
  if (afterOwned.length !== expectedOwned.length || afterOwned.some((c, i) => c !== expectedOwned[i])) {
    throw new Error('Error al verificar los bits de habilidades: no se ha guardado nada.');
  }
  const afterProf = readPlayerProfile(d, PLAYER_REC);
  assertProfileUnchanged(beforeProf, afterProf);
  const afterTraining = readTraining(d, profileAt);
  assertTrainingConsistent(beforeTraining, afterTraining, expectedOwned);
  if (wesysUpdated) {
    const afterWesys = readWesysPlayerSkills(d, playerId);
    if (!afterWesys || afterWesys.length !== expectedOwned.length || afterWesys.some((c, i) => c !== expectedOwned[i])) {
      throw new Error('Error al verificar las habilidades en la tabla WESYS: no se ha guardado nada.');
    }
  }

  const unlockedTrainedSkill = beforeTraining?.skill && added.includes(beforeTraining.skill.code)
    ? beforeTraining.skill.code
    : null;

  return {
    data: d,
    before: beforeOwned,
    after: expectedOwned,
    added,
    removed,
    wesysUpdated,
    overCap: expectedOwned.length > OFFICIAL_SKILL_CAP,
    unlockedTrainedSkill,
    changes: [
      ...added.map((c) => `+${skillName(c) || c} (${c})`),
      ...removed.map((c) => `-${skillName(c) || c} (${c})`),
      ...(wesysNeedsSync && !added.length && !removed.length ? ['WESYS sincronizado'] : []),
    ],
  };
}

// Aplica los cambios de habilidades especiales de forma segura en BL00000000.
function applySkillChanges({
  savePath,
  backupDir,
  playerId,
  add = [],
  remove = [],
  allowGameOpen = false,
  gameRunning = defaultGameRunning,
} = {}) {
  if (!savePath) throw new Error('No hay ninguna partida de Football Life 2027 seleccionada.');
  if (!backupDir) throw new Error('No se indicó la carpeta de copias de seguridad.');

  const runningCheck = allowGameOpen ? () => false : gameRunning;
  if (!allowGameOpen) {
    let running = false;
    try {
      running = Boolean(runningCheck());
    } catch {
      throw new Error('No se pudo comprobar si Football Life 2027 está cerrado: no se ha modificado nada. Inténtalo de nuevo.');
    }
    if (running) {
      throw new Error('Football Life 2027 está abierto: guarda tu partida, cierra el juego y vuelve a intentarlo.');
    }
  }

  let beforeProf = null;
  let beforeTraining = null;
  let expectedOwned = null;
  let hadWesys = false;

  const { result, backup } = safeSaveWrite({
    savePath,
    backupDir,
    tag: 'xpskills',
    gameRunning: runningCheck,
    edit: (data) => {
      const profileAt = PLAYER_REC - PROFILE_BEFORE_ID;
      beforeProf = readPlayerProfile(data, PLAYER_REC);
      beforeTraining = readTraining(data, profileAt);
      const r = skillsInData(data, { playerId, add, remove });
      expectedOwned = r.after;
      hadWesys = Boolean(r.wesysUpdated);
      return r;
    },
    check: (d) => {
      if (d.readUInt32LE(PLAYER_REC) !== playerId || !expectedOwned) return false;
      const profileAt = PLAYER_REC - PROFILE_BEFORE_ID;
      const afterOwned = readOwnedSkills(d, profileAt);
      if (afterOwned.length !== expectedOwned.length || afterOwned.some((c, i) => c !== expectedOwned[i])) {
        return false;
      }
      if (hadWesys) {
        const afterWesys = readWesysPlayerSkills(d, playerId);
        if (!afterWesys || afterWesys.length !== expectedOwned.length || afterWesys.some((c, i) => c !== expectedOwned[i])) {
          return false;
        }
      }
      const afterProf = readPlayerProfile(d, PLAYER_REC);
      if (!afterProf || !beforeProf) return false;
      for (const field of PROFILE_GUARD_FIELDS) {
        if (afterProf[field] !== beforeProf[field]) return false;
      }
      for (const [k, v] of Object.entries(beforeProf.abilities)) {
        if (afterProf.abilities[k] !== v) return false;
      }
      if (beforeTraining) {
        const afterTraining = readTraining(d, profileAt);
        if (!afterTraining) return false;
        if (
          afterTraining.remaining !== beforeTraining.remaining
          || afterTraining.total !== beforeTraining.total
          || JSON.stringify(afterTraining.focus) !== JSON.stringify(beforeTraining.focus)
          || afterTraining.skillsOwned.length !== expectedOwned.length
          || afterTraining.skillsOwned.some((c, i) => c !== expectedOwned[i])
        ) {
          return false;
        }
      }
      return true;
    },
  });

  return {
    ...result,
    data: undefined,
    backup,
  };
}

module.exports = {
  skillsInData,
  applySkillChanges,
  readSkillBit,
  writeSkillBit,
  readOwnedSkills,
  readWesysPlayerSkills,
  isValidSkillCode,
  SKILL_BITS_FROM,
  SKILL_MIN,
  SKILL_MAX,
  OFFICIAL_SKILL_CAP,
};
