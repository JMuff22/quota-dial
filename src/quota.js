'use strict'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function quota(label, used, reset, model = null) {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null
  return { label, used: Math.min(used, 100), reset: reset > 0 && Number.isFinite(new Date(reset).getTime()) ? reset : null, shared: !model, model }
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
  // Newer CLIs append progress: "5:40pm (Europe/Helsinki) · 4h 29m of 5h".
  line = line.split('·', 1)[0].trim()
  const relative = line.match(/^in (.+)/i)
  if (relative) {
    const units = { w: 7 * DAY, d: DAY, h: HOUR, m: MINUTE }
    const duration = [...relative[1].matchAll(/(\d+)\s*(w|d|h|m)/gi)]
      .reduce((sum, [, count, unit]) => sum + Number(count) * units[unit.toLowerCase()], 0)
    return duration ? now + duration : null
  }
  const clock = line.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(([^)]+)\))?$/i)
  if (!clock || (!clock[2] && !clock[3])) return null
  const [, hours, minutes, meridiem, timeZone] = clock
  const hour = meridiem ? Number(hours) % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0) : Number(hours)
  const minute = Number(minutes ?? 0)
  if (hour > 23 || minute > 59 || (meridiem && (Number(hours) < 1 || Number(hours) > 12))) return null

  let parts
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
    })
  } catch { return null }
  // Encode wall-clock values as UTC to compare them and resolve the source zone's offset.
  const wallAt = (epoch) => {
    const fields = Object.fromEntries(parts.formatToParts(epoch).map(({ type, value }) => [type, Number(value)]))
    return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute)
  }
  const localNow = wallAt(now)
  const date = line.slice(0, clock.index).replace(/^(?:at|on)\s+/i, '').replace(/\s+at\s*$/i, '').trim()
  let wall
  if (date) {
    const year = new Date(localNow).getUTCFullYear()
    const at = (year) => Date.parse(`${date} ${year} ${hour}:${String(minute).padStart(2, '0')} UTC`)
    wall = at(year)
    if (wall < localNow - 7 * DAY && new Date(localNow).getUTCMonth() === 11 && new Date(wall).getUTCMonth() === 0) {
      wall = at(year + 1)
    }
  } else {
    const today = new Date(localNow)
    wall = today.setUTCHours(hour, minute, 0, 0)
  }
  if (!Number.isFinite(wall)) return null

  const instantsAt = value => [...new Set([-DAY, DAY].map(delta => {
    const sample = value + delta
    return value - (wallAt(sample) - sample)
  }))].filter(instant => wallAt(instant) === value).sort((a, b) => a - b)
  const instants = instantsAt(wall)
  const imminent = instants.find(instant => instant >= now - MINUTE)
  if (!date && imminent === undefined && instants.length) return instantsAt(wall + DAY)[0] ?? null
  return imminent ?? instants[0] ?? null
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

function quotaRefreshDue({ providers, checkedAt }, now) {
  const age = now - checkedAt
  return age < 0 || age >= 5 * MINUTE || (age >= MINUTE && providers.some(provider =>
    provider.state === 'live' && provider.windows.some(window => window.reset > checkedAt && window.reset <= now)))
}

function codexResets(result) {
  const bank = result?.rateLimitResetCredits
  if (!Number.isSafeInteger(bank?.availableCount) || bank.availableCount < 0) return null
  const entries = (Array.isArray(bank.credits) ? bank.credits : [])
    .filter(credit => credit?.status === 'available')
    .slice(0, bank.availableCount)
    .map(credit => ({
      id: typeof credit.id === 'string' ? credit.id : null,
      title: typeof credit.title === 'string' && credit.title.trim() ? credit.title.trim().slice(0, 80) :
        credit.resetType === 'codexRateLimits' ? 'Full reset' : 'Banked reset',
      kind: credit.resetType === 'codexRateLimits' ? 'full' : null,
      expires: typeof credit.expiresAt === 'number' && Number.isFinite(new Date(credit.expiresAt * 1000).getTime())
        ? credit.expiresAt * 1000 : null
    }))
  return { entries, count: bank.availableCount, unknown: bank.availableCount - entries.length }
}

function activeResets(entries = [], now = Date.now()) {
  return entries.filter(entry => entry.expires === null || entry.expires > now)
    .toSorted((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity))
}

function expiryReminders(providers, hours, now, delivered = new Map()) {
  if (hours !== 1 && hours !== 24) return []
  return providers
    .filter(provider => provider.id === 'claude' || (provider.id === 'codex' && provider.state === 'live'))
    .flatMap(provider => (provider.bank?.entries ?? []).flatMap(offer => {
      if (!Number.isFinite(offer.expires) || offer.expires <= now || offer.expires > now + hours * HOUR) return []
      const key = JSON.stringify([provider.id, offer.id ?? offer.title, offer.expires])
      return delivered.has(key) ? [] : [{ provider: provider.id, expires: offer.expires, key }]
    }))
}

function localResetTime(epoch, timeZone, locale) {
  return new Intl.DateTimeFormat(locale, {
    timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  }).format(epoch)
}

function parseResetExpiry(text, now = Date.now()) {
  const source = text.split('·', 1)[0].trim()
    .replace(/^(Expires\s+)?(\d{1,2})\s+([a-z]{3,9})\b/i, (_, prefix = '', day, month) => `${prefix}${month} ${day}`)
    .replace(/\bEEST\b/i, 'GMT+3')
    .replace(/\bEET\b/i, 'GMT+2')
  const iso = source.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(Z|[+-]\d{2}:?\d{2})?$/i)
  const offer = source.match(/^(?:Expires\s+)?([a-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?,?\s+(\d{1,2}):(\d{2})\s*(AM|PM)?(?:\s+(GMT|UTC)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?)?(?=\s|$)(?:\s+(?:Full|Five-hour|Weekly|Fable) (?:limit )?reset)?$/i)
  if (!iso && !offer) return null
  const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
  const current = new Date(now)
  let year = Number(iso?.[1] ?? offer?.[3] ?? current.getFullYear())
  const month = iso ? Number(iso[2]) - 1 : months.indexOf(offer[1].toLowerCase().slice(0, 3))
  const day = Number(iso?.[3] ?? offer?.[2])
  let hour = Number(iso?.[4] ?? offer?.[4])
  const minute = Number(iso?.[5] ?? offer?.[5])
  if (offer?.[6]) {
    if (hour < 1 || hour > 12) return null
    hour = hour % 12 + (offer[6].toUpperCase() === 'PM' ? 12 : 0)
  }
  if (year < 1900 || month < 0 || month > 11 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const zone = iso?.[6]
  const offset = zone && zone.toUpperCase() !== 'Z' ? zone.match(/^([+-])(\d{2}):?(\d{2})$/) : null
  const sign = offset?.[1] ?? offer?.[8]
  const zoneHours = Number(offset?.[2] ?? offer?.[9] ?? 0)
  const zoneMins = Number(offset?.[3] ?? offer?.[10] ?? 0)
  if (zoneHours > 23 || zoneMins > 59) return null
  if (!iso && !offer[3] && current.getMonth() === 11 && month === 0) year++
  const utc = Date.UTC(year, month, day, hour, minute)
  if (new Date(utc).getUTCDate() !== day) return null
  if (!zone && !offer?.[7]) return new Date(year, month, day, hour, minute).getTime()
  return utc - (sign === '-' ? -1 : 1) * (zoneHours * 60 + zoneMins) * MINUTE
}

function coveredByReset(provider, window, offer) {
  if (offer.kind === 'full') return provider.id === 'codex' ? window.shared : true
  if (offer.kind === 'session') return window.shared && window.label === '5-hour'
  if (offer.kind === 'weekly') return window.shared && window.label === 'Weekly'
  if (offer.kind === 'fable') return (window.shared && window.label === '5-hour') || window.model?.toLowerCase() === 'fable'
  return false
}

function recommendation(providers, now = Date.now()) {
  const candidates = []
  const conditional = []
  for (const provider of providers) {
    if (provider.state !== 'live' || !provider.model) continue
    const modelName = provider.model.toLowerCase()
    const applicable = provider.windows.filter(window => window.shared || (window.model && modelName.includes(window.model.toLowerCase())))
    if (!applicable.some(window => window.shared) || applicable.some(window => window.reset && window.reset <= now)) continue
    const tightest = applicable.toSorted((a, b) => b.used - a.used || (b.reset ?? Infinity) - (a.reset ?? Infinity))[0]
    // Headroom is truly lost only when the longest window resets; short windows refill.
    const horizon = applicable.filter(window => window.reset).toSorted((a, b) => b.reset - a.reset)[0]
    // A banked reset that wipes that window and expires sooner moves the deadline: use the headroom, then redeem.
    const redeemBy = horizon && activeResets(provider.bank?.entries, now)
      .find(offer => offer.expires !== null && offer.expires < horizon.reset && coveredByReset(provider, horizon, offer))
    const deadline = redeemBy?.expires ?? horizon?.reset
    const pick = { id: provider.id, model: provider.model, used: tightest.used, reset: tightest.reset, window: tightest.label,
      pressure: horizon ? (100 - tightest.used) / Math.max(deadline - now, HOUR) : 0, ...(redeemBy && { redeemBy }) }
    if (tightest.used < 100 && provider.ordinaryUsageAllowed !== false) candidates.push(pick)
    for (const offer of activeResets(provider.bank?.entries, now)) {
      const urgent = offer.expires !== null && offer.expires - now <= 2 * DAY
      if (!urgent && tightest.used < 100 && provider.ordinaryUsageAllowed !== false) continue
      const near = Math.min(offer.expires ?? Infinity, now + HOUR)
      const afterUsed = Math.max(...applicable.map(window =>
        coveredByReset(provider, window, offer) && (!window.reset || window.reset > near) ? 0 : window.used))
      if (tightest.used - afterUsed >= 30 && afterUsed < 100) conditional.push({ ...pick, offer, afterUsed })
    }
  }
  // Use-it-or-lose-it: longest-window headroom per hour until it resets.
  const direct = candidates.toSorted((a, b) => b.pressure - a.pressure ||(a.reset ?? Infinity) - (b.reset ?? Infinity))[0]
  const afterReset = conditional.filter(pick => !direct || pick.afterUsed <= direct.used)
    .toSorted((a, b) => (a.offer.expires ?? Infinity) - (b.offer.expires ?? Infinity) || a.afterUsed - b.afterUsed)[0]
  return afterReset ?? direct ?? null
}

const logic = { codexQuota, grokQuota, claudeQuota, countdown, quotaRefreshDue, codexResets, activeResets, expiryReminders, localResetTime, parseResetExpiry, recommendation }
if (typeof module === 'object') module.exports = logic
else globalThis.quotaLogic = logic
