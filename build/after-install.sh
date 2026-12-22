#!/bin/bash

# Default electron-builder postinst behavior (kept intact)
if type update-alternatives 2>/dev/null >&1; then
    if [ -L '/usr/bin/blackout-alarm' -a -e '/usr/bin/blackout-alarm' -a "`readlink '/usr/bin/blackout-alarm'`" != '/etc/alternatives/blackout-alarm' ]; then
        rm -f '/usr/bin/blackout-alarm'
    fi
    update-alternatives --install '/usr/bin/blackout-alarm' 'blackout-alarm' '/opt/Blackout Alarm/blackout-alarm' 100 || ln -sf '/opt/Blackout Alarm/blackout-alarm' '/usr/bin/blackout-alarm'
else
    ln -sf '/opt/Blackout Alarm/blackout-alarm' '/usr/bin/blackout-alarm'
fi

# SUID chrome-sandbox for Electron 5+
chmod 4755 '/opt/Blackout Alarm/chrome-sandbox' || true

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# Brute-force visibility: per-user menu entry + Desktop launcher, so the
# app shows up even if the desktop environment ignores /usr/share/applications.
if hash gtk-update-icon-cache 2>/dev/null; then
    gtk-update-icon-cache -f /usr/share/icons/hicolor || true
fi

for home in /home/*; do
    [ -d "$home" ] || continue
    user=$(basename "$home")
    id "$user" >/dev/null 2>&1 || continue
    mkdir -p "$home/.local/share/applications" || true
    cp -f /usr/share/applications/blackout-alarm.desktop "$home/.local/share/applications/blackout-alarm.desktop" || true
    chmod 644 "$home/.local/share/applications/blackout-alarm.desktop" || true
    if [ -d "$home/Desktop" ]; then
        cp -f /usr/share/applications/blackout-alarm.desktop "$home/Desktop/Blackout-Alarm.desktop" || true
        chmod 755 "$home/Desktop/Blackout-Alarm.desktop" || true
    fi
    chown -R "$user" "$home/.local/share/applications" || true
    chown "$user" "$home/Desktop/Blackout-Alarm.desktop" 2>/dev/null || true
    if hash update-desktop-database 2>/dev/null; then
        update-desktop-database "$home/.local/share/applications" || true
    fi
done

exit 0
