'use strict';
// Escritura segura de atributos de jugador (capacidades de 7 bits en PLAYER_REC y
// de 6 bits + 40 en la tabla WESYS comprimida con zlib) en la partida Become a Legend
// (juego cerrado obligatoriamente, copia de seguridad y relectura verificada vía writeInSave).

const zlib = require('zlib');
const { writeInSave } = require('./influenceWrite');
const { PLAYER_REC } = require('./blReader');
const { readPlayerProfile, ABILITIES, abilityLabel } = require('./playerProfile');

const PROFILE_BEFORE_ID = 48;
const PROFILE_SIZE = 376;
const MIN_ABILITY = 40;
const MAX_ABILITY = 99;

const ABILITY_BY_KEY = new Map(ABILITIES.map(([key, label, off, bit]) => [key, { key, label, off, bit }]));

// Tabla comprimida WESYS (`20 11 09 12`) donde FL27 guarda las capacidades (6 bits + 40)
// de todos los jugadores de la base de datos en registros de 156 bytes (id u32LE en +36).
// Si solo se escribe PLAYER_REC, FL27 sobrescribe PLAYER_REC desde esta tabla al avanzar días.
const WESYS_MAGIC = Buffer.from([0x20, 0x11, 0x09, 0x12, 0x00, 0x00, 0x00, 0x00]);
const WESYS_REC_SIZE = 156;
const WESYS_ID_OFF = 36;
const WESYS_PREV_CLUB_OFF = 124;
const WESYS_CLUB_OFF = 128;
const WESYS_JOINED_DATE_OFF = 136;
const WESYS_ABILITIES = [
  ['offensiveAwareness', 0],
  ['defensiveAwareness', 6],
  ['gkAwareness', 12],
  ['dribbling', 18],
  ['ballControl', 24],
  ['finishing', 32],
  ['lowPass', 38],
  ['loftedPass', 44],
  ['heading', 50],
  ['ballWinning', 56],
  ['placeKicking', 64],
  ['curl', 70],
  ['gkCatching', 76],
  ['gkClearing', 82],
  ['gkReflexes', 88],
  ['gkReach', 96],
  ['speed', 102],
  ['physicalContact', 108],
  ['balance', 114],
  ['kickingPower', 120],
  ['acceleration', 128],
  ['jump', 134],
  ['stamina', 140],
  ['tightPossession', 152],
  ['aggression', 160],
];

// Escribe exactamente 7 bits en (off, bit) preservando el resto de bits de los 2 bytes afectados.
function writeBits7(d, off, bit, val) {
  const cur = d.readUInt16LE(off);
  const mask = 0x7F << bit;
  const next = (cur & ~mask) | ((val & 0x7F) << bit);
  d.writeUInt16LE(next & 0xFFFF, off);
}

function readBits6Plus40(buf, recOff, bitOff) {
  const byteOff = recOff + (bitOff >> 3);
  const shift = bitOff & 7;
  return ((buf.readUInt32LE(byteOff) >>> shift) & 0x3F) + 40;
}

function writeBits6Plus40(buf, recOff, bitOff, val) {
  const clamped = Math.max(MIN_ABILITY, Math.min(MAX_ABILITY, Math.round(val))) - 40;
  const byteOff = recOff + (bitOff >> 3);
  const shift = bitOff & 7;
  const cur = buf.readUInt32LE(byteOff);
  const mask = (0x3F << shift) >>> 0;
  const next = ((cur & ~mask) | ((clamped << shift) >>> 0)) >>> 0;
  buf.writeUInt32LE(next, byteOff);
}

function adler32(buf) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

// Recomprime un bloque de datos WESYS manteniendo exactamente `targetLen` bytes
// mediante bloques DEFLATE almacenados vacíos (RFC 1951) para no desplazar offsets de la partida.
function buildExactSizeZlib(uncompressed, targetLen) {
  for (let K = 0; K <= 512; K++) {
    const splitAt = uncompressed.length - K;
    if (splitAt < 0) break;
    const head = uncompressed.subarray(0, splitAt);
    const tail = uncompressed.subarray(splitAt);
    const rawHead = zlib.deflateRawSync(head, {
      level: 9,
      memLevel: 9,
      finishFlush: zlib.constants.Z_SYNC_FLUSH,
    });
    const baseLen = 2 + rawHead.length + 5 + K + 4;
    const rem = targetLen - baseLen;
    if (rem >= 0 && rem % 5 === 0) {
      const pads = rem / 5;
      const out = Buffer.alloc(targetLen);
      let o = 0;
      out[o++] = 0x78;
      out[o++] = 0xDA;
      rawHead.copy(out, o);
      o += rawHead.length;
      for (let i = 0; i < pads; i++) {
        out[o++] = 0x00;
        out[o++] = 0x00;
        out[o++] = 0x00;
        out[o++] = 0xFF;
        out[o++] = 0xFF;
      }
      out[o++] = 0x01;
      out.writeUInt16LE(K, o);
      o += 2;
      out.writeUInt16LE((~K) & 0xFFFF, o);
      o += 2;
      tail.copy(out, o);
      o += K;
      out.writeUInt32BE(adler32(uncompressed), o);
      return out;
    }
  }
  return null;
}

function findWesysPlayerRecord(d, playerId) {
  const searchFrom = d.length > 0x1000000 ? 0x1000000 : 0;
  let mPos = d.indexOf(WESYS_MAGIC, searchFrom);
  if (mPos < 0) mPos = d.indexOf(WESYS_MAGIC);
  if (mPos < 0 || mPos + 16 > d.length) return null;
  const totalInf = d.readUInt32BE(mPos + 8);
  if (!totalInf || totalInf > 32 * 1024 * 1024) return null;

  const chunks = [];
  let cur = mPos + 16;
  let seen = 0;
  while (seen < totalInf && cur + 12 <= d.length) {
    const uLen = d.readUInt32BE(cur);
    const cLen = d.readUInt32BE(cur + 4);
    if (!uLen || !cLen || cur + 12 + cLen > d.length) return null;
    chunks.push({ hdrOff: cur, zStart: cur + 12, uLen, cLen, baseInf: seen });
    seen += uLen;
    cur += 12 + cLen;
  }
  if (seen !== totalInf) return null;

  const infCache = new Map();
  const getInf = (idx) => {
    if (!infCache.has(idx)) {
      const c = chunks[idx];
      infCache.set(idx, zlib.inflateSync(d.subarray(c.zStart, c.zStart + c.cLen)));
    }
    return infCache.get(idx);
  };

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const inf = getInf(i);
    const startOff = (WESYS_REC_SIZE - (c.baseInf % WESYS_REC_SIZE)) % WESYS_REC_SIZE;
    for (let off = startOff; off < inf.length; off += WESYS_REC_SIZE) {
      let recBuf;
      let crossChunk = false;
      if (off + WESYS_REC_SIZE <= inf.length) {
        recBuf = inf.subarray(off, off + WESYS_REC_SIZE);
      } else if (i + 1 < chunks.length) {
        const nextInf = getInf(i + 1);
        const firstPart = inf.subarray(off);
        const restLen = WESYS_REC_SIZE - firstPart.length;
        recBuf = Buffer.concat([firstPart, nextInf.subarray(0, restLen)]);
        crossChunk = true;
      } else {
        continue;
      }
      if (recBuf.length === WESYS_REC_SIZE && recBuf.readUInt32LE(WESYS_ID_OFF) === playerId) {
        return { chunks, chunkIdx: i, localOff: off, crossChunk, recBuf, getInf };
      }
    }
  }
  return null;
}

function readWesysPlayerAbilities(d, playerId) {
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return null;
  const abilities = {};
  for (const [key, bit] of WESYS_ABILITIES) {
    abilities[key] = readBits6Plus40(found.recBuf, 0, bit);
  }
  return abilities;
}

function commitWesysRecord(d, found, patchedRec, label = 'WESYS') {
  const { chunks, chunkIdx, localOff, crossChunk, getInf } = found;
  const updates = [];
  if (!crossChunk) {
    const modInf = Buffer.from(getInf(chunkIdx));
    patchedRec.copy(modInf, localOff);
    updates.push({ chunk: chunks[chunkIdx], modInf });
  } else {
    const infA = Buffer.from(getInf(chunkIdx));
    const infB = Buffer.from(getInf(chunkIdx + 1));
    const split = infA.length - localOff;
    patchedRec.subarray(0, split).copy(infA, localOff);
    patchedRec.subarray(split).copy(infB, 0);
    updates.push({ chunk: chunks[chunkIdx], modInf: infA });
    updates.push({ chunk: chunks[chunkIdx + 1], modInf: infB });
  }

  for (const { chunk, modInf } of updates) {
    const zExact = buildExactSizeZlib(modInf, chunk.cLen);
    if (!zExact || zExact.length !== chunk.cLen) {
      throw new Error(`No se pudo reempaquetar la tabla de jugadores WESYS (${label}) sin cambiar su tamaño: no se ha guardado nada.`);
    }
    if (!zlib.inflateSync(zExact).equals(modInf)) {
      throw new Error(`Error al verificar la compresión WESYS de ${label}: no se ha guardado nada.`);
    }
    zExact.copy(d, chunk.zStart);
  }
  return true;
}

function writeWesysPlayerAbilities(d, playerId, expectedAbilities) {
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return false;

  const patchedRec = Buffer.from(found.recBuf);
  for (const [key, bit] of WESYS_ABILITIES) {
    if (Number.isFinite(expectedAbilities[key])) {
      writeBits6Plus40(patchedRec, 0, bit, expectedAbilities[key]);
    }
  }
  return commitWesysRecord(d, found, patchedRec, 'atributos');
}

function readWesysPlayerClub(d, playerId) {
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return null;
  return {
    prevClubRef: found.recBuf.readUInt32LE(WESYS_PREV_CLUB_OFF),
    clubRef: found.recBuf.readUInt32LE(WESYS_CLUB_OFF),
  };
}

function syncWesysPlayerClub(d, playerId, { fromRef = null, toRef, gameDate = null } = {}) {
  const targetRef = Number(toRef);
  if (!Number.isInteger(targetRef) || targetRef <= 0) return false;
  const found = findWesysPlayerRecord(d, playerId);
  if (!found) return false;

  const patchedRec = Buffer.from(found.recBuf);
  const prevInWesys = patchedRec.readUInt32LE(WESYS_CLUB_OFF);
  const prevClub = Number.isInteger(fromRef) && fromRef > 0 && fromRef !== 0xFFFFFFFF && fromRef !== targetRef
    ? fromRef
    : (prevInWesys !== targetRef ? prevInWesys : null);
  let changed = false;

  if (prevClub != null && prevClub !== 0xFFFFFFFF && patchedRec.readUInt32LE(WESYS_PREV_CLUB_OFF) !== prevClub) {
    patchedRec.writeUInt32LE(prevClub >>> 0, WESYS_PREV_CLUB_OFF);
    changed = true;
  }
  if (prevInWesys !== targetRef) {
    patchedRec.writeUInt32LE(targetRef >>> 0, WESYS_CLUB_OFF);
    changed = true;
  }
  if (typeof gameDate === 'string' && prevInWesys !== targetRef) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(gameDate.trim());
    if (m) {
      patchedRec.writeUInt16LE(Number(m[1]), WESYS_JOINED_DATE_OFF);
      patchedRec[WESYS_JOINED_DATE_OFF + 2] = Number(m[2]);
      patchedRec[WESYS_JOINED_DATE_OFF + 3] = Number(m[3]);
      changed = true;
    }
  }
  if (!changed) return false;
  return commitWesysRecord(d, found, patchedRec, 'club');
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

  // Sincroniza también la tabla comprimida WESYS para que FL27 no revierta los atributos al avanzar días.
  const wesysUpdated = writeWesysPlayerAbilities(d, playerId, expectedAbilities);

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
  if (wesysUpdated) {
    const wesysAfter = readWesysPlayerAbilities(d, playerId);
    if (!wesysAfter) throw new Error('Error al verificar la tabla WESYS modificada: no se ha guardado nada.');
    for (const [k, v] of Object.entries(expectedAbilities)) {
      if (wesysAfter[k] !== v) {
        throw new Error(`Error al verificar ${k} en la tabla WESYS: no se ha guardado nada.`);
      }
    }
  }

  return {
    data: d,
    before: beforeProf.abilities,
    after: afterProf.abilities,
    wesysUpdated,
    applied,
    changes: applied.map((a) => `${a.label} ${a.from} -> ${a.to}`),
  };
}

function applyAbilityUpgrades({ savePath, backupDir, playerId, deltas, allowGameOpen = false, gameRunning } = {}) {
  let expected = null;
  let hadWesys = false;
  return writeInSave({
    savePath,
    backupDir,
    tag: 'xpstats',
    allowGameOpen: Boolean(allowGameOpen),
    ...(typeof gameRunning === 'function' ? { gameRunning } : {}),
    edit: (data) => {
      const r = abilitiesInData(data, { playerId, deltas });
      expected = r.after;
      hadWesys = Boolean(r.wesysUpdated);
      return r;
    },
    check: (d) => {
      if (d.readUInt32LE(PLAYER_REC) !== playerId || !expected) return false;
      const prof = readPlayerProfile(d, PLAYER_REC);
      if (!prof) return false;
      if (!Object.entries(expected).every(([k, v]) => prof.abilities[k] === v)) return false;
      if (hadWesys) {
        const w = readWesysPlayerAbilities(d, playerId);
        if (!w || !Object.entries(expected).every(([k, v]) => w[k] === v)) return false;
      }
      return true;
    },
  });
}

module.exports = {
  abilitiesInData,
  applyAbilityUpgrades,
  findWesysPlayerRecord,
  commitWesysRecord,
  readWesysPlayerAbilities,
  readWesysPlayerClub,
  syncWesysPlayerClub,
  writeBits7,
  MIN_ABILITY,
  MAX_ABILITY,
};
