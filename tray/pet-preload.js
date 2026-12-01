const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('usagePet', {
  onState: callback => {
    ipcRenderer.on('usage-pet:state', (_event, state) => callback(state));
  },
  dragStart: () => ipcRenderer.send('usage-pet:drag-start'),
  dragMove: (dx, dy) => ipcRenderer.send('usage-pet:drag-move', dx, dy),
  dragEnd: () => ipcRenderer.send('usage-pet:drag-end'),
  activate: () => ipcRenderer.send('usage-pet:activate'),
});
