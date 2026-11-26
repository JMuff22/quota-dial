'use strict'

const { randomUUID } = require('node:crypto')
const { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { dirname } = require('node:path')

const schemaVersion = 1
const maxFileSize = 256 * 1024
const kinds = new Set(['full', 'session', 'weekly', 'fable'])
const validDate = value => Number.isFinite(value) && Number.isFinite(new Date(value).getTime())

function normalizeSettings(values) {
  const offers = Array.isArray(values?.claudeResets) ? values.claudeResets : []
  const history = Array.isArray(values?.sentReminders) ? values.sentReminders : []
  const resets = new Map()
  for (const offer of offers) {
    if (typeof offer?.id === 'string' && offer.id.length > 0 && offer.id.length <= 128 &&
        kinds.has(offer.kind) && validDate(offer.expires)) {
      const { id, kind, expires } = offer
      resets.set(id, { id, kind, expires })
    }
  }
  return {
    version: schemaVersion,
    theme: ['light', 'dark'].includes(values?.theme) ? values.theme : 'system',
    percentageMode: values?.percentageMode === 'remaining' ? 'remaining' : 'used',
    reminderLead: [1, 24].includes(values?.reminderLead) ? values.reminderLead : 0,
    pinned: values?.pinned === true,
    claudeResets: [...resets.values()].slice(0, 50),
    sentReminders: history
      .filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' &&
        entry[0].length <= 512 && validDate(entry[1]))
      .slice(-300).map(([key, expires]) => [key, expires])
  }
}

function saveSettings(file, values) {
  const settings = normalizeSettings(values)
  const data = JSON.stringify(settings, null, 2) + '\n'
  if (Buffer.byteLength(data) > maxFileSize) throw new Error('Settings file is too large')
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temporary, file)
  } finally {
    try { rmSync(temporary, { force: true }) } catch {}
  }
  return settings
}

function loadSettings(file, legacy) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return saveSettings(file, legacy)
  if (!stat.isFile() || stat.size > maxFileSize) throw new Error('Invalid settings file')
  const values = JSON.parse(readFileSync(file, 'utf8'))
  if (values?.version !== schemaVersion) throw new Error('Unsupported settings version')
  return normalizeSettings(values)
}

module.exports = { loadSettings, normalizeSettings, saveSettings }
