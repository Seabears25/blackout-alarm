'use strict';
/*
 * Click Tracker PIN lock.
 *
 * Only a salted SHA-256 hash of the default PIN lives here — never the
 * plaintext. A changed PIN is stored the same way in
 * userData/tracker-pin.json ({ salt, hash } only).
 *
 * Lock rules:
 * - Turning the tracker ON locks the tracker controls.
 * - While locked, stopping/pausing/changing tracker settings/opening the
 *   log folder requires entering the PIN (unlocks controls until the
 *   tracker is turned off and on again, or re-locked manually).
 * - Resuming from pause does NOT require the PIN.
 * - Alarm/screensaver functions are never PIN-gated.
 * - Wrong PIN: denied, tracking continues, failed attempt is logged.
 */
const crypto = require('crypto');

const DEFAULT_PIN_RECORD = {
  salt: 'e45ac3603aa7d736e3a365a7bd8cd1f5',
  hash: '0a66505f5bb119ab40795e843f479a72cb8181a0a1b98173ec9d4c9c4a8c0b4a',
};

function hashPin(pin, salt) {
  return crypto.createHash('sha256').update(`${salt}:${String(pin)}`, 'utf8').digest('hex');
}

function makePinRecord(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPin(pin, salt) };
}

function verifyPin(pin, record) {
  const rec = record && record.salt && record.hash ? record : DEFAULT_PIN_RECORD;
  if (pin === null || pin === undefined || String(pin).length === 0) return false;
  const candidate = Buffer.from(hashPin(pin, rec.salt), 'hex');
  const expected = Buffer.from(rec.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function isValidNewPin(pin) {
  return typeof pin === 'string' && /^\d{4,12}$/.test(pin);
}

/*
 * Pure lock-state machine.
 * state: { tracking, paused, locked, failedAttempts }
 * events: TRACKER_ON, TRACKER_OFF, UNLOCK_OK, UNLOCK_FAIL, RELOCK,
 *         PAUSE (only applies when unlocked), RESUME (always allowed)
 */
function initialLockState() {
  return { tracking: false, paused: false, locked: false, failedAttempts: 0 };
}

function reduceLock(state, event) {
  const s = Object.assign({}, state);
  switch (event) {
    case 'TRACKER_ON':
      s.tracking = true;
      s.paused = false;
      s.locked = true; // controls lock the moment tracking starts
      break;
    case 'TRACKER_OFF':
      s.tracking = false;
      s.paused = false;
      s.locked = false;
      break;
    case 'UNLOCK_OK':
      s.locked = false;
      break;
    case 'UNLOCK_FAIL':
      s.failedAttempts += 1; // stays locked, tracking continues
      break;
    case 'RELOCK':
      if (s.tracking) s.locked = true;
      break;
    case 'PAUSE':
      if (s.tracking && !s.locked) s.paused = true;
      break;
    case 'RESUME':
      if (s.tracking) s.paused = false; // resuming never needs the PIN
      break;
    default:
      break;
  }
  return s;
}

// Can this protected action run right now without a PIN prompt?
function canRunProtected(state) {
  return !state.tracking || !state.locked;
}

module.exports = {
  DEFAULT_PIN_RECORD,
  hashPin,
  makePinRecord,
  verifyPin,
  isValidNewPin,
  initialLockState,
  reduceLock,
  canRunProtected,
};
