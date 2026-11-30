const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('usageMini', {
  saveView: compact => ipcRenderer.send('usage-mini:preferences', compact),
  activity: () => ipcRenderer.invoke('usage-mini:activity'),
  onLanguage: callback => {
    ipcRenderer.on('usage-mini:language', (_event, language) => callback(language));
  },
  onChristmasTheme: callback => {
    ipcRenderer.on('usage-mini:christmas-theme', (_event, theme) => callback(theme));
  },
  onPowerPaused: callback => {
    ipcRenderer.on('usage-mini:power-paused', (_event, paused) => callback(Boolean(paused)));
  },
  onUpdateProgress: callback => {
    ipcRenderer.on('usage-mini:update-progress', (_event, progress) => callback(progress));
  },
  dashboard: () => ipcRenderer.send('usage-mini:dashboard'),
  openAgent: provider => ipcRenderer.invoke('usage-mini:open-agent', provider),
  onPending: callback => {
    ipcRenderer.on('usage-mini:pending', (_event, providers) => callback(providers));
  },
  onQuotaResets: callback => {
    ipcRenderer.on('usage-mini:quota-resets', (_event, id, notices) => callback(id, notices));
  },
  dismissResetNotice: id => ipcRenderer.send('usage-mini:reset-notice-dismissed', id),
});
