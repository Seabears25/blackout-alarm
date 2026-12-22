'use strict';

const $ = (id) => document.getElementById(id);
const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem('blackout.' + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) {
      console.error('load failed', key, e);
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem('blackout.' + key, JSON.stringify(value)); }
    catch (e) { console.error('save failed', key, e); }
  },
};

let alarms = store.get('alarms', []);
let settings = Object.assign(
  { volume: 100, autoBlack: true, idleSeconds: 60, flash: true, dismiss: 'math' },
  store.get('settings', {})
);
let editingId = null;
let mode = 'setup'; // setup | black | ringing
let clockShown = false;
let idleTimer = null;
let firedKeys = new Set();
let snoozed = null; // { alarm, until: Date }
let ringingAlarm = null;
let flashTimer = null;
let holdTimer = null;
let mathAnswer = null;
let testStopTimer = null;

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];


async function safeIpc(fn) {
  if (!window.blackout) return;
  try { await fn(); } catch (e) { console.error('ipc failed (continuing)', e); }
}

function saveAll() {
  store.set('alarms', alarms);
  store.set('settings', settings);
}

function repeatText(alarm) {
  if (alarm.repeat === 'weekdays') return 'Weekdays';
  if (alarm.repeat === 'weekends') return 'Weekends';
  if (alarm.repeat === 'custom') return (alarm.days || []).slice().sort().map((d) => DAY_NAMES[d]).join(' ') || 'No days';
  return 'Once';
}

function soundName(id) {
  const found = window.AlarmSounds.PATTERNS.find((p) => p.id === id);
  return found ? found.name : id;
}

function renderAlarms() {
  const list = $('alarmList');
  list.innerHTML = '';
  if (alarms.length === 0) {
    list.innerHTML = '<div class="empty">No alarms yet. Add one below.</div>';
  }
  const sorted = alarms.slice().sort((a, b) => a.time.localeCompare(b.time));
  for (const alarm of sorted) {
    const row = document.createElement('div');
    row.className = 'alarm' + (alarm.enabled ? '' : ' off');
    const when = window.Schedule.nextOccurrence(alarm, new Date());
    row.innerHTML = `
      <div class="t"></div>
      <div class="meta"><b></b><span></span></div>
      <button class="icon-btn" data-act="edit">Edit</button>
      <button class="icon-btn" data-act="del">✕</button>
      <label class="switch"><input type="checkbox" ${alarm.enabled ? 'checked' : ''}><span></span></label>`;
    row.querySelector('.t').textContent = alarm.time;
    row.querySelector('b').textContent = alarm.label || 'Alarm';
    row.querySelector('span').textContent =
      `${repeatText(alarm)} · ${soundName(alarm.sound)} · snooze ${alarm.snoozeMinutes}m` +
      (when ? ` · next ${window.Schedule.formatCountdown(when - Date.now())}` : '');
    row.querySelector('input[type="checkbox"]').addEventListener('change', (event) => {
      alarm.enabled = event.target.checked;
      saveAll();
      renderAlarms();
      renderNext();
    });
    row.querySelector('[data-act="del"]').addEventListener('click', () => {
      alarms = alarms.filter((a) => a.id !== alarm.id);
      saveAll();
      renderAlarms();
      renderNext();
    });
    row.querySelector('[data-act="edit"]').addEventListener('click', () => startEdit(alarm));
    list.appendChild(row);
  }
}

function renderNext() {
  const now = new Date();
  let text = 'No alarm set';
  if (snoozed) {
    text = `💤 Snoozed — rings again ${window.Schedule.formatCountdown(snoozed.until - now)}`;
  } else {
    const next = window.Schedule.nextAlarm(alarms, now);
    if (next) {
      text = `⏰ Next: ${next.alarm.time} ${next.alarm.label || ''} — ${window.Schedule.formatCountdown(next.when - now)}`;
    }
  }
  $('nextAlarm').textContent = text;
  const blackNext = $('blackNext');
  if (blackNext) blackNext.textContent = text === 'No alarm set' ? '' : text;
}

function startEdit(alarm) {
  editingId = alarm.id;
  $('fTime').value = alarm.time;
  $('fLabel').value = alarm.label || '';
  $('fRepeat').value = alarm.repeat;
  $('fSound').value = alarm.sound;
  $('fSnooze').value = String(alarm.snoozeMinutes);
  $('fDays').hidden = alarm.repeat !== 'custom';
  for (const box of $('fDays').querySelectorAll('input')) {
    box.checked = (alarm.days || []).includes(Number(box.value));
  }
  $('saveBtn').textContent = 'Save changes';
  $('cancelEdit').hidden = false;
  $('fTime').focus();
}

function resetForm() {
  editingId = null;
  $('alarmForm').reset();
  $('fTime').value = '07:00';
  $('fDays').hidden = true;
  $('saveBtn').textContent = 'Add alarm';
  $('cancelEdit').hidden = true;
}

async function enterBlack() {
  mode = 'black';
  clockShown = false;
  $('blackClock').hidden = true;
  $('setup').hidden = true;
  $('black').hidden = false;
  clearTimeout(idleTimer);
  await safeIpc(() => window.blackout.setScreensaver(true));
}

async function exitBlack() {
  if (mode !== 'black') return;
  mode = 'setup';
  $('black').hidden = true;
  $('setup').hidden = false;
  await safeIpc(() => window.blackout.setScreensaver(false));
  armIdle();
}

function toggleClock() {
  clockShown = !clockShown;
  $('blackClock').hidden = !clockShown;
  tickClock();
}

function tickClock() {
  const now = new Date();
  $('blackTime').textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('blackDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  renderNext();
}

function armIdle() {
  clearTimeout(idleTimer);
  if (!settings.autoBlack || mode !== 'setup') return;
  idleTimer = setTimeout(() => { enterBlack(); }, settings.idleSeconds * 1000);
}

function newMath() {
  const a = 6 + Math.floor(Math.random() * 34);
  const b = 6 + Math.floor(Math.random() * 34);
  mathAnswer = a + b;
  $('mathQ').textContent = `${a} + ${b} = ?`;
  $('mathA').value = '';
  $('mathMsg').textContent = '';
}

async function fireAlarm(alarm) {
  mode = 'ringing';
  ringingAlarm = alarm;
  clearTimeout(idleTimer);
  $('black').hidden = true;
  $('setup').hidden = true;
  $('ringing').hidden = false;
  $('ringLabel').textContent = alarm.label || 'ALARM';
  $('snoozeMin').textContent = String(alarm.snoozeMinutes || 5);
  const dismiss = settings.dismiss;
  $('mathBox').style.display = dismiss === 'hold' ? 'none' : 'flex';
  $('holdBtn').style.display = dismiss === 'math' ? 'none' : 'block';
  newMath();
  await safeIpc(() => window.blackout.alarmFired());
  await window.AlarmSounds.start(alarm.sound, settings.volume / 100, true);
  clearInterval(flashTimer);
  if (settings.flash) {
    let on = false;
    flashTimer = setInterval(() => {
      on = !on;
      $('ringing').classList.toggle('flash-on', on);
    }, 200); // 2.5 flashes/sec, under the 3/sec limit
  }
  setTimeout(() => { if (mode === 'ringing') $('mathA').focus(); }, 50);
}

async function endRinging(backToBlack) {
  window.AlarmSounds.stop();
  clearInterval(flashTimer);
  $('ringing').classList.remove('flash-on');
  $('ringing').hidden = true;
  ringingAlarm = null;
  await safeIpc(() => window.blackout.alarmDone(backToBlack));
  if (backToBlack) {
    mode = 'setup';
    await enterBlack();
  } else {
    mode = 'setup';
    $('setup').hidden = false;
    armIdle();
  }
  renderAlarms();
  renderNext();
}

async function dismissAlarm() {
  const alarm = ringingAlarm;
  snoozed = null;
  if (alarm && alarm.repeat === 'once' && !alarm.isTest) {
    alarm.enabled = false;
    saveAll();
  }
  await endRinging(true);
}

async function snoozeAlarm() {
  if (!ringingAlarm) return;
  snoozed = {
    alarm: ringingAlarm,
    until: window.Schedule.snoozeUntil(new Date(), ringingAlarm.snoozeMinutes || 5),
  };
  await endRinging(true);
}

function checkAlarms() {
  const now = new Date();
  if (mode === 'ringing') return;
  if (snoozed && now >= snoozed.until) {
    const alarm = snoozed.alarm;
    snoozed = null;
    fireAlarm(alarm);
    return;
  }
  for (const alarm of alarms) {
    if (!alarm.enabled) continue;
    const key = `${alarm.id}|${now.toDateString()}|${alarm.time}`;
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (hhmm !== alarm.time || firedKeys.has(key)) continue;
    const days = window.Schedule.daysFor(alarm);
    if (days && !days.includes(now.getDay())) continue;
    firedKeys.add(key);
    fireAlarm(alarm);
    return;
  }
}

function applySettingsToUI() {
  $('volume').value = String(settings.volume);
  $('volumeVal').textContent = `${settings.volume}%`;
  $('optAutoBlack').checked = settings.autoBlack;
  $('optIdle').value = String(settings.idleSeconds);
  $('idleVal').textContent = `${settings.idleSeconds}s`;
  $('optFlash').checked = settings.flash;
  $('optDismiss').value = settings.dismiss;
}

function init() {
  const soundSelect = $('fSound');
  const tests = $('soundTests');
  for (const pattern of window.AlarmSounds.PATTERNS) {
    const opt = document.createElement('option');
    opt.value = pattern.id;
    opt.textContent = pattern.name;
    soundSelect.appendChild(opt);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `▶ ${pattern.name}`;
    btn.addEventListener('click', async () => {
      clearTimeout(testStopTimer);
      await window.AlarmSounds.start(pattern.id, settings.volume / 100, false);
      testStopTimer = setTimeout(() => window.AlarmSounds.stop(), 4000);
      btn.textContent = `⏹ ${pattern.name} (4s)`;
      setTimeout(() => { btn.textContent = `▶ ${pattern.name}`; }, 4000);
    });
    tests.appendChild(btn);
  }

  $('fRepeat').addEventListener('change', () => {
    $('fDays').hidden = $('fRepeat').value !== 'custom';
  });
  $('cancelEdit').addEventListener('click', resetForm);
  $('alarmForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const days = Array.from($('fDays').querySelectorAll('input:checked')).map((b) => Number(b.value));
    const data = {
      time: $('fTime').value,
      label: $('fLabel').value.trim(),
      repeat: $('fRepeat').value,
      days,
      sound: $('fSound').value,
      snoozeMinutes: Number($('fSnooze').value),
    };
    if (editingId) {
      const alarm = alarms.find((a) => a.id === editingId);
      if (alarm) Object.assign(alarm, data);
    } else {
      alarms.push(Object.assign({ id: `a${Date.now()}`, enabled: true }, data));
    }
    saveAll();
    resetForm();
    renderAlarms();
    renderNext();
    armIdle();
  });

  $('volume').addEventListener('input', () => {
    settings.volume = Number($('volume').value);
    $('volumeVal').textContent = `${settings.volume}%`;
    window.AlarmSounds.setVolume(settings.volume / 100);
    saveAll();
  });
  $('optAutoBlack').addEventListener('change', () => { settings.autoBlack = $('optAutoBlack').checked; saveAll(); armIdle(); });
  $('optIdle').addEventListener('input', () => {
    settings.idleSeconds = Number($('optIdle').value);
    $('idleVal').textContent = `${settings.idleSeconds}s`;
    saveAll();
    armIdle();
  });
  $('optFlash').addEventListener('change', () => { settings.flash = $('optFlash').checked; saveAll(); });
  $('optDismiss').addEventListener('change', () => { settings.dismiss = $('optDismiss').value; saveAll(); });

  $('enterBlack').addEventListener('click', () => { enterBlack(); });
  $('testAlarm').addEventListener('click', () => {
    fireAlarm({
      id: 'test', time: new Date().toTimeString().slice(0, 5), label: 'TEST ALARM',
      repeat: 'once', sound: $('fSound').value, snoozeMinutes: 5, isTest: true,
    });
  });

  $('black').addEventListener('click', toggleClock);
  document.addEventListener('mousemove', (event) => {
    if (mode === 'black' && event.clientY <= 2) exitBlack();
    if (mode === 'setup') armIdle();
  });
  document.addEventListener('keydown', (event) => {
    if (mode === 'black') {
      if (event.key === 'Escape' || event.key.toLowerCase() === 's') exitBlack();
      else if (event.key === ' ' || event.key.toLowerCase() === 't') { event.preventDefault(); toggleClock(); }
    } else if (mode === 'ringing') {
      if (event.key === ' ') {
        event.preventDefault();
        snoozeAlarm();
      } else if (event.key === 'Enter' && document.activeElement === $('mathA')) {
        $('mathGo').click();
      }
    } else {
      armIdle();
    }
  });

  $('mathGo').addEventListener('click', () => {
    if (Number($('mathA').value) === mathAnswer) {
      dismissAlarm();
    } else {
      $('mathMsg').textContent = 'Wrong. It keeps ringing. Try again.';
      newMath();
      $('mathA').focus();
    }
  });
  const holdBtn = $('holdBtn');
  const startHold = () => {
    holdBtn.textContent = 'Keep holding… 3… 2… 1…';
    holdTimer = setTimeout(() => dismissAlarm(), 3000);
  };
  const cancelHold = () => {
    clearTimeout(holdTimer);
    holdBtn.textContent = 'Hold 3 seconds to dismiss';
  };
  holdBtn.addEventListener('pointerdown', startHold);
  holdBtn.addEventListener('pointerup', cancelHold);
  holdBtn.addEventListener('pointerleave', cancelHold);
  $('snoozeBtn').addEventListener('click', () => { snoozeAlarm(); });

  applySettingsToUI();
  initTracker();
  initAdmin();
  renderAlarms();
  renderNext();
  armIdle();
  setInterval(() => {
    checkAlarms();
    if (mode === 'black' && clockShown) tickClock();
    if (mode === 'ringing') {
      $('ringTime').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    }
  }, 500);
  setInterval(renderNext, 20000);
}

document.addEventListener('DOMContentLoaded', init);

/* ---- Click Tracker UI ---- */
let trackerState = { tracking: false, paused: false, locked: false, copyToClipboard: false, clickCount: 0, toggles: { clicks: true, keys: true, changes: true } };
let pinPurpose = null; // 'stop' | 'pause' | 'set-copy' | 'open-log' | 'copy-path' | 'unlock'
let pendingCopyValue = false;
let pendingToggles = null;

async function trackerCall(fn) {
  if (!window.blackout || !window.blackout.tracker) return null;
  try { return await fn(window.blackout.tracker); }
  catch (e) { console.error('tracker ipc failed', e); return null; }
}

function renderTracker() {
  const s = trackerState;
  $('trackingBadge').hidden = !(s.tracking && !s.paused);
  $('pausedBadge').hidden = !(s.tracking && s.paused);
  $('trackerToggle').textContent = s.tracking ? 'Stop tracking' : 'Start tracking';
  $('trackerToggle').classList.toggle('danger', s.tracking);
  $('trackerToggle').classList.toggle('primary', !s.tracking);
  $('trackerPause').hidden = !s.tracking;
  $('trackerPause').textContent = s.paused ? 'Resume (Ctrl+Alt+P)' : 'Pause (Ctrl+Alt+P)';
  $('trackerCopy').checked = Boolean(s.copyToClipboard);
  const tg = s.toggles || { clicks: true, keys: true, changes: true };
  $('toggleClicks').checked = Boolean(tg.clicks);
  $('toggleKeys').checked = Boolean(tg.keys);
  $('toggleChanges').checked = Boolean(tg.changes);
  $('trackerRelock').hidden = !(s.tracking && !s.locked);
  if (s.logFile) $('trackerLogPath').textContent = s.logFile;
  let status;
  if (!s.tracking) status = 'Tracker is off. Nothing is being recorded.';
  else if (s.paused) status = `Paused — ${s.clickCount} events logged this session. Resume needs no PIN.`;
  else status = `TRACKING — ${s.clickCount} events logged this session.${s.locked ? ' Controls locked behind PIN.' : ' Controls unlocked.'}`;
  if (s.failedAttempts) status += ` Failed PIN attempts: ${s.failedAttempts}.`;
  $('trackerStatus').textContent = status;
  if (adminOpen) renderAdminStatus();
  $('trackerAutostart').checked = Boolean(s.autostart);
  $('trackerPlatformNote').textContent = s.wayland
    ? '⚠ Wayland session detected: global mouse hooks do not work under Wayland. Log into an X11/Xorg session to track clicks.'
    : (s.platform === 'linux'
      ? 'Linux note: element text is best-effort (active window + PRIMARY selection via xdotool/xclip). Windows gets full element text via UI Automation.'
      : '');
}

function applyTrackerResult(result) {
  if (result && result.state) {
    trackerState = result.state;
    renderTracker();
  }
  return result;
}

function openPinPrompt(purpose, message) {
  pinPurpose = purpose;
  $('pinMsg').textContent = message || '';
  $('pinInput').value = '';
  $('pinModal').hidden = false;
  setTimeout(() => $('pinInput').focus(), 50);
}

function closePinPrompt() {
  pinPurpose = null;
  $('pinModal').hidden = true;
  $('pinInput').value = '';
}

async function runProtected(purpose, callWithPin) {
  const result = applyTrackerResult(await trackerCall((t) => callWithPin(t, undefined)));
  if (result && result.needPin) {
    openPinPrompt(purpose);
    return result;
  }
  if (result && !result.ok && result.error) $('trackerStatus').textContent = result.error;
  return result;
}

async function submitPin() {
  const pin = $('pinInput').value;
  const purpose = pinPurpose;
  let result = null;
  if (purpose === 'stop') result = await trackerCall((t) => t.stop(pin));
  else if (purpose === 'pause') result = await trackerCall((t) => t.pause(pin));
  else if (purpose === 'set-copy') result = await trackerCall((t) => t.setCopy(pendingCopyValue, pin));
  else if (purpose === 'set-toggles') result = await trackerCall((t) => t.setToggles(pendingToggles, pin));
  else if (purpose === 'open-log') result = await trackerCall((t) => t.openLogFolder(pin));
  else if (purpose === 'copy-path') result = await trackerCall((t) => t.copyLogPath(pin));
  else if (purpose === 'set-autostart') result = await trackerCall((t) => t.setAutostart(pendingAutostart, pin));
  else if (purpose === 'quit') result = await trackerCall((t) => t.quit(pin));
  else if (purpose === 'admin') {
    try { result = await window.blackout.admin.open(pin); }
    catch (e) { console.error(e); result = null; }
    applyTrackerResult(result);
    if (result && result.ok) { closePinPrompt(); openAdminPanel(); return; }
    $('pinMsg').textContent = (result && result.error) || 'Wrong PIN.';
    $('pinInput').value = '';
    const box = $('pinBox');
    box.classList.remove('shake');
    void box.offsetWidth;
    box.classList.add('shake');
    $('pinInput').focus();
    return;
  }
  else result = await trackerCall((t) => t.unlock(pin));
  applyTrackerResult(result);
  if (result && result.ok) {
    closePinPrompt();
  } else {
    $('pinMsg').textContent = (result && result.error) || 'Wrong PIN. Tracking continues.';
    $('pinInput').value = '';
    const box = $('pinBox');
    box.classList.remove('shake');
    void box.offsetWidth; // restart animation
    box.classList.add('shake');
    $('pinInput').focus();
  }
}

function initTracker() {
  if (!window.blackout || !window.blackout.tracker) {
    $('trackerStatus').textContent = 'Click tracker unavailable outside the desktop app.';
    return;
  }
  window.blackout.tracker.onState((state) => { trackerState = state; renderTracker(); });
  window.blackout.tracker.onPinPrompt((data) => {
    if (mode === 'black') exitBlack();
    const purpose = (data && data.purpose) || 'pause';
    const messages = {
      pause: 'Enter PIN to pause tracking.',
      admin: 'Enter PIN to open the Admin Panel.',
      quit: 'Enter PIN to quit the app.',
    };
    openPinPrompt(purpose, messages[purpose] || 'Enter PIN.');
  });

  $('trackerToggle').addEventListener('click', async () => {
    if (!trackerState.tracking) {
      const result = applyTrackerResult(await trackerCall((t) => t.start()));
      if (result && !result.ok && result.error) $('trackerStatus').textContent = result.error;
    } else {
      await runProtected('stop', (t, pin) => t.stop(pin));
    }
  });
  $('trackerPause').addEventListener('click', async () => {
    if (trackerState.paused) {
      applyTrackerResult(await trackerCall((t) => t.resume()));
    } else {
      await runProtected('pause', (t, pin) => t.pause(pin));
    }
  });
  $('trackerCopy').addEventListener('change', async () => {
    pendingCopyValue = $('trackerCopy').checked;
    const result = await runProtected('set-copy', (t, pin) => t.setCopy(pendingCopyValue, pin));
    if (result && result.needPin) $('trackerCopy').checked = Boolean(trackerState.copyToClipboard);
  });
  for (const id of ['toggleClicks', 'toggleKeys', 'toggleChanges']) {
    $(id).addEventListener('change', async () => {
      pendingToggles = {
        clicks: $('toggleClicks').checked,
        keys: $('toggleKeys').checked,
        changes: $('toggleChanges').checked,
      };
      const result = await runProtected('set-toggles', (t, pin) => t.setToggles(pendingToggles, pin));
      if (result && result.needPin) renderTracker();
    });
  }
  $('trackerOpenLog').addEventListener('click', () => runProtected('open-log', (t, pin) => t.openLogFolder(pin)));
  $('trackerCopyPath').addEventListener('click', async () => {
    const result = await runProtected('copy-path', (t, pin) => t.copyLogPath(pin));
    if (result && result.ok) $('trackerStatus').textContent = 'Log path copied to clipboard.';
  });
  $('trackerRelock').addEventListener('click', async () => {
    applyTrackerResult(await trackerCall((t) => t.relock()));
  });
  $('pinChangeBtn').addEventListener('click', async () => {
    const result = applyTrackerResult(await trackerCall(
      (t) => t.changePin($('pinCurrent').value, $('pinNew').value)
    ));
    $('pinChangeMsg').textContent = result && result.ok
      ? 'PIN changed.'
      : ((result && result.error) || 'PIN change failed.');
    $('pinCurrent').value = '';
    $('pinNew').value = '';
  });
  $('pinOk').addEventListener('click', submitPin);
  $('pinCancel').addEventListener('click', closePinPrompt);
  $('pinInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitPin();
    if (event.key === 'Escape') closePinPrompt();
    event.stopPropagation();
  });

  trackerCall((t) => t.getState()).then(applyTrackerResult);
  renderTracker();
}

/* ---- Admin Panel UI ---- */
let adminOpen = false;
let adminDay = null;
let adminPollTimer = null;
let adminIdleTimer = null;
let pendingAutostart = true;

function renderAdminStatus() {
  const s = trackerState;
  const tg = s.toggles || {};
  $('adminStatus').textContent =
    `Tracker: ${s.tracking ? (s.paused ? 'PAUSED' : 'ON') : 'OFF'} · ` +
    `Clicks ${tg.clicks ? 'on' : 'off'} / Keys ${tg.keys ? 'on' : 'off'} / Changes ${tg.changes ? 'on' : 'off'} · ` +
    `Start on login: ${s.autostart ? 'ON' : 'OFF'} · Failed PIN attempts: ${s.failedAttempts || 0}`;
  $('adminTrackerToggle').textContent = s.tracking ? 'Stop tracking' : 'Start tracking';
  $('adminPause').textContent = s.paused ? 'Resume' : 'Pause';
  $('adminAutostart').textContent = `Start on login: ${s.autostart ? 'ON' : 'OFF'}`;
  $('trackerAutostart').checked = Boolean(s.autostart);
}

async function refreshAdminLog() {
  if (!adminOpen || !window.blackout.admin) return;
  try {
    const result = await window.blackout.admin.getLog(adminDay);
    if (!result.ok) { closeAdminPanel(); return; }
    applyTrackerResult(result);
    const select = $('adminDay');
    const days = result.days || [];
    if (select.options.length !== days.length) {
      select.innerHTML = '';
      for (const day of days) {
        const opt = document.createElement('option');
        opt.value = day;
        opt.textContent = day;
        select.appendChild(opt);
      }
    }
    adminDay = result.day;
    if (adminDay) select.value = adminDay;
    const view = $('adminLogView');
    const atBottom = view.scrollTop + view.clientHeight >= view.scrollHeight - 30;
    view.textContent = result.content || '(no log yet)';
    if (atBottom) view.scrollTop = view.scrollHeight;
    renderAdminStatus();
  } catch (e) {
    console.error('admin log refresh failed', e);
  }
}

function armAdminIdle() {
  clearTimeout(adminIdleTimer);
  adminIdleTimer = setTimeout(() => { closeAdminPanel(); }, 2 * 60 * 1000);
}

async function openAdminPanel() {
  adminOpen = true;
  $('setup').hidden = true;
  $('adminPanel').hidden = false;
  armAdminIdle();
  await refreshAdminLog();
  clearInterval(adminPollTimer);
  adminPollTimer = setInterval(refreshAdminLog, 2000); // live-updating log
}

async function closeAdminPanel() {
  if (!adminOpen) return;
  adminOpen = false;
  clearInterval(adminPollTimer);
  clearTimeout(adminIdleTimer);
  $('adminPanel').hidden = true;
  if (mode === 'setup') $('setup').hidden = false;
  if (window.blackout && window.blackout.admin) {
    try { applyTrackerResult(await window.blackout.admin.close()); } catch (e) { console.error(e); }
  }
  renderTracker();
}

function initAdmin() {
  if (!window.blackout || !window.blackout.admin) return;
  $('adminOpenBtn').addEventListener('click', () => openPinPrompt('admin', 'Enter PIN to open the Admin Panel.'));
  $('quitBtn').addEventListener('click', async () => {
    if (trackerState.tracking) await runProtected('quit', (t, pin) => t.quit(pin));
    else await trackerCall((t) => t.quit(undefined));
  });
  $('trackerAutostart').addEventListener('change', async () => {
    pendingAutostart = $('trackerAutostart').checked;
    const result = await runProtected('set-autostart', (t, pin) => t.setAutostart(pendingAutostart, pin));
    if (result && result.needPin) renderAdminStatus();
  });
  $('adminClose').addEventListener('click', closeAdminPanel);
  $('adminDay').addEventListener('change', () => { adminDay = $('adminDay').value; refreshAdminLog(); });
  $('adminExport').addEventListener('click', async () => {
    const result = await window.blackout.admin.exportLog(adminDay);
    $('adminMsg').textContent = result.ok ? `Exported to ${result.exportedTo}` : (result.error || 'Export failed.');
  });
  $('adminExportAll').addEventListener('click', async () => {
    const result = await window.blackout.admin.exportAll();
    $('adminMsg').textContent = result.ok ? `Exported all days to ${result.exportedTo}` : (result.error || 'Export failed.');
  });
  $('adminCopyLog').addEventListener('click', async () => {
    const result = await window.blackout.admin.copyLog(adminDay);
    $('adminMsg').textContent = result.ok ? 'Log copied to clipboard.' : (result.error || 'Copy failed.');
  });
  $('adminOpenFolder').addEventListener('click', () => runProtected('open-log', (t, pin) => t.openLogFolder(pin)));
  $('adminTrackerToggle').addEventListener('click', async () => {
    if (trackerState.tracking) applyTrackerResult(await trackerCall((t) => t.stop(undefined)));
    else applyTrackerResult(await trackerCall((t) => t.start()));
    renderAdminStatus();
    refreshAdminLog();
  });
  $('adminPause').addEventListener('click', async () => {
    if (trackerState.paused) applyTrackerResult(await trackerCall((t) => t.resume()));
    else applyTrackerResult(await trackerCall((t) => t.pause(undefined)));
    renderAdminStatus();
  });
  $('adminAutostart').addEventListener('click', async () => {
    applyTrackerResult(await trackerCall((t) => t.setAutostart(!trackerState.autostart, undefined)));
    renderAdminStatus();
  });
  $('adminQuit').addEventListener('click', () => trackerCall((t) => t.quit(undefined)));
  for (const eventName of ['mousemove', 'keydown', 'click']) {
    $('adminPanel').addEventListener(eventName, () => {
      if (!adminOpen) return;
      armAdminIdle();
      window.blackout.admin.activity().catch((e) => console.error(e));
    });
  }
}
