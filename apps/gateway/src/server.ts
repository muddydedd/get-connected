import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import httpProxy from 'http-proxy'
import { API_PREFIX, SOCKET_PATH, loadRootDotEnv, parseServerEnv } from '@getconnected/contracts'
import { createLogger } from './logger.js'
import { resolveGatewayPort } from './port.js'

type ProxyServer = InstanceType<typeof httpProxy>
type ProxyErrorHandler = (error: Error, req: IncomingMessage, res: ServerResponse) => void

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
loadRootDotEnv(resolve(repoRoot, '.env'))

const env = parseServerEnv(process.env)
const logger = createLogger(env.LOG_LEVEL)

const webTarget = `http://127.0.0.1:${env.WEB_PORT}`
const apiTarget = env.API_INTERNAL_URL
const listenHost = process.env['GATEWAY_HOST']?.trim() || '0.0.0.0'
// GATEWAY_PORT (or the local .env value) wins; a platform-assigned PORT is
// honoured when GATEWAY_PORT is not set. See ./port.ts.
const listenPort = resolveGatewayPort(process.env, env.GATEWAY_PORT)
const startedAt = Date.now()

const apiProxy: ProxyServer = httpProxy.createProxyServer({
  target: apiTarget,
  ws: true,
  xfwd: true,
})
const webProxy: ProxyServer = httpProxy.createProxyServer({
  target: webTarget,
  ws: true,
  xfwd: true,
})

function isApiPath(url: string): boolean {
  return (
    url === API_PREFIX ||
    url.startsWith(`${API_PREFIX}/`) ||
    url.startsWith(`${API_PREFIX}?`) ||
    url === SOCKET_PATH ||
    url.startsWith(`${SOCKET_PATH}/`) ||
    url.startsWith(`${SOCKET_PATH}?`)
  )
}

async function probe(url: string): Promise<{ ok: boolean; latencyMs: number }> {
  const started = performance.now()
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' })
    // Any HTTP response below 500 proves the upstream process is answering.
    return { ok: response.status < 500, latencyMs: Math.round(performance.now() - started) }
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - started) }
  }
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = req.url ?? '/'

  if (req.method === 'GET' && url === '/__gateway/health') {
    void (async () => {
      const [api, web] = await Promise.all([
        probe(`${apiTarget}/api/health/live`),
        probe(`${webTarget}/`),
      ])
      const body = JSON.stringify({
        status: api.ok && web.ok ? 'ok' : 'degraded',
        service: 'gateway',
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        checks: { api, web },
      })
      res.writeHead(api.ok && web.ok ? 200 : 503, {
        'content-type': 'application/json; charset=utf-8',
      })
      res.end(body)
    })()
    return
  }

  // A browser that navigates away or closes a tab can abort a request while
  // its body is still streaming. Without listeners those aborts surface as
  // unhandled 'error' events on the request/response streams and would take
  // the whole gateway down for every other user.
  req.on('error', () => {
    if (!res.headersSent) res.destroy()
  })
  res.on('error', () => {
    res.destroy()
  })

  const proxy = isApiPath(url) ? apiProxy : webProxy
  proxy.web(req, res)
})

// Same protection for every client socket: an aborted keep-alive connection
// or an upgrade closed mid-flight must never crash the process.
server.on('connection', (socket) => {
  socket.on('error', (error) => {
    logger.debug('client socket error', { code: (error as NodeJS.ErrnoException).code })
    socket.destroy()
  })
})

const onApiProxyError: ProxyErrorHandler = (error, req, res) => {
  logger.warn('api upstream error', {
    path: req.url?.split('?')[0],
    code: (error as NodeJS.ErrnoException).code,
  })
  const response = res as ServerResponse
  try {
    if (typeof response.writeHead === 'function' && !response.headersSent) {
      response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      response.end(
        JSON.stringify({ error: { code: 'BAD_GATEWAY', message: 'API is unavailable' } }),
      )
    } else {
      res.destroy()
    }
  } catch {
    res.destroy()
  }
}

const onWebProxyError: ProxyErrorHandler = (error, req, res) => {
  logger.warn('web upstream error', {
    path: req.url?.split('?')[0],
    code: (error as NodeJS.ErrnoException).code,
  })
  const response = res as ServerResponse
  try {
    if (typeof response.writeHead === 'function' && !response.headersSent) {
      response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('Web app is unavailable')
    } else {
      res.destroy()
    }
  } catch {
    res.destroy()
  }
}

// http-proxy's bundled types mis-declare the "error" overload for generic proxies;
// the runtime signature is (error, req, res) as typed by ProxyErrorHandler.
function onProxyError(proxy: ProxyServer, handler: ProxyErrorHandler): void {
  ;(proxy as unknown as NodeJS.EventEmitter).on('error', handler)
}
onProxyError(apiProxy, onApiProxyError)
onProxyError(webProxy, onWebProxyError)

server.on('upgrade', (req, socket, head) => {
  const url = req.url ?? '/'
  // An upgraded socket is detached from the HTTP server's own error
  // handling; a client that vanishes mid-handshake must not crash the proxy.
  socket.on('error', (error) => {
    logger.debug('upgrade socket error', {
      path: url.split('?')[0],
      code: (error as NodeJS.ErrnoException).code,
    })
    socket.destroy()
  })
  const proxy = isApiPath(url) ? apiProxy : webProxy
  proxy.ws(req, socket, head)
})

server.on('error', (error) => {
  logger.error('gateway server error', { message: error.message })
  process.exit(1)
})

server.listen(listenPort, listenHost, () => {
  logger.info('gateway listening', {
    origin: env.WEB_ORIGIN,
    host: listenHost,
    port: listenPort,
    apiTarget,
    webTarget,
  })
})

let stopping = false
function shutdown(signal: string): void {
  if (stopping) return
  stopping = true
  logger.info('gateway shutting down', { signal })
  apiProxy.close()
  webProxy.close()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGBREAK', () => shutdown('SIGBREAK'))
