const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', { pickFolder: (title) => ipcRenderer.invoke('pick-folder', title) });
