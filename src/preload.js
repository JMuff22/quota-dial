'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('agentTimer', {
  read: () => ipcRenderer.invoke('quota:read'),
  pin: (pinned) => ipcRenderer.invoke('window:pin', pinned),
  usage: (provider) => ipcRenderer.invoke('usage:open', provider),
  prepareReminders: () => ipcRenderer.invoke('reset:prepare-reminders'),
  remind: (provider, count, expires) => ipcRenderer.invoke('reset:remind', provider, count, expires),
  mac: process.platform === 'darwin'
})
