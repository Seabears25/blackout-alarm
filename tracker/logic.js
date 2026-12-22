'use strict';
/* Pure click-tracker logic: text fallback, password/denylist redaction,
   log entry formatting. No Electron, no I/O — unit tested in test/tracker.test.js. */

const PASSWORD_PLACEHOLDER = '[password field — not captured]';

// Window titles / app names where selection text is never captured on Linux
// (and element text is redacted everywhere as a second line of defense).
const DENYLIST = [
  'keepass', 'bitwarden', '1password', 'lastpass', 'dashlane', 'nordpass',
  'proton pass', 'password manager', 'gnome keyring', 'kwallet',
  'sign in', 'log in', 'login', 'two-factor', '2fa', 'authenticator',
];

function isDeniedContext(windowTitle, appName) {
  const hay = `${windowTitle || ''} ${appName || ''}`.toLowerCase();
  return DENYLIST.some((term) => hay.includes(term));
}

function cleanText(value, maxLen) {
  if (value === null || value === undefined) return '';
  const text = String(value).replace(/\s+/g, ' ').trim();
  const limit = maxLen || 500;
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

/*
 * Joseph's rule: copy text if there is no alt text.
 * Captured text = alt/accessible name first, else the element's visible
 * text/value, else the window title. Password fields and denylisted
 * contexts are never captured.
 *
 * input: { altText, elementText, windowTitle, appName, isPassword }
 * returns: { text, source: 'alt'|'text'|'title'|'redacted'|'none' }
 */
function resolveCapturedText(input) {
  const data = input || {};
  if (data.isPassword) return { text: PASSWORD_PLACEHOLDER, source: 'redacted' };
  if (isDeniedContext(data.windowTitle, data.appName)) {
    // Still allow the window title itself (he clicked there, it's his log),
    // but never element/selection text from a credential context.
    const title = cleanText(data.windowTitle);
    return title
      ? { text: title, source: 'title' }
      : { text: PASSWORD_PLACEHOLDER, source: 'redacted' };
  }
  const alt = cleanText(data.altText);
  if (alt) return { text: alt, source: 'alt' };
  const element = cleanText(data.elementText);
  if (element) return { text: element, source: 'text' };
  const title = cleanText(data.windowTitle);
  if (title) return { text: title, source: 'title' };
  return { text: '', source: 'none' };
}

const BUTTON_NAMES = { 1: 'left', 2: 'right', 3: 'middle', 4: 'back', 5: 'forward' };
function buttonName(code) {
  return BUTTON_NAMES[code] || `button-${code}`;
}

function logFileName(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `clicks-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.txt`;
}

/*
 * Build one log entry. input:
 * { at (Date|ISO), button (code or name), x, y, windowTitle, appName,
 *   altText, elementText, isPassword, ownWindow }
 */
function buildEntry(input) {
  const data = input || {};
  const at = data.at instanceof Date ? data.at : new Date(data.at || Date.now());
  const button = typeof data.button === 'number' ? buttonName(data.button) : (data.button || 'left');
  let captured;
  if (data.ownWindow) {
    captured = { text: 'Blackout Alarm UI', source: 'own-window' };
  } else {
    captured = resolveCapturedText(data);
  }
  return {
    ts: at.toISOString(),
    button,
    x: Math.round(Number(data.x) || 0),
    y: Math.round(Number(data.y) || 0),
    app: cleanText(data.appName, 120),
    window: cleanText(data.windowTitle, 300),
    text: captured.text,
    textSource: captured.source,
  };
}

function entryToTextLine(entry) {
  return clickLine(entry);
}

module.exports = {
  PASSWORD_PLACEHOLDER,
  DENYLIST,
  isDeniedContext,
  cleanText,
  resolveCapturedText,
  buttonName,
  logFileName,
  buildEntry,
  entryToTextLine,
};

/* ---- Ordered-list (.txt) event formatting ---- */

function formatTimestamp(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function clickLine(entry) {
  const when = formatTimestamp(entry.ts);
  const where = entry.app || entry.window || '(unknown window)';
  let textPart = '';
  if (entry.textSource === 'own-window') textPart = ' — Blackout Alarm UI';
  else if (entry.textSource === 'redacted') textPart = ` — ${PASSWORD_PLACEHOLDER}`;
  else if (entry.text && entry.textSource === 'alt') textPart = ` — "${entry.text}"`;
  else if (entry.text && entry.textSource === 'text') textPart = ` — [no alt text] "${entry.text}"`;
  else if (entry.text && entry.textSource === 'title') textPart = ` — [window title] "${entry.text}"`;
  const windowPart = entry.app && entry.window && entry.window !== entry.app
    ? ` (${entry.window})` : '';
  return `[${when}] ${entry.button.toUpperCase()} CLICK (x=${entry.x}, y=${entry.y}) — ${where}${windowPart}${textPart}`;
}

function keyLine(event) {
  const when = formatTimestamp(event.ts);
  const where = event.app || event.window || '(unknown window)';
  const windowPart = event.app && event.window && event.window !== event.app
    ? ` (${event.window})` : '';
  return `[${when}] KEY UP "${event.key}" — ${where}${windowPart}`;
}

function changeLine(event) {
  const when = formatTimestamp(event.ts);
  const where = event.app || event.window || '(unknown window)';
  const value = cleanText(event.value, 300);
  const old = event.oldValue !== undefined && event.oldValue !== null && event.oldValue !== ''
    ? `"${cleanText(event.oldValue, 150)}" -> ` : '';
  return `[${when}] CHANGE — ${where} — ${old}"${value}"`;
}

function systemEventLine(event) {
  const when = formatTimestamp(event.ts);
  const labels = {
    'tracker-on': 'TRACKER ON',
    'tracker-off': 'TRACKER OFF',
    'tracker-paused': 'TRACKER PAUSED',
    'tracker-resumed': 'TRACKER RESUMED',
    'pin-failed': `FAILED PIN ATTEMPT (total failed: ${event.failedAttempts || 0})`,
    'password-keys-suppressed': '[password field — keys not captured]',
    'autostart-launch': 'AUTOSTART LAUNCH (opened on login)',
    'tracker-resumed-auto': 'TRACKER RESUMED (was on before shutdown)',
    'autostart-enabled': 'ADMIN: start-on-login ENABLED',
    'autostart-disabled': 'ADMIN: start-on-login DISABLED',
    'admin-opened': 'ADMIN PANEL OPENED',
    'admin-locked': 'ADMIN PANEL LOCKED',
    'log-exported': 'ADMIN: log exported',
    'app-quit': 'ADMIN: app quit',
  };
  return `[${when}] ${labels[event.type] || event.type.toUpperCase()}`;
}

/* uiohook keycodes (libuiohook) -> readable key name/character. */
const KEYCODE_NAMES = {
  1: 'Escape', 14: 'Backspace', 15: 'Tab', 28: 'Enter', 29: 'Ctrl', 42: 'Shift',
  54: 'Shift', 56: 'Alt', 57: 'Space', 58: 'CapsLock',
  59: 'F1', 60: 'F2', 61: 'F3', 62: 'F4', 63: 'F5', 64: 'F6', 65: 'F7',
  66: 'F8', 67: 'F9', 68: 'F10', 87: 'F11', 88: 'F12',
  3655: 'Home', 3657: 'PageUp', 3663: 'End', 3665: 'PageDown',
  3666: 'Insert', 3667: 'Delete',
  57416: 'ArrowUp', 57419: 'ArrowLeft', 57421: 'ArrowRight', 57424: 'ArrowDown',
  12: '-', 13: '=', 26: '[', 27: ']', 39: ';', 40: "'", 41: '`',
  43: '\\', 51: ',', 52: '.', 53: '/',
};
const LETTER_KEYCODES = {
  30: 'a', 48: 'b', 46: 'c', 32: 'd', 18: 'e', 33: 'f', 34: 'g', 35: 'h',
  23: 'i', 36: 'j', 37: 'k', 38: 'l', 50: 'm', 49: 'n', 24: 'o', 25: 'p',
  16: 'q', 19: 'r', 31: 's', 20: 't', 22: 'u', 47: 'v', 17: 'w', 45: 'x',
  21: 'y', 44: 'z',
};
const DIGIT_KEYCODES = { 2: '1', 3: '2', 4: '3', 5: '4', 6: '5', 7: '6', 8: '7', 9: '8', 10: '9', 11: '0' };
const SHIFTED = {
  '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&',
  '8': '*', '9': '(', '0': ')', '-': '_', '=': '+', '[': '{', ']': '}',
  ';': ':', "'": '"', '`': '~', '\\': '|', ',': '<', '.': '>', '/': '?',
};

function keyName(keycode, shiftKey) {
  if (LETTER_KEYCODES[keycode]) {
    const letter = LETTER_KEYCODES[keycode];
    return shiftKey ? letter.toUpperCase() : letter;
  }
  if (DIGIT_KEYCODES[keycode]) {
    const digit = DIGIT_KEYCODES[keycode];
    return shiftKey ? SHIFTED[digit] : digit;
  }
  const named = KEYCODE_NAMES[keycode];
  if (named) {
    if (shiftKey && SHIFTED[named]) return SHIFTED[named];
    return named === 'Space' ? ' ' : named;
  }
  return `key-${keycode}`;
}

/*
 * Should keys/changes be suppressed in this context?
 * ctx: { isPassword, windowTitle, appName }
 */
function shouldSuppressKeys(ctx) {
  const c = ctx || {};
  if (c.isPassword) return true;
  return isDeniedContext(c.windowTitle, c.appName);
}

module.exports.formatTimestamp = formatTimestamp;
module.exports.clickLine = clickLine;
module.exports.keyLine = keyLine;
module.exports.changeLine = changeLine;
module.exports.systemEventLine = systemEventLine;
module.exports.keyName = keyName;
module.exports.shouldSuppressKeys = shouldSuppressKeys;
