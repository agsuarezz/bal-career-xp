'use strict';
// Bouton « Lancer le jeu » (propriétaire 2026-11-29). Le dossier du jeu : celui des Réglages, sinon le seul détecté,
// sinon celui dont le nom porte l'année de la sauvegarde (…\2027\save → « SP Football Life 2027 »), sinon null (l'appli
// demande). Le programme : le lanceur du patch (« FL 2027 start.exe », celui du raccourci du bureau), sinon sider.exe,
// sinon l'exe du jeu. Lancé par « start » de Windows depuis le dossier du jeu : même dossier de travail qu'un raccourci,
// et la demande d'élévation (UAC) passe si le lanceur en a besoin.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const NOT_LAUNCHERS = /unins|uninstall|setting|switcher|manager|update|crash|config/i;

/** Le programme à lancer dans ce dossier, ou null. */
function findLauncher(dir, files = safeList(dir)) {
  const exes = files.filter((f) => /\.exe$/i.test(f));
  const pick = (re) => exes.find((f) => re.test(f) && !NOT_LAUNCHERS.test(f));
  const name = pick(/start/i) || pick(/launcher/i);
  if (name) return path.join(dir, name);
  for (const sider of [path.join(dir, 'sider.exe'), path.join(dir, 'SiderAddons', 'sider.exe')]) if (fs.existsSync(sider)) return sider;
  const game = exes.filter((f) => /^FL_?\d+\.exe$/i.test(f)).sort().reverse()[0] || exes.find((f) => /^PES2021\.exe$/i.test(f));
  return game ? path.join(dir, game) : null;
}

function safeList(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

/** Le dossier du jeu à lancer pour ces réglages, parmi ceux détectés ; null = à demander. */
function pickGameDir(settings, detected) {
  if (settings?.gameDir) return settings.gameDir;
  if (detected.length === 1) return detected[0];
  const year = /\b(20\d\d)\b/.exec(String(settings?.savePath || ''))?.[1];
  return (year && detected.find((d) => path.basename(d).includes(year))) || null;
}

/** Lance le programme (détaché : LifeLegend peut se fermer, le jeu continue). */
function launch(exe) {
  const dir = path.dirname(exe);
  if (/["%]/.test(exe)) throw new Error('Chemin du jeu inattendu.');
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" /D "${dir}" "${exe}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  child.unref();
}

/** Nom court du jeu pour le bouton (« FL27 », « PES 2021 »), d'après l'exe du dossier ; null si inconnu. */
function gameLabel(dir, files = safeList(dir)) {
  const fl = files.map((f) => /^FL_?(?:20)?(\d\d)\.exe$/i.exec(f)).find(Boolean);
  if (fl) return `FL${fl[1]}`;
  return files.some((f) => /^PES2021\.exe$/i.test(f)) ? 'PES 2021' : null;
}

module.exports = { findLauncher, pickGameDir, launch, gameLabel };
