'use strict';
/* Launch-on-login helpers. Pure functions where possible for unit tests.
 * Windows/macOS: Electron app.setLoginItemSettings.
 * Linux: XDG autostart desktop file (~/.config/autostart/). */
const path = require('path');

function autostartDesktopPath(homeDir) {
  return path.join(homeDir, '.config', 'autostart', 'blackout-alarm.desktop');
}

function desktopFileContent(execPath) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Blackout Alarm',
    'Comment=Blackout Alarm with PIN-locked activity tracker (visible TRACKING indicator)',
    `Exec="${execPath}" --autostart`,
    'Icon=blackout-alarm',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'Categories=Utility;',
    '',
  ].join('\n');
}

function loginItemSettings(platform, enabled, execPath) {
  // Shape passed to app.setLoginItemSettings on win32/darwin.
  // On Linux this is a no-op in Electron; the desktop file is used instead.
  return {
    openAtLogin: Boolean(enabled),
    openAsHidden: true,
    path: execPath,
    args: ['--autostart'],
    platform,
  };
}

function isAutostartLaunch(argv, loginItemWasOpenedAtLogin) {
  if (loginItemWasOpenedAtLogin) return true;
  return Array.isArray(argv) && argv.includes('--autostart');
}

module.exports = {
  autostartDesktopPath,
  desktopFileContent,
  loginItemSettings,
  isAutostartLaunch,
};
