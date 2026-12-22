'use strict';
const assert = require('assert');
const Schedule = require('../src/schedule.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// Mon Dec 21 2026, 06:00 local
const mon6 = new Date(2026, 11, 21, 6, 0, 0);
assert.strictEqual(mon6.getDay(), 1);

check('once later today', () => {
  const when = Schedule.nextOccurrence({ enabled: true, time: '07:30', repeat: 'once' }, mon6);
  assert.strictEqual(when.getDate(), 21);
  assert.strictEqual(when.getHours(), 7);
  assert.strictEqual(when.getMinutes(), 30);
});

check('once already passed rolls to tomorrow', () => {
  const when = Schedule.nextOccurrence({ enabled: true, time: '05:00', repeat: 'once' }, mon6);
  assert.strictEqual(when.getDate(), 22);
});

check('weekdays skips weekend (Fri evening -> Mon)', () => {
  const fri = new Date(2026, 11, 25, 23, 0, 0); // Fri Dec 25 2026
  assert.strictEqual(fri.getDay(), 5);
  const when = Schedule.nextOccurrence({ enabled: true, time: '07:00', repeat: 'weekdays' }, fri);
  assert.strictEqual(when.getDay(), 1);
  assert.strictEqual(when.getDate(), 28);
});

check('weekends from Monday -> Saturday', () => {
  const when = Schedule.nextOccurrence({ enabled: true, time: '09:00', repeat: 'weekends' }, mon6);
  assert.strictEqual(when.getDay(), 6);
  assert.strictEqual(when.getDate(), 26);
});

check('custom days only Wed', () => {
  const when = Schedule.nextOccurrence({ enabled: true, time: '08:00', repeat: 'custom', days: [3] }, mon6);
  assert.strictEqual(when.getDay(), 3);
  assert.strictEqual(when.getDate(), 23);
});

check('disabled / empty custom / bad time -> null', () => {
  assert.strictEqual(Schedule.nextOccurrence({ enabled: false, time: '07:00', repeat: 'once' }, mon6), null);
  assert.strictEqual(Schedule.nextOccurrence({ enabled: true, time: '07:00', repeat: 'custom', days: [] }, mon6), null);
  assert.strictEqual(Schedule.nextOccurrence({ enabled: true, time: '99:99', repeat: 'once' }, mon6), null);
});

check('nextAlarm picks earliest enabled', () => {
  const best = Schedule.nextAlarm([
    { id: 'a', enabled: true, time: '09:00', repeat: 'once' },
    { id: 'b', enabled: true, time: '06:30', repeat: 'once' },
    { id: 'c', enabled: false, time: '06:05', repeat: 'once' },
  ], mon6);
  assert.strictEqual(best.alarm.id, 'b');
});

check('snooze 5 and 10 minutes', () => {
  assert.strictEqual(Schedule.snoozeUntil(mon6, 5).getMinutes(), 5);
  assert.strictEqual(Schedule.snoozeUntil(mon6, 10).getMinutes(), 10);
});

check('countdown formatting', () => {
  assert.strictEqual(Schedule.formatCountdown(30 * 60000), 'in 30m');
  assert.strictEqual(Schedule.formatCountdown(90 * 60000), 'in 1h 30m');
  assert.strictEqual(Schedule.formatCountdown(1500 * 60000), 'in 1d 1h');
});

console.log(`\n${passed} checks passed`);
