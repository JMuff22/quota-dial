'use strict'

const { recommendation: pickModel, countdown: untilReset } = globalThis.quotaLogic

const api = window.agentTimer
const refreshButton = document.getElementById('refresh')
const pinButton = document.getElementById('pin')
const container = document.getElementById('providers')
const status = document.getElementById('status')
const title = document.getElementById('recommendation-title')
const detail = document.getElementById('recommendation-detail')
const time = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const marks = { codex: 'C', claude: '✳', grok: 'G' }
const labels = { live: 'Live', stale: 'Last known', missing: 'CLI missing', 'sign-in': 'Sign-in required', unavailable: 'Unavailable' }
let snapshot
let refreshing = false

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function meter(window, now) {
  const card = element('div', 'window')
  const ring = element('div', 'ring')
  ring.setAttribute('role', 'meter')
  ring.setAttribute('aria-label', window.label + ' quota used')
  ring.setAttribute('aria-valuemin', '0')
  ring.setAttribute('aria-valuemax', '100')
  ring.setAttribute('aria-valuenow', window.used)
  ring.setAttribute('aria-valuetext', percent.format(window.used) + '% used')
  ring.style.setProperty('--usage', window.used)
  ring.style.setProperty('--ink', window.used >= 95 ? '#ac4e3b' : window.used >= 75 ? '#a06828' : '#41886b')
  ring.append(element('span', '', percent.format(window.used) + '%'))
  const info = element('div', 'window-info')
  info.append(element('strong', '', window.label))
  const reset = element('small', '', window.reset > now ? 'Resets in ' + untilReset(window.reset, now) : untilReset(window.reset, now))
  if (window.reset) {
    reset.title = time.format(window.reset)
    reset.setAttribute('aria-label', reset.textContent + ' · ' + reset.title)
  }
  info.append(reset)
  card.append(ring, info)
  return card
}

function render() {
  if (!snapshot) return
  const now = Date.now()
  const { providers, demo, checkedAt } = snapshot
  const pick = pickModel(providers, now)
  title.textContent = pick ? providers.find(item => item.id === pick.id).name + ' · ' + pick.model : 'No recommendation yet'
  if (pick) {
    const remaining = percent.format(100 - pick.used) + '% left in its tightest window (' + pick.window + ').'
    detail.textContent = remaining + (pick.reset ? ' Resets in ' + untilReset(pick.reset, now) + '.' : '')
  } else {
    detail.textContent = providers.some(item => item.state === 'live')
      ? 'No reported model has current quota headroom.'
      : 'Connect a signed-in CLI to compare quota headroom.'
  }

  container.replaceChildren(...providers.map(provider => {
    const card = element('article', 'provider ' + provider.id)
    const heading = element('header')
    const mark = element('span', 'monogram', marks[provider.id])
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

document.body.classList.toggle('mac', api.mac)
let pinned = localStorage.getItem('pinned') === 'true'
pinButton.setAttribute('aria-pressed', String(pinned))
api.pin(pinned)
pinButton.addEventListener('click', () => {
  pinned = !pinned
  pinButton.setAttribute('aria-pressed', String(pinned))
  localStorage.setItem('pinned', String(pinned))
  api.pin(pinned)
})
refreshButton.addEventListener('click', refresh)
setInterval(() => {
  render()
  const due = snapshot?.providers.some(item => item.state === 'live' && item.windows.some(window => window.reset && window.reset <= Date.now()))
  if (snapshot && Date.now() - snapshot.checkedAt > (due ? 60_000 : 300_000)) refresh()
}, 15_000)
refresh()
