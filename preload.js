'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('blackout', {
  setScreensaver: (on) => ipcRenderer.invoke('blackout:set-screensaver', on),
  alarmFired: () => ipcRenderer.invoke('blackout:alarm-fired'),
  alarmDone: (backToBlack) => ipcRenderer.invoke('blackout:alarm-done', backToBlack),
  tracker: {
    getState: () => ipcRenderer.invoke('tracker:get-state'),
    start: () => ipcRenderer.invoke('tracker:start'),
    stop: (pin) => ipcRenderer.invoke('tracker:stop', pin),
    pause: (pin) => ipcRenderer.invoke('tracker:pause', pin),
    resume: () => ipcRenderer.invoke('tracker:resume'),
    unlock: (pin) => ipcRenderer.invoke('tracker:unlock', pin),
    relock: () => ipcRenderer.invoke('tracker:relock'),
    setCopy: (on, pin) => ipcRenderer.invoke('tracker:set-copy', on, pin),
    setToggles: (toggles, pin) => ipcRenderer.invoke('tracker:set-toggles', toggles, pin),
    openLogFolder: (pin) => ipcRenderer.invoke('tracker:open-log-folder', pin),
    copyLogPath: (pin) => ipcRenderer.invoke('tracker:copy-log-path', pin),
    changePin: (currentPin, newPin) => ipcRenderer.invoke('tracker:change-pin', currentPin, newPin),
    setAutostart: (on, pin) => ipcRenderer.invoke('tracker:set-autostart', on, pin),
    quit: (pin) => ipcRenderer.invoke('app:quit', pin),
    onState: (fn) => ipcRenderer.on('tracker:state', (_event, state) => fn(state)),
    onPinPrompt: (fn) => ipcRenderer.on('tracker:pin-prompt', (_event, data) => fn(data)),
  },
  admin: {
    open: (pin) => ipcRenderer.invoke('admin:open', pin),
    close: () => ipcRenderer.invoke('admin:close'),
    activity: () => ipcRenderer.invoke('admin:activity'),
    getLog: (day) => ipcRenderer.invoke('admin:get-log', day),
    exportLog: (day) => ipcRenderer.invoke('admin:export-log', day),
    exportAll: () => ipcRenderer.invoke('admin:export-all'),
    copyLog: (day) => ipcRenderer.invoke('admin:copy-log', day),
  },
});
