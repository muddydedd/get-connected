#!/usr/bin/env node
// Phase 23 (P23.04) synthetic load measurement for local chat latency and
// matchmaking latency on ISOLATED infrastructure.
//
// What it does
//   1. Creates a throw-away PostgreSQL database (`tools/isolated-db.mjs create`),
//      migrates and seeds it; the development database is never touched.
//   2. Starts the built API (`apps/api/dist/server.js`) as a child process on a
//      free loopback port with REDIS_URL empty (in-process live state), a
//      120 ms matchmaking tick and a 20 s widening delay.
//   3. Registers and logs in real member accounts through the public HTTP API
//      (deterministic profile data, unique tags from the server), connects real
//      Socket.IO clients and measures:
//        - baseline: one Duo pair, 12 sequential chat messages (no other load);
//        - chat load: 8 Duo rooms (16 members) sending paced messages for ~19 s;
//        - matching under that chat load: a simultaneous wave of 4 Duo members
//          plus 4 Squad members, measuring queue:join -> match:found latency.
//   4. Writes artifacts/phase23/load.json, stops the API and drops ONLY the
//      isolated database.
//
// Pacing is chosen below the product's own spam budget (6 messages / 10 s per
// sender, packages/contracts/src/moderation.ts) so the measurement reflects
// normal delivery rather than SPAM_THROTTLED refusals.
//
// Usage: node tools/measure-load.mjs   (requires `pnpm build` and PostgreSQL)
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { io as ioClient } from 'socket.io-client'
import { mintVerificationTicket } from './verification-ticket-lib.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const WEB_ORIGIN = 'http://localhost:8080'
const TICK_MS = 120
const WIDEN_SECONDS = 20
const BASELINE_MESSAGES = 12
const BASELINE_INTERVAL_MS = 700
const LOAD_ROOMS = 8
const LOAD_MEMBERS = LOAD_ROOMS * 2
const LOAD_INTERVAL_MS = 1700
const LOAD_DURATION_MS = 19_000
const MATCH_WAVE_DUO = 4
const MATCH_WAVE_SQUAD = 4
const MIXED_WAVE_OFFSET_MS = 3500

const perf = () => performance.now()
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

let requestCounter = 0
const nextId = (prefix) => {
  requestCounter += 1
  return `ld-${prefix}-${String(requestCounter).padStart(6, '0')}`
}

function stats(values) {
  if (values.length === 0) return { count: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q) => {
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
    return sorted[index]
  }
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length
  const round = (value) => Math.round(value * 100) / 100
  return {
    count: sorted.length,
    minMs: round(sorted[0]),
    p50Ms: round(at(0.5)),
    p95Ms: round(at(0.95)),
    p99Ms: round(at(0.99)),
    maxMs: round(sorted[sorted.length - 1]),
    meanMs: round(mean),
  }
}

async function freePort() {
  const probe = createServer()
  await new Promise((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address()
  await new Promise((done) => probe.close(() => done()))
  return port
}

function stopChild(child) {
  return new Promise((done) => {
    if (!child || child.exitCode !== null) return done()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
    child.kill()
  })
}

const isolatedDbScript = resolve(repoRoot, 'tools/isolated-db.mjs')
function isolatedDb(args) {
  const result = spawnSync(process.execPath, [isolatedDbScript, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`isolated-db ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
  }
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop())
}

let baseUrl = ''

async function api(method, path, { cookie, body } = {}) {
  const headers = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (cookie) headers.cookie = cookie
  if (method !== 'GET') {
    headers.origin = WEB_ORIGIN
    headers['x-gc-client'] = 'web'
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  let parsed = null
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text)
    } catch {
      // Non-JSON responses keep parsed = null.
    }
  }
  return { status: response.status, body: parsed, text, cookies: response.headers.getSetCookie() }
}

function cookiePair(cookies, name) {
  for (const raw of cookies) {
    const first = raw.split(';')[0] ?? ''
    if (first.startsWith(`${name}=`)) return first
  }
  return undefined
}

async function createMember(index, tag) {
  const password = `LoadPass!${tag}${index}`
  const registered = await api('POST', '/api/auth/register', {
    body: {
      nickname: `Load${tag}${String(index).padStart(2, '0')}`.slice(0, 20),
      password,
      gender: index % 2 === 0 ? 'MALE' : 'FEMALE',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      major: { kind: 'catalog', slug: 'cse' },
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['#Gardening'],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
      // Post-handoff owner feature: registration needs a student-email
      // verification ticket for the isolated API's APP_SECRET.
      verificationTicket: mintVerificationTicket({
        universitySlug: 'north-south-university',
        appSecret: process.env.APP_SECRET ?? '',
      }),
    },
  })
  if (registered.status !== 201) {
    throw new Error(`register failed for ${index}: HTTP ${registered.status} ${registered.text}`)
  }
  const handle = registered.body.account.handle
  const login = await api('POST', '/api/auth/login', {
    body: { handle, password, rememberMe: false },
  })
  if (login.status !== 200) throw new Error(`login failed for ${handle}: HTTP ${login.status}`)
  const cookie = cookiePair(login.cookies, 'gc_session')
  if (!cookie) throw new Error(`no session cookie for ${handle}`)
  return { index, handle, cookie, socket: null, roomId: null, matches: [], matchWaiters: [] }
}

function connectSocket(member) {
  return new Promise((resolveConnect, reject) => {
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 5000,
      extraHeaders: { cookie: member.cookie },
    })
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(`socket connect timeout for ${member.handle}`))
    }, 7000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolveConnect(socket)
    })
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      socket.close()
      reject(new Error(`connect_error for ${member.handle}: ${error.message}`))
    })
  })
}

function emitAck(socket, event, payload, timeoutMs = 6000) {
  return new Promise((resolveAck) => {
    const sentAt = perf()
    const timer = setTimeout(
      () => resolveAck({ ok: false, timeout: true, ackLatencyMs: perf() - sentAt }),
      timeoutMs,
    )
    socket.emit(event, payload, (ack) => {
      clearTimeout(timer)
      resolveAck({ ok: ack?.ok === true, ack, timeout: false, ackLatencyMs: perf() - sentAt })
    })
  })
}

function waitForMatch(member, timeoutMs = 15_000) {
  if (member.matches.length > 0) return Promise.resolve(member.matches.shift())
  return new Promise((resolveMatch, rejectMatch) => {
    const timer = setTimeout(() => {
      rejectMatch(new Error(`match timeout for ${member.handle}`))
    }, timeoutMs)
    member.matchWaiters.push((entry) => {
      clearTimeout(timer)
      resolveMatch(entry)
    })
  })
}

async function attach(member) {
  const socket = await connectSocket(member)
  member.socket = socket
  member.inbox = new Map() // messageId -> receivedAt (perf ms)
  member.inboxWaiters = new Map() // messageId -> resolve
  socket.on('match:found', (payload) => {
    const entry = { payload, at: perf() }
    const waiter = member.matchWaiters.shift()
    if (waiter) waiter(entry)
    else member.matches.push(entry)
  })
  socket.on('message:created', (payload) => {
    const at = perf()
    if (!payload || typeof payload.messageId !== 'string') return
    if (!member.inbox.has(payload.messageId)) member.inbox.set(payload.messageId, at)
    const waiter = member.inboxWaiters.get(payload.messageId)
    if (waiter) {
      member.inboxWaiters.delete(payload.messageId)
      waiter(at)
    }
  })
}

function waitForInbox(member, messageId, timeoutMs = 5000) {
  if (member.inbox.has(messageId)) return Promise.resolve(member.inbox.get(messageId))
  return new Promise((resolveInbox) => {
    const timer = setTimeout(() => {
      member.inboxWaiters.delete(messageId)
      resolveInbox(undefined)
    }, timeoutMs)
    member.inboxWaiters.set(messageId, (at) => {
      clearTimeout(timer)
      resolveInbox(at)
    })
  })
}

/** Joins the queue and resolves with the measured queue->match latency. */
async function joinAndMeasure(member, roomType) {
  const joinStart = perf()
  const ackPromise = emitAck(member.socket, 'queue:join', {
    requestId: nextId('join'),
    roomType,
  })
  const matchPromise = waitForMatch(member)
  const [joinAck, match] = await Promise.all([ackPromise, matchPromise])
  return {
    member,
    roomType,
    joinOk: joinAck.ok,
    joinError: joinAck.ok ? null : (joinAck.ack?.error?.code ?? 'TIMEOUT'),
    joinAckLatencyMs: joinAck.ackLatencyMs,
    matchLatencyMs: match.at - joinStart,
    roomId: match.payload.roomId,
    roomTypeMatched: match.payload.roomType,
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  const database = isolatedDb(['create', '--prefix', 'load'])
  const apiPort = await freePort()
  baseUrl = `http://127.0.0.1:${apiPort}`
  const apiChild = spawn(process.execPath, ['dist/server.js'], {
    cwd: resolve(repoRoot, 'apps/api'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN,
      MATCH_TICK_MS: String(TICK_MS),
      MATCH_WIDEN_AFTER_SECONDS: String(WIDEN_SECONDS),
      PRESENCE_LEASE_SECONDS: '30',
      PRESENCE_GRACE_SECONDS: '5',
    },
    stdio: 'pipe',
  })
  let apiLog = ''
  apiChild.stderr.on('data', (chunk) => {
    apiLog += String(chunk)
  })
  const members = []
  const output = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      topology:
        'single API process on loopback, built apps/api/dist/server.js, REDIS_URL empty (in-process live state), PostgreSQL isolated database',
      database:
        'isolated (created and dropped by tools/isolated-db.mjs; development database untouched)',
      matchTickMs: TICK_MS,
      widenAfterSeconds: WIDEN_SECONDS,
      transport: 'socket.io websocket only',
    },
    scenario: {
      baselineMessages: BASELINE_MESSAGES,
      baselineIntervalMs: BASELINE_INTERVAL_MS,
      loadRooms: LOAD_ROOMS,
      loadSenders: LOAD_MEMBERS,
      loadIntervalMs: LOAD_INTERVAL_MS,
      loadDurationMs: LOAD_DURATION_MS,
      matchWaveDuoMembers: MATCH_WAVE_DUO,
      matchWaveSquadMembers: MATCH_WAVE_SQUAD,
      mixedWaveOffsetMs: MIXED_WAVE_OFFSET_MS,
      note: 'Pacing stays below the product spam budget (6 messages per 10 s per sender); simultaneous queue:join calls are issued without awaiting acks so the wave races on the server tick.',
    },
    baseline: {},
    load: {},
    errors: [],
  }

  try {
    const deadline = Date.now() + 30_000
    let live = false
    while (Date.now() < deadline && !live) {
      try {
        const response = await fetch(`${baseUrl}/api/health/live`, {
          signal: AbortSignal.timeout(1500),
        })
        live = response.status === 200
      } catch {
        await sleep(200)
      }
    }
    if (!live) throw new Error(`API did not start:\n${apiLog}`)

    // ---- accounts (real registration + login through the public API) ----
    const tag = Math.random().toString(36).slice(2, 6).toUpperCase()
    const totalMembers = 2 + LOAD_MEMBERS + MATCH_WAVE_DUO + MATCH_WAVE_SQUAD
    for (let start = 0; start < totalMembers; start += 4) {
      const batch = []
      for (let i = start; i < Math.min(totalMembers, start + 4); i += 1) {
        batch.push(createMember(i, tag))
      }
      const created = await Promise.all(batch)
      members.push(...created)
    }
    await Promise.all(members.map((member) => attach(member)))
    output.scenario.accountsRegistered = members.length

    // ---- baseline: one Duo pair, sequential chat ----
    const baseA = members[0]
    const baseB = members[1]
    const [baseMatchA, baseMatchB] = await Promise.all([
      joinAndMeasure(baseA, 'duo'),
      joinAndMeasure(baseB, 'duo'),
    ])
    output.baseline.match = {
      members: [baseA.handle, baseB.handle],
      results: [baseMatchA, baseMatchB].map((entry) => ({
        joinOk: entry.joinOk,
        joinError: entry.joinError,
        joinAckLatencyMs: Math.round(entry.joinAckLatencyMs * 100) / 100,
        matchLatencyMs: Math.round(entry.matchLatencyMs * 100) / 100,
        roomId: entry.roomId,
      })),
      sameRoom: baseMatchA.roomId === baseMatchB.roomId,
    }
    baseA.roomId = baseMatchA.roomId
    baseB.roomId = baseMatchB.roomId
    await sleep(300)
    const baselineAck = []
    const baselineDelivery = []
    const baselineEcho = []
    let baselineFailures = 0
    for (let i = 0; i < BASELINE_MESSAGES; i += 1) {
      const sender = i % 2 === 0 ? baseA : baseB
      const peer = i % 2 === 0 ? baseB : baseA
      const clientMessageId = randomUUID()
      const sentAt = perf()
      const peerWait = waitForInbox(peer, clientMessageId)
      const echoWait = waitForInbox(sender, clientMessageId)
      const result = await emitAck(sender.socket, 'room:send', {
        requestId: nextId('send'),
        idempotencyKey: nextId('sendkey'),
        roomId: sender.roomId,
        clientMessageId,
        body: `baseline message ${i + 1}`,
      })
      if (!result.ok) {
        baselineFailures += 1
        output.errors.push({
          phase: 'baseline',
          code: result.ack?.error?.code ?? (result.timeout ? 'TIMEOUT' : 'UNKNOWN'),
        })
      } else {
        baselineAck.push(result.ackLatencyMs)
      }
      const [peerAt, echoAt] = await Promise.all([peerWait, echoWait])
      if (peerAt !== undefined) baselineDelivery.push(peerAt - sentAt)
      if (echoAt !== undefined) baselineEcho.push(echoAt - sentAt)
      await sleep(BASELINE_INTERVAL_MS)
    }
    output.baseline.chat = {
      messagesAttempted: BASELINE_MESSAGES,
      acknowledged: baselineAck.length,
      failed: baselineFailures,
      ackLatencyMs: stats(baselineAck),
      peerDeliveryLatencyMs: stats(baselineDelivery),
      senderEchoLatencyMs: stats(baselineEcho),
      missingDeliveries: baselineAck.length - baselineDelivery.length,
    }

    // ---- chat load: 8 Duo rooms (16 members) ----
    const loadMembers = members.slice(2, 2 + LOAD_MEMBERS)
    const loadMatches = await Promise.all(
      loadMembers.map((member) => joinAndMeasure(member, 'duo')),
    )
    for (const entry of loadMatches) entry.member.roomId = entry.roomId
    const rooms = new Map()
    for (const entry of loadMatches) {
      const list = rooms.get(entry.roomId) ?? []
      list.push(entry.member)
      rooms.set(entry.roomId, list)
    }
    output.load.setup = {
      members: loadMembers.length,
      roomCount: rooms.size,
      allJoinOk: loadMatches.every((entry) => entry.joinOk),
      allRoomsOfTwo: [...rooms.values()].every((list) => list.length === 2),
      matchLatencyMs: stats(loadMatches.map((entry) => entry.matchLatencyMs)),
      joinAckLatencyMs: stats(loadMatches.map((entry) => entry.joinAckLatencyMs)),
    }
    await sleep(700)

    const chatAck = []
    const chatDelivery = []
    const chatEcho = []
    const chatErrors = {}
    const chatSendStarts = []
    let chatAttempted = 0
    let chatAcknowledged = 0
    const loadStart = perf()

    const chatLoops = loadMembers.map(async (member) => {
      const peer = [...rooms.get(member.roomId)].find((other) => other !== member)
      let sequence = 0
      while (perf() - loadStart < LOAD_DURATION_MS) {
        sequence += 1
        chatAttempted += 1
        const clientMessageId = randomUUID()
        const sentAt = perf()
        chatSendStarts.push(sentAt)
        const peerWait = waitForInbox(peer, clientMessageId)
        const echoWait = waitForInbox(member, clientMessageId)
        const result = await emitAck(member.socket, 'room:send', {
          requestId: nextId('send'),
          idempotencyKey: nextId('sendkey'),
          roomId: member.roomId,
          clientMessageId,
          body: `load ${member.handle} #${sequence}`,
        })
        if (result.ok) {
          chatAcknowledged += 1
          chatAck.push(result.ackLatencyMs)
        } else {
          const code = result.ack?.error?.code ?? (result.timeout ? 'TIMEOUT' : 'UNKNOWN')
          chatErrors[code] = (chatErrors[code] ?? 0) + 1
        }
        const [peerAt, echoAt] = await Promise.all([peerWait, echoWait])
        if (peerAt !== undefined) chatDelivery.push(peerAt - sentAt)
        if (echoAt !== undefined) chatEcho.push(echoAt - sentAt)
        const elapsed = perf() - loadStart
        const nextSlot = Math.ceil((elapsed + 1) / LOAD_INTERVAL_MS) * LOAD_INTERVAL_MS
        const wait = nextSlot - elapsed
        if (wait > 0) await sleep(wait)
      }
    })

    // ---- matching under chat load: one simultaneous mixed queue wave ----
    const waveDuo = members.slice(2 + LOAD_MEMBERS, 2 + LOAD_MEMBERS + MATCH_WAVE_DUO)
    const waveSquad = members.slice(2 + LOAD_MEMBERS + MATCH_WAVE_DUO)
    const wavePromise = (async () => {
      const target = loadStart + MIXED_WAVE_OFFSET_MS
      const wait = target - perf()
      if (wait > 0) await sleep(wait)
      const waveWindowStart = perf()
      const all = [
        ...waveDuo.map((member) => joinAndMeasure(member, 'duo')),
        ...waveSquad.map((member) => joinAndMeasure(member, 'squad')),
      ]
      return { waveWindowStart, results: await Promise.all(all) }
    })()

    const [wave] = await Promise.all([wavePromise, Promise.all(chatLoops)])
    await sleep(1500)
    const loadEnd = perf()

    output.load.chat = {
      durationMs: Math.round(loadEnd - loadStart),
      senders: loadMembers.length,
      rooms: rooms.size,
      messagesAttempted: chatAttempted,
      messagesAcknowledged: chatAcknowledged,
      messageRatePerSecond:
        Math.round((chatAcknowledged / ((loadEnd - loadStart) / 1000)) * 100) / 100,
      errorsByCode: chatErrors,
      ackLatencyMs: stats(chatAck),
      peerDeliveryLatencyMs: stats(chatDelivery),
      senderEchoLatencyMs: stats(chatEcho),
      missingDeliveries: chatAcknowledged - chatDelivery.length,
    }
    const duoWave = wave.results.filter((entry) => entry.roomType === 'duo')
    const squadWave = wave.results.filter((entry) => entry.roomType === 'squad')
    output.load.matchingUnderLoad = {
      offsetFromLoadStartMs: Math.round(wave.waveWindowStart - loadStart),
      duo: {
        members: duoWave.length,
        allJoinOk: duoWave.every((entry) => entry.joinOk),
        rooms: new Set(duoWave.map((entry) => entry.roomId)).size,
        matchLatencyMs: stats(duoWave.map((entry) => entry.matchLatencyMs)),
        joinAckLatencyMs: stats(duoWave.map((entry) => entry.joinAckLatencyMs)),
      },
      squad: {
        members: squadWave.length,
        allJoinOk: squadWave.every((entry) => entry.joinOk),
        rooms: new Set(squadWave.map((entry) => entry.roomId)).size,
        matchLatencyMs: stats(squadWave.map((entry) => entry.matchLatencyMs)),
        joinAckLatencyMs: stats(squadWave.map((entry) => entry.joinAckLatencyMs)),
      },
      combinedMatchLatencyMs: stats(wave.results.map((entry) => entry.matchLatencyMs)),
      allErrors: wave.results.filter((entry) => !entry.joinOk).map((entry) => entry.joinError),
    }
    output.summary = {
      chatAckP50Ms: output.load.chat.ackLatencyMs.p50Ms ?? null,
      chatAckP95Ms: output.load.chat.ackLatencyMs.p95Ms ?? null,
      chatAckP99Ms: output.load.chat.ackLatencyMs.p99Ms ?? null,
      chatPeerDeliveryP50Ms: output.load.chat.peerDeliveryLatencyMs.p50Ms ?? null,
      chatPeerDeliveryP95Ms: output.load.chat.peerDeliveryLatencyMs.p95Ms ?? null,
      chatPeerDeliveryP99Ms: output.load.chat.peerDeliveryLatencyMs.p99Ms ?? null,
      chatErrorsTotal: Object.values(chatErrors).reduce((sum, value) => sum + value, 0),
      baselineMatchMaxMs: Math.max(
        ...output.baseline.match.results.map((entry) => entry.matchLatencyMs),
      ),
      loadDuoMatchP50Ms: output.load.matchingUnderLoad.duo.matchLatencyMs.p50Ms ?? null,
      loadDuoMatchP95Ms: output.load.matchingUnderLoad.duo.matchLatencyMs.p95Ms ?? null,
      loadSquadMatchP50Ms: output.load.matchingUnderLoad.squad.matchLatencyMs.p50Ms ?? null,
      loadSquadMatchP95Ms: output.load.matchingUnderLoad.squad.matchLatencyMs.p95Ms ?? null,
    }
  } finally {
    for (const member of members) {
      try {
        member.socket?.close()
      } catch {
        // already closed
      }
    }
    await stopChild(apiChild)
    try {
      isolatedDb(['drop', database.name])
    } catch (error) {
      console.error(`warning: could not drop ${database.name}: ${String(error)}`)
    }
  }

  const outDir = resolve(repoRoot, 'artifacts/phase23')
  mkdirSync(outDir, { recursive: true })
  const outFile = resolve(outDir, 'load.json')
  writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify(output.summary, null, 2))
  console.log(`written: ${outFile}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exitCode = 1
})
