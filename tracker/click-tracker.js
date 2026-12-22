'use strict';
/*
 * System-wide activity tracker (main process) — parental-monitoring
 * prototype. The TRACKING indicator (tray icon + in-app badge, plus an
 * always-on-top indicator window if the tray is unavailable) is always
 * visible while tracking is on. There is no hidden/stealth mode and no
 * option to hide the indicator.
 *
 * Events, all in one ordered list:
 * - Clicks: timestamp, button, x/y, active app/window, clicked text
 *   (alt/accessible name first; if no alt text, element text; else title).
 * - Keys (OnKeyUp): key name/character, timestamp, active app/window.
 * - Changes (OnChange): focused-element value snapshot after typing
 *   settles (~500ms debounce), old -> new when known.
 * - System events: tracker on/off, pause/resume, failed PIN attempts.
 *
 * Password fields are NEVER captured: Windows checks UIA IsPassword on
 * the focused element (polled + on click); Linux applies a
 * password-manager/login window denylist. While a password context is
 * focused, keys/changes are suppressed and a single
 * "[password field — keys not captured]" event is logged.
 *
 * Log: userData/click-logs/clicks-YYYY-MM-DD.txt — a numbered ordered
 * list, one event per line, numbering continues within the day's file.
 * A .jsonl secondary file mirrors the same events. File only, no network.
 *
 * Global hook: uiohook-napi (X11 on Linux; Wayland blocks global hooks).
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const logic = require('./logic');

const CAPTURE_TIMEOUT_MS = 1500;
const MIN_CAPTURE_GAP_MS = 120;
const CONTEXT_POLL_MS = 2000;
const CHANGE_DEBOUNCE_MS = 500;

function runCapture(command, args, env) {
  return new Promise((resolve) => {
    const opts = { timeout: CAPTURE_TIMEOUT_MS, windowsHide: true };
    if (env) opts.env = env;
    execFile(command, args, opts, (err, stdout) => {
      if (err) { resolve(null); return; }
      resolve(String(stdout || '').trim());
    });
  });
}

/*
 * Bundled Linux helper tools (xdotool/xclip + libxdo.so.3) ship inside
 * the app under resources/bin + resources/lib so the .deb needs no
 * separate xdotool/xclip install. Resolution order: packaged bundle,
 * dev vendor/ tree, then system PATH.
 */
function bundledTool(name) {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push({
      bin: path.join(process.resourcesPath, 'bin', name),
      libDir: path.join(process.resourcesPath, 'lib'),
    });
  }
  candidates.push({
    bin: path.join(__dirname, '..', 'vendor', 'linux', 'bin', name),
    libDir: path.join(__dirname, '..', 'vendor', 'linux', 'lib'),
  });
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate.bin, fs.constants.X_OK);
      const env = Object.assign({}, process.env, {
        LD_LIBRARY_PATH: [candidate.libDir, process.env.LD_LIBRARY_PATH]
          .filter(Boolean).join(path.delimiter),
      });
      return { command: candidate.bin, env };
    } catch (e) { /* not bundled here; try next */ }
  }
  return { command: name, env: null };
}

function runTool(name, args) {
  const tool = bundledTool(name);
  return runCapture(tool.command, args, tool.env);
}

class ClickTracker {
  constructor(options) {
    const opts = options || {};
    this.userDataDir = opts.userDataDir;
    this.isOwnWindowPoint = opts.isOwnWindowPoint || (() => false);
    this.isOwnWindowFocused = opts.isOwnWindowFocused || (() => false);
    this.onStateChange = opts.onStateChange || (() => {});
    this.onError = opts.onError || ((msg) => console.error('[click-tracker]', msg));
    this.copyToClipboard = false;
    this.clipboardWrite = opts.clipboardWrite || (() => {});
    this.toggles = { clicks: true, keys: true, changes: true };
    this.tracking = false;
    this.paused = false;
    this.hook = null;
    this.eventCount = 0;
    this.lastCaptureAt = 0;
    this.lastCapture = null;
    this.getWindows = null;
    this.context = { windowTitle: '', appName: '', isPassword: false };
    this.suppressingKeys = false;
    this.lastValue = null; // { windowTitle, value }
    this.lastSelection = null;
    this.contextTimer = null;
    this.changeTimer = null;
    this.lineCounts = new Map(); // txt path -> next number - 1
    this.boundMouseDown = (event) => { this.handleClick(event); };
    this.boundKeyUp = (event) => { this.handleKeyUp(event); };
  }

  logDir() {
    return path.join(this.userDataDir, 'click-logs');
  }

  logFilePath(date) {
    return path.join(this.logDir(), logic.logFileName(date || new Date()));
  }

  jsonlFilePath(date) {
    return this.logFilePath(date).replace(/\.txt$/, '.jsonl');
  }

  state() {
    return {
      tracking: this.tracking,
      paused: this.paused,
      copyToClipboard: this.copyToClipboard,
      toggles: Object.assign({}, this.toggles),
      clickCount: this.eventCount,
      eventCount: this.eventCount,
      logDir: this.logDir(),
      logFile: this.logFilePath(),
      platform: process.platform,
      wayland: process.platform === 'linux' &&
        (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY)),
    };
  }

  emitState() {
    try { this.onStateChange(this.state()); } catch (e) { console.error(e); }
  }

  setToggles(toggles) {
    if (toggles) {
      for (const key of ['clicks', 'keys', 'changes']) {
        if (typeof toggles[key] === 'boolean') this.toggles[key] = toggles[key];
      }
    }
    this.emitState();
    return { ok: true, state: this.state() };
  }

  async start() {
    if (this.tracking) return { ok: true, state: this.state() };
    if (this.state().wayland) {
      return {
        ok: false,
        error: 'Wayland blocks global mouse/keyboard hooks. Log into an X11/Xorg session to use the tracker.',
        state: this.state(),
      };
    }
    let uIOhook;
    try {
      ({ uIOhook } = require('uiohook-napi'));
    } catch (e) {
      this.onError(`uiohook-napi failed to load: ${e.message}`);
      return {
        ok: false,
        error: `Global hook unavailable on this system (${e.message}). ` +
          'On Linux this usually means libXtst is missing: sudo apt install libxtst6 libx11-6',
        state: this.state(),
      };
    }
    try {
      fs.mkdirSync(this.logDir(), { recursive: true });
      this.hook = uIOhook;
      this.hook.on('mousedown', this.boundMouseDown);
      this.hook.on('keyup', this.boundKeyUp);
      this.hook.start();
    } catch (e) {
      this.onError(`hook start failed: ${e.message}`);
      return { ok: false, error: `Could not start global hook: ${e.message}`, state: this.state() };
    }
    this.tracking = true;
    this.paused = false;
    this.suppressingKeys = false;
    this.lastValue = null;
    await this.refreshContext();
    this.contextTimer = setInterval(() => { this.refreshContext(); }, CONTEXT_POLL_MS);
    this.emitState();
    return { ok: true, state: this.state() };
  }

  stop() {
    if (this.hook) {
      try {
        this.hook.off('mousedown', this.boundMouseDown);
        this.hook.off('keyup', this.boundKeyUp);
        this.hook.stop();
      } catch (e) { console.error('[click-tracker] stop failed', e); }
      this.hook = null;
    }
    clearInterval(this.contextTimer);
    clearTimeout(this.changeTimer);
    this.contextTimer = null;
    this.tracking = false;
    this.paused = false;
    this.suppressingKeys = false;
    this.emitState();
    return { ok: true, state: this.state() };
  }

  setCopyToClipboard(on) {
    this.copyToClipboard = Boolean(on);
    this.emitState();
    return { ok: true, state: this.state() };
  }

  /* ---- ordered-list log writing ---- */

  nextLineNumber(txtPath) {
    if (!this.lineCounts.has(txtPath)) {
      let count = 0;
      try {
        const existing = fs.readFileSync(txtPath, 'utf8');
        count = existing.split('\n').filter((line) => /^\d+\.\s/.test(line)).length;
      } catch (e) {
        if (e.code !== 'ENOENT') console.error('[click-tracker] count lines failed', e.message);
      }
      this.lineCounts.set(txtPath, count);
    }
    const next = this.lineCounts.get(txtPath) + 1;
    this.lineCounts.set(txtPath, next);
    return next;
  }

  // entry: object for JSONL; line: human-readable ordered-list text.
  appendEvent(entry, line) {
    const txtPath = this.logFilePath(new Date(entry.ts));
    fs.mkdirSync(this.logDir(), { recursive: true });
    const n = this.nextLineNumber(txtPath);
    fs.appendFileSync(txtPath, `${n}. ${line}\n`, 'utf8');
    fs.appendFileSync(
      this.jsonlFilePath(new Date(entry.ts)),
      JSON.stringify(Object.assign({ n }, entry)) + '\n',
      'utf8'
    );
    this.eventCount += 1;
    return txtPath;
  }

  appendEntry(entry) {
    return this.appendEvent(
      Object.assign({ type: 'click' }, entry),
      logic.clickLine(entry)
    );
  }

  appendSystemEvent(type, extra) {
    const entry = Object.assign({ ts: new Date().toISOString(), type }, extra || {});
    return this.appendEvent(entry, logic.systemEventLine(entry));
  }

  /* ---- context (active window / password focus) ---- */

  async activeWindowInfo() {
    try {
      if (!this.getWindows) this.getWindows = await import('get-windows');
      const info = await this.getWindows.activeWindow();
      if (info) {
        return { windowTitle: info.title || '', appName: (info.owner && info.owner.name) || '' };
      }
    } catch (e) {
      console.error('[click-tracker] activeWindow failed (continuing)', e.message);
    }
    return { windowTitle: '', appName: '' };
  }

  async captureWindowsPoint(x, y) {
    const script = path.join(__dirname, 'win-uia.ps1');
    const out = await runCapture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-X', String(x), '-Y', String(y),
    ]);
    if (!out) return null;
    try {
      const parsed = JSON.parse(out.split('\n').pop());
      return {
        altText: parsed.altText || '',
        elementText: parsed.elementText || '',
        isPassword: Boolean(parsed.isPassword),
        windowTitle: parsed.windowTitle || '',
        appName: parsed.appName || '',
      };
    } catch (e) {
      console.error('[click-tracker] UIA probe parse failed', e.message);
      return null;
    }
  }

  async captureWindowsFocus() {
    const script = path.join(__dirname, 'win-focus.ps1');
    const out = await runCapture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    ]);
    if (!out) return null;
    try {
      const parsed = JSON.parse(out.split('\n').pop());
      return {
        isPassword: Boolean(parsed.isPassword),
        value: parsed.value || '',
        name: parsed.name || '',
        windowTitle: parsed.windowTitle || '',
        appName: parsed.appName || '',
      };
    } catch (e) {
      console.error('[click-tracker] focus probe parse failed', e.message);
      return null;
    }
  }

  async captureLinux() {
    const [name, klass, selection] = await Promise.all([
      runTool('xdotool', ['getactivewindow', 'getwindowname']),
      runTool('xdotool', ['getactivewindow', 'getwindowclassname']),
      runTool('xclip', ['-selection', 'primary', '-o']),
    ]);
    let sel = selection;
    if (sel === null) sel = await runCapture('xsel', ['--primary', '--output']);
    return {
      altText: '',
      elementText: sel || '',
      isPassword: false,
      windowTitle: name || '',
      appName: klass || '',
    };
  }

  async refreshContext() {
    if (!this.tracking || this.paused) return;
    try {
      let ctx = null;
      if (process.platform === 'win32') {
        ctx = await this.captureWindowsFocus();
      } else if (process.platform === 'linux') {
        const linux = await this.captureLinux();
        ctx = { isPassword: false, windowTitle: linux.windowTitle, appName: linux.appName };
        if (this.toggles.changes && linux.elementText &&
            linux.elementText !== this.lastSelection &&
            !logic.shouldSuppressKeys(ctx)) {
          if (this.lastSelection !== null) {
            this.logChange(ctx, this.lastSelection, linux.elementText);
          }
          this.lastSelection = linux.elementText;
        }
      }
      if (!ctx || (!ctx.windowTitle && !ctx.appName)) {
        const info = await this.activeWindowInfo();
        ctx = Object.assign({}, ctx || {}, {
          isPassword: Boolean(ctx && ctx.isPassword),
          windowTitle: (ctx && ctx.windowTitle) || info.windowTitle,
          appName: (ctx && ctx.appName) || info.appName,
        });
      }
      this.context = ctx;
      this.updateSuppression();
    } catch (e) {
      console.error('[click-tracker] context refresh failed', e.message);
    }
  }

  updateSuppression() {
    const suppress = logic.shouldSuppressKeys(this.context) && !this.isOwnWindowFocused();
    if (suppress && !this.suppressingKeys) {
      this.suppressingKeys = true;
      this.appendSystemEvent('password-keys-suppressed');
      this.emitState();
    } else if (!suppress && this.suppressingKeys) {
      this.suppressingKeys = false;
    }
  }

  /* ---- click / key / change handlers ---- */

  async captureElement(x, y) {
    const now = Date.now();
    if (now - this.lastCaptureAt < MIN_CAPTURE_GAP_MS && this.lastCapture) {
      return this.lastCapture;
    }
    this.lastCaptureAt = now;
    let captured = null;
    if (process.platform === 'win32') captured = await this.captureWindowsPoint(x, y);
    else if (process.platform === 'linux') captured = await this.captureLinux();
    if (!captured || (!captured.windowTitle && !captured.appName)) {
      const info = await this.activeWindowInfo();
      captured = Object.assign({}, captured || {}, {
        windowTitle: (captured && captured.windowTitle) || info.windowTitle,
        appName: (captured && captured.appName) || info.appName,
      });
    }
    this.lastCapture = captured;
    return captured;
  }

  async handleClick(event) {
    if (!this.tracking || this.paused || !this.toggles.clicks) return;
    const x = Math.round(event.x || 0);
    const y = Math.round(event.y || 0);
    try {
      let entry;
      if (this.isOwnWindowPoint(x, y)) {
        entry = logic.buildEntry({ button: event.button, x, y, ownWindow: true });
      } else {
        const captured = await this.captureElement(x, y);
        entry = logic.buildEntry({
          button: event.button,
          x,
          y,
          windowTitle: captured.windowTitle,
          appName: captured.appName,
          altText: captured.altText,
          elementText: captured.elementText,
          isPassword: captured.isPassword,
        });
        this.context = {
          windowTitle: captured.windowTitle,
          appName: captured.appName,
          isPassword: captured.isPassword,
        };
        this.updateSuppression();
      }
      this.appendEntry(entry);
      if (this.copyToClipboard && entry.text &&
          entry.textSource !== 'redacted' && entry.textSource !== 'own-window') {
        try { this.clipboardWrite(entry.text); } catch (e) { console.error(e); }
      }
      this.scheduleChangeCheck();
      this.emitState();
    } catch (e) {
      this.onError(`click handling failed: ${e.message}`);
    }
  }

  handleKeyUp(event) {
    if (!this.tracking || this.paused || !this.toggles.keys) return;
    // Never log keys typed into Blackout Alarm itself (PIN entry!).
    if (this.isOwnWindowFocused()) return;
    if (this.suppressingKeys || logic.shouldSuppressKeys(this.context)) {
      if (!this.suppressingKeys) this.updateSuppression();
      return;
    }
    try {
      const entry = {
        ts: new Date().toISOString(),
        type: 'keyup',
        key: logic.keyName(event.keycode, event.shiftKey),
        keycode: event.keycode,
        app: logic.cleanText(this.context.appName, 120),
        window: logic.cleanText(this.context.windowTitle, 300),
      };
      this.appendEvent(entry, logic.keyLine(entry));
      this.scheduleChangeCheck();
      this.emitState();
    } catch (e) {
      this.onError(`key handling failed: ${e.message}`);
    }
  }

  scheduleChangeCheck() {
    if (!this.toggles.changes) return;
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => { this.checkChange(); }, CHANGE_DEBOUNCE_MS);
  }

  logChange(ctx, oldValue, newValue) {
    const entry = {
      ts: new Date().toISOString(),
      type: 'change',
      app: logic.cleanText(ctx.appName, 120),
      window: logic.cleanText(ctx.windowTitle, 300),
      oldValue: oldValue || '',
      value: logic.cleanText(newValue, 1000),
    };
    this.appendEvent(entry, logic.changeLine(entry));
    this.emitState();
  }

  async checkChange() {
    if (!this.tracking || this.paused || !this.toggles.changes) return;
    if (this.isOwnWindowFocused()) return;
    try {
      if (process.platform === 'win32') {
        const focus = await this.captureWindowsFocus();
        if (!focus) return;
        this.context = focus;
        this.updateSuppression();
        if (focus.isPassword || logic.shouldSuppressKeys(focus)) return;
        const value = focus.value || '';
        if (this.lastValue && this.lastValue.windowTitle === focus.windowTitle &&
            value !== this.lastValue.value && value !== '') {
          this.logChange(focus, this.lastValue.value, value);
        }
        this.lastValue = { windowTitle: focus.windowTitle, value };
      } else if (process.platform === 'linux') {
        await this.refreshContext(); // selection-change logging lives there
      }
    } catch (e) {
      console.error('[click-tracker] change check failed', e.message);
    }
  }
}

module.exports = { ClickTracker, bundledTool };
