const assert = require('node:assert/strict')
const { test } = require('node:test')
const { codexQuota, grokQuota, claudeQuota, recommendation, countdown } = require('../src/quota')

const future = 1_800_000_000_000
const now = future - 60_000

test('Codex keeps the shared windows separate from a model-specific pool', () => {
  const window = { usedPercent: 19.5, windowDurationMins: 300, resetsAt: future / 1000 }
  const main = { limitId: 'codex', primary: window, secondary: { ...window, windowDurationMins: 10_080 } }
  const extra = { limitId: 'spark', limitName: 'Spark', primary: { ...window, usedPercent: 100 } }
  const result = codexQuota({ rateLimits: main, rateLimitsByLimitId: { codex: main, spark: extra } })
  assert.deepEqual(result.map(({ label, used, reset, shared }) => [label, used, reset, shared]), [
    ['5-hour', 19.5, future, true], ['Weekly', 19.5, future, true], ['Spark · 5-hour', 100, future, false]
  ])
})

test('Grok prefers the included weekly pool and handles zero correctly', () => {
  const result = grokQuota({ config: {
    creditUsagePercent: 0,
    currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: new Date(future).toISOString() },
    monthlyLimit: { val: 100 }, used: { val: 89 }
  } })
  assert.deepEqual(result.map(({ label, used, reset }) => [label, used, reset]), [['Weekly', 0, future]])
})

test('Claude converts its local usage screen into short, weekly and model-specific windows', () => {
  const result = claudeQuota(
    'Current session\n42% used\nResets in 1h 30m\nCurrent week (all models)\n12% used\nResets in 2d 4h\nCurrent week (Sonnet only)\n60% used', now
  )
  assert.deepEqual(result.map(({ label, used, reset, shared }) => [label, used, reset, shared]), [
    ['5-hour', 42, now + 5_400_000, true],
    ['Weekly', 12, now + 187_200_000, true],
    ['Sonnet · Weekly', 60, null, false]
  ])
})

test('recommendation uses the tightest applicable window, breaks ties by reset and ignores stale data', () => {
  const pool = (used, reset, label = 'Weekly', model = null) => ({ used, reset, label, shared: !model, model })
  const provider = (id, ...windows) => ({ id, model: 'Sonnet', state: 'live', windows })
  const codex = provider('codex', pool(10, future), pool(90, future, '5-hour'))
  const claude = provider('claude', pool(50, future), pool(100, future, 'Opus · Weekly', 'Opus'))
  const grok = provider('grok', pool(50, future + 60_000))
  assert.equal(recommendation([grok, codex, claude], now).id, 'claude')
  assert.equal(recommendation([provider('claude', pool(10, now))], now), null)
  assert.equal(recommendation([provider('claude', pool(100, future))], now), null)
  assert.equal(recommendation([provider('claude', pool(10, future), pool(100, future, 'Sonnet · Weekly', 'Sonnet'))], now), null)
  assert.equal(recommendation([{ ...claude, state: 'stale' }], now), null)
})

test('countdowns round up and handle long or expired windows', () => {
  assert.equal(countdown(now + 1, now), '1m')
  assert.equal(countdown(now + 1_382_400_000, now), '2w 2d')
  assert.equal(countdown(now, now), 'Reset due')
})

test('usage meters update their number, ring and accessibility labels when display mode changes', async () => {
  const { readFileSync } = require('node:fs')
  const { createContext, runInContext } = require('node:vm')
  const control = { setAttribute() {}, addEventListener() {} }
  const options = { addEventListener(event, listener) { this[event] = listener } }
  const reminders = { ...options }
  let permissionRequests = 0
  const storage = new Map()
  const context = createContext({
    document: {
      getElementById: id => ({ 'percentage-mode': options, 'reminder-lead': reminders }[id] ?? control),
      body: { classList: { toggle() {} } },
      documentElement: control,
      addEventListener() {},
      createElement() {
        const style = new Map()
        style.setProperty = style.set.bind(style)
        return {
          attrs: {}, children: [], style,
          setAttribute(key, value) { this.attrs[key] = String(value) },
          append(...children) { this.children.push(...children) }
        }
      }
    },
    window: { agentTimer: {
      mac: true, pin() {}, read: () => new Promise(() => {}),
      prepareReminders: async () => { permissionRequests++ },
      loadSettings: async () => ({ values: {}, saved: true }),
      updateSettings: async patch => {
        for (const [key, value] of Object.entries(patch)) storage.set(key, value)
        return true
      }
    } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setInterval() {}
  })
  const getMeter = () => runInContext("meter({ used: 12, label: 'Weekly' }, 0).children[0]", context)
  for (const path of ['quota.js', 'renderer.js']) {
    runInContext(readFileSync(require.resolve('../src/' + path), 'utf8'), context, { filename: path })
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(options.value, 'used')
  assert.equal(getMeter().attrs['aria-valuetext'], '12% used')
  options.value = 'remaining'
  options.change()
  const ring = getMeter()
  assert.equal(ring.children[0].textContent, '88%')
  assert.equal(ring.attrs['aria-valuetext'], '88% remaining')
  assert.equal(ring.attrs['aria-valuenow'], '88')
  assert.equal(ring.style.get('--percentage'), 88)
  assert.equal(storage.get('percentageMode'), 'remaining')
  const timed = runInContext("meter({ used: 12, label: 'Weekly', reset: 120_000 }, 0)", context)
  const countdownLabel = timed.children[1].children[1]
  assert.equal(countdownLabel.textContent, 'Resets in 2m')
  runInContext('updateCountdowns(60_000)', context)
  assert.equal(countdownLabel.textContent, 'Resets in 1m')
  assert.equal(permissionRequests, 0)
  assert.equal(reminders.value, '0')
  reminders.value = '1'
  reminders.change()
  assert.equal(permissionRequests, 1)
  reminders.value = '24'
  reminders.change()
  reminders.value = '0'
  reminders.change()
  assert.equal(permissionRequests, 1)
})

test('banked Codex resets preserve each expiry and disclose missing rows', () => {
  const { codexResets, activeResets } = require('../src/quota')
  const bank = codexResets({ rateLimitResetCredits: { availableCount: 3, credits: [
    { id: 'later', status: 'available', resetType: 'codexRateLimits', expiresAt: (future + 1000) / 1000 },
    { id: 'soon', status: 'available', resetType: 'codexRateLimits', expiresAt: future / 1000 },
    { id: 'used', status: 'redeemed', resetType: 'codexRateLimits', expiresAt: future / 1000 }
  ] } })
  assert.equal(bank.count, 3)
  assert.equal(bank.unknown, 1)
  assert.deepEqual(activeResets(bank.entries, now).map(row => row.expires), [future, future + 1000])
  assert.equal(activeResets(bank.entries, future).length, 1)
})

test('Claude offer text retains its GMT offset at midnight', () => {
  const { parseResetExpiry } = require('../src/quota')
  const date = Date.UTC(2026, 10, 26)
  assert.equal(parseResetExpiry('Expires Dec 11, 12:00 AM GMT+2 Full reset', date), Date.UTC(2026, 11, 10, 22))
  assert.equal(parseResetExpiry('Feb 30, 12:00 AM GMT+2', date), null)
  assert.equal(parseResetExpiry('Expires sometime next week', date), null)
  assert.equal(parseResetExpiry('Jan 2, 00:00 UTC', Date.UTC(2026, 11, 30)), Date.UTC(2027, 0, 2))
})

test('recommendation favors headroom that resets soon over headroom that lasts', () => {
  const pool = (used, reset) => ({ label: 'Weekly', used, reset, shared: true })
  const codex = { id: 'codex', model: 'GPT', state: 'live', windows: [pool(20, now + 162 * 3_600_000)] }
  const claude = { id: 'claude', model: 'Opus', state: 'live', windows: [pool(50, now + 13 * 3_600_000)] }
  assert.equal(recommendation([codex, claude], now).id, 'claude')
  assert.equal(recommendation([codex, { ...claude, windows: [pool(97, now + 13 * 3_600_000)] }], now).id, 'codex')
  const hours = h => now + h * 3_600_000
  const short = (used, reset) => ({ ...pool(used, reset), label: '5-hour' })
  const busyCodex = { ...codex, windows: [short(43, hours(4.3)), pool(22, hours(162))] }
  const lateClaude = { ...claude, windows: [short(52, hours(1.3)), pool(88, hours(12.6))] }
  assert.equal(recommendation([busyCodex, lateClaude], now).id, 'claude', 'a refilling 5-hour window is not lost quota')
})

test('a banked reset expiring before the weekly reset becomes the deadline for current headroom', () => {
  const hours = h => now + h * 3_600_000
  const pool = (used, reset, label = 'Weekly') => ({ label, used, reset, shared: true })
  const offer = { title: 'Full reset', kind: 'full', expires: hours(52) }
  const codex = { id: 'codex', model: 'GPT', state: 'live', windows: [pool(10, hours(3), '5-hour'), pool(39, hours(138))] }
  const claude = { id: 'claude', model: 'Opus', state: 'live', windows: [pool(50, hours(100))] }
  assert.equal(recommendation([codex, claude], now).id, 'claude')
  const pick = recommendation([{ ...codex, bank: { entries: [offer] } }, claude], now)
  assert.equal(pick.id, 'codex')
  assert.equal(pick.redeemBy, offer)
  assert.equal(pick.offer, undefined)
  const sessionOnly = { ...codex, bank: { entries: [{ ...offer, kind: 'session' }] } }
  assert.equal(recommendation([sessionOnly, claude], now).id, 'claude', 'a reset that leaves the weekly window alone is no deadline')
})

test('an expiring banked reset changes the pick only if it restores enough usable headroom', () => {
  const late = now + 4 * 86400000
  const pool = (used, label = 'Weekly', reset = late) => ({ label, used, reset, shared: true })
  const codex = { id: 'codex', model: 'GPT', state: 'live', windows: [pool(45)] }
  const reset = { title: 'Full reset', kind: 'full', expires: now + 3_600_000 }
  const claude = { id: 'claude', model: 'Opus', state: 'live', windows: [pool(95)], bank: { entries: [reset] } }
  const pick = recommendation([codex, claude], now)
  assert.equal(pick.id, 'claude')
  assert.equal(pick.offer, reset)
  assert.equal(pick.used, 95)
  assert.equal(pick.afterUsed, 0)
  assert.equal(recommendation([codex, { ...claude, windows: [pool(95, 'Weekly', now + 1000)] }], now).offer, undefined)
  assert.equal(recommendation([codex, { ...claude, bank: { entries: [{ ...reset, kind: 'session' }] } }], now).id, 'codex')
  assert.equal(recommendation([codex, { ...claude, bank: { entries: [{ ...reset, expires: now }] } }], now).id, 'codex')
})

test('Claude scheduled resets honor the zone in CLI output, including at midnight', () => {
  const date = Date.UTC(2026, 10, 26, 8, 19)
  const result = claudeQuota(
    'Current session\n42% used\nResets 2:30pm (UTC)\nCurrent week (all models)\n12% used\nResets Dec 11 at 12am (Europe/Helsinki)', date
  )
  assert.deepEqual(result.map(window => window.reset), [Date.UTC(2026, 10, 26, 14, 30), Date.UTC(2026, 11, 10, 22)])
  const west = claudeQuota('Current session\n1% used\nResets 11:00pm (America/Los_Angeles)', Date.UTC(2026, 11, 11, 2))
  assert.equal(west[0].reset, Date.UTC(2026, 11, 11, 7))
  const fallBack = claudeQuota('Current session\n1% used\nResets Oct 25 at 3:30am (Europe/Helsinki)', Date.UTC(2026, 9, 25, 1, 5))
  assert.equal(fallBack[0].reset, Date.UTC(2026, 9, 25, 1, 30))
  const progress = claudeQuota('Current session\n2% used\nResets 5:40pm (Europe/Helsinki) · 4h 29m of 5h\n' +
    'Current week (all models)\n74% used\nResets Dec 19 at 5am (Europe/Helsinki) · day 6 of 7', Date.UTC(2026, 11, 17, 11))
  assert.deepEqual(progress.map(window => window.reset), [Date.UTC(2026, 11, 17, 15, 40), Date.UTC(2026, 11, 19, 3)])
})

test('the saved Claude reset keeps its UTC instant when displayed in another zone', () => {
  const { parseResetExpiry, localResetTime } = require('../src/quota')
  const date = Date.UTC(2026, 10, 26, 8, 19)
  const expiry = parseResetExpiry('Expires 11 Dec, 00:00 EET · 2w 13h', date)
  assert.equal(expiry, Date.UTC(2026, 11, 10, 22))
  assert.equal(countdown(expiry, date), '2w 13h')
  assert.equal(localResetTime(expiry, 'Europe/Helsinki', 'en-GB'), '11 Dec, 00:00 EET')
  assert.equal(localResetTime(expiry, 'UTC', 'en-GB'), '10 Dec, 22:00 UTC')
})

test('expiry reminders are opt-in, current and deduplicated by offer and expiry', () => {
  const { expiryReminders } = require('../src/quota')
  const offer = (id, expires) => ({ id, expires })
  const bank = (id, state, ...entries) => ({ id, state, bank: { entries } })
  const providers = [
    bank('codex', 'live', offer('a', now + 60_000), offer('b', now + 60_000),
      offer('c', now + 7_200_000), offer('expired', now), offer('unknown', null)),
    bank('grok', 'stale', offer('stale', now + 60_000)),
    bank('claude', 'missing', offer('saved', now + 120_000))
  ]
  assert.deepEqual(expiryReminders(providers, 0, now), [])
  const withinHour = expiryReminders(providers, 1, now)
  assert.deepEqual(withinHour.map(entry => entry.provider), ['codex', 'codex', 'claude'])
  assert.equal(new Set(withinHour.map(entry => entry.key)).size, 3)
  const delivered = new Map(withinHour.map(entry => [entry.key, entry.expires]))
  assert.equal(expiryReminders(providers, 1, now, delivered).length, 0)
  assert.equal(expiryReminders(providers, 24, now, delivered).length, 1)
  const changed = [bank('claude', 'missing', offer('saved', now + 180_000))]
  assert.equal(expiryReminders(changed, 1, now, delivered).length, 1)
})

test('an overdue quota reset triggers one early check, then returns to the five-minute cadence', () => {
  const { quotaRefreshDue } = require('../src/quota')
  const providers = [{ state: 'live', windows: [{ reset: 90_000 }] }]
  assert.equal(quotaRefreshDue({ providers, checkedAt: 0 }, 89_999), false)
  assert.equal(quotaRefreshDue({ providers, checkedAt: 0 }, 90_000), true)
  assert.equal(quotaRefreshDue({ providers, checkedAt: 90_001 }, 150_001), false)
  assert.equal(quotaRefreshDue({ providers, checkedAt: 90_001 }, 390_001), true)
  assert.equal(quotaRefreshDue({ providers, checkedAt: 90_001 }, 89_999), true)
})
