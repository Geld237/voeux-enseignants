/**
 * Logiciel de bureau « Vœux enseignants ».
 *
 * - Ouvre l'espace en ligne de l'équipe (même adresse que dans le navigateur) : mêmes comptes, mêmes données
 *   pour tous les membres, qu'ils passent par le logiciel ou par le navigateur.
 * - Données saisies dans une ancienne version (1.0 à 1.8, base sur cet ordinateur) : proposées une fois à
 *   l'export, pour les importer dans l'espace en ligne (Réglages › Transférer les données). Rien n'est effacé.
 * - Mises à jour : téléchargées automatiquement depuis les « Releases » GitHub du projet,
 *   installées au prochain redémarrage.
 */
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ONLINE_URL = (!app.isPackaged && process.env.VOEUX_URL) || 'https://voeux-enseignants.voeux-gea-6d9ead.workers.dev'; // VOEUX_URL : essais en développement
const RELEASES_URL = 'https://github.com/Geld237/voeux-enseignants/releases/latest';
let mainWindow = null;
let updateState = { status: 'idle' };

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(boot).catch(fatal);
}

function fatal(err) {
  dialog.showErrorBox('Vœux enseignants', `Le logiciel n'a pas pu démarrer.\n\n${err?.stack || err}`);
  app.quit();
}

/** Même origine que l'espace en ligne (comparaison stricte, pas de simple préfixe). */
const isAppUrl = (url) => {
  try {
    return new URL(url).origin === new URL(ONLINE_URL).origin;
  } catch {
    return false;
  }
};
/** Liens externes : seulement le web et les e-mails, jamais file:, javascript:, etc. */
const openExternalSafe = (url) => {
  try {
    if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url);
  } catch {
    /* lien invalide ignoré */
  }
};

/* ---------- données de l'ancienne version (base locale) ---------- */

const dataDir = () => app.getPath('userData');
const oldDbFile = () => path.join(dataDir(), 'voeux.db');
const migrationMarker = () => path.join(dataDir(), 'donnees-locales-traitees.txt');
// Ni les sessions, ni les comptes, ni les réglages propres au poste ne sont transférés (comme l'export de l'application).
const NOT_TRANSFERRED = new Set(['sessions', 'user_sessions', 'users', 'rate_limits']);
const LOCAL_SETTINGS = new Set(['passwordHash', 'onlineUrl', 'onlineSyncKey', 'onlineLast', 'backupDir', 'backupLast', 'appUrl', 'smtpPass', 'smtpUser', 'smtpHost', 'smtpPort', 'brevoKey']);

/** Ce que contient la base locale : null s'il n'y a rien d'utile (aucune base, ou seulement les données de démonstration). */
function oldDataSummary() {
  if (!fs.existsSync(oldDbFile())) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(oldDbFile(), { readOnly: true });
    const n = (sql) => { try { return db.prepare(sql).get().n; } catch { return 0; } };
    const out = {
      teachers: n("SELECT COUNT(*) n FROM teachers WHERE email NOT LIKE '%@univ-demo.fr'"),
      responses: n("SELECT COUNT(*) n FROM responses WHERE data IS NOT NULL AND data <> '{}'"),
      assignments: n('SELECT COUNT(*) n FROM assignments'),
      placements: n('SELECT COUNT(*) n FROM placements'),
    };
    db.close();
    return out.teachers + out.responses + out.assignments + out.placements > 0 ? out : null;
  } catch (e) {
    console.error('Lecture de la base locale impossible :', e.message);
    return null;
  }
}

/** Écrit le fichier d'export (même format que « Exporter toutes les données ») et renvoie son chemin. */
function exportOldData(dest) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(oldDbFile(), { readOnly: true });
  const tables = {};
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()
    .map((t) => t.name).filter((t) => !NOT_TRANSFERRED.has(t) && !t.startsWith('_'));
  for (const t of names) {
    let rows = db.prepare(`SELECT * FROM "${t}"`).all().map((r) => ({ ...r }));
    if (t === 'settings') rows = rows.filter((r) => !LOCAL_SETTINGS.has(r.key));
    tables[t] = rows;
  }
  db.close();
  fs.writeFileSync(dest, JSON.stringify({ format: 'voeux-enseignants', version: 1, exportedAt: new Date().toISOString(), tables }));
  return dest;
}

async function offerOldDataExport(force = false) {
  const summary = oldDataSummary();
  if (!summary) {
    if (force) dialog.showMessageBox(mainWindow, { type: 'info', message: 'Aucune donnée saisie dans l’ancienne version sur cet ordinateur.' });
    return;
  }
  if (!force && fs.existsSync(migrationMarker())) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'Données de l’ancienne version',
    message: 'Le logiciel ouvre maintenant l’espace en ligne de l’équipe : mêmes comptes et mêmes données pour tous.',
    detail: `Des données ont été saisies dans l’ancienne version, sur cet ordinateur : ${summary.teachers} enseignant(s), ${summary.responses} fiche(s), `
      + `${summary.assignments} affectation(s), ${summary.placements} séance(s) d’emploi du temps.\n\n`
      + 'Pour les retrouver en ligne : enregistrez-les dans un fichier, puis dans Réglages › Transférer les données › « Importer ».\n'
      + 'Attention : l’import remplace les données en ligne (les comptes ne sont pas touchés). Ne le faites pas si l’équipe a déjà travaillé en ligne.\n\n'
      + 'Ces données restent de toute façon sur cet ordinateur ; vous pourrez les exporter plus tard (Aide › Données de l’ancienne version).',
    buttons: ['Enregistrer le fichier…', 'Plus tard', 'Ne plus demander'],
    defaultId: 0, cancelId: 1,
  });
  if (response === 2) fs.writeFileSync(migrationMarker(), `Ne plus demander : ${new Date().toISOString()}\n`);
  if (response !== 0) return;
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Enregistrer les données de l’ancienne version',
    defaultPath: path.join(app.getPath('documents'), `voeux-donnees-ordinateur-${new Date().toISOString().slice(0, 10)}.json`),
    filters: [{ name: 'Export Vœux enseignants', extensions: ['json'] }],
  });
  if (canceled || !filePath) return;
  try {
    exportOldData(filePath);
    fs.writeFileSync(migrationMarker(), `Exporté vers ${filePath} : ${new Date().toISOString()}\n`);
    dialog.showMessageBox(mainWindow, {
      type: 'info', message: 'Fichier enregistré.',
      detail: `${filePath}\n\nDans le logiciel : Réglages › Transférer les données › « Importer », puis choisissez ce fichier.`,
    });
    mainWindow?.webContents.send('navigate', '/admin/reglages');
  } catch (e) {
    dialog.showErrorBox('Export impossible', e.message);
  }
}

async function boot() {
  fs.mkdirSync(dataDir(), { recursive: true });
  buildMenu();
  createWindow();
  setupUpdates();
  mainWindow.webContents.once('did-finish-load', () => setTimeout(() => offerOldDataExport(false), 1500));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 420,
    minHeight: 600,
    title: 'Vœux enseignants',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#F2F2F7',
    // Une seule ligne en haut : la barre de l'application sert de barre de titre (on la tire pour déplacer la fenêtre),
    // avec les boutons de la fenêtre au bout (Windows : à droite ; Mac : pastilles à gauche).
    // Pas de barre « Fichier, Édition… » non plus : les raccourcis (Ctrl+C, Ctrl+F, Ctrl+1…) restent actifs.
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 16, y: 20 } }
      : { titleBarOverlay: { color: '#f2f2f7', symbolColor: '#3a3a3c', height: 56 } }),
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`${ONLINE_URL}/admin`);
  // Pas de connexion Internet (ou espace en ligne injoignable) : page d'attente avec « Réessayer ».
  mainWindow.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isAppUrl(url)) mainWindow.loadFile(path.join(__dirname, 'hors-ligne.html'), { query: { url: `${ONLINE_URL}/admin` } });
  });

  // Liens externes (aide, GitHub…) : navigateur du système. Liens internes : dans la fenêtre.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: 'allow' };
    openExternalSafe(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) {
      e.preventDefault();
      openExternalSafe(url);
    }
  });
  // Exports CSV / JSON : boîte « Enregistrer sous ».
  mainWindow.webContents.session.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
  });
}

/** Ouvre un écran de l'application (menus, raccourcis). */
const go = (route) => mainWindow?.webContents.send('navigate', route);

function aboutBox() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'À propos',
    message: `Vœux enseignants — version ${app.getVersion()}`,
    detail: 'Fiches de vœux, répartition des services et emplois du temps du département.\nLe logiciel ouvre l’espace en ligne de l’équipe : mêmes comptes et mêmes données que dans le navigateur.',
    buttons: ['OK'],
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  // Même ordre que les onglets de l'application (Ctrl+1 … Ctrl+8)
  const tabs = [
    ['Suivi des réponses', '/admin/enseignants'], ['Messages', '/admin/messages'], ['Répartition', '/admin/repartition'], ['Calendrier', '/admin/calendrier'],
    ['Groupes', '/admin/groupes'], ['Salles', '/admin/salles'], ['Emploi du temps', '/admin/emploi-du-temps'], ['Réglages', '/admin/reglages'],
  ];
  const template = [
    ...(isMac ? [{
      label: 'Vœux enseignants',
      submenu: [
        { label: 'À propos de Vœux enseignants', click: aboutBox },
        { label: 'Rechercher des mises à jour…', click: () => checkUpdates(true) },
        { type: 'separator' },
        { label: 'Réglages…', accelerator: 'Cmd+,', click: () => go('/admin/reglages') },
        { type: 'separator' },
        { role: 'hide', label: 'Masquer Vœux enseignants' }, { role: 'hideOthers', label: 'Masquer les autres' }, { role: 'unhide', label: 'Tout afficher' },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter Vœux enseignants' },
      ],
    }] : []),
    {
      label: 'Fichier',
      submenu: [
        { label: 'Nouvelle fiche Excel vierge', accelerator: 'CmdOrCtrl+Shift+N', click: () => mainWindow?.webContents.downloadURL(`${ONLINE_URL}/api/admin/excel/fiche.xlsx`) },
        { label: 'Importer des fiches Excel…', click: () => go('/admin/enseignants?panel=excel') },
        { type: 'separator' },
        { label: 'Exporter le suivi (CSV)', click: () => mainWindow?.webContents.downloadURL(`${ONLINE_URL}/api/admin/export.csv`) },
        { label: 'Exporter la répartition (CSV)', click: () => mainWindow?.webContents.downloadURL(`${ONLINE_URL}/api/admin/export-repartition.csv`) },
        { label: 'Exporter l’emploi du temps pour Hyperplanning', click: () => go('/admin/emploi-du-temps#export') },
        { label: 'Exporter toutes les données…', click: () => mainWindow?.webContents.downloadURL(`${ONLINE_URL}/api/admin/transfer/export.json`) },
        { type: 'separator' },
        { label: 'Données de l’ancienne version (sur cet ordinateur)…', click: () => offerOldDataExport(true) },
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'Réglages', accelerator: 'Ctrl+,', click: () => go('/admin/reglages') }, { type: 'separator' }, { role: 'quit', label: 'Quitter', accelerator: 'Alt+F4' }]),
      ],
    },
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' },
        { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' },
        { role: 'pasteAndMatchStyle', label: 'Coller sans la mise en forme' }, { role: 'selectAll', label: 'Tout sélectionner' },
        { type: 'separator' },
        { label: 'Rechercher…', accelerator: 'CmdOrCtrl+F', click: () => mainWindow?.webContents.send('find') },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        ...tabs.map(([label, route], i) => ({ label, accelerator: `CmdOrCtrl+${i + 1}`, click: () => go(route) })),
        { type: 'separator' },
        { role: 'reload', label: 'Actualiser', accelerator: 'CmdOrCtrl+R' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Taille réelle' }, { role: 'zoomIn', label: 'Agrandir le texte' }, { role: 'zoomOut', label: 'Réduire le texte' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' },
      ],
    },
    {
      label: 'Fenêtre',
      submenu: [
        { role: 'minimize', label: 'Réduire dans la barre des tâches' },
        ...(isMac ? [{ role: 'zoom', label: 'Agrandir la fenêtre' }, { type: 'separator' }, { role: 'front', label: 'Tout ramener au premier plan' }] : [{ role: 'close', label: 'Fermer la fenêtre' }]),
      ],
    },
    {
      role: 'help',
      label: 'Aide',
      submenu: [
        { label: 'Guide d’utilisation', click: () => shell.openExternal('https://github.com/Geld237/voeux-enseignants#readme') },
        { label: 'Ouvrir dans le navigateur', click: () => shell.openExternal(`${ONLINE_URL}/admin`) },
        { label: 'Données de l’ancienne version (sur cet ordinateur)…', click: () => offerOldDataExport(true) },
        { label: 'Signaler un problème…', click: () => shell.openExternal('https://github.com/Geld237/voeux-enseignants/issues/new') },
        { type: 'separator' },
        { label: 'Rechercher des mises à jour…', click: () => checkUpdates(true) },
        { label: 'Télécharger la dernière version', click: () => shell.openExternal(RELEASES_URL) },
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'À propos de Vœux enseignants', click: aboutBox }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------- mises à jour automatiques ---------- */

let autoUpdater = null;
function sendUpdateState(state) {
  updateState = state;
  mainWindow?.webContents.send('update-state', state);
}

function setupUpdates() {
  if (!app.isPackaged) return; // pas de mise à jour en développement
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return;
  }
  // macOS n'installe que des mises à jour signées par un compte développeur Apple : sans signature,
  // on signale la nouvelle version et on propose de la télécharger depuis la page des versions.
  const manual = process.platform === 'darwin' && !process.env.CSC_SIGNED;
  autoUpdater.autoDownload = !manual;
  autoUpdater.autoInstallOnAppQuit = !manual;
  autoUpdater.on('checking-for-update', () => sendUpdateState({ status: 'checking' }));
  autoUpdater.on('update-available', (i) =>
    sendUpdateState(manual ? { status: 'manual', version: i.version, url: RELEASES_URL } : { status: 'downloading', version: i.version }));
  autoUpdater.on('update-not-available', () => sendUpdateState({ status: 'up-to-date' }));
  autoUpdater.on('download-progress', (p) => sendUpdateState({ status: 'downloading', version: updateState.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => sendUpdateState({ status: 'ready', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes : '' }));
  autoUpdater.on('error', (e) => sendUpdateState({ status: 'error', message: String(e?.message || e) }));
  checkUpdates(false);
  setInterval(() => checkUpdates(false), 6 * 3600_000);
}

/**
 * Vérifie les mises à jour. Renvoie l'état au bouton qui l'a demandé (et l'affiche si `interactive`).
 * En cas d'échec (réseau, antivirus, version non signée…), propose toujours la page de téléchargement.
 */
async function checkUpdates(interactive) {
  if (!autoUpdater) {
    const state = { status: 'unavailable', message: 'Mises à jour automatiques disponibles seulement dans la version installée.' };
    if (interactive) dialog.showMessageBox(mainWindow, { message: state.message });
    return state;
  }
  try {
    const r = await autoUpdater.checkForUpdates();
    const latest = r?.updateInfo?.version;
    if (!latest || latest === app.getVersion()) {
      const state = { status: 'up-to-date', version: app.getVersion() };
      sendUpdateState(state);
      if (interactive) dialog.showMessageBox(mainWindow, { type: 'info', message: `Vous avez la dernière version (${app.getVersion()}).` });
      return state;
    }
    if (interactive && updateState.status === 'manual') {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'info', message: `La version ${latest} est disponible.`,
        detail: 'Sur Mac, téléchargez-la puis remplacez l’application dans le dossier Applications (vos données sont conservées).',
        buttons: ['Télécharger', 'Plus tard'], defaultId: 0,
      });
      if (response === 0) shell.openExternal(RELEASES_URL);
    }
    return updateState;
  } catch (e) {
    const state = { status: 'error', message: String(e?.message || e) };
    sendUpdateState(state);
    if (interactive) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', message: 'La mise à jour automatique n’a pas abouti.',
        detail: `Vous pouvez télécharger la dernière version et l’installer par-dessus (vos données sont conservées).\n\nDétail : ${state.message}`,
        buttons: ['Télécharger', 'Fermer'], defaultId: 0,
      });
      if (response === 0) shell.openExternal(RELEASES_URL);
    }
    return state;
  }
}

/** Installe la mise à jour téléchargée : on ferme proprement les fenêtres, puis l'installateur relance le logiciel. */
function installUpdate() {
  if (!autoUpdater || updateState.status !== 'ready') {
    shell.openExternal(RELEASES_URL);
    return;
  }
  setImmediate(() => {
    try {
      app.removeAllListeners('window-all-closed');
      for (const w of BrowserWindow.getAllWindows()) {
        w.removeAllListeners('close');
        w.close();
      }
      autoUpdater.quitAndInstall(true, true); // installation silencieuse, puis relance
    } catch (e) {
      dialog.showErrorBox('Mise à jour', `Installation impossible : ${e?.message || e}\nTéléchargez la dernière version depuis la page des versions.`);
      shell.openExternal(RELEASES_URL);
    }
  });
}

ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, update: updateState, online: true }));
ipcMain.handle('app:old-data', () => offerOldDataExport(true));
// Couleur derrière les boutons de la fenêtre (Windows / Linux) : celle du haut de la page affichée.
ipcMain.handle('titlebar:color', (_e, color) => {
  if (process.platform === 'darwin' || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return;
  try { mainWindow?.setTitleBarOverlay({ color }); } catch { /* fenêtre sans barre personnalisée */ }
});
ipcMain.handle('update:install', () => installUpdate());
ipcMain.handle('update:check', () => checkUpdates(true));
ipcMain.handle('update:download-page', () => shell.openExternal(RELEASES_URL));
ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0); });

app.on('window-all-closed', () => app.quit());
