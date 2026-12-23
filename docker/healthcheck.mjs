#!/usr/bin/env node
// Docker HEALTHCHECK for the release image: asks the gateway health endpoint,
// which itself probes the API and the web app. Exit 0 only on HTTP 200.
const port = process.env.PORT?.trim() || process.env.GATEWAY_PORT?.trim() || '8080'
try {
  const response = await fetch(`http://127.0.0.1:${port}/__gateway/health`, {
    signal: AbortSignal.timeout(4000),
    redirect: 'manual',
  })
  process.exit(response.status === 200 ? 0 : 1)
} catch {
  process.exit(1)
}
