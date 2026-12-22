'use strict';
/* Headless smoke test: load the real renderer in Electron, capture console errors,
   exercise black-screen toggle + alarm fire/snooze logic via DOM. */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

// Stub the same IPC surface main.js provides.
for (const channel of ['blackout:set-screensaver', 'blackout:alarm-fired', 'blackout:alarm-done']) {
  ipcMain.handle(channel, async () => true);
}
// Tracker stubs with a tiny in-memory lock state.
const trackerStub = { tracking: false, paused: false, locked: false, copyToClipboard: false, clickCount: 0, failedAttempts: 0, toggles: { clicks: true, keys: true, changes: true }, logFile: '/tmp/click-logs/clicks-test.txt', logDir: '/tmp/click-logs', platform: process.platform, wayland: false, autostart: true, adminOpen: false };
ipcMain.handle('tracker:get-state', async () => ({ ok: true, state: trackerStub }));
ipcMain.handle('tracker:start', async () => {
  trackerStub.tracking = true; trackerStub.locked = true;
  return { ok: true, state: trackerStub };
});
ipcMain.handle('tracker:stop', async (_e, pin) => {
  if (trackerStub.locked && !pin) return { ok: false, needPin: true, error: 'PIN required.', state: trackerStub };
  if (trackerStub.locked && pin !== 'test-pin') {
    trackerStub.failedAttempts += 1;
    return { ok: false, needPin: true, error: 'Wrong PIN. Tracking continues.', state: trackerStub };
  }
  trackerStub.tracking = false; trackerStub.locked = false;
  return { ok: true, state: trackerStub };
});
ipcMain.handle('admin:open', async (_e, pin) => pin === 'test-pin'
  ? { ok: true, state: trackerStub, days: ['2026-12-22'] }
  : { ok: false, needPin: true, error: 'Wrong PIN.', state: trackerStub });
ipcMain.handle('admin:get-log', async () => ({
  ok: true, days: ['2026-12-22'], day: '2026-12-22',
  content: '1. [2026-12-22 16:20:01] TRACKER ON\n', state: trackerStub,
}));
for (const channel of ['admin:close', 'admin:activity', 'admin:export-log', 'admin:export-all', 'admin:copy-log']) {
  ipcMain.handle(channel, async () => ({ ok: true, state: trackerStub }));
}
for (const channel of ['tracker:pause', 'tracker:resume', 'tracker:unlock', 'tracker:relock',
  'tracker:set-copy', 'tracker:set-toggles', 'tracker:set-autostart', 'app:quit', 'tracker:open-log-folder', 'tracker:copy-log-path', 'tracker:change-pin']) {
  ipcMain.handle(channel, async () => ({ ok: true, state: trackerStub }));
}

const errors = [];
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise((r) => setTimeout(r, 800));

  const result = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    out.title = document.title;
    out.soundOptions = document.querySelectorAll('#fSound option').length;
    out.testButtons = document.querySelectorAll('#soundTests button').length;
    out.nextText = document.getElementById('nextAlarm').textContent;
    // add an alarm through the real form
    document.getElementById('fTime').value = '07:00';
    document.getElementById('fLabel').value = 'Smoke test';
    document.getElementById('alarmForm').requestSubmit();
    await new Promise(r => setTimeout(r, 200));
    out.alarmRows = document.querySelectorAll('#alarmList .alarm').length;
    out.nextAfterAdd = document.getElementById('nextAlarm').textContent;
    // enter black screen, toggle clock on
    document.getElementById('enterBlack').click();
    await new Promise(r => setTimeout(r, 300));
    out.blackVisible = !document.getElementById('black').hidden;
    out.clockHiddenByDefault = document.getElementById('blackClock').hidden;
    out.blackBg = getComputedStyle(document.getElementById('black')).backgroundColor;
    document.getElementById('black').click();
    out.clockShownAfterTap = !document.getElementById('blackClock').hidden;
    out.clockText = document.getElementById('blackTime').textContent;
    // exit with Esc
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await new Promise(r => setTimeout(r, 300));
    out.backToSetup = !document.getElementById('setup').hidden;
    // fire test alarm, check ringing UI + math, snooze with Space
    document.getElementById('testAlarm').click();
    await new Promise(r => setTimeout(r, 600));
    out.ringingVisible = !document.getElementById('ringing').hidden;
    out.mathQ = document.getElementById('mathQ').textContent;
    out.soundPlaying = window.AlarmSounds.isPlaying();
    document.body.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    await new Promise(r => setTimeout(r, 400));
    out.ringingAfterSnooze = !document.getElementById('ringing').hidden;
    out.blackAfterSnooze = !document.getElementById('black').hidden;
    out.soundAfterSnooze = window.AlarmSounds.isPlaying();
    // exit black screen, exercise click tracker UI
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await new Promise(r => setTimeout(r, 300));
    out.trackerCardVisible = Boolean(document.getElementById('trackerCard'));
    out.trackerStatusOff = document.getElementById('trackerStatus').textContent;
    document.getElementById('trackerToggle').click();
    await new Promise(r => setTimeout(r, 300));
    out.badgeShown = !document.getElementById('trackingBadge').hidden;
    out.trackerStatusOn = document.getElementById('trackerStatus').textContent;
    out.toggleLabelOn = document.getElementById('trackerToggle').textContent;
    // stopping while locked must demand the PIN
    document.getElementById('trackerToggle').click();
    await new Promise(r => setTimeout(r, 300));
    out.pinPromptShown = !document.getElementById('pinModal').hidden;
    // wrong PIN: denied, prompt stays, tracking continues
    document.getElementById('pinInput').value = 'wrong';
    document.getElementById('pinOk').click();
    await new Promise(r => setTimeout(r, 300));
    out.pinPromptAfterWrong = !document.getElementById('pinModal').hidden;
    out.pinMsgAfterWrong = document.getElementById('pinMsg').textContent;
    out.badgeAfterWrongPin = !document.getElementById('trackingBadge').hidden;
    // correct PIN (stub): stops tracking, prompt closes
    document.getElementById('pinInput').value = 'test-pin';
    document.getElementById('pinOk').click();
    await new Promise(r => setTimeout(r, 300));
    out.pinPromptClosed = document.getElementById('pinModal').hidden;
    out.badgeAfterStop = !document.getElementById('trackingBadge').hidden;
    // Admin Panel always needs PIN, even with tracker off
    document.getElementById('adminOpenBtn').click();
    await new Promise(r => setTimeout(r, 200));
    out.adminPinPrompt = !document.getElementById('pinModal').hidden;
    document.getElementById('pinInput').value = 'wrong';
    document.getElementById('pinOk').click();
    await new Promise(r => setTimeout(r, 300));
    out.adminStillLocked = document.getElementById('adminPanel').hidden;
    document.getElementById('pinInput').value = 'test-pin';
    document.getElementById('pinOk').click();
    await new Promise(r => setTimeout(r, 500));
    out.adminPanelOpen = !document.getElementById('adminPanel').hidden;
    out.adminLogText = document.getElementById('adminLogView').textContent;
    out.adminStatus = document.getElementById('adminStatus').textContent;
    document.getElementById('adminClose').click();
    await new Promise(r => setTimeout(r, 300));
    out.adminPanelClosed = document.getElementById('adminPanel').hidden;
    out.autostartChecked = document.getElementById('trackerAutostart').checked;
    return out;
  })()`);

  console.log(JSON.stringify({ result, consoleErrors: errors }, null, 2));
  const ok = errors.length === 0 && result.blackVisible && result.clockHiddenByDefault &&
    result.clockShownAfterTap && result.backToSetup && result.ringingVisible &&
    result.soundPlaying && !result.ringingAfterSnooze && result.blackAfterSnooze &&
    !result.soundAfterSnooze && result.alarmRows >= 1 &&
    result.trackerCardVisible && result.badgeShown && result.pinPromptShown &&
    result.pinPromptAfterWrong && result.badgeAfterWrongPin &&
    result.pinPromptClosed && !result.badgeAfterStop &&
    result.adminPinPrompt && result.adminStillLocked && result.adminPanelOpen &&
    result.adminLogText.includes('TRACKER ON') && result.adminPanelClosed &&
    result.autostartChecked;
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL');
  app.exit(ok ? 0 : 1);
});
