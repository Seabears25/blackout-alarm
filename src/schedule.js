'use strict';
/* Alarm scheduling math. Works in the renderer (window.Schedule) and in Node tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Schedule = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // alarm: { id, time: "HH:MM", label, enabled, repeat: "once"|"weekdays"|"weekends"|"custom", days: [0..6] (0=Sun), sound, snoozeMinutes }
  function daysFor(alarm) {
    if (alarm.repeat === 'weekdays') return [1, 2, 3, 4, 5];
    if (alarm.repeat === 'weekends') return [0, 6];
    if (alarm.repeat === 'custom') return (alarm.days || []).slice();
    return null; // once = any day, next occurrence of the time
  }

  function nextOccurrence(alarm, from) {
    if (!alarm || !alarm.enabled) return null;
    const parts = String(alarm.time || '').split(':');
    const hh = Number(parts[0]);
    const mm = Number(parts[1]);
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    const days = daysFor(alarm);
    if (days && days.length === 0) return null;
    for (let add = 0; add < 8; add += 1) {
      const candidate = new Date(from.getFullYear(), from.getMonth(), from.getDate() + add, hh, mm, 0, 0);
      if (candidate.getTime() <= from.getTime()) continue;
      if (days && !days.includes(candidate.getDay())) continue;
      return candidate;
    }
    return null;
  }

  function nextAlarm(alarms, from) {
    let best = null;
    for (const alarm of alarms || []) {
      const when = nextOccurrence(alarm, from);
      if (when && (!best || when.getTime() < best.when.getTime())) best = { alarm, when };
    }
    return best;
  }

  function snoozeUntil(now, minutes) {
    return new Date(now.getTime() + Math.max(1, Number(minutes) || 5) * 60000);
  }

  function formatCountdown(ms) {
    if (ms < 0) ms = 0;
    const totalMin = Math.round(ms / 60000);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    if (d > 0) return `in ${d}d ${h}h`;
    if (h > 0) return `in ${h}h ${m}m`;
    if (m > 0) return `in ${m}m`;
    return 'in under a minute';
  }

  return { daysFor, nextOccurrence, nextAlarm, snoozeUntil, formatCountdown };
});
