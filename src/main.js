'use strict'

const { app, BrowserWindow, ipcMain, nativeImage, Notification, shell } = require('electron')
const { execFile } = require('node:child_process')
const { existsSync } = require('node:fs')
const { mkdtemp, rm } = require('node:fs/promises')
const { homedir, tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { readProviders } = require('./providers')
const { localResetTime } = require('./quota')
const { loadSettings, normalizeSettings, saveSettings } = require('./settings')
const { productName, version, sourceCommit } = require('../package.json')

const demo = process.argv.includes('--demo')
const startedAt = Date.now()
const page = join(__dirname, 'index.html')
let window
let pending
let previous = []
let lastRefresh = 0
let lastProbe = -Infinity
let icons = {}
let settings

// Use the original profile directory so renamed builds find existing preferences.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), 'Agent Timer'))
}
if (!app.requestSingleInstanceLock()) app.quit()

async function installedIcons() {
  if (process.platform !== 'darwin') return {}
  const resources = {
    codex: 'Codex.app/Contents/Resources/icon-codex-light.png',
    claude: 'Claude.app/Contents/Resources/electron.icns'
  }
  const entries = await Promise.all(Object.entries(resources).map(async ([id, relativePath]) => {
    const source = ['/Applications', join(homedir(), 'Applications')].map(dir => join(dir, relativePath)).find(existsSync)
    if (!source) return [id, null]
    let scratch
    try {
      let png = source
      if (id === 'claude') {
        scratch = await mkdtemp(join(tmpdir(), 'agent-timer-icon-'))
        png = join(scratch, 'icon.png')
        await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '128', source, '--out', png], { timeout: 2000 })
      }
      const icon = nativeImage.createFromPath(png)
      return [id, icon.isEmpty() ? null : icon.resize({ width: 58, height: 58 }).toDataURL()]
    } catch {
      return [id, null]
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {})
    }
  }))
  return Object.fromEntries(entries)
}

function widget() {
  window = new BrowserWindow({
    width: 436,
    height: 754,
    minWidth: 380,
    minHeight: 420,
    title: productName,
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
  const offer = (hours) => ({ title: 'Full reset', kind: 'full', expires: now + hours * 3_600_000 })
  const codexBank = { count: 2, unknown: 0, entries: [offer(20), offer(144)] }
  return [
    { id: 'codex', name: 'Codex', plan: 'Plus', model: 'GPT-5.4', bank: codexBank, windows: [window('5-hour', 34, 105), window('Weekly', 62, 3120)] },
    { id: 'claude', name: 'Claude Code', plan: 'Pro', model: 'Sonnet', windows: [window('5-hour', 79, 52), window('Weekly', 46, 4790)] },
    { id: 'grok', name: 'Grok Build', plan: 'SuperGrok', model: 'Grok 4.6', windows: [window('Weekly', 28, 1630)] }
  ].map(provider => ({ ...provider, state: 'live', observedAt: now }))
}

const build = sourceCommit ? { version, sourceCommit } : null

function trusted(event) {
  return window?.webContents === event.sender && event.senderFrame?.url === pathToFileURL(page).href &&
    event.senderFrame === event.sender.mainFrame
}

const settingsFile = () => join(app.getPath('userData'), 'config', 'settings.json')

ipcMain.handle('settings:load', (event, legacy) => {
  if (!trusted(event)) return null
  try {
    settings ??= loadSettings(settingsFile(), legacy)
    return { values: settings, saved: true }
  } catch {
    return { values: normalizeSettings(legacy), saved: false }
  }
})

ipcMain.handle('settings:update', (event, patch) => {
  if (!trusted(event) || !settings || !patch || typeof patch !== 'object' || Array.isArray(patch)) return false
  try {
    settings = saveSettings(settingsFile(), { ...settings, ...patch })
    return true
  } catch {
    return false
  }
})

ipcMain.handle('quota:read', (event) => {
  if (!trusted(event)) return null
  if (pending) return pending
  if (performance.now() - lastProbe < 10_000) return { demo, providers: previous, checkedAt: lastRefresh, build, icons }
  pending = (demo ? Promise.resolve(demoProviders(startedAt)) : readProviders()).then(providers => {
    lastRefresh = Date.now()
    lastProbe = performance.now()
    previous = providers.map(provider => {
      const cached = previous.find(item => item.id === provider.id && (item.windows.length || item.bank))
      if (provider.state === 'unavailable' && cached) {
        return { ...cached, state: 'stale', detail: provider.detail }
      }
      return provider
    })
    return { demo, providers: previous, checkedAt: lastRefresh, build, icons }
  }).finally(() => { pending = null })
  return pending
})

ipcMain.handle('window:pin', (event, pinned) => {
  if (trusted(event) && typeof pinned === 'boolean') window.setAlwaysOnTop(pinned)
})

ipcMain.handle('usage:open', (event, provider) => {
  if (!trusted(event)) return
  if (provider === 'claude') return shell.openExternal('https://claude.ai/settings/usage')
  if (provider === 'codex') return shell.openExternal('https://chatgpt.com/codex/settings/usage')
})

ipcMain.handle('reset:prepare-reminders', (event) => {
  // shortcut: Electron 45 initializes macOS authorization here, use an explicit API when Electron exposes one.
  if (trusted(event) && process.platform === 'darwin' && !demo) Notification.isSupported()
})

ipcMain.handle('reset:remind', (event, provider, count, expires) => {
  const name = provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude Code' : null
  const now = Date.now()
  if (!trusted(event) || demo || !name || !Number.isSafeInteger(count) || count < 1 ||
      !Number.isFinite(expires) || expires <= now || expires > now + 86_400_000 || !Notification.isSupported()) return false
  const notification = new Notification({
    title: name + ' reset reminder',
    body: count === 1 ? 'A redeemable reset expires ' + localResetTime(expires) + '.' :
      count + ' redeemable resets expire soon. The first expires ' + localResetTime(expires) + '.',
    icon: join(__dirname, '../assets/icon.png')
  })
  notification.once('click', () => window?.show())
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 5000)
    function finish(shown) {
      clearTimeout(timer)
      resolve(shown)
    }
    notification.once('show', () => finish(true))
    notification.once('failed', () => finish(false))
    notification.show()
  })
})

app.on('second-instance', () => {
  if (!window && app.isReady()) widget()
  if (window?.isMinimized()) window.restore()
  window?.focus()
})

app.whenReady().then(async () => {
  icons = await installedIcons()
  if (!window) widget()
  app.on('activate', () => { if (!window) widget() })
})
app.on('window-all-closed', () => app.quit())
