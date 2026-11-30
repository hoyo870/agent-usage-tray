const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('usageMini', {
  saveView: compact => ipcRenderer.send('usage-mini:preferences', compact),
  onLanguage: callback => {
    ipcRenderer.on('usage-mini:language', (_event, language) => callback(language));
  },
  dashboard: () => ipcRenderer.send('usage-mini:dashboard'),
  openAgent: provider => ipcRenderer.invoke('usage-mini:open-agent', provider),
  onPending: callback => {
    ipcRenderer.on('usage-mini:pending', (_event, providers) => callback(providers));
  },
});
