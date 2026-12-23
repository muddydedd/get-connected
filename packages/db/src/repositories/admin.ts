import { dateOnlySchema } from '@getconnected/contracts'
import type { PrismaClient } from '../generated/prisma/client.js'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Owner administration repository: append-only audit log and anonymous daily
 * analytics rollups (P02.04). Analytics buckets hold counts only — never a
 * user id, guest ref, nickname or other identifier.
 */

export interface AuditLogInput {
  actorUserId?: string | null
  action: string
  targetType?: string | null
  targetRef?: string | null
  reason?: string | null
  requestId?: string | null
}

/** Append one admin/owner action. UPDATE and DELETE are rejected by a trigger. */
export async function recordAuditLog(prisma: Db, input: AuditLogInput): Promise<{ id: string }> {
  const action = input.action.trim()
  if (action.length < 1 || action.length > 64)
    throw new DbError('CHECK_VIOLATION', 'Audit action must be 1-64 characters')
  const reason = input.reason?.trim() || null
  if (reason && reason.length > 500)
    throw new DbError('CHECK_VIOLATION', 'Audit reason must be at most 500 characters')

  try {
    const row = await prisma.adminAuditLog.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        action,
        targetType: input.targetType ?? null,
        targetRef: input.targetRef ?? null,
        reason,
        requestId: input.requestId ?? null,
      },
      select: { id: true },
    })
    return row
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface AnalyticsIncrement {
  /** Date-only day label YYYY-MM-DD (Asia/Dhaka calendar day of the event window). */
  day: string
  metric: string
  dimension?: string
  delta?: number
}

/** Atomically add to one anonymous daily bucket (upsert on day + metric + dimension). */
export async function incrementAnalytics(
  prisma: PrismaClient,
  input: AnalyticsIncrement,
): Promise<{ day: string; metric: string; dimension: string; value: number }> {
  const day = dateOnlySchema.parse(input.day)
  const metric = input.metric.trim()
  if (metric.length < 1 || metric.length > 48)
    throw new DbError('CHECK_VIOLATION', 'Analytics metric must be 1-48 characters')
  const dimension = (input.dimension ?? 'all').trim() || 'all'
  const delta = input.delta ?? 1
  if (!Number.isSafeInteger(delta) || delta < 0)
    throw new DbError('CHECK_VIOLATION', 'Analytics delta must be a non-negative integer')
  const dayDate = new Date(`${day}T00:00:00.000Z`)

  try {
    const row = await prisma.analyticsBucket.upsert({
      where: { day_metric_dimension: { day: dayDate, metric, dimension } },
      create: { day: dayDate, metric, dimension, value: BigInt(delta) },
      update: { value: { increment: BigInt(delta) } },
      select: { value: true },
    })
    return { day, metric, dimension, value: Number(row.value) }
  } catch (error) {
    rethrowDatabaseError(error)
  }
}
