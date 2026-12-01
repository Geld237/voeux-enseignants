/**
 * Logiciel de bureau « Vœux enseignants ».
 *
 * - Démarre le serveur de l'application sur ce poste (port 4310), accessible aussi depuis le réseau
 *   local : les enseignants ouvrent leur lien personnel depuis leur navigateur pendant que le logiciel tourne.
 * - Données : dossier utilisateur du système (jamais dans le dossier d'installation), avec une sauvegarde
 *   automatique à chaque lancement (10 dernières conservées).
 * - Mises à jour : téléchargées automatiquement depuis les « Releases » GitHub du projet,
 *   installées au prochain redémarrage.
 */
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const { pathToFileURL } = require('node:url');

const PREFERRED_PORT = 4310;
const RELEASES_URL = 'https://github.com/Geld237/voeux-enseignants/releases/latest';
let mainWindow = null;
let serverUrl = null;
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

/** Port libre : 4310 de préférence (les liens envoyés aux enseignants en dépendent). */
function freePort(preferred) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => {
      const t = net.createServer();
      t.listen(0, () => {
        const { port } = t.address();
        t.close(() => resolve(port));
      });
    });
    s.listen(preferred, '0.0.0.0', () => s.close(() => resolve(preferred)));
  });
}

/**
 * Sauvegarde cohérente de la base au lancement, y compris ce qui était encore dans le journal (WAL)
 * après un arrêt brutal : SQLite intègre le journal puis écrit une copie complète (VACUUM INTO).
 */
function backupDatabase(dbFile) {
  if (!fs.existsSync(dbFile)) return;
  const dir = path.join(path.dirname(dbFile), 'sauvegardes');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 23);
  const dest = path.join(dir, `voeux-${stamp}.db`);
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    db.close();
  } catch (e) {
    console.error('Sauvegarde impossible :', e.message);
    return;
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 10))) fs.rmSync(path.join(dir, f), { force: true });
}

/**
 * Restauration demandée depuis Réglages : la sauvegarde choisie remplace la base avant le démarrage du serveur.
 * La base actuelle a déjà été copiée juste avant (backupDatabase), on peut donc revenir en arrière.
 */
function restorePending(dbFile) {
  const marker = `${dbFile}.restaurer`;
  if (!fs.existsSync(marker)) return;
  const src = fs.readFileSync(marker, 'utf8').trim();
  fs.rmSync(marker, { force: true });
  try {
    if (!fs.existsSync(src)) throw new Error('fichier introuvable');
    for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true });
    fs.copyFileSync(src, dbFile);
  } catch (e) {
    dialog.showErrorBox('Restauration impossible', `${src}\n${e.message}`);
  }
}

/** Même origine que le serveur local (comparaison stricte, pas de simple préfixe). */
const isAppUrl = (url) => {
  try {
    return new URL(url).origin === new URL(serverUrl).origin;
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

let serverModule = null;

async function boot() {
  const dataDir = app.getPath('userData');
  const dbFile = path.join(dataDir, 'voeux.db');
  fs.mkdirSync(dataDir, { recursive: true });
  backupDatabase(dbFile);
  restorePending(dbFile);

  const port = await freePort(PREFERRED_PORT);
  process.env.APP_MODE = 'desktop';
  process.env.DB_PATH = dbFile;
  process.env.PORT = String(port);

  serverModule = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  const { startServer } = serverModule;
  await startServer({ port, host: '0.0.0.0' });
  serverUrl = `http://127.0.0.1:${port}`;

  buildMenu(dataDir);
  createWindow();
  if (port !== PREFERRED_PORT) {
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      message: `Le port ${PREFERRED_PORT} est déjà utilisé : le logiciel utilise le port ${port}.`,
      detail: 'Les liens déjà envoyés aux enseignants ne fonctionneront pas tant que ce port est différent. Fermez l’autre programme puis relancez le logiciel.',
    });
  }
  setupUpdates();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 420,
    minHeight: 600,
    title: 'Vœux enseignants',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#F2F2F7',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Windows / Linux : pas de barre « Fichier, Édition… » au-dessus des onglets de l'application (ils font doublon).
    // Les raccourcis (Ctrl+C, Ctrl+F, Ctrl+1…) restent actifs ; la touche Alt affiche la barre au besoin.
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
  mainWindow.loadURL(`${serverUrl}/admin`);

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
    detail: 'Fiches de vœux, répartition des services et emplois du temps du département.\nDonnées enregistrées sur cet ordinateur ; espace en ligne partagé pour l’équipe.',
    buttons: ['OK'],
  });
}

function buildMenu(dataDir) {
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
        { label: 'Nouvelle fiche Excel vierge', accelerator: 'CmdOrCtrl+Shift+N', click: () => mainWindow?.webContents.downloadURL(`${serverUrl}/api/admin/excel/fiche.xlsx`) },
        { label: 'Importer des fiches Excel…', click: () => go('/admin/enseignants?panel=excel') },
        { type: 'separator' },
        { label: 'Exporter le suivi (CSV)', click: () => mainWindow?.webContents.downloadURL(`${serverUrl}/api/admin/export.csv`) },
        { label: 'Exporter la répartition (CSV)', click: () => mainWindow?.webContents.downloadURL(`${serverUrl}/api/admin/export-repartition.csv`) },
        { label: 'Exporter l’emploi du temps pour Hyperplanning', click: () => go('/admin/emploi-du-temps#export') },
        { label: 'Exporter toutes les données…', click: () => mainWindow?.webContents.downloadURL(`${serverUrl}/api/admin/transfer/export.json`) },
        { type: 'separator' },
        { label: 'Ouvrir le dossier des données et sauvegardes', click: () => shell.openPath(dataDir) },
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
        { label: 'Ouvrir l’espace en ligne de l’équipe', click: () => shell.openExternal('https://voeux-enseignants.voeux-gea-6d9ead.workers.dev/admin') },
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

ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, update: updateState, dataDir: app.getPath('userData') }));
ipcMain.handle('update:install', () => installUpdate());
ipcMain.handle('update:check', () => checkUpdates(true));
ipcMain.handle('update:download-page', () => shell.openExternal(RELEASES_URL));
ipcMain.handle('backup:choose-folder', async () => {
  const r = await dialog.showOpenDialog({ title: 'Dossier de sauvegarde (par ex. votre dossier Google Drive)', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('backup:open-folder', (_e, dir) => (typeof dir === 'string' && path.isAbsolute(dir) ? shell.openPath(dir) : null));
ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0); });

app.on('window-all-closed', () => app.quit());
// Dernière sauvegarde dans le dossier choisi (Google Drive…) à la fermeture.
let finalBackupDone = false;
app.on('before-quit', () => {
  if (finalBackupDone || !serverModule) return;
  finalBackupDone = true;
  try {
    if (serverModule.backupDir()) serverModule.backupNow('fermeture'); // synchrone : terminée avant la fermeture
  } catch (e) {
    console.error('Sauvegarde à la fermeture impossible :', e.message);
  }
});
