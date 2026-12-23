import { z } from 'zod'

/** Safe dependency status. Never includes hosts, credentials or stack traces. */
export const dependencyStatusSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  /** Short, non-sensitive reason when the dependency is unhealthy. */
  reason: z.string().max(120).optional(),
})

export type DependencyStatus = z.infer<typeof dependencyStatusSchema>

export const livenessSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('api'),
  uptimeSeconds: z.number().nonnegative(),
  requestId: z.string(),
})

export type Liveness = z.infer<typeof livenessSchema>

export const readinessSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  service: z.literal('api'),
  checkedAt: z.iso.datetime(),
  checks: z.object({
    database: dependencyStatusSchema,
    liveState: dependencyStatusSchema.extend({
      driver: z.enum(['redis', 'memory']),
    }),
    gateway: dependencyStatusSchema.optional(),
    web: dependencyStatusSchema.optional(),
  }),
})

export type Readiness = z.infer<typeof readinessSchema>

export const HEALTH_POLL_INTERVAL_MS = 15_000
