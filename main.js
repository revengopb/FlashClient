const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { Client, Authenticator } = require('minecraft-launcher-core');

const launcher = new Client();
const mcDir = path.join(app.getPath('appData'), '.flashclient');

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 720,
    frame: false,
    backgroundColor: '#0b0e14',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  win.loadFile('index.html');
}

app.whenReady().then(createWindow);

// Minecraft Launch Handler
ipcMain.on('launch-mc', async (event, config) => {
  const opts = {
    authorization: Authenticator.getAuth(config.username || 'FlashPlayer'),
    root: mcDir,
    version: {
      number: config.version || '1.21.4',
      type: 'release'
    },
    memory: {
      max: `${config.ram || 4}G`,
      min: '2G'
    }
  };

  launcher.launch(opts);

  launcher.on('progress', (e) => {
    event.reply('launch-status', `Downloading ${e.type}: ${Math.round((e.task / e.total) * 100)}%`);
  });

  launcher.on('data', (e) => {
    event.reply('launch-log', e.toString());
  });
});

// Explore Tab: Modrinth File Downloader
ipcMain.on('install-mod', (event, { url, fileName, folder }) => {
  const targetDir = path.join(mcDir, folder || 'mods');
  fs.mkdirSync(targetDir, { recursive: true });
  const file = fs.createWriteStream(path.join(targetDir, fileName));

  https.get(url, (res) => {
    res.pipe(file);
    file.on('finish', () => {
      file.close();
      event.reply('mod-installed', fileName);
    });
  });
});
