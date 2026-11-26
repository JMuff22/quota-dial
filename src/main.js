'use strict'

const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { readProviders } = require('./providers')

const demo = process.argv.includes('--demo')
const startedAt = Date.now()
const page = join(__dirname, 'index.html')
let window
let pending
let previous = []
let lastRefresh = 0

if (!app.requestSingleInstanceLock()) app.quit()

function widget() {
  window = new BrowserWindow({
    width: 436,
    height: 610,
    minWidth: 380,
    minHeight: 420,
    title: 'Agent Timer',
    backgroundColor: '#f5f4ef',
    icon: join(__dirname, '../assets/icon.png'),
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 17, y: 19 } }),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = null })
  window.loadFile(page)
}

function demoProviders(now) {
  const window = (label, used, minutes) => ({ label, used, reset: now + minutes * 60_000, shared: true })
  return [
    { id: 'codex', name: 'Codex', plan: 'Plus', model: 'GPT-5.4', windows: [window('5-hour', 34, 105), window('Weekly', 62, 3120)] },
    { id: 'claude', name: 'Claude Code', plan: 'Pro', model: 'Sonnet', windows: [window('5-hour', 79, 52), window('Weekly', 46, 4790)] },
    { id: 'grok', name: 'Grok Build', plan: 'SuperGrok', model: 'Grok 4.6', windows: [window('Weekly', 28, 1630)] }
  ].map(provider => ({ ...provider, state: 'live', observedAt: now }))
}

function trusted(event) {
  return window?.webContents === event.sender && event.senderFrame?.url === pathToFileURL(page).href &&
    event.senderFrame === event.sender.mainFrame
}

ipcMain.handle('quota:read', (event) => {
  if (!trusted(event)) return null
  if (pending) return pending
  if (Date.now() - lastRefresh < 10_000) return { demo, providers: previous, checkedAt: lastRefresh }
  pending = (demo ? Promise.resolve(demoProviders(startedAt)) : readProviders()).then(providers => {
    lastRefresh = Date.now()
    previous = providers.map(provider => {
      const cached = previous.find(item => item.id === provider.id && item.windows.length)
      if (provider.state === 'unavailable' && cached) {
        return { ...cached, state: 'stale', detail: provider.detail }
      }
      return provider
    })
    return { demo, providers: previous, checkedAt: lastRefresh }
  }).finally(() => { pending = null })
  return pending
})

ipcMain.handle('window:pin', (event, pinned) => {
  if (trusted(event) && typeof pinned === 'boolean') window.setAlwaysOnTop(pinned)
})

app.on('second-instance', () => {
  if (!window && app.isReady()) widget()
  if (window?.isMinimized()) window.restore()
  window?.focus()
})

app.whenReady().then(() => {
  widget()
  app.on('activate', () => { if (!window) widget() })
})
app.on('window-all-closed', () => app.quit())
