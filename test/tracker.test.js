'use strict';
/* Unit tests: click-tracker logic + PIN lock. Run: node test/tracker.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logic = require('../tracker/logic');
const pin = require('../tracker/pin');
const { ClickTracker } = require('../tracker/click-tracker');
const autostart = require('../tracker/autostart');
const admin = require('../tracker/admin');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (e) {
    console.error(`FAIL - ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

/* Text fallback: alt -> element text -> window title */
check('alt text wins over element text', () => {
  const r = logic.resolveCapturedText({ altText: 'Save icon', elementText: 'Save', windowTitle: 'Doc' });
  assert.strictEqual(r.text, 'Save icon');
  assert.strictEqual(r.source, 'alt');
});
check('no alt text -> element text (copy text if no alt)', () => {
  const r = logic.resolveCapturedText({ altText: '', elementText: 'Submit order', windowTitle: 'Shop' });
  assert.strictEqual(r.text, 'Submit order');
  assert.strictEqual(r.source, 'text');
});
check('no alt, no element text -> window title', () => {
  const r = logic.resolveCapturedText({ altText: '  ', elementText: '', windowTitle: 'Inbox — Mail' });
  assert.strictEqual(r.text, 'Inbox — Mail');
  assert.strictEqual(r.source, 'title');
});
check('nothing available -> none', () => {
  const r = logic.resolveCapturedText({});
  assert.strictEqual(r.source, 'none');
});
check('password field never captured', () => {
  const r = logic.resolveCapturedText({ altText: 'Password', elementText: 'hunter2', isPassword: true, windowTitle: 'Login' });
  assert.strictEqual(r.text, logic.PASSWORD_PLACEHOLDER);
  assert.strictEqual(r.source, 'redacted');
});
check('denylisted context: element text redacted to title only', () => {
  const r = logic.resolveCapturedText({ elementText: 'secret-selection', windowTitle: 'Bitwarden', appName: 'bitwarden' });
  assert.strictEqual(r.text, 'Bitwarden');
  assert.strictEqual(r.source, 'title');
});
check('denylist matches login windows', () => {
  assert.strictEqual(logic.isDeniedContext('Sign in — Bank', 'chrome'), true);
  assert.strictEqual(logic.isDeniedContext('Quarterly report', 'libreoffice'), false);
});

/* Entry formatting */
check('buildEntry shape + button names', () => {
  const e = logic.buildEntry({
    at: new Date('2026-12-22T15:04:05.000Z'), button: 2, x: 10.6, y: 20.2,
    windowTitle: 'Doc', appName: 'word', altText: 'Bold',
  });
  assert.strictEqual(e.ts, '2026-12-22T15:04:05.000Z');
  assert.strictEqual(e.button, 'right');
  assert.strictEqual(e.x, 11);
  assert.strictEqual(e.text, 'Bold');
  assert.strictEqual(e.textSource, 'alt');
});
check('own-window clicks marked, no text captured', () => {
  const e = logic.buildEntry({ button: 1, x: 1, y: 2, ownWindow: true, elementText: 'x' });
  assert.strictEqual(e.text, 'Blackout Alarm UI');
  assert.strictEqual(e.textSource, 'own-window');
});
check('daily log filename is the .txt ordered list', () => {
  assert.strictEqual(logic.logFileName(new Date(2026, 0, 5)), 'clicks-2026-01-05.txt');
});
check('text line readable', () => {
  const line = logic.entryToTextLine(logic.buildEntry({
    at: new Date('2026-12-22T15:04:05.000Z'), button: 1, x: 3, y: 4,
    windowTitle: 'Doc', appName: 'word', elementText: 'Hello',
  }));
  assert.ok(line.includes('LEFT CLICK (x=3, y=4)'));
  assert.ok(line.includes('[no alt text] "Hello"'));
});

/* Synthetic log write through the real tracker (no hook needed) */
check('appendEntry writes numbered ordered-list txt + jsonl secondary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackout-tracker-'));
  const tracker = new ClickTracker({ userDataDir: dir });
  const entry = logic.buildEntry({
    at: new Date(), button: 1, x: 5, y: 6, windowTitle: 'Doc', appName: 'word', altText: 'Save',
  });
  const file = tracker.appendEntry(entry);
  assert.ok(file.endsWith('.txt'));
  tracker.appendSystemEvent('tracker-on');
  tracker.appendEvent(
    { ts: new Date().toISOString(), type: 'keyup', key: 'a', app: 'word', window: 'Doc' },
    logic.keyLine({ ts: new Date(), key: 'a', app: 'word', window: 'Doc' })
  );
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 3);
  assert.ok(/^1\. \[.*\] LEFT CLICK \(x=5, y=6\).*\"Save\"$/.test(lines[0]), lines[0]);
  assert.ok(/^2\. \[.*\] TRACKER ON$/.test(lines[1]), lines[1]);
  assert.ok(/^3\. \[.*\] KEY UP \"a\"/.test(lines[2]), lines[2]);
  const jsonl = fs.readFileSync(file.replace(/\.txt$/, '.jsonl'), 'utf8').trim().split('\n');
  assert.strictEqual(JSON.parse(jsonl[0]).text, 'Save');
  assert.strictEqual(JSON.parse(jsonl[0]).n, 1);
  // numbering continues when appending to an existing day file (new session)
  const tracker2 = new ClickTracker({ userDataDir: dir });
  tracker2.appendSystemEvent('tracker-off');
  const lines2 = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(/^4\. /.test(lines2[3]), lines2[3]);
  fs.rmSync(dir, { recursive: true, force: true });
});
check('key line + change line formatting', () => {
  const ts = new Date(2026, 11, 22, 16, 20, 1);
  assert.strictEqual(
    logic.keyLine({ ts, key: 'a', app: 'Firefox', window: 'Search' }),
    '[2026-12-22 16:20:01] KEY UP "a" — Firefox (Search)');
  assert.strictEqual(
    logic.changeLine({ ts, app: 'Firefox', window: 'Search', oldValue: 'cat', value: 'cats' }),
    '[2026-12-22 16:20:01] CHANGE — Firefox — "cat" -> "cats"');
});
check('keyName maps letters/digits/shift/specials', () => {
  assert.strictEqual(logic.keyName(30, false), 'a');
  assert.strictEqual(logic.keyName(30, true), 'A');
  assert.strictEqual(logic.keyName(2, true), '!');
  assert.strictEqual(logic.keyName(28, false), 'Enter');
  assert.strictEqual(logic.keyName(57, false), ' ');
});
check('password suppression: IsPassword and denylist', () => {
  assert.strictEqual(logic.shouldSuppressKeys({ isPassword: true, windowTitle: 'Bank' }), true);
  assert.strictEqual(logic.shouldSuppressKeys({ isPassword: false, windowTitle: 'Bitwarden' }), true);
  assert.strictEqual(logic.shouldSuppressKeys({ isPassword: false, windowTitle: 'Sign in' }), true);
  assert.strictEqual(logic.shouldSuppressKeys({ isPassword: false, windowTitle: 'Doc', appName: 'word' }), false);
});
check('system event lines for pin failure + password suppression', () => {
  const ts = new Date(2026, 11, 22, 16, 20, 1);
  assert.ok(logic.systemEventLine({ ts, type: 'pin-failed', failedAttempts: 2 })
    .includes('FAILED PIN ATTEMPT (total failed: 2)'));
  assert.ok(logic.systemEventLine({ ts, type: 'password-keys-suppressed' })
    .includes('[password field — keys not captured]'));
});

/* PIN verify */
check('default PIN record verifies only the correct PIN', () => {
  // The default PIN itself is never written in tests/source; verify via a
  // fresh record round-trip plus wrong-PIN rejection on the default record.
  assert.strictEqual(pin.verifyPin('00000000', pin.DEFAULT_PIN_RECORD), false);
  assert.strictEqual(pin.verifyPin('', pin.DEFAULT_PIN_RECORD), false);
  assert.strictEqual(pin.verifyPin(null, pin.DEFAULT_PIN_RECORD), false);
});
check('changed PIN record round-trip', () => {
  const rec = pin.makePinRecord('4321');
  assert.strictEqual(pin.verifyPin('4321', rec), true);
  assert.strictEqual(pin.verifyPin('4322', rec), false);
  assert.ok(!JSON.stringify(rec).includes('4321') || rec.salt.includes('4321') === false);
});
check('new PIN validation', () => {
  assert.strictEqual(pin.isValidNewPin('1234'), true);
  assert.strictEqual(pin.isValidNewPin('123'), false);
  assert.strictEqual(pin.isValidNewPin('abcd'), false);
  assert.strictEqual(pin.isValidNewPin('1234567890123'), false);
});

/* Lock-state transitions */
check('tracker on -> locked; unlock ok -> unlocked; off -> unlocked', () => {
  let s = pin.initialLockState();
  assert.strictEqual(pin.canRunProtected(s), true);
  s = pin.reduceLock(s, 'TRACKER_ON');
  assert.deepStrictEqual([s.tracking, s.locked], [true, true]);
  assert.strictEqual(pin.canRunProtected(s), false);
  s = pin.reduceLock(s, 'UNLOCK_OK');
  assert.strictEqual(s.locked, false);
  assert.strictEqual(pin.canRunProtected(s), true);
  s = pin.reduceLock(s, 'RELOCK');
  assert.strictEqual(s.locked, true);
  s = pin.reduceLock(s, 'TRACKER_OFF');
  assert.deepStrictEqual([s.tracking, s.locked], [false, false]);
});
check('wrong PIN keeps lock + tracking, counts attempts', () => {
  let s = pin.reduceLock(pin.initialLockState(), 'TRACKER_ON');
  s = pin.reduceLock(s, 'UNLOCK_FAIL');
  s = pin.reduceLock(s, 'UNLOCK_FAIL');
  assert.deepStrictEqual([s.tracking, s.locked, s.failedAttempts], [true, true, 2]);
});
check('pause blocked while locked, resume always allowed', () => {
  let s = pin.reduceLock(pin.initialLockState(), 'TRACKER_ON');
  s = pin.reduceLock(s, 'PAUSE');
  assert.strictEqual(s.paused, false); // locked: pause denied
  s = pin.reduceLock(s, 'UNLOCK_OK');
  s = pin.reduceLock(s, 'PAUSE');
  assert.strictEqual(s.paused, true);
  s = pin.reduceLock(s, 'RELOCK');
  s = pin.reduceLock(s, 'RESUME');
  assert.strictEqual(s.paused, false); // resume needs no PIN even locked
});

/* Autostart */
check('linux autostart desktop file path + content', () => {
  assert.strictEqual(
    autostart.autostartDesktopPath('/home/parent'),
    '/home/parent/.config/autostart/blackout-alarm.desktop');
  const content = autostart.desktopFileContent('/opt/Blackout Alarm/blackout-alarm');
  assert.ok(content.includes('Exec="/opt/Blackout Alarm/blackout-alarm" --autostart'));
  assert.ok(content.includes('X-GNOME-Autostart-enabled=true'));
  assert.ok(content.includes('[Desktop Entry]'));
});
check('login item settings toggle shape', () => {
  const on = autostart.loginItemSettings('win32', true, 'C:\\Blackout Alarm\\Blackout Alarm.exe');
  assert.strictEqual(on.openAtLogin, true);
  assert.deepStrictEqual(on.args, ['--autostart']);
  const off = autostart.loginItemSettings('win32', false, 'x');
  assert.strictEqual(off.openAtLogin, false);
});
check('autostart launch detection', () => {
  assert.strictEqual(autostart.isAutostartLaunch(['app', '--autostart'], false), true);
  assert.strictEqual(autostart.isAutostartLaunch(['app'], true), true);
  assert.strictEqual(autostart.isAutostartLaunch(['app'], false), false);
});

/* Admin panel lock */
check('admin panel: PIN gate, auto-lock after 2 min idle, close locks', () => {
  let s = admin.initialAdminState();
  assert.strictEqual(admin.isAdminOpen(s, 1000), false);
  s = admin.reduceAdmin(s, 'OPEN_FAIL', 1000);
  assert.deepStrictEqual([s.open, s.failedAttempts], [false, 1]);
  s = admin.reduceAdmin(s, 'OPEN_OK', 2000);
  assert.strictEqual(admin.isAdminOpen(s, 2000), true);
  s = admin.reduceAdmin(s, 'ACTIVITY', 60000);
  assert.strictEqual(admin.isAdminOpen(s, 60000 + admin.AUTO_LOCK_MS - 1), true);
  s = admin.reduceAdmin(s, 'TICK', 60000 + admin.AUTO_LOCK_MS);
  assert.strictEqual(s.open, false);
  s = admin.reduceAdmin(s, 'OPEN_OK', 500000);
  s = admin.reduceAdmin(s, 'CLOSE', 500100);
  assert.strictEqual(admin.isAdminOpen(s, 500100), false);
});
check('export-all concatenation matches day log contents', () => {
  const out = admin.concatLogs([
    { day: '2026-12-22', content: '1. [x] TRACKER ON\n' },
    { day: '2026-12-21', content: '1. [x] LEFT CLICK\n2. [y] KEY UP "a"' },
  ]);
  assert.strictEqual(out,
    '===== 2026-12-21 =====\n1. [x] LEFT CLICK\n2. [y] KEY UP "a"\n\n' +
    '===== 2026-12-22 =====\n1. [x] TRACKER ON\n');
});
check('day parsing from log filename', () => {
  assert.strictEqual(admin.dayFromLogFileName('clicks-2026-12-22.txt'), '2026-12-22');
  assert.strictEqual(admin.dayFromLogFileName('clicks-2026-12-22.jsonl'), null);
  assert.strictEqual(admin.dayFromLogFileName('random.txt'), null);
});

check('bundled xdotool/xclip resolve to vendor tree with LD_LIBRARY_PATH', () => {
  const { bundledTool } = require('../tracker/click-tracker');
  for (const name of ['xdotool', 'xclip']) {
    const tool = bundledTool(name);
    assert.ok(tool.command.endsWith(path.join('vendor', 'linux', 'bin', name)), tool.command);
    assert.ok(tool.env.LD_LIBRARY_PATH.includes(path.join('vendor', 'linux', 'lib')));
    fs.accessSync(tool.command, fs.constants.X_OK);
  }
  const missing = bundledTool('definitely-not-a-tool-xyz');
  assert.strictEqual(missing.command, 'definitely-not-a-tool-xyz');
  assert.strictEqual(missing.env, null);
});

console.log(`\n${passed} tracker checks passed`);
if (process.exitCode) console.error('SOME CHECKS FAILED');
