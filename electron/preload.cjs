/** Pont minimal et sûr entre l'espace en ligne (ouvert dans le logiciel) et le logiciel de bureau (version, mises à jour). */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  /** Système (win32, darwin, linux) : la page laisse la place aux boutons de la fenêtre. */
  platform: process.platform,
  info: () => ipcRenderer.invoke('app:info'),
  onUpdate: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('update-state', listener);
    return () => ipcRenderer.removeListener('update-state', listener);
  },
  installUpdate: () => ipcRenderer.invoke('update:install'),
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  openDownloadPage: () => ipcRenderer.invoke('update:download-page'),
  /** Données saisies dans une ancienne version, sur cet ordinateur : export pour les importer en ligne. */
  oldData: () => ipcRenderer.invoke('app:old-data'),
  setTitleBarColor: (color) => ipcRenderer.invoke('titlebar:color', color),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  /** Menus du logiciel : aller à un écran, rechercher. */
  onNavigate: (cb) => {
    const l = (_e, route) => cb(route);
    ipcRenderer.on('navigate', l);
    return () => ipcRenderer.removeListener('navigate', l);
  },
  onFind: (cb) => {
    const l = () => cb();
    ipcRenderer.on('find', l);
    return () => ipcRenderer.removeListener('find', l);
  },
});
