'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// The renderer is a plain ES module app with no bundler. Everything it needs
// from the shell is exposed through this tiny, explicit surface.
contextBridge.exposeInMainWorld('sshExplorer', {
  getConfig: () => ipcRenderer.invoke('app:config'),
  saveFile: (name, data) => ipcRenderer.invoke('dialog:saveFile', { name, data }),
  showItemInFolder: (target) => ipcRenderer.invoke('shell:showItemInFolder', target),
  platform: process.platform,
  electronVersion: process.versions.electron,
})
