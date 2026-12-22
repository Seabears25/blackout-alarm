'use strict';
const {
  app, BrowserWindow, ipcMain, powerSaveBlocker, globalShortcut,
  clipboard, shell, Tray, Menu, nativeImage, screen, dialog,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { ClickTracker } = require('./tracker/click-tracker');
const pinLib = require('./tracker/pin');
const autostartLib = require('./tracker/autostart');
const adminLib = require('./tracker/admin');
const os = require('os');

let win = null;
let blockerId = null;
let tray = null;
let indicatorWin = null;
let tracker = null;
let lockState = pinLib.initialLockState();
let pinRecord = pinLib.DEFAULT_PIN_RECORD;
let adminState = adminLib.initialAdminState();
let appSettings = { autostart: true, trackerWasOn: false, toggles: { clicks: true, keys: true, changes: true }, copyToClipboard: false };
let quitting = false;

function setKeepAwake(on) {
  if (on && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!on && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
}

function pinRecordPath() {
  return path.join(app.getPath('userData'), 'tracker-pin.json');
}

function loadPinRecord() {
  try {
    const raw = fs.readFileSync(pinRecordPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.salt && parsed.hash) pinRecord = parsed;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[pin] load failed, using default', e.message);
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'tracker-settings.json');
}

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    if (parsed && typeof parsed === 'object') appSettings = Object.assign(appSettings, parsed);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[settings] load failed', e.message);
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(appSettings, null, 2), 'utf8');
  } catch (e) {
    console.error('[settings] save failed', e.message);
  }
}

function applyAutostart() {
  const enabled = Boolean(appSettings.autostart);
  try {
    if (process.platform === 'linux') {
      const file = autostartLib.autostartDesktopPath(os.homedir());
      if (enabled) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, autostartLib.desktopFileContent(process.execPath), 'utf8');
      } else if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } else {
      const settings = autostartLib.loginItemSettings(process.platform, enabled, process.execPath);
      delete settings.platform;
      app.setLoginItemSettings(settings);
    }
  } catch (e) {
    console.error('[autostart] apply failed', e.message);
  }
}

function trackerState() {
  const base = tracker ? tracker.state() : {};
  return Object.assign({}, base, {
    locked: lockState.locked,
    failedAttempts: lockState.failedAttempts,
    autostart: Boolean(appSettings.autostart),
    adminOpen: adminLib.isAdminOpen(adminState),
  });
}

// Always-visible TRACKING indicator. Tray + in-app badge are primary; if
// the tray is unavailable, a small always-on-top window shows instead.
// There is deliberately no way to hide the indicator while tracking.
function updateIndicator() {
  const show = Boolean(tracker && tracker.tracking && !tray);
  if (show && !indicatorWin) {
    const display = screen.getPrimaryDisplay();
    indicatorWin = new BrowserWindow({
      width: 190, height: 44,
      x: display.workArea.x + display.workArea.width - 200,
      y: display.workArea.y + 10,
      frame: false, resizable: false, movable: false, focusable: false,
      alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#d00000',
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    indicatorWin.setAlwaysOnTop(true, 'screen-saver');
    indicatorWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<body style="margin:0;background:#d00000;color:#fff;font:900 18px system-ui;' +
      'display:flex;align-items:center;justify-content:center;height:100vh">' +
      '\u25CF TRACKING</body>'));
    indicatorWin.on('closed', () => { indicatorWin = null; });
  } else if (!show && indicatorWin) {
    indicatorWin.close();
    indicatorWin = null;
  }
}

function pushTrackerState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('tracker:state', trackerState());
  }
  updateTray();
  updateIndicator();
}

function logPinEvent(type) {
  if (!tracker) return;
  try {
    tracker.appendSystemEvent(type, { failedAttempts: lockState.failedAttempts });
  } catch (e) {
    console.error('[pin] event log failed', e.message);
  }
}

// Returns true if the action may proceed. Protected actions while the
// tracker is ON and locked need a correct PIN (which unlocks controls).
function authorizeProtected(pin) {
  if (pinLib.canRunProtected(lockState) || adminLib.isAdminOpen(adminState)) return { ok: true };
  if (pin !== undefined && pin !== null && String(pin).length > 0) {
    if (pinLib.verifyPin(pin, pinRecord)) {
      lockState = pinLib.reduceLock(lockState, 'UNLOCK_OK');
      pushTrackerState();
      return { ok: true };
    }
    lockState = pinLib.reduceLock(lockState, 'UNLOCK_FAIL');
    logPinEvent('pin-failed');
    pushTrackerState();
    return { ok: false, error: 'Wrong PIN. Tracking continues.', needPin: true, state: trackerState() };
  }
  return { ok: false, error: 'PIN required.', needPin: true, state: trackerState() };
}

function isOwnWindowPoint(x, y) {
  if (!win || win.isDestroyed() || !win.isVisible()) return false;
  const bounds = win.getBounds();
  // uiohook reports physical pixels; Electron bounds are DIP. Scale the point.
  const display = screen.getDisplayNearestPoint({ x, y });
  const scale = display ? display.scaleFactor || 1 : 1;
  const dipX = x / scale;
  const dipY = y / scale;
  return dipX >= bounds.x && dipX <= bounds.x + bounds.width &&
    dipY >= bounds.y && dipY <= bounds.y + bounds.height &&
    win.isFocused();
}

function trayIcon() {
  // 16x16 solid square: red while tracking, grey otherwise. Generated, no file.
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const tracking = tracker && tracker.tracking && !tracker.paused;
  const [r, g, b] = tracking ? [208, 0, 0] : [120, 120, 120];
  for (let i = 0; i < size * size; i += 1) {
    buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = 255;
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function promptInUi(purpose) {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send('tracker:pin-prompt', { purpose });
}

async function resumeFromTray() {
  if (tracker && tracker.tracking && tracker.paused) {
    tracker.paused = false;
    lockState = pinLib.reduceLock(lockState, 'RESUME');
    logPinEvent('tracker-resumed');
    pushTrackerState();
  }
}

function updateTray() {
  if (!tray) return;
  try {
    tray.setImage(trayIcon());
    const label = !tracker || !tracker.tracking
      ? 'Blackout Alarm — click tracker OFF'
      : tracker.paused
        ? 'Blackout Alarm — click tracker PAUSED'
        : 'Blackout Alarm — TRACKING clicks';
    tray.setToolTip(label);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label, enabled: false },
      { label: 'Open Blackout Alarm', click: () => { if (win) { win.show(); win.focus(); } } },
      { label: 'Admin Panel (PIN)', click: () => promptInUi('admin') },
      {
        label: tracker && tracker.paused ? 'Resume tracking' : 'Pause tracking (PIN)',
        click: () => { if (tracker && tracker.paused) resumeFromTray(); else promptInUi('pause'); },
      },
      { label: 'Quit (PIN)', click: () => promptInUi('quit') },
    ]));
  } catch (e) {
    console.error('[tray] update failed', e.message);
  }
}

async function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 760,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

ipcMain.handle('blackout:set-screensaver', async (_event, on) => {
  if (!win) return false;
  setKeepAwake(Boolean(on));
  win.setFullScreen(Boolean(on));
  if (on) {
    win.show();
    win.focus();
  }
  return true;
});

ipcMain.handle('blackout:alarm-fired', async () => {
  if (!win) return false;
  setKeepAwake(true);
  if (win.isMinimized()) win.restore();
  win.show();
  win.setFullScreen(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.focus();
  win.flashFrame(true);
  return true;
});

ipcMain.handle('blackout:alarm-done', async (_event, backToBlack) => {
  if (!win) return false;
  win.setAlwaysOnTop(false);
  win.flashFrame(false);
  if (!backToBlack) {
    win.setFullScreen(false);
    setKeepAwake(false);
  }
  return true;
});

/* ---- Click Tracker IPC (PIN-gated where required) ---- */

ipcMain.handle('tracker:get-state', async () => ({ ok: true, state: trackerState() }));

ipcMain.handle('tracker:start', async () => {
  const result = await tracker.start();
  if (result.ok) {
    appSettings.trackerWasOn = true;
    saveSettings();
    lockState = pinLib.reduceLock(lockState, 'TRACKER_ON');
    logPinEvent('tracker-on');
    pushTrackerState();
  }
  return { ok: result.ok, error: result.error, state: trackerState() };
});

ipcMain.handle('tracker:stop', async (_event, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  tracker.stop();
  appSettings.trackerWasOn = false;
  saveSettings();
  lockState = pinLib.reduceLock(lockState, 'TRACKER_OFF');
  logPinEvent('tracker-off');
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:pause', async (_event, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  if (tracker.tracking && !tracker.paused) {
    tracker.paused = true;
    lockState = pinLib.reduceLock(lockState, 'PAUSE');
    logPinEvent('tracker-paused');
    pushTrackerState();
  }
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:resume', async () => {
  // Resuming never requires the PIN.
  if (tracker.tracking && tracker.paused) {
    tracker.paused = false;
    lockState = pinLib.reduceLock(lockState, 'RESUME');
    logPinEvent('tracker-resumed');
    pushTrackerState();
  }
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:unlock', async (_event, pin) => {
  if (!lockState.locked) return { ok: true, state: trackerState() };
  if (pinLib.verifyPin(pin, pinRecord)) {
    lockState = pinLib.reduceLock(lockState, 'UNLOCK_OK');
    pushTrackerState();
    return { ok: true, state: trackerState() };
  }
  lockState = pinLib.reduceLock(lockState, 'UNLOCK_FAIL');
  logPinEvent('pin-failed');
  pushTrackerState();
  return { ok: false, error: 'Wrong PIN. Tracking continues.', needPin: true, state: trackerState() };
});

ipcMain.handle('tracker:relock', async () => {
  lockState = pinLib.reduceLock(lockState, 'RELOCK');
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:set-copy', async (_event, on, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  tracker.setCopyToClipboard(on);
  appSettings.copyToClipboard = Boolean(on);
  saveSettings();
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:set-toggles', async (_event, toggles, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  tracker.setToggles(toggles);
  appSettings.toggles = Object.assign({}, tracker.toggles);
  saveSettings();
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:open-log-folder', async (_event, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  fs.mkdirSync(tracker.logDir(), { recursive: true });
  const err = await shell.openPath(tracker.logDir());
  return { ok: !err, error: err || undefined, state: trackerState() };
});

ipcMain.handle('tracker:copy-log-path', async (_event, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  clipboard.writeText(tracker.logFilePath());
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:change-pin', async (_event, currentPin, newPin) => {
  if (!pinLib.verifyPin(currentPin, pinRecord)) {
    lockState = pinLib.reduceLock(lockState, 'UNLOCK_FAIL');
    logPinEvent('pin-failed');
    pushTrackerState();
    return { ok: false, error: 'Current PIN is wrong.', state: trackerState() };
  }
  if (!pinLib.isValidNewPin(newPin)) {
    return { ok: false, error: 'New PIN must be 4–12 digits.', state: trackerState() };
  }
  pinRecord = pinLib.makePinRecord(newPin);
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(pinRecordPath(), JSON.stringify(pinRecord), 'utf8');
  return { ok: true, state: trackerState() };
});

ipcMain.handle('tracker:set-autostart', async (_event, on, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  appSettings.autostart = Boolean(on);
  saveSettings();
  applyAutostart();
  logPinEvent(on ? 'autostart-enabled' : 'autostart-disabled');
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('app:quit', async (_event, pin) => {
  const auth = authorizeProtected(pin);
  if (!auth.ok) return auth;
  logPinEvent('app-quit');
  quitting = true;
  setTimeout(() => app.quit(), 100);
  return { ok: true, state: trackerState() };
});

/* ---- Admin Panel IPC (always PIN-gated) ---- */

function requireAdmin() {
  adminState = adminLib.reduceAdmin(adminState, 'TICK');
  if (!adminLib.isAdminOpen(adminState)) {
    return { ok: false, error: 'Admin panel is locked. Enter the PIN.', needPin: true, state: trackerState() };
  }
  return null;
}

function listLogDays() {
  try {
    return fs.readdirSync(tracker.logDir())
      .map((name) => adminLib.dayFromLogFileName(name))
      .filter(Boolean)
      .sort()
      .reverse();
  } catch (e) {
    return [];
  }
}

function readLogDay(day) {
  const safeDay = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day : null;
  if (!safeDay) return '';
  try {
    return fs.readFileSync(path.join(tracker.logDir(), `clicks-${safeDay}.txt`), 'utf8');
  } catch (e) {
    return '';
  }
}

ipcMain.handle('admin:open', async (_event, pin) => {
  if (!pinLib.verifyPin(pin, pinRecord)) {
    adminState = adminLib.reduceAdmin(adminState, 'OPEN_FAIL');
    lockState = pinLib.reduceLock(lockState, 'UNLOCK_FAIL');
    logPinEvent('pin-failed');
    pushTrackerState();
    return { ok: false, error: 'Wrong PIN.', needPin: true, state: trackerState() };
  }
  adminState = adminLib.reduceAdmin(adminState, 'OPEN_OK');
  logPinEvent('admin-opened');
  pushTrackerState();
  return { ok: true, state: trackerState(), days: listLogDays() };
});

ipcMain.handle('admin:close', async () => {
  if (adminState.open) logPinEvent('admin-locked');
  adminState = adminLib.reduceAdmin(adminState, 'CLOSE');
  pushTrackerState();
  return { ok: true, state: trackerState() };
});

ipcMain.handle('admin:activity', async () => {
  adminState = adminLib.reduceAdmin(adminState, 'ACTIVITY');
  return { ok: true, adminOpen: adminLib.isAdminOpen(adminState) };
});

ipcMain.handle('admin:get-log', async (_event, day) => {
  const denied = requireAdmin();
  if (denied) return denied;
  const days = listLogDays();
  const selected = day && days.includes(day) ? day : days[0];
  return { ok: true, days, day: selected, content: selected ? readLogDay(selected) : '', state: trackerState() };
});

ipcMain.handle('admin:export-log', async (_event, day) => {
  const denied = requireAdmin();
  if (denied) return denied;
  const days = listLogDays();
  const selected = day && days.includes(day) ? day : days[0];
  if (!selected) return { ok: false, error: 'No log file yet.', state: trackerState() };
  const result = await dialog.showSaveDialog(win, {
    title: 'Export log',
    defaultPath: `blackout-alarm-log-${selected}.txt`,
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, error: 'Export cancelled.', state: trackerState() };
  fs.writeFileSync(result.filePath, readLogDay(selected), 'utf8');
  logPinEvent('log-exported');
  return { ok: true, exportedTo: result.filePath, state: trackerState() };
});

ipcMain.handle('admin:export-all', async () => {
  const denied = requireAdmin();
  if (denied) return denied;
  const days = listLogDays().slice().reverse();
  if (days.length === 0) return { ok: false, error: 'No log files yet.', state: trackerState() };
  const result = await dialog.showSaveDialog(win, {
    title: 'Export all logs',
    defaultPath: 'blackout-alarm-log-all.txt',
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, error: 'Export cancelled.', state: trackerState() };
  const content = adminLib.concatLogs(days.map((day) => ({ day, content: readLogDay(day) })));
  fs.writeFileSync(result.filePath, content, 'utf8');
  logPinEvent('log-exported');
  return { ok: true, exportedTo: result.filePath, state: trackerState() };
});

ipcMain.handle('admin:copy-log', async (_event, day) => {
  const denied = requireAdmin();
  if (denied) return denied;
  const days = listLogDays();
  const selected = day && days.includes(day) ? day : days[0];
  if (!selected) return { ok: false, error: 'No log file yet.', state: trackerState() };
  clipboard.writeText(readLogDay(selected));
  return { ok: true, state: trackerState() };
});

function onPauseHotkey() {
  if (!tracker || !tracker.tracking) return;
  if (tracker.paused) {
    // Resume: no PIN needed.
    tracker.paused = false;
    lockState = pinLib.reduceLock(lockState, 'RESUME');
    logPinEvent('tracker-resumed');
    pushTrackerState();
    return;
  }
  // Pause while locked: bring up the PIN prompt in the UI.
  if (lockState.locked) {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('tracker:pin-prompt', { purpose: 'pause' });
    }
    return;
  }
  tracker.paused = true;
  lockState = pinLib.reduceLock(lockState, 'PAUSE');
  logPinEvent('tracker-paused');
  pushTrackerState();
}

app.whenReady().then(async () => {
  loadPinRecord();
  loadSettings();
  applyAutostart(); // start-on-login, default ON for this prototype
  tracker = new ClickTracker({
    userDataDir: app.getPath('userData'),
    isOwnWindowPoint,
    isOwnWindowFocused: () => Boolean(win && !win.isDestroyed() && win.isFocused()),
    clipboardWrite: (text) => clipboard.writeText(text),
    onStateChange: () => pushTrackerState(),
  });
  tracker.setToggles(appSettings.toggles);
  tracker.setCopyToClipboard(appSettings.copyToClipboard);
  await createWindow();
  win.on('close', (event) => {
    // While tracking, closing the window hides to tray — quitting needs
    // the PIN (Admin Panel / tray Quit). Tracker off: normal close.
    if (!quitting && tracker && tracker.tracking && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  const loginSettings = process.platform === 'linux' ? {} : app.getLoginItemSettings();
  const autostartLaunch = autostartLib.isAutostartLaunch(
    process.argv, Boolean(loginSettings.wasOpenedAtLogin));
  if (autostartLaunch) {
    win.hide(); // start minimized to tray; indicator still visible
    logPinEvent('autostart-launch');
    if (appSettings.trackerWasOn) {
      const resumed = await tracker.start();
      if (resumed.ok) {
        lockState = pinLib.reduceLock(lockState, 'TRACKER_ON');
        logPinEvent('tracker-resumed-auto');
      }
    }
    pushTrackerState();
  }
  try {
    tray = new Tray(trayIcon());
    updateTray();
  } catch (e) {
    console.error('[tray] unavailable (continuing without it)', e.message);
  }
  const registered = globalShortcut.register('Control+Alt+P', onPauseHotkey);
  if (!registered) console.error('[tracker] Ctrl+Alt+P hotkey registration failed');
  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (tracker) tracker.stop();
});

app.on('window-all-closed', () => {
  setKeepAwake(false);
  if (tracker && tracker.tracking && !quitting) return; // tray keeps it alive
  if (process.platform !== 'darwin') app.quit();
});
