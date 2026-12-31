/**
 * Logiciel de bureau « Vœux enseignants » — données sur cet ordinateur.
 *
 * - Démarre le serveur de l'application sur ce poste, qui n'écoute que ce poste (127.0.0.1) : rien ne part
 *   sur Internet ni sur le réseau local. La base est dans le dossier utilisateur du système
 *   (jamais dans le dossier d'installation) : voeux-local.db.
 * - Sauvegardes : copie complète à chaque lancement et à la fermeture (dossier « sauvegardes » à côté de la base,
 *   ou dossier choisi dans Réglages), toutes les 2 heures, et avant chaque fichier reçu d'un collègue.
 * - Travail à deux : on se passe la base par fichier (Réglages › Passer la main).
 * - Mises à jour : téléchargées automatiquement depuis les « Releases » GitHub du projet, installées au prochain
 *   redémarrage (le logiciel ne transmet aucune donnée pour cela).
 */
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, nativeTheme, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const { pathToFileURL } = require('node:url');

const PREFERRED_PORT = 4310;
const RELEASES_URL = 'https://github.com/Geld237/voeux-enseignants/releases/latest';
let mainWindow = null;
let serverUrl = null;
let serverModule = null;
let updateState = { status: 'idle' };
/** Travail à deux en réseau : « seul », « serveur » ou « poste » (relié à remote.url avec remote.token). */
let netCfg = { role: 'seul' };
let remote = null; // poste relié : { url, token, online }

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

/** Même origine que le serveur de ce poste, ou que l'ordinateur-serveur pour un poste relié (comparaison stricte). */
const isAppUrl = (url) => {
  try {
    const o = new URL(url).origin;
    return o === new URL(serverUrl).origin || (remote && o === new URL(remote.url).origin);
  } catch {
    return false;
  }
};
/** Adresse affichée dans la fenêtre : le serveur (poste relié en ligne) ou ce poste. */
const currentBase = () => (remote?.online ? remote.url : serverUrl);
/** Liens externes : seulement le web et les e-mails, jamais file:, javascript:, etc. */
const openExternalSafe = (url) => {
  try {
    if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url);
  } catch {
    /* lien invalide ignoré */
  }
};

/* ---------- base de données sur cet ordinateur ---------- */

const dataDir = () => app.getPath('userData');
// Nouveau nom : la base des versions 1.0 à 1.8 (voeux.db) date d'avant l'espace en ligne ; on ne la reprend pas
// par erreur. Les données à jour viennent du fichier exporté de l'espace en ligne (Réglages › Passer la main).
const dbFile = () => path.join(dataDir(), 'voeux-local.db');

/** Port libre sur ce poste : 4310 de préférence. */
function freePort(preferred) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => {
      const t = net.createServer();
      t.listen(0, '127.0.0.1', () => {
        const { port } = t.address();
        t.close(() => resolve(port));
      });
    });
    s.listen(preferred, '127.0.0.1', () => s.close(() => resolve(preferred)));
  });
}

/**
 * Copie cohérente de la base au lancement (y compris ce qui était encore dans le journal WAL après un arrêt brutal),
 * dans le dossier « sauvegardes » à côté de la base ; les 15 dernières sont gardées.
 */
function launchBackup(file) {
  if (!fs.existsSync(file)) return;
  const dir = path.join(path.dirname(file), 'sauvegardes');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T.]/g, '-').slice(0, 19);
  const dest = path.join(dir, `voeux-lancement-${stamp}.db`);
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    db.close();
  } catch (e) {
    console.error('Sauvegarde au lancement impossible :', e.message);
    return;
  }
  const files = fs.readdirSync(dir).filter((f) => f.startsWith('voeux-lancement-') && f.endsWith('.db')).sort();
  for (const f of files.slice(0, Math.max(0, files.length - 15))) fs.rmSync(path.join(dir, f), { force: true });
}

/** Restauration demandée dans Réglages : la sauvegarde choisie remplace la base avant le démarrage du serveur. */
function restorePending(file) {
  const marker = `${file}.restaurer`;
  if (!fs.existsSync(marker)) return;
  const src = fs.readFileSync(marker, 'utf8').trim();
  fs.rmSync(marker, { force: true });
  try {
    if (!fs.existsSync(src)) throw new Error('fichier introuvable');
    for (const ext of ['-wal', '-shm']) fs.rmSync(file + ext, { force: true });
    fs.copyFileSync(src, file);
  } catch (e) {
    dialog.showErrorBox('Restauration impossible', `${src}\n${e.message}`);
  }
}

async function boot() {
  fs.mkdirSync(dataDir(), { recursive: true });
  const file = dbFile();
  const firstRun = !fs.existsSync(file);
  launchBackup(file);
  restorePending(file);

  netCfg = readNetConfig();
  const role = ['serveur', 'poste', 'dossier'].includes(netCfg.role) ? netCfg.role : 'seul';
  // Ordinateur-serveur : port fixe (l'adresse donnée aux collègues ne change pas) et écoute sur le réseau local.
  const port = role === 'serveur' ? PREFERRED_PORT : await freePort(PREFERRED_PORT);
  process.env.APP_MODE = 'desktop';
  process.env.DB_PATH = file;
  process.env.PORT = String(port);
  process.env.VOEUX_ROLE = role;
  serverModule = await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
  try {
    await serverModule.startServer({ port, host: role === 'serveur' ? '0.0.0.0' : '127.0.0.1' });
  } catch (e) {
    if (role === 'serveur') {
      dialog.showErrorBox('Mode serveur', `Le port ${PREFERRED_PORT} est déjà utilisé sur cet ordinateur : le serveur ne peut pas démarrer.\n\n${e.message}`);
    }
    throw e;
  }
  serverUrl = `http://127.0.0.1:${port}`;
  if (role === 'poste' && netCfg.serverUrl && netCfg.token) remote = { url: netCfg.serverUrl, token: netCfg.token, online: false };

  buildMenu();
  createWindow();
  setupUpdates();
  if (remote) startRemoteLink();
  if (role === 'dossier' && netCfg.folder) startFolderLink(netCfg.folder);
  if (firstRun && !remote) mainWindow.webContents.once('did-finish-load', () => setTimeout(welcome, 1200));
}

function readNetConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), 'reseau.json'), 'utf8'));
  } catch {
    return { role: 'seul' };
  }
}

/* ---------- poste relié à l'ordinateur-serveur ---------- */

let syncTimer = null;
let lastPull = 0;
const setTitle = () => {
  if (!mainWindow || !remote) return;
  mainWindow.setTitle(remote.online ? 'Vœux enseignants — sur le serveur' : 'Vœux enseignants — hors ligne (copie de ce poste)');
};

/** Envoie les changements en attente et met à jour la copie de ce poste (sans bloquer la fenêtre). */
async function syncNow() {
  try {
    await serverModule.syncWithServer({ url: remote.url, token: remote.token });
    lastPull = Date.now();
    return true;
  } catch (e) {
    console.warn('Synchronisation :', e.message);
    return false;
  }
}

/**
 * Toutes les 15 s : le serveur répond-il ? En ligne, la fenêtre travaille sur le serveur (copie de ce poste mise à jour
 * toutes les 5 minutes). Hors ligne, elle travaille sur la copie de ce poste ; au retour du serveur, les changements
 * faits ici lui sont envoyés avant de repasser sur le serveur.
 */
async function checkRemote() {
  const ping = await serverModule.pingServer(remote.url, remote.token);
  if (ping.ok && !remote.online) {
    const synced = await syncNow();
    if (!synced && serverModule.posteStatus().pending > 0) return; // changements pas encore partis : on reste sur la copie
    remote.online = true;
    serverModule.setOnline(true);
    mainWindow?.loadURL(`${remote.url}/admin`);
  } else if (!ping.ok && remote.online) {
    remote.online = false;
    serverModule.setOnline(false);
    mainWindow?.loadURL(`${serverUrl}/admin`);
  } else if (ping.ok && Date.now() - lastPull > 5 * 60_000) {
    syncNow();
  } else if (!ping.ok) {
    serverModule.setOnline(false);
  }
  setTitle();
}

function startRemoteLink() {
  serverModule.setOnline(false);
  checkRemote().catch(() => {});
  syncTimer = setInterval(() => checkRemote().catch(() => {}), 15_000);
}

/* ---------- dossier partagé (Google Drive, OneDrive…) : travail à plusieurs sans être sur le même réseau ---------- */

let folderTimer = null;
function startFolderLink(folder) {
  const tick = () => serverModule.folderSync(folder).then((r) => {
    if (mainWindow && r) mainWindow.setTitle(`Vœux enseignants — dossier partagé${r.received ? ` (mis à jour${r.from ? ` par ${r.from}` : ''})` : ''}`);
  }).catch((e) => {
    console.warn('Dossier partagé :', e.message);
    mainWindow?.setTitle('Vœux enseignants — dossier partagé inaccessible');
  });
  setTimeout(tick, 1500);
  folderTimer = setInterval(tick, 20_000);
}

/** Premier lancement : comment récupérer les données (fichier de l'espace en ligne ou d'un collègue). */
function welcome() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Bienvenue',
    message: 'Les données sont désormais enregistrées sur cet ordinateur uniquement.',
    detail: '1. Créez le mot de passe de ce poste (écran suivant).\n'
      + '2. Récupérez les données : Réglages › Passer la main › « Recevoir le fichier d’un collègue », '
      + 'puis choisissez le fichier exporté de l’espace en ligne (ou envoyé par votre collègue).\n\n'
      + 'Ensuite, une seule personne travaille à la fois : quand vous avez fini, « Envoyer mes données » '
      + 'et transmettez le fichier par la messagerie ou le Drive de l’université.',
    buttons: ['OK'],
  });
}

function createWindow() {
  // Taille de départ adaptée à l'écran (zone utile, sans la barre des tâches) : le bas de la fenêtre reste visible
  const work = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1320, work.width);
  const height = Math.min(880, work.height);
  mainWindow = new BrowserWindow({
    width,
    height,
    x: work.x + Math.max(0, Math.round((work.width - width) / 2)),
    y: work.y + Math.max(0, Math.round((work.height - height) / 2)),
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
  // Zoom avec la souris (Ctrl + molette, ou pincement sur le pavé tactile), gardé d'une fois sur l'autre
  const zoomFile = path.join(app.getPath('userData'), 'zoom.json');
  let zoom = 0;
  try { zoom = Number(JSON.parse(fs.readFileSync(zoomFile, 'utf8')).level) || 0; } catch { /* pas encore réglé */ }
  const setZoom = (z) => {
    zoom = Math.max(-3, Math.min(4, Math.round(z * 2) / 2));
    mainWindow.webContents.setZoomLevel(zoom);
    try { fs.writeFileSync(zoomFile, JSON.stringify({ level: zoom })); } catch { /* disque */ }
  };
  mainWindow.webContents.on('did-finish-load', () => mainWindow.webContents.setZoomLevel(zoom));
  mainWindow.webContents.on('zoom-changed', (_e, dir) => setZoom(mainWindow.webContents.getZoomLevel() + (dir === 'in' ? 0.5 : -0.5)));
  mainWindow.webContents.setVisualZoomLevelLimits(1, 3).catch(() => {});
  mainWindow.webContents.on('before-input-event', (_e, input) => {
    // Ctrl/Cmd + 0 : taille réelle (aussi dans le menu Affichage)
    if ((input.control || input.meta) && input.type === 'keyDown' && input.key === '0') setZoom(0);
  });
  // Fenêtre agrandie à la main au-delà de l'écran : on la ramène dans la zone utile (le bord bas sous la barre des tâches sinon)
  const fitToScreen = () => {
    if (!mainWindow || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    const b = mainWindow.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const w = Math.min(b.width, area.width);
    const h = Math.min(b.height, area.height);
    const x = Math.min(Math.max(b.x, area.x), area.x + area.width - w);
    const y = Math.min(Math.max(b.y, area.y), area.y + area.height - h);
    if (w !== b.width || h !== b.height || x !== b.x || y !== b.y) mainWindow.setBounds({ x, y, width: w, height: h });
  };
  mainWindow.on('resized', fitToScreen);
  mainWindow.on('moved', fitToScreen);
  mainWindow.loadURL(`${serverUrl}/admin`); // poste relié : bascule sur le serveur dès qu'il répond (checkRemote)

  // Liens externes (aide, GitHub…) : navigateur du système. Liens internes : dans la fenêtre.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Emploi du temps « toutes les semaines » : un vrai fichier PDF (A4 paysage), ouvert dans le lecteur PDF du système
    if (isAppUrl(url) && ['/api/admin/planning/print', '/api/admin/planning/summary'].includes(new URL(url).pathname)) { savePlanningPdf(url); return { action: 'deny' }; }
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

/**
 * Rend la page d'impression de l'emploi du temps dans une fenêtre cachée (même session, donc même connexion),
 * l'enregistre en PDF (A4 paysage, une semaine par page) puis l'ouvre.
 */
async function savePlanningPdf(url) {
  const win = new BrowserWindow({ show: false, webPreferences: { session: mainWindow.webContents.session, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  try {
    await win.loadURL(url);
    const title = (await win.webContents.executeJavaScript('document.title').catch(() => '')) || 'Emploi du temps';
    const pdf = await win.webContents.printToPDF({ landscape: new URL(url).pathname.endsWith('/print'), pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
    const safe = String(title).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w -]+/g, '-').replace(/-+/g, '-').trim().slice(0, 80) || 'Emploi du temps';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Enregistrer l’emploi du temps en PDF',
      defaultPath: path.join(app.getPath('downloads'), `${safe}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return;
    fs.writeFileSync(filePath, pdf);
    const err = await shell.openPath(filePath);
    if (err) dialog.showMessageBox(mainWindow, { type: 'info', message: 'PDF enregistré', detail: filePath });
  } catch (e) {
    dialog.showErrorBox('PDF de l’emploi du temps', `Le PDF n’a pas pu être créé : ${e.message}`);
  } finally {
    win.destroy();
  }
}

/** Ouvre un écran de l'application (menus, raccourcis). */
const go = (route) => mainWindow?.webContents.send('navigate', route);

function aboutBox() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'À propos',
    message: `Vœux enseignants — version ${app.getVersion()}`,
    detail: `Fiches de vœux, répartition des services et emplois du temps du département.\nDonnées enregistrées sur cet ordinateur uniquement :\n${dbFile()}`,
    buttons: ['OK'],
  });
}

function buildMenu() {
  const URL0 = { toString: () => currentBase() }; // adresse en cours (serveur ou ce poste)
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
        { label: 'Nouvelle fiche Excel vierge', accelerator: 'CmdOrCtrl+Shift+N', click: () => mainWindow?.webContents.downloadURL(`${URL0}/api/admin/excel/fiche.xlsx`) },
        { label: 'Importer des fiches Excel…', click: () => go('/admin/enseignants?panel=excel') },
        { type: 'separator' },
        { label: 'Exporter le suivi (CSV)', click: () => mainWindow?.webContents.downloadURL(`${URL0}/api/admin/export.csv`) },
        { label: 'Exporter la répartition (CSV)', click: () => mainWindow?.webContents.downloadURL(`${URL0}/api/admin/export-repartition.csv`) },
        { label: 'Exporter vers Hyperplanning', click: () => go('/admin/hyperplanning') },
        { type: 'separator' },
        { label: 'Passer la main (envoyer / recevoir les données)…', click: () => go('/admin/reglages#passer-la-main') },
        { label: 'Travail à deux en réseau…', click: () => (remote?.online ? mainWindow?.loadURL(`${serverUrl}/admin/reglages#reseau`) : go('/admin/reglages#reseau')) },
        ...(remote ? [
          { label: 'Synchroniser avec le serveur maintenant', click: async () => { remote.online = false; await checkRemote(); } },
          { label: 'Travailler sur la copie de ce poste', click: () => mainWindow?.loadURL(`${serverUrl}/admin`) },
        ] : []),
        ...(netCfg?.role === 'dossier' && netCfg.folder ? [
          { label: 'Mettre à jour maintenant (dossier partagé)', accelerator: 'F5', click: () => serverModule.folderSync(netCfg.folder).then(() => mainWindow?.webContents.reload()).catch((e) => dialog.showErrorBox('Dossier partagé', e.message)) },
          { label: 'Ouvrir le dossier partagé', click: () => shell.openPath(netCfg.folder) },
        ] : []),
        { label: 'Ouvrir le dossier des données et sauvegardes', click: () => shell.openPath(dataDir()) },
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
  // Journal des mises à jour (userData/mises-a-jour.log) : pour comprendre une installation qui n'aboutit pas
  const logFile = path.join(app.getPath('userData'), 'mises-a-jour.log');
  const log = (lvl) => (...m) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${lvl} ${m.map(String).join(' ')}\n`); } catch { /* disque */ } };
  autoUpdater.logger = { info: log('INFO'), warn: log('WARN'), error: log('ERREUR'), debug: () => {} };
  checkPendingUpdate(log('INFO'));
  autoUpdater.on('checking-for-update', () => sendUpdateState({ status: 'checking' }));
  autoUpdater.on('update-available', (i) =>
    sendUpdateState(manual ? { status: 'manual', version: i.version, url: RELEASES_URL } : { status: 'downloading', version: i.version }));
  autoUpdater.on('update-not-available', () => sendUpdateState({ status: 'up-to-date' }));
  autoUpdater.on('download-progress', (p) => sendUpdateState({ status: 'downloading', version: updateState.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => sendUpdateState({ status: 'ready', version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes : '' }));
  autoUpdater.on('error', (e) => sendUpdateState({ status: 'error', message: String(e?.message || e) }));
  checkUpdates(false);
  // Vérification fréquente : une version publiée entre-temps remplace celle déjà téléchargée (pas de mises à jour une à une)
  setInterval(() => checkUpdates(false), 30 * 60_000);
  app.on('browser-window-focus', () => { if (Date.now() - lastCheck > 10 * 60_000) checkUpdates(false); });
}

/**
 * Après une installation lancée depuis le logiciel : si la version n'a pas changé, l'installation n'a pas abouti
 * (antivirus, fichier bloqué…). On le dit et on propose de télécharger l'installateur à la main.
 */
const pendingFile = () => path.join(app.getPath('userData'), 'mise-a-jour-en-cours.json');
function checkPendingUpdate(log) {
  let p = null;
  try { p = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')); } catch { return; }
  try { fs.unlinkSync(pendingFile()); } catch { /* déjà retiré */ }
  if (!p?.to) return;
  if (p.to === app.getVersion() || newer(app.getVersion(), p.to)) { log(`mise à jour réussie : ${p.from} → ${app.getVersion()}`); return; }
  log(`mise à jour non aboutie : toujours ${app.getVersion()} (attendu ${p.to})`);
  app.whenReady().then(() => setTimeout(async () => {
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['Télécharger l’installateur', 'Plus tard'], defaultId: 0, cancelId: 1,
      message: `La mise à jour vers la version ${p.to} n’a pas pu s’installer.`,
      detail: 'Téléchargez l’installateur, fermez le logiciel puis lancez l’installateur : vos données sont conservées.',
    });
    if (r.response === 0) shell.openExternal(RELEASES_URL);
  }, 2500));
}

/**
 * Vérifie les mises à jour. Renvoie l'état au bouton qui l'a demandé (et l'affiche si `interactive`).
 * En cas d'échec (réseau, antivirus, version non signée…), propose toujours la page de téléchargement.
 */
let lastCheck = 0;
async function checkUpdates(interactive) {
  lastCheck = Date.now();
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

const newer = (a, b) => {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};
/**
 * Installe la mise à jour : on vérifie d'abord qu'aucune version plus récente n'a été publiée depuis le téléchargement
 * (sinon on télécharge directement la dernière), puis on ferme proprement les fenêtres et l'installateur relance le logiciel.
 */
async function installUpdate() {
  if (!autoUpdater || !['ready', 'downloading'].includes(updateState.status)) {
    shell.openExternal(RELEASES_URL);
    return;
  }
  const downloaded = updateState.status === 'ready' ? updateState.version : null;
  try {
    const r = await autoUpdater.checkForUpdates();
    const latest = r?.updateInfo?.version;
    if (latest && (!downloaded || newer(latest, downloaded))) {
      sendUpdateState({ status: 'downloading', version: latest });
      await new Promise((resolve, reject) => {
        const done = (i) => { if (!i?.version || i.version === latest) { cleanup(); resolve(); } };
        const fail = (e) => { cleanup(); reject(e); };
        const cleanup = () => { autoUpdater.removeListener('update-downloaded', done); autoUpdater.removeListener('error', fail); };
        autoUpdater.on('update-downloaded', done);
        autoUpdater.on('error', fail);
        if (r.downloadPromise) r.downloadPromise.then(() => done({ version: latest })).catch(fail);
        else autoUpdater.downloadUpdate().catch(fail);
      });
    }
  } catch {
    // vérification impossible (hors ligne…) : on installe quand même la version déjà téléchargée
    if (!downloaded) { shell.openExternal(RELEASES_URL); return; }
    sendUpdateState({ status: 'ready', version: downloaded });
  }
  setImmediate(() => {
    try {
      app.removeAllListeners('window-all-closed');
      for (const w of BrowserWindow.getAllWindows()) {
        w.removeAllListeners('close');
        w.close();
      }
      try { fs.writeFileSync(pendingFile(), JSON.stringify({ from: app.getVersion(), to: updateState.version, at: Date.now() })); } catch { /* disque */ }
      // installateur visible (barre de progression) : il ferme proprement le logiciel puis le relance
      autoUpdater.quitAndInstall(false, true);
    } catch (e) {
      dialog.showErrorBox('Mise à jour', `Installation impossible : ${e?.message || e}\nTéléchargez la dernière version depuis la page des versions.`);
      shell.openExternal(RELEASES_URL);
    }
  });
}

ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, update: updateState, online: false, dataFile: dbFile() }));
ipcMain.handle('backup:choose-folder', async () => {
  const r = await dialog.showOpenDialog({ title: 'Dossier des sauvegardes', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('backup:open-folder', (_e, dir) => (typeof dir === 'string' && path.isAbsolute(dir) ? shell.openPath(dir) : null));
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
// Dernière sauvegarde à la fermeture (synchrone : terminée avant que le logiciel se ferme).
let finalBackupDone = false;
app.on('before-quit', () => {
  if (finalBackupDone || !serverModule) return;
  finalBackupDone = true;
  try {
    if (serverModule.backupDir()) serverModule.backupNow('fermeture');
  } catch (e) {
    console.error('Sauvegarde à la fermeture impossible :', e.message);
  }
});
