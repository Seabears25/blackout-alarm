'use strict';
/* Admin Panel lock state + log export formatting. Pure, unit tested.
 * The Admin Panel ALWAYS requires the PIN, even when the tracker is off.
 * It auto-locks after 2 minutes without user activity, or on close. */

const AUTO_LOCK_MS = 2 * 60 * 1000;

function initialAdminState() {
  return { open: false, lastActivityAt: 0, failedAttempts: 0 };
}

function reduceAdmin(state, event, now) {
  const s = Object.assign({}, state);
  const at = typeof now === 'number' ? now : Date.now();
  switch (event) {
    case 'OPEN_OK':
      s.open = true;
      s.lastActivityAt = at;
      break;
    case 'OPEN_FAIL':
      s.open = false;
      s.failedAttempts += 1;
      break;
    case 'ACTIVITY':
      if (s.open) s.lastActivityAt = at;
      break;
    case 'TICK':
      if (s.open && at - s.lastActivityAt >= AUTO_LOCK_MS) s.open = false;
      break;
    case 'CLOSE':
      s.open = false;
      break;
    default:
      break;
  }
  return s;
}

function isAdminOpen(state, now) {
  if (!state || !state.open) return false;
  const at = typeof now === 'number' ? now : Date.now();
  return at - state.lastActivityAt < AUTO_LOCK_MS;
}

/* Export-all: concatenate day files with headers. days: [{day, content}] */
function concatLogs(days) {
  const sorted = (days || []).slice().sort((a, b) => a.day.localeCompare(b.day));
  return sorted
    .map((d) => `===== ${d.day} =====\n${String(d.content || '').replace(/\n?$/, '\n')}`)
    .join('\n');
}

function dayFromLogFileName(name) {
  const match = /^clicks-(\d{4}-\d{2}-\d{2})\.txt$/.exec(name || '');
  return match ? match[1] : null;
}

module.exports = {
  AUTO_LOCK_MS,
  initialAdminState,
  reduceAdmin,
  isAdminOpen,
  concatLogs,
  dayFromLogFileName,
};
