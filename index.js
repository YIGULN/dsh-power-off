// dsh-power-off — host half
// Monitors root-agent task progress; when a task completes while armed,
// starts a cancellable countdown and shuts the machine down.
//
// Safety invariants:
//   1. Shutdown only fires when armed AND a task actually ran (sawActivity)
//      AND all roots are idle AND (no error OR !onlyOnSuccess).
//   2. Arming while no task is running never shuts down immediately.
//   3. A new task during countdown aborts the OS shutdown (stays armed).
//   4. User cancel always runs `shutdown /a` to abort the OS timer.
//   5. State persists to $DSH_HOME/dsh-power-off.json so the armed flag
//      survives session switches, page reloads, and DSH restarts.
//   6. Mutation routes require a same-origin (loopback) request.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, appendFileSync, existsSync, renameSync } from 'node:fs'

const NAME = 'dsh-power-off'
const BASE = '/api/' + NAME
const STATE_FILE = 'dsh-power-off.json'
const LOG_FILE = 'dsh-power-off.log'

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  try { console.log(`[dsh-power-off] ${line}`) } catch { /* ignore */ }
  try { appendFileSync(join(dshHome(), LOG_FILE), `[${new Date().toISOString()}] ${line}\n`) } catch { /* ignore */ }
}

// ---------- config ----------
function clampInt(v, lo, hi, dflt) {
  const n = Math.trunc(Number(v))
  if (!Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, n))
}

function normalizeConfig(raw) {
  raw = raw && typeof raw === 'object' ? raw : {}
  return {
    countdownSec: clampInt(raw.countdownSec, 10, 600, 60),
    marginSec: clampInt(raw.marginSec, 0, 60, 5),
    onlyOnSuccess: raw.onlyOnSuccess !== false, // default true
  }
}

// ---------- persistence ----------
function stateFile() {
  return join(dshHome(), STATE_FILE)
}

function persist(armed, sawActivity, errored) {
  try {
    const tmp = stateFile() + '.tmp'
    writeFileSync(tmp, JSON.stringify({
      v: 1,
      armed: !!armed,
      sawActivity: !!sawActivity,
      errored: [...errored],
      at: Date.now(),
    }))
    renameSync(tmp, stateFile())
  } catch (e) {
    log('persist failed:', e && e.message)
  }
}

function restore() {
  try {
    const f = stateFile()
    if (!existsSync(f)) return null
    const obj = JSON.parse(readFileSync(f, 'utf8'))
    if (!obj || obj.v !== 1) return null
    return {
      armed: obj.armed === true,
      sawActivity: obj.sawActivity === true,
      errored: new Set(Array.isArray(obj.errored) ? obj.errored.map(String) : []),
    }
  } catch (e) {
    log('restore failed:', e && e.message)
    return null
  }
}

// ---------- plugin ----------
export const inject = ['agents', 'subprocess', 'webServer']

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)
  const agents = ctx.get('agents')
  const subprocess = ctx.get('subprocess')
  const webServer = ctx.get('webServer')

  // ----- state -----
  const saved = restore()
  let armed = saved ? saved.armed : false
  let sawActivity = saved ? saved.sawActivity : false
  let errored = saved ? saved.errored : new Set()
  let state = 'idle' // idle | countdown | fired
  let deadline = 0
  let firedTimer = null
  let cancelledAt = 0
  let lastSkip = null

  log(`mounted. armed=${armed} sawActivity=${sawActivity} roots=${roots().length} cfg=${JSON.stringify(cfg)}`)

  // ----- helpers -----
  function roots() {
    try { return agents.roots() } catch { return [] }
  }
  function rootsRunning() {
    try {
      return roots().filter((a) => a && a.status === 'running').length
    } catch { return 0 }
  }
  function isRoot(agent) {
    try { return roots().includes(agent) } catch { return false }
  }

  function spawnShutdown(args) {
    try {
      let argv = args
      try {
        const exe = subprocess.resolveExecutable('shutdown')
        if (exe) argv = [exe, ...args]
      } catch { /* use bare name */ }
      const handle = subprocess.spawn({
        argv,
        cwd: '/',
        stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
        graceMs: 15000,
      })
      if (handle && handle.done) {
        handle.done.then(
          (r) => log('shutdown', args.join(' '), 'exit', r && r.exitCode),
          (e) => log('shutdown', args.join(' '), 'err', e && e.message),
        ).catch(() => {})
      }
    } catch (e) {
      log('spawnShutdown failed:', e && e.message)
    }
  }

  function reset() {
    state = 'idle'
    deadline = 0
    if (firedTimer) { try { firedTimer() } catch { /* ignore */ } firedTimer = null }
  }

  function armShutdown() {
    if (state !== 'idle') return
    state = 'countdown'
    deadline = Date.now() + cfg.countdownSec * 1000
    spawnShutdown(['/s', '/t', String(cfg.countdownSec + cfg.marginSec)])
    log(`countdown started: ${cfg.countdownSec}s (+${cfg.marginSec} margin)`)
    firedTimer = ctx.setTimeout(() => {
      state = 'fired'
      log('shutdown fired (OS is shutting down)')
    }, (cfg.countdownSec + cfg.marginSec + 5) * 1000)
  }

  function cancelShutdown() {
    if (state !== 'countdown' && state !== 'fired') return false
    spawnShutdown(['/a'])
    reset()
    log('shutdown cancelled (shutdown /a)')
    return true
  }

  function setArmed(next) {
    if (next === armed) return
    armed = next
    errored = new Set()
    sawActivity = false
    if (next) {
      // If a task is already running, we have "seen activity".
      if (rootsRunning() > 0) sawActivity = true
      log(`ARMED (roots=${roots().length}, running=${rootsRunning()}, sawActivity=${sawActivity})`)
    } else {
      log('DISARMED')
      if (state !== 'idle') {
        cancelShutdown()
        cancelledAt = Date.now()
      }
    }
    persist(armed, sawActivity, errored)
  }

  // ----- events -----
  ctx.on('agent/status', ({ agent, status }) => {
    if (!agent || !isRoot(agent)) return
    if (status === 'running') {
      // New activity clears the error window and marks activity seen.
      errored = new Set()
      if (armed) sawActivity = true
      if (state === 'countdown') {
        // A new task started during countdown: abort the OS shutdown,
        // but stay armed so the next completion still triggers.
        cancelShutdown()
        log('new task during countdown -> aborted OS shutdown, staying armed')
      }
    } else if (status === 'idle') {
      if (!armed || state !== 'idle') return
      if (rootsRunning() > 0) return // other roots still running
      if (!sawActivity) {
        // Armed but no task has run yet -> wait, never shut down.
        return
      }
      if (cfg.onlyOnSuccess && errored.size > 0) {
        lastSkip = { at: Date.now(), reason: `${errored.size} 个会话出错，仅成功时关机` }
        log('skip shutdown: errors in batch, onlyOnSuccess=true')
        return
      }
      armShutdown()
    }
  })

  ctx.on('agent/error', ({ agent }) => {
    if (!agent || !isRoot(agent)) return
    errored.add(String(agent.id))
    log('root 会话出错:', String(agent.id))
    persist(armed, sawActivity, errored)
  })

  // ----- HTTP routes -----
  const disposers = []
  if (webServer !== undefined) {
    const json = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const originOk = (req) => {
      const origin = req.headers.origin
      if (origin === undefined) return true
      try {
        const u = new URL(origin)
        return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
      } catch { return false }
    }
    const statePayload = () => ({
      armed, state, deadline,
      countdownSec: cfg.countdownSec,
      erroredCount: errored.size,
      sawActivity,
      cancelledAt,
      lastSkip,
    })

    disposers.push(webServer.register({
      kind: 'exact', path: BASE + '/state',
      handler: (req, res) => json(res, 200, statePayload()),
    }))
    disposers.push(webServer.register({
      kind: 'exact', path: BASE + '/arm',
      handler: (req, res) => {
        if (!originOk(req)) return json(res, 403, { error: 'origin rejected' })
        setArmed(true)
        json(res, 200, statePayload())
      },
    }))
    disposers.push(webServer.register({
      kind: 'exact', path: BASE + '/disarm',
      handler: (req, res) => {
        if (!originOk(req)) return json(res, 403, { error: 'origin rejected' })
        setArmed(false)
        json(res, 200, statePayload())
      },
    }))
    disposers.push(webServer.register({
      kind: 'exact', path: BASE + '/cancel',
      handler: (req, res) => {
        if (!originOk(req)) return json(res, 403, { error: 'origin rejected' })
        const ok = cancelShutdown()
        if (ok) {
          // User cancelled the countdown. Stay armed (they may want to
          // re-trigger on the next completion) but reset activity so we
          // don't immediately re-arm.
          sawActivity = false
          cancelledAt = Date.now()
          persist(armed, sawActivity, errored)
        }
        json(res, 200, { ok, ...statePayload() })
      },
    }))

    log('HTTP routes registered')
  }

  return () => {
    for (const d of disposers) { try { d() } catch { /* ignore */ } }
    if (firedTimer) { try { firedTimer() } catch { /* ignore */ } }
  }
}
