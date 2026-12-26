'use strict';

// The only bridge the game window gets: native fullscreen for Settings → Display
// (docs/js/fullscreen-toggle.js). A controller press cannot use the browser
// Fullscreen API, so the main process toggles the window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hobunjiDesktop', {
  isFullscreen: () => ipcRenderer.invoke('hobunji:is-fullscreen'),
  toggleFullscreen: () => ipcRenderer.invoke('hobunji:toggle-fullscreen'),
  onFullscreenChange: callback => ipcRenderer.on('hobunji:fullscreen', (_event, active) => callback(active)),
});
