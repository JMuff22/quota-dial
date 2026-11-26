'use strict'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function quota(label, used, reset, model = null) {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null
  return { label, used: Math.min(used, 100), reset: Number.isFinite(reset) && reset > 0 ? reset : null, shared: !model, model }
}

function windowName(minutes, fallback) {
  if (minutes === 300) return '5-hour'
  if (minutes === 10_080) return 'Weekly'
  if (!Number.isFinite(minutes) || minutes <= 0) return fallback
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`
  if (minutes % 60 === 0) return `${minutes / 60}-hour`
  return `${minutes}-min`
}

function codexQuota(result) {
  const pools = result?.rateLimitsByLimitId ?? {}
  const main = pools.codex ?? result?.rateLimits
  const groups = [
    [null, main],
    ...Object.entries(pools)
      .filter(([id, pool]) => id !== 'codex' && pool !== main && id !== main?.limitId)
      .map(([id, pool]) => [pool?.limitName || id, pool])
  ]
  return groups.flatMap(([model, pool]) => ['primary', 'secondary'].map((key, index) => {
    const window = pool?.[key]
    const label = windowName(window?.windowDurationMins, index === 0 ? 'Primary' : 'Secondary')
    return quota(model ? `${model} · ${label}` : label, window?.usedPercent, window?.resetsAt * 1000, model)
  })).filter(Boolean)
}

function grokQuota(result) {
  const config = result?.config
  if (!config) return []
  const period = config.currentPeriod
  const type = period?.type
  const label = type?.endsWith('_WEEKLY') ? 'Weekly' : type?.endsWith('_MONTHLY') ? 'Monthly' : 'Included credits'
  const used = quota(label, config.creditUsagePercent, Date.parse(period?.end || config.billingPeriodEnd))
  if (used) return [used]
  if (!(config.monthlyLimit?.val > 0) || !config.used) return []
  const legacyUsed = (config.used.val ?? 0) / config.monthlyLimit.val * 100
  return [quota('Monthly', legacyUsed, Date.parse(config.billingPeriodEnd))].filter(Boolean)
}

function claudeReset(line, now) {
  if (!line) return null
  const relative = line.match(/^in (.+)/i)
  if (relative) {
    const units = { w: 7 * DAY, d: DAY, h: HOUR, m: MINUTE }
    const duration = [...relative[1].matchAll(/(\d+)\s*(w|d|h|m)/gi)]
      .reduce((sum, [, count, unit]) => sum + Number(count) * units[unit.toLowerCase()], 0)
    return duration ? now + duration : null
  }
  const local = new Date(now)
  const clock = line.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(|$)/i)
  if (!clock || (!clock[2] && !clock[3])) return null
  const hour = clock[3] ? Number(clock[1]) % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0) : Number(clock[1])
  const minute = Number(clock[2] ?? 0)
  if (hour > 23 || minute > 59) return null
  const date = line.slice(0, clock.index).replace(/^(?:at|on)\s+/i, '').replace(/\s+at\s*$/i, '').trim()
  if (date) {
    const time = (year) => Date.parse(`${date} ${year} ${hour}:${String(minute).padStart(2, '0')}`)
    const next = time(local.getFullYear())
    return Number.isFinite(next) ? (next < now - 7 * DAY ? time(local.getFullYear() + 1) : next) : null
  }
  local.setHours(hour, minute, 0, 0)
  if (local.getTime() < now - MINUTE) local.setDate(local.getDate() + 1)
  return local.getTime()
}

function claudeQuota(screen, now = Date.now()) {
  const blocks = [...screen.matchAll(/^[ \t]*(?:Current session|Current week(?: \(([^)]+)\))?)[ \t]*$/gim)]
  return blocks.map(([heading, scope], index) => {
    const block = screen.slice(blocks[index].index + heading.length, blocks[index + 1]?.index)
    const used = block.match(/(\d+(?:\.\d+)?)%\s+used\b/i)
    const reset = block.match(/\bResets?\s+([^\r\n]+)/i)
    const model = scope && !/^all models$/i.test(scope) ? scope.replace(/ only$/i, '') : null
    const label = /session/i.test(heading) ? '5-hour' : 'Weekly'
    return quota(model ? `${model} · ${label}` : label, used ? Number(used[1]) : null, claudeReset(reset?.[1], now), model)
  }).filter(Boolean)
}

function countdown(reset, now = Date.now()) {
  if (!reset) return 'Reset unavailable'
  if (reset <= now) return 'Reset due'
  let minutes = Math.ceil((reset - now) / MINUTE)
  const parts = []
  for (const [size, label] of [[10_080, 'w'], [1440, 'd'], [60, 'h'], [1, 'm']]) {
    if (minutes >= size) parts.push(`${Math.floor(minutes / size)}${label}`)
    minutes %= size
  }
  return parts.slice(0, 2).join(' ')
}

function recommendation(providers, now = Date.now()) {
  const candidates = []
  for (const provider of providers) {
    if (provider.state !== 'live' || !provider.model) continue
    const modelName = provider.model.toLowerCase()
    const applicable = provider.windows.filter(window => window.shared || (window.model && modelName.includes(window.model.toLowerCase())))
    if (!applicable.some(window => window.shared) || applicable.some(window => window.reset && window.reset <= now)) continue
    const tightest = applicable.toSorted((a, b) => b.used - a.used || (b.reset ?? Infinity) - (a.reset ?? Infinity))[0]
    if (tightest.used >= 100) continue
    candidates.push({ id: provider.id, model: provider.model, used: tightest.used, reset: tightest.reset, window: tightest.label })
  }
  return candidates.toSorted((a, b) => a.used - b.used || (a.reset ?? Infinity) - (b.reset ?? Infinity))[0] ?? null
}

const logic = { codexQuota, grokQuota, claudeQuota, countdown, recommendation }
if (typeof module === 'object') module.exports = logic
else globalThis.quotaLogic = logic
