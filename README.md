# Blackout Alarm v1.1.1

Free Electron alarm clock: a **total black screen** (#000000, fullscreen, cursor hidden, screen kept awake) with a **time toggle**, **super loud, annoying alarms** generated live with WebAudio, and a **PIN-locked system-wide activity tracker** (parental-monitoring prototype, always-visible TRACKING indicator) that logs clicks, keys, and changes to a plain text ordered-list file. No accounts, no network — the click log never leaves your computer unless you send the file yourself.

## Run from source
```
npm install
npm start
```

## Packaged builds
- Linux: `BLACKOUT-ALARM-v1.1.1-linux-amd64.deb` — just double-click it to install (or `sudo apt install ./BLACKOUT-ALARM-v1.1.1-linux-amd64.deb`). One install, nothing extra: `xdotool`, `xclip`, and `libxdo.so.3` are bundled inside the app.
- Windows: `BLACKOUT-ALARM-v1.1.0-setup-win-x64.exe` (unchanged in v1.1.1, which is a Linux-packaging fix) — installer (Start Menu + desktop shortcut, uninstaller). Unsigned, so SmartScreen may warn once: "More info → Run anyway".

Build your own: `npm run dist:deb` / `npm run dist:win` (electron-builder; use `umask 022` so package files aren't root-only).

## Alarm & black screen
- **Black screen:** "Enter Black Screen" button, or auto-enter after idle time (default 60s, configurable). Pure black, nothing visible.
- **Time toggle:** click/tap anywhere, Space, or T shows/hides a big dim clock with date + next alarm.
- **Exit black screen:** Esc, S, or mouse to the very top edge.
- **Alarms:** add/edit/delete, on/off toggle, label, repeat once / weekdays / weekends / custom days, snooze 5 or 10 min.
- **Sounds (all generated, max gain through a limiter):** Air-Raid Siren, Beep Barrage, Dual-Tone Klaxon, Descending Chirps. Volume slider defaults to 100%; a real alarm escalates over the first 30 seconds. Test buttons play each sound for 4 seconds.
- **Annoying on purpose:** dismissing requires solving a math problem or holding a button 3 seconds (configurable). Screen flashes at 2.5 flashes/sec (can be turned off). Snooze is the big button or Space.
- Alarms fire even in black-screen mode and pull the window to fullscreen front.
- Alarms/settings persist in localStorage.

## Click Tracker (parental-monitoring prototype)
Off by default — it never records until the master toggle is pressed. This is a prototype for a parent-tracking app for teens, being tested on the parent's own laptop. The red **● TRACKING** badge, red tray icon, and (if the tray is unavailable) an always-on-top indicator window stay visible the whole time tracking is on. **There is no hidden/stealth mode and no option to hide the indicator.** The PIN lock is the parent control.

Sub-toggles under the master switch: **Clicks**, **Keys (OnKeyUp)**, **Changes (OnChange)** — all on by default once tracking starts.

- **The log is just a text file:** `click-logs/clicks-YYYY-MM-DD.txt` in the app's user-data folder — a numbered ordered list of events in the order they happened, one per line:
  ```
  1. [2026-12-22 16:20:01] LEFT CLICK (x=512, y=384) — Firefox — "Submit"
  2. [2026-12-22 16:20:05] RIGHT CLICK (x=300, y=200) — Files — [no alt text] "Documents"
  3. [2026-12-22 16:20:09] KEY UP "a" — Firefox (Search)
  4. [2026-12-22 16:20:10] CHANGE — Firefox — "cat" -> "cats"
  ```
  Tracker on/off, pause/resume, and failed PIN attempts are events in the same list. Numbering continues within the day's file. A `.jsonl` file mirrors the same events for machine reading. The exact path is shown in the app ("Copy log path" / "Open log folder"). To send it to your Muse, attach the .txt file in chat. Nothing is uploaded or sent anywhere by the app.
- **Clicked text:** alt/accessible name first; **if there is no alt text, the element's visible text**; if none, the window title.
- **Keys:** every key release (OnKeyUp) with timestamp and active app/window, in typed order.
- **Changes:** focused-element value snapshot ~500ms after typing stops, old -> new when known.
- **Copy to clipboard:** optional toggle (off by default) copies captured click text.
- **Pause:** Pause button or **Ctrl+Alt+P** anywhere. Resuming never needs the PIN.
- **PIN lock:** while tracking is ON, tracker controls (stop, pause, sub-toggles, settings, log folder) are locked behind the parent PIN. Wrong PIN = shake, denied, tracking continues, failed attempt logged as an event. Change the PIN in the tracker section (current PIN required). Only a salted hash is stored. Alarm, snooze/dismiss, black screen, and time toggle **never** need the PIN.

### Start on login & admin controls
- **Start on login is ON by default** for this prototype. Windows/macOS: registered as a login item (`--autostart`). Linux: `~/.config/autostart/blackout-alarm.desktop` (XDG autostart). Launched at login, it starts minimized to the tray and **resumes tracking if it was on** before shutdown — indicator visible, controls PIN-locked. Autostart launch and tracker resume are logged as events.
- **Admin controls are PIN-gated while tracking is on:** turning the tracker off, pausing, changing sub-toggles/settings, disabling start-on-login, opening the log folder, and quitting the app (tray menu: Open / Admin Panel / Pause-Resume / Quit). Closing the window while tracking only hides it to the tray. If the tracker is off, settings are open — parent setup flow is: set PIN, enable start-on-login, turn tracker on.
- **Honest limit:** this is a user-level app. A determined teen **with admin rights on the machine** can kill it, delete the autostart entry, or uninstall it. True tamper resistance needs a system service running under an admin account the teen can't touch — out of scope for this prototype. It works as intended on a standard (non-admin) account for the teen.

### Admin Panel
**Admin Panel** button (or tray menu) **always requires the PIN**, even if the tracker is off. Wrong PIN is denied and logged. Inside:
- The current day's ordered-list log in a scrollable view, **live-updating** as events append; day picker for previous days.
- **Export log** (save dialog, selected day's .txt), **Export all** (all days concatenated with day headers into one .txt), **Copy log to clipboard**, Open log folder.
- Status: tracker on/off/paused, sub-toggle states, start-on-login status, failed PIN attempt count.
- Admin actions: tracker on/off, pause/resume, start-on-login toggle, quit app. Change PIN is in the Click Tracker section.
- Panel **auto-locks after 2 minutes idle** or on close; reopening needs the PIN again. Opening/exporting are logged as events.

### Privacy & limits — read this
- **Password fields are never captured** — clicks, keys, or changes. On Windows the UI Automation probe checks `IsPassword` on the clicked/focused element; while a password field is focused, keys/changes are suppressed and one "[password field — keys not captured]" event is logged. On Linux, a password-manager/login window denylist does the same. Keys typed into Blackout Alarm itself (PIN entry) are never logged.
- Clicks inside Blackout Alarm's own window are logged only as "Blackout Alarm UI".
- **Windows:** element text/values from UI Automation — good coverage in most apps; some apps expose little accessible text, then you get the window title.
- **Linux:** best effort — active window name/class + PRIMARY selection via `xdotool`/`xclip`, bundled inside the app (unmodified Ubuntu binaries; licenses in `THIRD-PARTY-LICENSES.txt` — xdotool/libxdo BSD-3-clause, xclip GPL-2.0+). No full element tree like Windows.
- **Wayland:** global mouse/keyboard hooks do not work under Wayland. Use an X11/Xorg session for tracking on Linux; the app tells you if it detects Wayland.
- The log can contain sensitive text from whatever is clicked/typed. It stays on this computer until someone sends the file — review it first.

Plain working name — rename anytime.
