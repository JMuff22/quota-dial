'use strict'

const { spawn, execFile } = require('node:child_process')
const { accessSync, constants, readFileSync, readdirSync, statSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const { delimiter, isAbsolute, join } = require('node:path')
const { createInterface } = require('node:readline')
const { promisify } = require('node:util')
const { Terminal } = require('@xterm/headless')
const { codexQuota, grokQuota, claudeQuota, codexResets } = require('./quota')

const exec = promisify(execFile)
const home = homedir()
const cwd = tmpdir()
const timeout = 14_000
const clientInfo = { name: 'agent_timer', version: require('../package.json').version }

const providers = [
  { id: 'codex', name: 'Codex', executable: 'codex', probe: readCodex, login: 'codex login' },
  { id: 'claude', name: 'Claude Code', executable: 'claude', probe: readClaude, login: 'claude auth login' },
  { id: 'grok', name: 'Grok Build', executable: 'grok', probe: readGrok, login: 'grok login' }
]

function executables(name) {
  const directories = [...(process.env.PATH ?? '').split(delimiter),
    join(home, '.local/bin'), join(home, 'bin'), join(home, '.npm-global/bin'),
    join(home, '.volta/bin'), join(home, '.grok/bin'), '/opt/homebrew/bin',
    '/usr/local/bin', '/usr/bin', '/bin']
  try {
    const nvm = join(home, '.nvm/versions/node')
    const versions = readdirSync(nvm).toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    directories.push(...versions.map(version => join(nvm, version, 'bin')))
  } catch {}
  if (process.platform === 'darwin' && name === 'codex') {
    directories.push('/Applications/Codex.app/Contents/Resources/codex-cli/bin',
      join(home, 'Applications/Codex.app/Contents/Resources/codex-cli/bin'))
  }
  return [...new Set(directories.filter(isAbsolute))].map(dir => join(dir, name)).find(path => {
    try {
      accessSync(path, constants.X_OK)
      return statSync(path).isFile()
    } catch { return false }
  })
}

class ProviderStatus extends Error {
  constructor(state, detail) {
    super(detail)
    this.state = state
  }
}

function withRPC(executable, args, jsonrpc, use) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const requests = new Map()
    let id = 0
    let bytes = 0
    let finished = false
    const timer = setTimeout(() => finish(new Error('CLI timeout')), timeout)
    function finish(error, value) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reader.close()
      child.stdin.destroy()
      child.kill('SIGKILL')
      for (const { reject } of requests.values()) reject(error ?? new Error('CLI stopped'))
      requests.clear()
      if (error) reject(error)
      else resolve(value)
    }
    function send(message) {
      child.stdin.write(JSON.stringify({ ...(jsonrpc ? { jsonrpc: '2.0' } : {}), ...message }) + '\n')
    }
    function request(method, params) {
      if (finished) return Promise.reject(new Error('CLI stopped'))
      return new Promise((resolve, reject) => {
        requests.set(++id, { resolve, reject })
        send({ method, id, params })
      })
    }
    child.once('error', finish)
    child.once('close', () => finish(new Error('CLI exited')))
    child.stdin.on('error', finish)
    child.stdout.on('data', chunk => {
      bytes += chunk.length
      if (bytes > 2_000_000) finish(new Error('CLI output limit'))
    })
    reader.on('line', line => {
      let response
      try { response = JSON.parse(line) } catch { return }
      const pending = requests.get(response?.id)
      if (!pending || response.method) return
      requests.delete(response.id)
      if (response.error) pending.reject(new Error(String(response.error.message ?? 'CLI request failed')))
      else pending.resolve(response.result)
    })
    use(request, method => send({ method })).then(value => finish(null, value), finish)
  })
}

const shortText = (value) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : null

async function readCodex(executable) {
  return withRPC(executable, ['app-server'], false, async (request, notify) => {
    await request('initialize', { clientInfo })
    notify('initialized')
    const account = await request('account/read', { refreshToken: false }).catch(() => null)
    if (account?.requiresOpenaiAuth && !account.account) throw new ProviderStatus('sign-in', 'Run codex login in Terminal.')
    if (account?.account?.type === 'apiKey') throw new ProviderStatus('unavailable', 'This CLI uses an API key. Sign in with ChatGPT for subscription limits.')
    const [limits, models] = await Promise.all([
      request('account/rateLimits/read'),
      request('model/list', { limit: 100 }).catch(() => null)
    ])
    const choices = Array.isArray(models?.data) ? models.data : []
    const model = choices.find(item => item?.isDefault) ?? choices.find(item => item && !item.hidden)
    return { windows: codexQuota(limits), model: shortText(model?.displayName ?? model?.model),
      bank: codexResets(limits), ordinaryUsageAllowed: limits?.ordinaryUsageAllowed,
      plan: shortText(account?.account?.planType ?? limits?.rateLimits?.planType) }
  })
}

async function readGrok(executable) {
  return withRPC(executable, ['agent', '--no-leader', 'stdio'], true, async (request) => {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo })
    // shortcut: Grok's CLI billing extension is version dependent, update the adapter if the CLI changes it.
    const response = await request('_x.ai/billing', {}).catch(error => {
      if (/authenticat|sign.in|log.in/i.test(error.message)) throw new ProviderStatus('sign-in', 'Run grok login in Terminal.')
      throw error
    })
    const bill = response?.result ?? response
    const models = init?._meta?.modelState
    const active = models?.currentModelId
    const choice = Array.isArray(models?.availableModels) ? models.availableModels.find(item => item?.modelId === active) : null
    return { windows: grokQuota(bill), model: shortText(choice?.name ?? active), plan: shortText(bill?.subscriptionTier) }
  })
}

function claudeDirectory() {
  // Claude owns trust decisions. Use a directory it already trusts, and never accept its prompt.
  try {
    const file = join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json')
    if (statSync(file).size <= 12_000_000) {
      const { projects = {} } = JSON.parse(readFileSync(file, 'utf8'))
      const trusted = Object.entries(projects).find(([dir, config]) =>
        config?.hasTrustDialogAccepted === true && isAbsolute(dir) && statSync(dir, { throwIfNoEntry: false })?.isDirectory())
      if (trusted) return trusted[0]
    }
  } catch {}
  return home
}

function claudeScreen(executable) {
  const quote = value => "'" + value.replace(/'/g, "'\\''") + "'"
  const args = [executable, '--safe-mode', '--strict-mcp-config', '--tools', '']
  const setup = 'stty rows 46 cols 110; exec "$@"'
  const scriptArgs = process.platform === 'darwin'
    ? ['-q', '/dev/null', '/bin/sh', '-c', setup, 'sh', ...args]
    : ['-qefc', 'stty rows 46 cols 110; exec ' + args.map(quote).join(' '), '/dev/null']

  return new Promise((resolve, reject) => {
    // macOS script expects a POSIX pipe or tty as stdin. Node's child pipes are sockets.
    const child = spawn('/bin/sh', ['-c', 'cat | /usr/bin/script "$@"', 'sh', ...scriptArgs], {
      detached: true, cwd: claudeDirectory(), env: { ...process.env, TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'ignore']
    })
    const terminal = new Terminal({ cols: 110, rows: 46, allowProposedApi: true, scrollback: 120 })
    let stage = 'startup'
    let model = null
    let lastWindows = []
    let bytes = 0
    let finished = false
    let settle
    const timer = setTimeout(() => {
      if (lastWindows.length) finish(null, { windows: lastWindows, model })
      else finish(new ProviderStatus('unavailable', 'Claude did not show quota windows. Check /usage in Claude Code.'))
    }, timeout)
    function finish(error, result) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      clearTimeout(settle)
      child.stdin.destroy()
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
      }
      terminal.dispose()
      if (error) reject(error)
      else resolve(result)
    }
    child.once('error', finish)
    child.once('close', () => {
      if (lastWindows.length) finish(null, { windows: lastWindows, model })
      else finish(new Error('Claude exited'))
    })
    child.stdin.on('error', finish)
    child.stdout.on('data', chunk => {
      if (finished) return
      bytes += chunk.length
      if (bytes > 1_000_000) return finish(new Error('Claude output limit'))
      terminal.write(chunk, () => {
        if (finished) return
        const buffer = terminal.buffer.active
        const screen = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true)).join('\n')
        if (/trust this folder|folder isn.t trusted|do you trust/i.test(screen)) {
          return finish(new ProviderStatus('unavailable', 'Open Claude Code in a trusted folder, then refresh.'))
        }
        const welcome = screen.match(/\b((?:Claude )?(?:Opus|Sonnet|Haiku|Fable|Mythos)[\w .-]*?)(?:\s+with\s+[^\n]+?\s+effort)?\s+·\s+Claude\b/i)
        model ??= shortText(welcome?.[1])
        if (stage === 'startup' && /(?:^|\n)\s*❯/.test(screen) && /Claude Code v\d/.test(screen)) {
          stage = 'completion'
          child.stdin.write('/usage')
        } else if (stage === 'completion' && /^\s*(?:[❯›]\s*)?\/usage\s{2,}\S/im.test(screen)) {
          stage = 'usage'
          child.stdin.write('\r')
        } else if (stage === 'usage') {
          // shortcut: /usage is localized terminal output, use a structured CLI API when Anthropic exposes one.
          const windows = claudeQuota(screen)
          if (windows.length) {
            lastWindows = windows
            clearTimeout(settle)
            settle = setTimeout(() => finish(null, { windows: lastWindows, model }), 400)
          }
        }
      })
    })
  })
}

async function readClaude(executable) {
  const { stdout } = await exec(executable, ['auth', 'status'], {
    cwd, timeout: 4500, maxBuffer: 64_000
  }).catch(error => {
    if (typeof error.stdout === 'string' && error.stdout.trimStart().startsWith('{')) return error
    throw error
  })
  const status = JSON.parse(stdout)
  if (status.loggedIn === false) throw new ProviderStatus('sign-in', 'Run claude auth login in Terminal.')
  if (status.authMethod !== 'claude.ai') throw new ProviderStatus('unavailable', 'Claude Code needs a Claude subscription sign-in to show quota.')
  return { ...(await claudeScreen(executable)), plan: shortText(status.subscriptionType) }
}

async function readProvider({ id, name, executable, probe, login }) {
  const base = { id, name, model: null, plan: null, windows: [] }
  const path = executables(executable)
  if (!path) return { ...base, state: 'missing', detail: `Install the ${name} CLI to connect it.` }
  try {
    const data = await probe(path)
    if (data.windows.length || data.bank) return { ...base, ...data, state: 'live', observedAt: Date.now() }
    return { ...base, state: 'unavailable', detail: 'The CLI did not report subscription quota.' }
  } catch (error) {
    return { ...base, state: error.state || 'unavailable',
      detail: error instanceof ProviderStatus ? error.message : `Could not read quota from the CLI. Check ${login} and retry.` }
  }
}

async function readProviders() {
  const [codex, claude, grok] = providers
  // Avoid running the two memory-heavy CLI probes at the same time.
  const grokResult = readProvider(grok)
  const codexResult = await readProvider(codex)
  const claudeResult = await readProvider(claude)
  return [codexResult, claudeResult, await grokResult]
}

module.exports = { readProviders }
