'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('agentTimer', {
  read: () => ipcRenderer.invoke('quota:read'),
  pin: (pinned) => ipcRenderer.invoke('window:pin', pinned),
  usage: (provider) => ipcRenderer.invoke('usage:open', provider),
  mac: process.platform === 'darwin'
})
