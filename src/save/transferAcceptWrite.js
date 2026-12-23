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
const PREV_CLUB_REL = 0x34;         // club anterior (u32LE)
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
  changes.push('ficha de club del jugador BAL');

  if (parsedDate) {
    d.writeUInt16LE(parsedDate.year, PLAYER_CLUB + JOINED_DATE_REL);
    d[PLAYER_CLUB + JOINED_DATE_REL + 2] = parsedDate.month;
    d[PLAYER_CLUB + JOINED_DATE_REL + 3] = parsedDate.day;
    changes.push('fecha de fichaje');
  }

  // Verificación inmediata en memoria: las 25 capacidades y los campos del perfil siguen intactos.
  const afterProf = readPlayerProfile(d, PLAYER_REC);
  assertProfileUnchanged(beforeProf, afterProf);

  return {
    data: d,
    shirt: transferred.shirt,
    arrivalMessageType: transferred.message,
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

      // Verificación completa del traspaso directo: club BAL, plantillas, conteos y mensaje.
      if (after.club.ref !== targetRef) return false;
      if (d.readUInt32LE(PLAYER_CLUB) !== targetRef) return false;
      if (d.readUInt32LE(PLAYER_CLUB + PREV_CLUB_REL) !== fromRef) return false;
      const aOff = teamOffset(d, fromRef);
      const bOff = teamOffset(d, targetRef);
      if (aOff < 0 || bOff < 0) return false;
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
  findRedirectableOffer,
  inspectTransferPlan,
  PLAYER_CLUB,
  PREV_CLUB_REL,
  JOINED_DATE_REL,
  ARRIVAL,
};
