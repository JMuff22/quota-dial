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

test('browser scripts initialize in the same global scope', () => {
  const { readFileSync } = require('node:fs')
  const { createContext, runInContext } = require('node:vm')
  const control = { setAttribute() {}, addEventListener() {} }
  const context = createContext({
    document: { getElementById: () => control, body: { classList: { toggle() {} } } },
    window: { agentTimer: { pin() {}, read: () => new Promise(() => {}) } },
    localStorage: { getItem: () => null },
    setInterval() {}
  })
  for (const path of ['quota.js', 'renderer.js']) {
    runInContext(readFileSync(require.resolve('../src/' + path), 'utf8'), context, { filename: path })
  }
})
