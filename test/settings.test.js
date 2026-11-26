'use strict'

const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { loadSettings, saveSettings } = require('../src/settings')

function profile(test) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-timer-settings-'))
  test.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'data', 'settings.json')
}

test('first launch imports existing preferences and subsequent versions use the settings file', t => {
  const file = profile(t)
  const offer = { id: 'offer-one', kind: 'full', expires: 1_800_000_000_000 }
  const legacy = {
    theme: 'dark', percentageMode: 'remaining', reminderLead: 24, pinned: true,
    claudeResets: [offer], sentReminders: [['saved-offer', offer.expires]]
  }

  assert.deepEqual(loadSettings(file, legacy), { version: 1, ...legacy })
  assert.deepEqual(JSON.parse(readFileSync(file)), { version: 1, ...legacy })
  const updated = saveSettings(file, { ...legacy, theme: 'light' })
  assert.deepEqual(loadSettings(file, { ...legacy, theme: 'system' }), updated)
  assert.equal(updated.theme, 'light')
  assert.deepEqual(updated.claudeResets, [offer])
})

test('an invalid or newer settings file is preserved', t => {
  const file = profile(t)
  loadSettings(file, {})
  for (const contents of ['{broken', '{"version":2,"theme":"light"}']) {
    writeFileSync(file, contents)
    assert.throws(() => loadSettings(file, { theme: 'dark' }))
    assert.equal(readFileSync(file, 'utf8'), contents)
  }
})

test('only supported, valid settings are stored', t => {
  const file = profile(t)
  const values = loadSettings(file, {
    theme: 'sepia', percentageMode: 'anything', reminderLead: 12,
    pinned: 'true', claudeResets: [{ id: 'bad', kind: 'unknown', expires: 1 }],
    sentReminders: [['broken', null]], apiKey: 'never-copy-this'
  })
  assert.deepEqual(values, {
    version: 1, theme: 'system', percentageMode: 'used', reminderLead: 0,
    pinned: false, claudeResets: [], sentReminders: []
  })
})
