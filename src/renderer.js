'use strict'

const { recommendation: pickModel, countdown: untilReset, activeResets: availableResets, quotaRefreshDue: shouldRefresh, expiryReminders: dueReminders, parseResetExpiry: readExpiry, localResetTime: showLocalTime } = globalThis.quotaLogic

const api = window.agentTimer
const refreshButton = document.getElementById('refresh')
const pinButton = document.getElementById('pin')
const container = document.getElementById('providers')
const banks = document.getElementById('banks')
const status = document.getElementById('status')
const title = document.getElementById('recommendation-title')
const detail = document.getElementById('recommendation-detail')
const expiryWarning = document.getElementById('recommendation-warning')
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const appearance = document.getElementById('theme')
const percentageMode = document.getElementById('percentage-mode')
const dialog = document.getElementById('reset-dialog')
const expiryInput = document.getElementById('reset-expiry')
const resetError = document.getElementById('reset-error')
const resetKind = document.getElementById('reset-kind')
const addReset = document.getElementById('add-reset')
const reminderLead = document.getElementById('reminder-lead')
const reminderStatus = document.getElementById('reminder-status')
const settingsStatus = document.getElementById('settings-status')
let editingReset = null
let notifying = false
let reminderRetryAt = 0
let delivered = new Map()
const kinds = { full: 'Full reset', session: 'Five-hour reset', weekly: 'Weekly reset', fable: 'Fable limit reset' }
let savedResets = []
const labels = { live: 'Live', stale: 'Last known', missing: 'CLI missing', 'sign-in': 'Sign-in required', unavailable: 'Unavailable' }
let snapshot
let refreshing = false
let viewProviders = []
let usageCountdowns = []
let bankCountdowns = []
let nextBankExpiry = Infinity
let banksDirty = false

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function updateText(node, value) {
  if (node.textContent !== value) node.textContent = value
}

function updateCountdowns(now) {
  for (const timers of [usageCountdowns, bankCountdowns]) {
    for (const { node, display } of timers) updateText(node, display(now))
  }
}

function meter(window, now) {
  const card = element('div', 'window')
  const ring = element('div', 'ring')
  const remaining = percentageMode.value === 'remaining'
  const value = remaining ? 100 - window.used : window.used
  const mode = remaining ? 'remaining' : 'used'
  const display = percent.format(value) + '%'
  ring.setAttribute('role', 'meter')
  ring.setAttribute('aria-label', window.label + ' quota ' + mode)
  ring.setAttribute('aria-valuemin', '0')
  ring.setAttribute('aria-valuemax', '100')
  ring.setAttribute('aria-valuenow', value)
  ring.setAttribute('aria-valuetext', display + ' ' + mode)
  ring.style.setProperty('--percentage', value)
  if (window.used >= 75) ring.classList.add(window.used >= 95 ? 'critical' : 'high')
  ring.append(element('span', '', display))
  const info = element('div', 'window-info')
  info.append(element('strong', '', window.label))
  const displayReset = time => window.reset > time ? 'Resets in ' + untilReset(window.reset, time) : untilReset(window.reset, time)
  const reset = element('small', '', displayReset(now))
  info.append(reset)
  if (window.reset) {
    usageCountdowns.push({ node: reset, display: displayReset })
    const local = element('time', 'reset-time', showLocalTime(window.reset))
    local.dateTime = new Date(window.reset).toISOString()
    info.append(local)
  }
  card.append(ring, info)
  return card
}

function updateSettings(patch) {
  void api.updateSettings(patch).then(saved => {
    updateText(settingsStatus, saved ? '' : 'Settings could not be saved. Check config/settings.json.')
  }).catch(() => updateText(settingsStatus, 'Settings could not be saved. Check config/settings.json.'))
}

function storeResets(entries) {
  savedResets = entries
  updateSettings({ claudeResets: entries })
  render()
}

function resetBank(provider, now) {
  const card = element('article', 'provider bank')
  const heading = element('header')
  heading.append(element('h3', '', provider.name))
  const settings = element('button', 'inline-button bank-link', 'Usage settings')
  settings.type = 'button'
  settings.addEventListener('click', () => api.usage(provider.id))
  heading.append(settings)
  card.append(heading)

  const entries = availableResets(provider.bank?.entries, now)
  if (entries.length) {
    const list = element('ul', 'offers')
    for (const offer of entries) {
      const item = element('li')
      const text = element('div')
      text.append(element('strong', '', offer.title))
      const expires = offer.expires === null ? 'No expiry reported' : 'Expires ' + showLocalTime(offer.expires)
      const display = time => offer.expires <= time ? 'Expired · ' + expires : expires + ' · ' + untilReset(offer.expires, time) + ' left'
      const caption = element('small', '', offer.expires === null ? expires : display(now))
      if (offer.expires !== null) {
        bankCountdowns.push({ node: caption, display })
        nextBankExpiry = Math.min(nextBankExpiry, offer.expires)
      }
      text.append(caption)
      item.append(text)
      if (provider.id === 'claude') {
        const actions = element('div', 'offer-actions')
        const edit = element('button', 'inline-button', 'Edit')
        edit.type = 'button'
        edit.setAttribute('aria-label', 'Edit ' + offer.title + ' · ' + expires)
        edit.addEventListener('click', () => openResetDialog(offer))
        const remove = element('button', 'inline-button', 'Remove')
        remove.type = 'button'
        remove.setAttribute('aria-label', 'Remove ' + offer.title + ' · ' + expires)
        remove.addEventListener('click', () => {
          addReset.focus()
          storeResets(savedResets.filter(entry => entry.id !== offer.id))
        })
        actions.append(edit, remove)
        item.append(actions)
      }
      list.append(item)
    }
    card.append(list)
  }
  if (provider.state === 'stale' && provider.bank) card.append(element('p', 'detail', 'Last known balance'))
  const missing = provider.bank?.unknown
  if (missing) card.append(element('p', 'detail', missing + (missing === 1 ? ' additional reset has' : ' additional resets have') + ' no expiry details from Codex.'))
  if (!entries.length && !missing) {
    const message = provider.id === 'claude' ? 'No saved Claude offers.' :
      provider.bank ? 'No redeemable resets reported.' : 'Reset balance unavailable from the CLI.'
    card.append(element('p', 'detail', message))
  }
  return card
}

function providerIcon(provider, source) {
  if (!source) return element('span', 'monogram', provider.name[0])
  const image = element('img', 'provider-icon')
  image.alt = ''
  image.src = source
  return image
}

async function checkReminders(providers, now, demo) {
  const hours = Number(reminderLead.value)
  const upcoming = dueReminders(providers, hours, now)
  const warning = upcoming.length ? upcoming.length + (upcoming.length === 1 ? ' reset expires soon.' : ' resets expire soon.') : ''
  const message = warning && reminderRetryAt > now ? warning + ' Check your system notification settings.' : warning
  if (reminderStatus.textContent !== message) reminderStatus.textContent = message
  if (demo || notifying || !upcoming.length || reminderRetryAt > now) return
  const pending = dueReminders(providers, hours, now, delivered)
  if (!pending.length) return

  notifying = true
  try {
    const results = await Promise.all(Object.entries(Object.groupBy(pending, entry => entry.provider)).map(async ([provider, entries]) => {
      const expires = Math.min(...entries.map(entry => entry.expires))
      const shown = await api.remind(provider, entries.length, expires).catch(() => false)
      if (shown) for (const entry of entries) delivered.set(entry.key, entry.expires)
      return shown
    }))
    for (const [key, expires] of delivered) if (expires <= now) delivered.delete(key)
    if (results.includes(true)) updateSettings({ sentReminders: [...delivered] })
    if (results.includes(false)) {
      reminderRetryAt = Date.now() + 5 * 60_000
      if (Number(reminderLead.value)) reminderStatus.textContent = warning + ' Check your system notification settings.'
    }
  } finally {
    notifying = false
  }
}

function renderBanks(now) {
  if (banks.contains(document.activeElement)) {
    banksDirty = true
    return
  }
  bankCountdowns = []
  nextBankExpiry = Infinity
  banks.replaceChildren(...viewProviders.filter(provider => provider.id !== 'grok').map(provider => resetBank(provider, now)))
  banksDirty = false
}

function updateRecommendation(now) {
  const pick = pickModel(viewProviders, now)
  updateText(title, pick ? viewProviders.find(item => item.id === pick.id).name + ' · ' + pick.model : 'No recommendation yet')
  let explanation
  if (pick?.offer) {
    const expires = pick.offer.expires === null ? '.' : ' before it expires in ' + untilReset(pick.offer.expires, now) + '.'
    explanation = (pick.used < 100 ? 'Use the ' + percent.format(100 - pick.used) + '% left first. ' : '') +
      'If you redeem the ' + pick.offer.title.toLowerCase() + expires +
      (pick.afterUsed === 0 ? ' It could restore your tightest window in full.' :
        ' Estimated tightest window after redemption: ' + percent.format(100 - pick.afterUsed) + '% left.')
  } else if (pick) {
    const remaining = percent.format(100 - pick.used) + '% left in its tightest window (' + pick.window + ').'
    explanation = remaining + (pick.redeemBy
      ? ' Use it up, then redeem the ' + pick.redeemBy.title.toLowerCase() + ' before it expires in ' + untilReset(pick.redeemBy.expires, now) + '.'
      : pick.reset ? ' Resets in ' + untilReset(pick.reset, now) + '.' : '')
  } else {
    explanation = viewProviders.some(item => item.state === 'live')
      ? 'No reported model has current quota headroom.'
      : 'Connect a signed-in CLI to compare quota headroom.'
  }
  updateText(detail, explanation)
  const expiring = viewProviders.flatMap(provider => availableResets(provider.bank?.entries, now)
    .filter(offer => offer.expires !== null && offer.expires - now <= 86_400_000 && offer !== pick?.offer && offer !== pick?.redeemBy)
    .map(offer => ({ provider, offer })))
    .toSorted((a, b) => a.offer.expires - b.offer.expires)
  const [soonest] = expiring
  const warning = soonest ? '⚠ ' + soonest.provider.name + ' ' + soonest.offer.title.toLowerCase() + ' expires in ' +
    untilReset(soonest.offer.expires, now) + '. Redeem it or lose it.' +
    (expiring.length > 1 ? ' ' + (expiring.length - 1) + ' more expiring within a day.' : '') : ''
  updateText(expiryWarning, warning)
  expiryWarning.hidden = !warning
}

function updateTimers() {
  if (!snapshot) return
  const now = Date.now()
  if (banksDirty || now >= nextBankExpiry) renderBanks(now)
  updateCountdowns(now)
  updateRecommendation(now)
  void checkReminders(viewProviders, now, snapshot.demo)
}

function render() {
  if (!snapshot) return
  const now = Date.now()
  const { demo, checkedAt, build, icons } = snapshot
  const manual = savedResets.map(entry => ({ ...entry, title: kinds[entry.kind] }))
  viewProviders = snapshot.providers.map(provider => provider.id === 'claude'
    ? { ...provider, bank: { entries: manual } } : provider)
  usageCountdowns = []

  container.replaceChildren(...viewProviders.map(provider => {
    const card = element('article', 'provider ' + provider.id)
    const heading = element('header')
    const mark = providerIcon(provider, icons?.[provider.id])
    mark.setAttribute('aria-hidden', 'true')
    const identity = element('div')
    identity.append(element('h3', '', provider.name))
    const meta = [provider.plan, provider.model].filter(Boolean).join(' · ')
    if (meta) identity.append(element('p', 'metadata', meta))
    heading.append(mark, identity, element('span', 'state ' + provider.state, labels[provider.state]))
    card.append(heading)
    if (provider.windows.length) {
      const windows = element('div', 'windows')
      windows.append(...provider.windows.map(window => meter(window, now)))
      card.append(windows)
    }
    if (provider.detail) {
      const last = provider.state === 'stale' ? 'Last read at ' + clock.format(provider.observedAt) + '. ' : ''
      card.append(element('p', 'detail', last + provider.detail))
    }
    return card
  }))
  banksDirty = true
  updateTimers()
  const buildLabel = document.getElementById('build')
  buildLabel.textContent = build ? 'v' + build.version : ''
  buildLabel.title = build ? 'Git commit ' + build.sourceCommit : ''
  document.getElementById('mode').hidden = !demo
  if (!refreshing) {
    const caption = 'Checked at ' + clock.format(checkedAt) + ' · Auto-refresh on'
    if (status.textContent !== caption) status.textContent = caption
  }
}

async function refresh() {
  if (refreshing) return
  refreshing = true
  refreshButton.setAttribute('aria-busy', 'true')
  status.textContent = 'Checking local tools…'
  try {
    snapshot = await api.read()
    refreshing = false
    render()
  } catch {
    status.textContent = 'Could not refresh. Try again.'
  } finally {
    refreshing = false
    refreshButton.setAttribute('aria-busy', 'false')
  }
}

percentageMode.addEventListener('change', () => {
  updateSettings({ percentageMode: percentageMode.value })
  render()
})

function applyAppearance() {
  document.documentElement.setAttribute('data-theme', appearance.value)
}
appearance.addEventListener('change', () => {
  updateSettings({ theme: appearance.value })
  applyAppearance()
})

let reminderHours = 0
function initializeMacReminders() {
  if (api.mac && reminderLead.value !== '0') void api.prepareReminders().catch(() => {})
}
reminderLead.addEventListener('change', () => {
  const wasEnabled = reminderHours > 0
  reminderHours = Number(reminderLead.value)
  updateSettings({ reminderLead: reminderHours })
  if (!wasEnabled) initializeMacReminders()
  reminderRetryAt = 0
  updateTimers()
})

function openResetDialog(offer = null) {
  editingReset = offer?.id ?? null
  document.getElementById('add-heading').textContent = offer ? 'Edit Claude reset' : 'Add a Claude reset'
  resetKind.value = offer?.kind ?? 'full'
  expiryInput.value = ''
  if (offer) {
    const date = new Date(offer.expires)
    const local = new Date(offer.expires - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    expiryInput.value = local + date.toTimeString().match(/GMT([+-]\d{4})/)[1]
  }
  resetError.textContent = ''
  dialog.showModal()
  expiryInput.focus()
}
addReset.addEventListener('click', () => openResetDialog())
document.getElementById('cancel-reset').addEventListener('click', () => dialog.close())
document.getElementById('claude-usage').addEventListener('click', () => api.usage('claude'))
document.getElementById('reset-form').addEventListener('submit', event => {
  event.preventDefault()
  const date = readExpiry(expiryInput.value)
  if (!date || date <= Date.now()) {
    resetError.textContent = 'Enter a future expiry, such as Dec 11, 12:00 AM GMT+2.'
    expiryInput.focus()
    return
  }
  const kind = resetKind.value
  if (!Object.hasOwn(kinds, kind)) return
  const entries = availableResets(savedResets)
  if (editingReset === null && entries.length >= 50) {
    resetError.textContent = 'Remove an existing reset before adding another.'
    return
  }
  const updated = { id: editingReset ?? crypto.randomUUID(), kind, expires: date }
  const other = entries.filter(offer => offer.id !== updated.id)
  dialog.close()
  addReset.focus()
  storeResets([...other, updated])
})

document.body.classList.toggle('mac', api.mac)
let pinned = false
pinButton.addEventListener('click', () => {
  pinned = !pinned
  pinButton.setAttribute('aria-pressed', String(pinned))
  updateSettings({ pinned })
  api.pin(pinned)
})
refreshButton.addEventListener('click', refresh)
banks.addEventListener('focusout', () => queueMicrotask(() => {
  if (banksDirty) renderBanks(Date.now())
}))
function tick() {
  if (!snapshot) return
  const now = Date.now()
  if (document.hidden) void checkReminders(viewProviders, now, snapshot.demo)
  else updateTimers()
  if (shouldRefresh(snapshot, now)) refresh()
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick()
})
setInterval(tick, 15_000)

function legacySettings() {
  const values = {}
  try {
    values.theme = localStorage.getItem('theme')
    values.percentageMode = localStorage.getItem('percentage-mode')
    values.reminderLead = Number(localStorage.getItem('reset-reminder-lead'))
    values.pinned = localStorage.getItem('pinned') === 'true'
  } catch {}
  for (const [field, key] of [['claudeResets', 'claude-resets'], ['sentReminders', 'reset-reminders-sent']]) {
    try { values[field] = JSON.parse(localStorage.getItem(key) ?? '[]') } catch {}
  }
  return values
}

async function initializeSettings() {
  const controls = [appearance, percentageMode, reminderLead, pinButton, addReset, refreshButton]
  for (const control of controls) control.disabled = true
  const result = await api.loadSettings(legacySettings()).catch(() => null)
  const values = result?.values ?? {}
  appearance.value = values.theme ?? 'system'
  applyAppearance()
  percentageMode.value = values.percentageMode ?? 'used'
  reminderHours = values.reminderLead ?? 0
  reminderLead.value = String(reminderHours)
  savedResets = values.claudeResets ?? []
  delivered = new Map(values.sentReminders ?? [])
  pinned = values.pinned === true
  pinButton.setAttribute('aria-pressed', String(pinned))
  api.pin(pinned)
  if (!result?.saved) updateText(settingsStatus, 'Settings could not be loaded or saved. Check config/settings.json.')
  for (const control of controls) control.disabled = false
  initializeMacReminders()
  refresh()
}

initializeSettings()
