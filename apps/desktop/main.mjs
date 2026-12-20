// Koop desktop shell.
//  * Serves the web app from a private app:// origin (stable localStorage).
//  * Runs a Koop relay in-process so phones, tablets and browsers on the LAN
//    can sync with this computer (and open http://<this-ip>:47474 directly).
//  * Advertises/discovers relays over mDNS and tells the renderer about them.
//  * Native notifications for reminders, tray icon, single instance.
import { app, BrowserWindow, protocol, net, ipcMain, Notification, shell, Tray, Menu, nativeImage, nativeTheme } from 'electron';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRelay } from '@koop/relay';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.resolve(__dirname, '../web/dist');
const iconPath = path.join(__dirname, 'icon.png');

// Not marked "secure": a secure origin would block ws:// connections to other LAN relays as mixed content.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, supportFetchAPI: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

/** @type {BrowserWindow | null} */
let win = null;
let relay = null;
let tray = null;
let quitting = false;
let discovered = [];

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 360,
    minHeight: 480,
    title: 'Koop',
    show: process.env.KOOP_HIDE_WINDOW !== '1',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202124' : '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadURL('app://koop/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  // Keep running in the tray so the relay stays available to other devices.
  win.on('close', (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      win.hide();
    }
  });
}

function createTray() {
  if (!fs.existsSync(iconPath)) return;
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 18, height: 18 }));
  const update = () =>
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Koop', click: () => { win?.show(); win?.focus(); } },
      { label: 'New note', click: () => { win?.show(); win?.webContents.send('koop:new', 'note'); } },
      { label: 'New list', click: () => { win?.show(); win?.webContents.send('koop:new', 'list'); } },
      { type: 'separator' },
      { label: relay ? `Relay on port ${relay.port}` : 'Relay not running', enabled: false },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]));
  update();
  tray.setToolTip('Koop');
  tray.on('click', () => { win?.show(); win?.focus(); });
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(async () => {
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || !rel) rel = '/index.html';
    const file = path.normalize(path.join(webDir, rel));
    if (!file.startsWith(webDir)) return new Response('Forbidden', { status: 403 });
    const target = fs.existsSync(file) ? file : path.join(webDir, 'index.html');
    return net.fetch(pathToFileURL(target).toString());
  });

  try {
    relay = await createRelay({
      staticDir: webDir,
      name: os.hostname(),
      log: (m) => console.log(`[relay] ${m}`),
      onDiscover: (list) => {
        discovered = list;
        win?.webContents.send('koop:relays', list);
      },
    });
  } catch (e) {
    console.error('Could not start relay:', e);
  }

  ipcMain.handle('koop:localRelay', () => (relay ? { port: relay.port, urls: relay.urls() } : null));
  ipcMain.handle('koop:relays', () => discovered);
  ipcMain.on('koop:notify', (_e, { title, body, noteId }) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: fs.existsSync(iconPath) ? iconPath : undefined });
    n.on('click', () => {
      win?.show();
      win?.focus();
      win?.webContents.send('koop:open-note', noteId);
    });
    n.show();
  });

  createWindow();
  createTray();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else win?.show();
  });
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('will-quit', async () => {
  await relay?.close().catch(() => {});
});
