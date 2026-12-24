'use strict';
// Escritura segura de aceptación de club / fichaje en Football Life 2027 (BL00000000).
//
// Estrategia verificada con los bytes reales de BL00000000:
// 1. Si el club destino ya tiene una oferta real pendiente con dossier interno: no toca el archivo
//    (`mode: 'already_offered'`) porque la oferta ya está lista para firmar dentro del juego.
// 2. Si existe otra oferta real pendiente con dossier interno (`hasDossier === true`) y el club destino
//    no tiene conflicto de negociación: redirige esa oferta real hacia `toRef` vía `redirectInData`
//    (`mode: 'offer_redirect'`, verificado en juego: aparece como oferta oficial lista para firmar).
// 3. Si no existe ninguna oferta real redirigible (p. ej. fuera de mercado o sin ofertas recibidas —
//    crear una oferta artificial desde cero NO culmina el fichaje en PES 2021 / FL27 por falta de
//    dossier interno del motor): aplica el traspaso directo del jugador BAL al club destino
//    (`mode: 'direct_transfer'`) actualizando:
//    - Plantillas, dorsales, conteo de jugadores, orden táctico / lanzadores / capitán (ambos clubes)
//    - Mensaje nativo de llegada al nuevo club (`ARRIVAL = 35`)
//    - Ficha del club del jugador BAL (`PLAYER_CLUB` 0xB7E3C0: club actual, club anterior +0x34,
//      fecha de incorporación +0x3C), preservando contrato, salario, primer club, historial y las
//      25 capacidades del jugador intactas.
//
// Toda escritura pasa obligatoriamente por `safeSaveWrite`: juego cerrado, bloqueo compartido,
// verificación de rechifrado sin pérdidas, copia de seguridad (`avant-transfer`) y relectura verificada.

const { safeSaveWrite } = require('./safeWrite');
const { readCareer, PLAYER_REC } = require('./blReader');
const { readPlayerProfile } = require('./playerProfile');
const { redirectInData, gameRunning: defaultGameRunning } = require('./offerRedirect');
const { transferInData, rosterAt, teamOffset, messagesAt, ARRIVAL } = require('./influenceWrite');

const PLAYER_CLUB = 0xB7E3C0;       // PLAYER_REC + 0xFC: club actual del jugador BAL
const MATCH_TABLE = 0x329B08;       // start of match table in standard BL layout
const MATCH_STRIDE = 0x254;
const MATCH_COUNT = 13001;
const SLOTS_PER_SIDE = 17;
const TEAM_USER_CTRL_OFFSET = 0x46D; // 0x00 = human-controlled BAL team, 0xFF = CPU team
const USER_CLUB_SLOT = 0xB628C8;    // slot principal de club del usuario BAL/ML (u32LE)
const BAL_LEAGUE_OFFSET = 0xAFBB58; // liga doméstica activa del modo BAL (u32LE compId)
const ACTIVE_COMP_OFFSET = 0xCAEE24; // competición activa emparejada con el club (u32LE compId)
const ACTIVE_CLUB_OFFSET = 0xCAEE28; // club activo emparejado con la competición (u32LE clubRef)
const BAL_SCHEDULE_HDR = 0xACC614;  // cabecera [u16 dayOfYear][u16 year][u32 365][u16 y][u8 m][u8 d]
const BAL_SCHEDULE_START = 0xACC620; // 365 entradas × 16 bytes: [u32 w0][u32 clubRef][u32 comp<<16|key][u32 round]
const BAL_SCHEDULE_DAYS = 365;
const BAL_SCHEDULE_STRIDE = 0x10;
const BAL_IDLE_ROUND = 55;          // 0x37
const PREV_CLUB_REL = 0x34;         // club anterior (u32LE)
const HOME_CLUB_REL = 0x38;         // club base BAL del jugador (u32LE)
const JOINED_DATE_REL = 0x3C;       // fecha de llegada [u16 year][u8 month][u8 day]
const ROSTER_COUNT_OFFSET = 0x476;  // número de jugadores en la ficha del club (u8)
const MESSAGE_STRIDE = 0x50;
const MESSAGES_MAX = 128;

const PROFILE_GUARD_FIELDS = [
  'height', 'weight', 'age', 'strongFoot', 'position', 'playingStyle',
  'formArrowLevel', 'unavailableDays', 'affection', 'teamRole',
];

function parseIsoDate(iso) {
  if (typeof iso !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function dayOfYearFromDate(year, month, day) {
  const dt = Date.UTC(year, month - 1, day);
  const jan1 = Date.UTC(year, 0, 1);
  return Math.max(0, Math.min(BAL_SCHEDULE_DAYS - 1, Math.round((dt - jan1) / 86400000)));
}

function isoFromUtc(ms) {
  const dt = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

function isLineupPlayed(d, off) {
  let h = 0, a = 0;
  for (let k = 0; k < SLOTS_PER_SIDE; k++) {
    const eh = off + 0x1C + 16 * k;
    const ea = eh + 16 * SLOTS_PER_SIDE;
    if (d.readUInt32LE(eh) !== 0xFFFF && d.readUInt32LE(eh + 4) !== 0) h++;
    if (d.readUInt32LE(ea) !== 0xFFFF && d.readUInt32LE(ea + 4) !== 0) a++;
  }
  return h >= 7 && a >= 7;
}

// Infers a club's primary domestic league ID from MATCH_TABLE (competition with most matches >= 14).
function primaryLeagueIdInData(d, clubRef) {
  const counts = new Map();
  for (let i = 0; i < MATCH_COUNT; i++) {
    const off = MATCH_TABLE + i * MATCH_STRIDE;
    if (off + MATCH_STRIDE > d.length) break;
    const year = d.readUInt16LE(off);
    if (year < 2000 || year > 2100) continue;
    if (d.readUInt32LE(off + 0x0C) !== clubRef && d.readUInt32LE(off + 0x10) !== clubRef) continue;
    const compId = d.readUInt32LE(off - 4) & 0xFFFF;
    counts.set(compId, (counts.get(compId) || 0) + 1);
  }
  let bestId = null, bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN) { bestN = n; bestId = id; }
  }
  return bestN >= 14 ? bestId : null;
}

// Updates the human-controlled team flag (+0x46D), BAL user-club/league slots (0xB628C8, 0xAFBB58,
// 0xCAEE24/28), and rebuilds the remaining season in the 365-day personal schedule (0xACC614/0xACC620).
function syncBalScheduleAndClubSlot(d, { fromRef, toRef, gameDate = null }) {
  const changes = [];
  const fromTeamOff = teamOffset(d, fromRef);
  const toTeamOff = teamOffset(d, toRef);
  let transferredHumanFlag = false;
  if (fromTeamOff >= 0 && toTeamOff >= 0
    && d[fromTeamOff + TEAM_USER_CTRL_OFFSET] === 0x00
    && d[toTeamOff + TEAM_USER_CTRL_OFFSET] === 0xFF) {
    d[fromTeamOff + TEAM_USER_CTRL_OFFSET] = 0xFF;
    d[toTeamOff + TEAM_USER_CTRL_OFFSET] = 0x00;
    transferredHumanFlag = true;
    changes.push('control humano de equipo (+0x46D)');
  }

  if (d.length >= USER_CLUB_SLOT + 4 && d.readUInt32LE(USER_CLUB_SLOT) === fromRef) {
    d.writeUInt32LE(toRef, USER_CLUB_SLOT);
    changes.push('club activo del modo BAL');
  }

  const fromLeagueId = primaryLeagueIdInData(d, fromRef);
  const toLeagueId = primaryLeagueIdInData(d, toRef);
  if (toLeagueId != null && d.length >= ACTIVE_CLUB_OFFSET + 4
    && d.readUInt32LE(ACTIVE_CLUB_OFFSET) === fromRef) {
    d.writeUInt32LE(toLeagueId, ACTIVE_COMP_OFFSET);
    d.writeUInt32LE(toRef, ACTIVE_CLUB_OFFSET);
    changes.push('competición y club activos BAL');
  }
  if (fromLeagueId != null && toLeagueId != null && d.length >= BAL_LEAGUE_OFFSET + 4
    && d.readUInt32LE(BAL_LEAGUE_OFFSET) === fromLeagueId) {
    d.writeUInt32LE(toLeagueId, BAL_LEAGUE_OFFSET);
    changes.push('liga activa BAL');
  }

  if (d.length < BAL_SCHEDULE_START + BAL_SCHEDULE_DAYS * BAL_SCHEDULE_STRIDE) {
    return { changes, scheduledMatches: 0, scheduleUpdated: false, transferredHumanFlag };
  }
  if (d.readUInt32LE(BAL_SCHEDULE_HDR + 4) !== BAL_SCHEDULE_DAYS) {
    return { changes, scheduledMatches: 0, scheduleUpdated: false, transferredHumanFlag };
  }

  const hdrYear = d.readUInt16LE(BAL_SCHEDULE_HDR + 8);
  const hdrMonth = d[BAL_SCHEDULE_HDR + 10];
  const hdrDay = d[BAL_SCHEDULE_HDR + 11];
  const parsed = parseIsoDate(gameDate)
    || (hdrYear >= 2000 && hdrYear <= 2100 && hdrMonth >= 1 && hdrMonth <= 12 && hdrDay >= 1 && hdrDay <= 31
      ? { year: hdrYear, month: hdrMonth, day: hdrDay }
      : null);
  if (!parsed) return { changes, scheduledMatches: 0, scheduleUpdated: false };

  const hdrDayOfYear = dayOfYearFromDate(hdrYear, hdrMonth, hdrDay);
  if (d.readUInt16LE(BAL_SCHEDULE_HDR) !== hdrDayOfYear && d.readUInt16LE(BAL_SCHEDULE_HDR + 2) !== hdrYear) {
    return { changes, scheduledMatches: 0, scheduleUpdated: false };
  }

  const startMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day);
  const startIso = isoFromUtc(startMs);
  const seasonEndYear = parsed.month >= 7 ? parsed.year + 1 : parsed.year;
  const endMs = Date.UTC(seasonEndYear, 5, 30); // June 30
  const endIso = isoFromUtc(endMs);

  // Update Jan 1 club marker if it still points to the previous club.
  if (d.readUInt32LE(BAL_SCHEDULE_START) === 0 && d.readUInt32LE(BAL_SCHEDULE_START + 4) === fromRef) {
    d.writeUInt32LE(toRef, BAL_SCHEDULE_START + 4);
  }

  // Clear future slots in the remaining season range.
  const touchedDays = new Set();
  for (let ms = startMs; ms <= endMs; ms += 86400000) {
    const dt = new Date(ms);
    const dy = dayOfYearFromDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    touchedDays.add(dy);
    const off = BAL_SCHEDULE_START + dy * BAL_SCHEDULE_STRIDE;
    d.writeUInt32LE(3, off);
    d.writeUInt32LE(0xFFFFFFFF, off + 4);
    d.writeUInt32LE(0xFFFFFFFF, off + 8);
    d.writeUInt32LE(BAL_IDLE_ROUND, off + 12);
  }

  // Collect destination club's real unplayed matches inside [startIso .. endIso].
  const upcoming = [];
  for (let i = 0; i < MATCH_COUNT; i++) {
    const off = MATCH_TABLE + i * MATCH_STRIDE;
    if (off + MATCH_STRIDE > d.length) break;
    const year = d.readUInt16LE(off);
    if (year < 2000 || year > 2100) continue;
    const m = d[off + 2];
    const day = d[off + 3];
    if (m < 1 || m > 12 || day < 1 || day > 31) continue;
    const homeRef = d.readUInt32LE(off + 0x0C);
    const awayRef = d.readUInt32LE(off + 0x10);
    if (homeRef !== toRef && awayRef !== toRef) continue;
    const p2 = (n) => String(n).padStart(2, '0');
    const iso = `${year}-${p2(m)}-${p2(day)}`;
    if (iso < startIso || iso > endIso) continue;
    if (isLineupPlayed(d, off)) continue;

    const compWord = d.readUInt32LE(off - 4);
    const compId = compWord & 0xFFFF;
    const round = (compWord >>> 16) & 0xFF;
    upcoming.push({ key: i, year, month: m, day, iso, compId, round });
  }

  upcoming.sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.key - b.key));
  const matchDays = new Set();
  for (const fx of upcoming) {
    const dy = dayOfYearFromDate(fx.year, fx.month, fx.day);
    matchDays.add(dy);
    const off = BAL_SCHEDULE_START + dy * BAL_SCHEDULE_STRIDE;
    d.writeUInt32LE(3, off);
    d.writeUInt32LE(0xFFFFFFFF, off + 4);
    d.writeUInt32LE((((fx.compId & 0xFFFF) << 16) | (fx.key & 0xFFFF)) >>> 0, off + 8);
    d.writeUInt32LE(fx.round & 0xFF, off + 12);
  }

  // Mark post-match recovery/club day (matchDay + 1) with w0=2, w1=toRef (matches FL27 pattern 48/48).
  for (const dy of matchDays) {
    const nextDy = (dy + 1) % BAL_SCHEDULE_DAYS;
    if (!touchedDays.has(nextDy) || matchDays.has(nextDy)) continue;
    const off = BAL_SCHEDULE_START + nextDy * BAL_SCHEDULE_STRIDE;
    if (d.readUInt32LE(off + 8) === 0xFFFFFFFF) {
      d.writeUInt32LE(2, off);
      d.writeUInt32LE(toRef, off + 4);
      d.writeUInt32LE(0xFFFFFFFF, off + 8);
      d.writeUInt32LE(BAL_IDLE_ROUND, off + 12);
    }
  }

  changes.push(`calendario personal BAL (${upcoming.length} partidos)`);
  return { changes, scheduledMatches: upcoming.length, scheduleUpdated: true, transferredHumanFlag };
}

function assertProfileUnchanged(beforeProf, afterProf) {
  if (!beforeProf || !afterProf) {
    throw new Error('No se pudo verificar la ficha del jugador tras la modificación: no se ha guardado nada.');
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

// Busca una oferta real pendiente con dossier interno en la partida que pueda redirigirse a `toRef`.
function findRedirectableOffer(career, toRef, preferredOfferId = null) {
  const offers = Array.isArray(career?.player?.offers) ? career.player.offers : [];
  const currentRef = career?.club?.ref;
  const alreadyFromTarget = offers.find(
    (o) => o.status === 'pending' && o.clubRef === toRef && o.hasDossier
  );
  if (alreadyFromTarget) return { alreadyOffered: alreadyFromTarget, redirectOffer: null };

  const candidates = offers.filter(
    (o) => o.status === 'pending' && o.hasDossier && o.clubRef !== currentRef && o.clubRef !== toRef
  );
  const chosen = preferredOfferId != null
    ? candidates.find((o) => o.id === preferredOfferId) || null
    : candidates[0] || null;
  return { alreadyOffered: null, redirectOffer: chosen };
}

// Inspección de solo lectura: indica qué acción se aplicará al aceptar `toRef` sobre esta partida.
function inspectTransferPlan({ savePath, playerId = null, toRef, offerId = null }) {
  const career = readCareer(savePath);
  if (playerId != null && career.player.id !== playerId) {
    throw new Error('La partida guardada no corresponde a este jugador: sincroniza primero.');
  }
  const fromRef = career.club.ref;
  const fromClub = career.club.name || career.teams.get(fromRef)?.name || null;
  const targetTeam = career.teams.get(toRef);
  if (!targetTeam) throw new Error('Club destino no encontrado en la partida de Football Life 2027.');
  if (toRef === fromRef) throw new Error(`Ya juegas actualmente en ${targetTeam.name}.`);

  const { alreadyOffered, redirectOffer } = findRedirectableOffer(career, toRef, offerId);
  if (alreadyOffered) {
    return {
      mode: 'already_offered',
      playerId: career.player.id,
      playerName: career.player.name,
      fromRef,
      fromClub,
      toRef,
      toClub: targetTeam.name,
      gameDate: career.save?.date || null,
      offer: alreadyOffered,
      redirectOfferId: null,
      redirectFromClub: null,
    };
  }
  if (redirectOffer) {
    return {
      mode: 'offer_redirect',
      playerId: career.player.id,
      playerName: career.player.name,
      fromRef,
      fromClub,
      toRef,
      toClub: targetTeam.name,
      gameDate: career.save?.date || null,
      offer: redirectOffer,
      redirectOfferId: redirectOffer.id,
      redirectFromClub: redirectOffer.club || career.teams.get(redirectOffer.clubRef)?.name || null,
    };
  }
  return {
    mode: 'direct_transfer',
    playerId: career.player.id,
    playerName: career.player.name,
    fromRef,
    fromClub,
    toRef,
    toClub: targetTeam.name,
    gameDate: career.save?.date || null,
    offer: null,
    redirectOfferId: null,
    redirectFromClub: null,
  };
}

// Aplica un traspaso directo del jugador BAL en memoria sobre el buffer descifrado.
function directTransferInData(source, { playerId, fromRef, toRef, gameDate = null }) {
  if (!Buffer.isBuffer(source) || source.length <= PLAYER_CLUB + JOINED_DATE_REL + 4) {
    throw new Error('Datos de partida inválidos o incompletos: no se ha modificado nada.');
  }
  if (source.readUInt32LE(PLAYER_REC) !== playerId) {
    throw new Error('La partida no corresponde a tu jugador: sincroniza primero.');
  }
  if (source.readUInt32LE(PLAYER_CLUB) !== fromRef) {
    throw new Error('El club actual del jugador en la partida cambió: sincroniza primero.');
  }
  if (fromRef === toRef) {
    throw new Error('El jugador ya pertenece a este club.');
  }

  const beforeProf = readPlayerProfile(source, PLAYER_REC);
  if (!beforeProf) {
    throw new Error('No se pudo leer la ficha del jugador en la partida: no se ha modificado nada.');
  }

  const parsedDate = parseIsoDate(gameDate);
  const news = parsedDate ? { clubRef: toRef, date: gameDate } : null;

  let transferred;
  try {
    transferred = transferInData(source, { playerId, fromRef, toRef, news });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/40 joueurs/i.test(msg)) {
      throw new Error('La plantilla del club destino está llena (40 jugadores). Elige otro club interesado.');
    }
    if (/introuvable/i.test(msg)) {
      throw new Error('Club no encontrado en la partida de Football Life 2027.');
    }
    if (/n’est plus dans ce club/i.test(msg)) {
      throw new Error('El jugador ya no figura en la plantilla actual: sincroniza primero.');
    }
    if (/déjà dans ce club/i.test(msg)) {
      throw new Error('El jugador ya pertenece a la plantilla del club destino.');
    }
    throw new Error(`No se pudo preparar el traspaso en la partida: ${msg}`);
  }

  const d = transferred.data;
  const changes = ['plantillas', 'dorsales', 'conteo de plantilla'];
  if (transferred.changes.some((c) => /ordre/i.test(c))) {
    changes.push('alineación, lanzadores y capitán');
  }
  if (transferred.message !== null) {
    changes.push('mensaje de llegada en el juego');
  }

  // Actualiza el registro del club del jugador BAL (PLAYER_CLUB = 0xB7E3C0).
  d.writeUInt32LE(toRef, PLAYER_CLUB);
  d.writeUInt32LE(fromRef, PLAYER_CLUB + PREV_CLUB_REL);
  if (d.readUInt32LE(PLAYER_CLUB + HOME_CLUB_REL) === fromRef) {
    d.writeUInt32LE(toRef, PLAYER_CLUB + HOME_CLUB_REL);
  }
  changes.push('ficha de club del jugador BAL');

  if (parsedDate) {
    d.writeUInt16LE(parsedDate.year, PLAYER_CLUB + JOINED_DATE_REL);
    d[PLAYER_CLUB + JOINED_DATE_REL + 2] = parsedDate.month;
    d[PLAYER_CLUB + JOINED_DATE_REL + 3] = parsedDate.day;
    changes.push('fecha de fichaje');
  }

  // Sync BAL user-club slot (0xB628C8) and rebuild remaining season personal schedule (0xACC614/0xACC620).
  const sched = syncBalScheduleAndClubSlot(d, { fromRef, toRef, gameDate });
  changes.push(...sched.changes);

  // Verificación inmediata en memoria: las 25 capacidades y los campos del perfil siguen intactos.
  const afterProf = readPlayerProfile(d, PLAYER_REC);
  assertProfileUnchanged(beforeProf, afterProf);

  return {
    data: d,
    shirt: transferred.shirt,
    arrivalMessageType: transferred.message,
    scheduledMatches: sched.scheduledMatches,
    changes,
    beforeAbilities: beforeProf.abilities,
  };
}

// Acepta un club interesado y escribe el resultado de forma segura en BL00000000.
function acceptTransferInSave({
  savePath,
  backupDir,
  playerId,
  toRef,
  mode = 'auto',
  offerId = null,
  allowGameOpen = false,
  gameRunning = defaultGameRunning,
} = {}) {
  if (!savePath) throw new Error('No hay ninguna partida de Football Life 2027 seleccionada.');
  if (!backupDir) throw new Error('No se indicó la carpeta de copias de seguridad.');
  const targetRef = Number(toRef);
  if (!Number.isInteger(targetRef) || targetRef <= 0) {
    throw new Error('Referencia de club destino inválida.');
  }

  const runningCheck = allowGameOpen ? () => false : gameRunning;
  // Verificación temprana de juego cerrado con mensaje claro en español (safeSaveWrite vuelve a comprobarlo bajo lock).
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

  // Inspección previa para resolver el modo óptimo (y evitar tocar el archivo si la oferta ya existe).
  const plan = inspectTransferPlan({ savePath, playerId, toRef: targetRef, offerId });
  if (plan.mode === 'already_offered' && mode !== 'direct') {
    return {
      ok: true,
      mode: 'already_offered',
      playerId: plan.playerId,
      playerName: plan.playerName,
      fromRef: plan.fromRef,
      fromClub: plan.fromClub,
      toRef: targetRef,
      toClub: plan.toClub,
      shirt: null,
      offer: plan.offer,
      redirectedFrom: null,
      changes: [],
      backup: null,
      message: `${plan.toClub} ya te ha enviado una oferta oficial en Football Life 2027. Abre el juego y fírmala desde Negociaciones.`,
    };
  }

  const wantOfferRedirect = mode === 'offer' || (mode === 'auto' && plan.mode === 'offer_redirect');
  if (mode === 'offer' && plan.mode !== 'offer_redirect') {
    throw new Error('No hay ninguna oferta activa en Football Life 2027 que pueda redirigirse en este momento.');
  }

  let appliedMode = null;
  let fromRef = plan.fromRef;
  let fromClub = plan.fromClub;
  let toClub = plan.toClub;
  let playerName = plan.playerName;
  let shirt = null;
  let offer = null;
  let redirectedFrom = null;
  let arrivalMessageType = null;
  let changes = [];
  let beforeAbilities = null;
  let redirectedOfferId = null;

  const { backup } = safeSaveWrite({
    savePath,
    backupDir,
    tag: 'transfer',
    gameRunning: runningCheck,
    edit: (source) => {
      const career = readCareer(savePath);
      if (playerId != null && career.player.id !== playerId) {
        throw new Error('La partida guardada ya no corresponde a este jugador: sincroniza primero.');
      }
      const pid = career.player.id;
      fromRef = career.club.ref;
      fromClub = career.club.name || career.teams.get(fromRef)?.name || null;
      playerName = career.player.name || null;
      const targetTeam = career.teams.get(targetRef);
      if (!targetTeam) throw new Error('Club destino no encontrado en la partida.');
      toClub = targetTeam.name;
      if (targetRef === fromRef) throw new Error(`Ya juegas actualmente en ${toClub}.`);

      const beforeProf = readPlayerProfile(source, PLAYER_REC);
      if (!beforeProf) throw new Error('No se pudo leer el perfil del jugador en la partida.');
      beforeAbilities = beforeProf.abilities;

      if (wantOfferRedirect) {
        const { redirectOffer } = findRedirectableOffer(career, targetRef, offerId);
        if (redirectOffer) {
          try {
            const r = redirectInData(source, {
              playerId: pid,
              clubRef: fromRef,
              offerId: redirectOffer.id,
              toRef: targetRef,
            });
            const afterProf = readPlayerProfile(r.data, PLAYER_REC);
            assertProfileUnchanged(beforeProf, afterProf);
            appliedMode = 'offer_redirect';
            redirectedOfferId = redirectOffer.id;
            redirectedFrom = career.teams.get(r.fromRef)?.name || redirectOffer.club || null;
            changes = ['oferta redirigida', 'negociación entre clubs', ...r.changes.filter((c) => !/^(offre|négociation)$/i.test(c))];
            return r;
          } catch (err) {
            // Si se exigió modo 'offer', fallar; en modo 'auto', caer al traspaso directo si hay conflicto de negociación.
            if (mode === 'offer') throw err;
          }
        }
      }

      const r = directTransferInData(source, {
        playerId: pid,
        fromRef,
        toRef: targetRef,
        gameDate: career.save?.date || null,
      });
      appliedMode = 'direct_transfer';
      shirt = r.shirt;
      arrivalMessageType = r.arrivalMessageType;
      changes = r.changes;
      return r;
    },
    check: (d, file) => {
      const after = readCareer(file);
      const pid = playerId != null ? playerId : after.player.id;
      if (after.player.id !== pid) return false;
      const afterProf = after.player.profile;
      if (!afterProf || !beforeAbilities) return false;
      for (const [k, v] of Object.entries(beforeAbilities)) {
        if (afterProf.abilities?.[k] !== v) return false;
      }

      if (appliedMode === 'offer_redirect') {
        offer = after.player.offers.find((x) => x.id === redirectedOfferId) || null;
        return Boolean(offer && offer.clubRef === targetRef && offer.status === 'pending');
      }

      // Verificación completa del traspaso directo: club BAL, control humano, plantillas, conteos y mensaje.
      if (after.club.ref !== targetRef) return false;
      if (d.readUInt32LE(PLAYER_CLUB) !== targetRef) return false;
      if (d.readUInt32LE(PLAYER_CLUB + PREV_CLUB_REL) !== fromRef) return false;
      const aOff = teamOffset(d, fromRef);
      const bOff = teamOffset(d, targetRef);
      if (aOff < 0 || bOff < 0) return false;
      if (d[aOff + TEAM_USER_CTRL_OFFSET] === 0x00 || d[bOff + TEAM_USER_CTRL_OFFSET] !== 0x00) return false;
      const ra = rosterAt(d, aOff);
      const rb = rosterAt(d, bOff);
      if (ra.some((p) => p.id === pid)) return false;
      if (rb.at(-1)?.id !== pid) return false;
      if (d[aOff + ROSTER_COUNT_OFFSET] !== ra.length || d[bOff + ROSTER_COUNT_OFFSET] !== rb.length) return false;
      if (arrivalMessageType !== null) {
        const msgStart = messagesAt(d);
        if (msgStart < 0) return false;
        const found = Array.from({ length: MESSAGES_MAX }, (_, idx) => msgStart + idx * MESSAGE_STRIDE)
          .some((off) => d.readUInt32LE(off) === arrivalMessageType && d.readUInt32LE(off + 0x28) === pid);
        if (!found) return false;
      }
      return true;
    },
  });

  const message = appliedMode === 'offer_redirect'
    ? `Oferta oficial de ${toClub} aplicada en Football Life 2027 (redirigida desde ${redirectedFrom || 'oferta activa'}). Abre el juego y fírmala en Negociaciones.`
    : `Fichaje por ${toClub} aplicado directamente en Football Life 2027 (desde ${fromClub || 'club anterior'}, dorsal #${shirt}). Abre el juego para jugar en tu nuevo club.`;

  return {
    ok: true,
    mode: appliedMode,
    playerId: playerId ?? plan.playerId,
    playerName,
    fromRef,
    fromClub,
    toRef: targetRef,
    toClub,
    shirt,
    offer,
    redirectedFrom,
    changes,
    backup,
    message,
  };
}

module.exports = {
  acceptTransferInSave,
  directTransferInData,
  syncBalScheduleAndClubSlot,
  primaryLeagueIdInData,
  findRedirectableOffer,
  inspectTransferPlan,
  PLAYER_CLUB,
  TEAM_USER_CTRL_OFFSET,
  USER_CLUB_SLOT,
  BAL_LEAGUE_OFFSET,
  ACTIVE_COMP_OFFSET,
  ACTIVE_CLUB_OFFSET,
  BAL_SCHEDULE_HDR,
  BAL_SCHEDULE_START,
  PREV_CLUB_REL,
  HOME_CLUB_REL,
  JOINED_DATE_REL,
  ARRIVAL,
};
