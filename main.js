const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { Client, Authenticator } = require('minecraft-launcher-core');

const launcher = new Client();
const mcDir = path.join(app.getPath('appData'), '.flashclient');

function createWindow() {
  const win = new BrowserWindow({
    width: 1220,
    height: 750,
    backgroundColor: '#0b0e14',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile('index.html');
}

app.whenReady().then(createWindow);

// Helper: HTTPS JSON Fetch
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'FlashClient/1.0' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// Helper: Download File with Redirect Support
function downloadFile(fileUrl, destPath) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const file = fs.createWriteStream(destPath);
    https.get(fileUrl, { headers: { 'User-Agent': 'FlashClient/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        return resolve(downloadFile(res.headers.location, destPath));
      }
      res.pipe(file);
      file.on('finish', () => {
        file.close();
        resolve(destPath);
      });
    }).on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

// Install Fabric Profile JSON automatically
async function setupFabric(mcVersion, event) {
  event.reply('launch-status', `Checking Fabric Loader for ${mcVersion}...`);
  const loaders = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}`);
  if (!loaders || !loaders.length) throw new Error(`Fabric not available for ${mcVersion}`);

  const loaderVersion = loaders[0].loader.version;
  const customId = `fabric-loader-${loaderVersion}-${mcVersion}`;
  const versionDir = path.join(mcDir, 'versions', customId);
  const jsonPath = path.join(versionDir, `${customId}.json`);

  if (!fs.existsSync(jsonPath)) {
    event.reply('launch-status', `Downloading Fabric ${loaderVersion}...`);
    const profileJson = await fetchJson(
      `https://meta.fabricmc.net/v2/versions/loader/${mcVersion}/${loaderVersion}/profile/json`
    );
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(profileJson, null, 2));
  }
  return customId;
}

// Install Core FPS Mods from Modrinth (Sodium + Lithium)
async function installCoreFpsMods(mcVersion, event) {
  const fpsSlugs = ['sodium', 'lithium'];
  const modsDir = path.join(mcDir, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });

  for (const slug of fpsSlugs) {
    try {
      const versions = await fetchJson(
        `https://api.modrinth.com/v2/project/${slug}/version?game_versions=["${mcVersion}"]&loaders=["fabric"]`
      );
      if (versions && versions.length > 0) {
        const primaryFile = versions[0].files.find(f => f.primary) || versions[0].files[0];
        const targetFile = path.join(modsDir, primaryFile.filename);
        if (!fs.existsSync(targetFile)) {
          event.reply('launch-status', `Installing FPS Boost: ${primaryFile.filename}...`);
          await downloadFile(primaryFile.url, targetFile);
        }
      }
    } catch (err) {
      console.log(`Skipped ${slug}:`, err.message);
    }
  }
}

// Main Launch Handler
ipcMain.on('launch-mc', async (event, config) => {
  try {
    const mcVersion = config.version || '1.21.4';
    let customVersionId = null;

    if (config.useFabric) {
      customVersionId = await setupFabric(mcVersion, event);
      if (config.fpsBoost) {
        await installCoreFpsMods(mcVersion, event);
      }
    }

    const opts = {
      authorization: Authenticator.getAuth(config.username || 'FlashPlayer'),
      root: mcDir,
      version: {
        number: mcVersion,
        type: 'release',
        ...(customVersionId ? { custom: customVersionId } : {})
      },
      memory: {
        max: `${config.ram || 4}G`,
        min: '2G'
      }
    };

    event.reply('launch-status', 'Launching Minecraft...');
    launcher.launch(opts);

    launcher.on('progress', (e) => {
      const pct = e.total ? Math.round((e.task / e.total) * 100) : 0;
      event.reply('launch-status', `Downloading ${e.type}: ${pct}%`);
    });

    launcher.on('close', (code) => {
      event.reply('launch-status', `Game closed (Exit Code: ${code})`);
    });
  } catch (err) {
    event.reply('launch-status', `Error: ${err.message}`);
  }
});

// Explore Tab: Direct Modrinth Install (Mods / Shaders / Resource Packs)
ipcMain.on('install-modrinth-project', async (event, { projectId, title, projectType, mcVersion }) => {
  try {
    const folderMap = {
      mod: 'mods',
      shader: 'shaderpacks',
      resourcepack: 'resourcepacks'
    };
    const targetFolder = folderMap[projectType] || 'mods';
    const loaderParam = projectType === 'mod' ? `&loaders=["fabric"]` : '';

    const versions = await fetchJson(
      `https://api.modrinth.com/v2/project/${projectId}/version?game_versions=["${mcVersion}"]${loaderParam}`
    );

    if (!versions || versions.length === 0) {
      return event.reply('install-result', {
        projectId,
        success: false,
        message: `No version found for ${mcVersion}`
      });
    }

    const fileObj = versions[0].files.find(f => f.primary) || versions[0].files[0];
    const dest = path.join(mcDir, targetFolder, fileObj.filename);

    await downloadFile(fileObj.url, dest);
    event.reply('install-result', {
      projectId,
      success: true,
      fileName: fileObj.filename
    });
  } catch (err) {
    event.reply('install-result', {
      projectId,
      success: false,
      message: err.message
    });
  }
});
