// Live Translate for the Mac: the caption panel in a window that floats above every app and
// every desktop (Space), including full-screen slides, so it follows you around the laptop and
// shows on the cast. It loads the deployed site, so merges to main reach it without a reinstall.
const { app, BrowserWindow, Menu, screen, session, shell, systemPreferences } = require('electron');
const fs = require('fs');
const path = require('path');

const SITE = process.env.TRANSLATOR_URL || 'https://hindi-live-translator-mauve.vercel.app';
const SMOKE = process.argv.includes('--smoke'); // CI: open, check, quit
const boundsFile = () => path.join(app.getPath('userData'), 'window.json');

function savedBounds() {
  try { return JSON.parse(fs.readFileSync(boundsFile(), 'utf8')); } catch { return null; }
}

function onScreen(b) {
  return b && screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
}

function float(win, on) {
  // 'screen-saver' level and visibleOnFullScreen keep it above full-screen apps like Keynote or Slides.
  win.setAlwaysOnTop(on, 'screen-saver');
  win.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: true });
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 440, height = Math.min(760, workArea.height - 40);
  const saved = savedBounds();
  const bounds = onScreen(saved) ? saved
    : { width, height, x: workArea.x + workArea.width - width - 20, y: workArea.y + 20 };

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 280,
    minHeight: 160,
    title: 'Live Translate',
    show: !SMOKE,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  float(win, true);

  let timer;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { fs.writeFileSync(boundsFile(), JSON.stringify(win.getBounds())); } catch { /* ignore */ }
    }, 400);
  };
  win.on('move', save);
  win.on('resize', save);

  // Links open in the normal browser, not in the panel.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(SITE);
  return win;
}

function buildMenu(win) {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' }, // so Cmd+V works in the passcode box
    {
      label: 'View',
      submenu: [
        {
          label: 'Keep on Top', type: 'checkbox', checked: true, accelerator: 'CmdOrCtrl+Shift+T',
          click: (item) => float(win, item.checked),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ],
    },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(async () => {
  const origin = new URL(SITE).origin;
  // Only the panel's own site may use the mic.
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => {
    let ok = false;
    try { ok = permission === 'media' && new URL(wc.getURL()).origin === origin; } catch { /* ignore */ }
    done(ok);
  });
  if (process.platform === 'darwin' && !SMOKE) await systemPreferences.askForMediaAccess('microphone');

  const win = createWindow();
  buildMenu(win);

  if (SMOKE) {
    const fail = setTimeout(() => { console.error('smoke: page did not load'); app.exit(1); }, 30000);
    win.webContents.once('did-finish-load', async () => {
      clearTimeout(fail);
      const title = await win.webContents.executeJavaScript('document.title');
      console.log(`smoke: loaded "${title}", alwaysOnTop=${win.isAlwaysOnTop()}`);
      app.exit(title && win.isAlwaysOnTop() ? 0 : 1);
    });
  }
});

app.on('window-all-closed', () => app.quit());
