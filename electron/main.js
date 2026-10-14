const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const { start } = require('../server');

let win;
app.whenReady().then(async () => {
  const { port } = await start(0, path.join(app.getPath('userData'), 'data'));
  ipcMain.handle('pick-folder', async (_e, title) => {
    const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  win = new BrowserWindow({
    width: 1200, height: 800, title: 'Local LLM Manager', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(`http://127.0.0.1:${port}/`);
});
app.on('window-all-closed', () => app.quit());
