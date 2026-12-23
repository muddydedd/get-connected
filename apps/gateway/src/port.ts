/**
 * Choose the public listen port of the gateway.
 *
 * - An explicit GATEWAY_PORT in the environment (or in the local .env, which
 *   is loaded before this runs) always wins.
 * - Otherwise a platform-assigned PORT is used: Render, Railway, Fly and
 *   Heroku-style hosts route public traffic to the port named in PORT and
 *   probe the health check there.
 * - Otherwise the validated default (8080 from the env contract) applies.
 */
export function resolveGatewayPort(
  source: Record<string, string | undefined>,
  fallback: number,
): number {
  const explicit = source.GATEWAY_PORT?.trim()
  if (explicit) {
    const parsed = Number(explicit)
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : fallback
  }
  const platform = source.PORT?.trim()
  if (platform && /^\d+$/.test(platform)) {
    const parsed = Number(platform)
    if (parsed >= 1 && parsed <= 65535) return parsed
  }
  return fallback
}
