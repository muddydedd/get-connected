'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { AdminSessionResponse } from '@getconnected/contracts'
import { AdminShell } from '@/components/shell/AdminShell'
import { fetchAdminReports, fetchAdminSession } from '@/lib/admin-api'
import type { AdminTabKey } from '@/lib/navigation'
import { readVisualQaFixture, type AdminQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { AdminState } from './AdminUi'

/**
 * Owner console gate (Phase 20, P20.02).
 *
 * Wraps every `/admin` page except `/admin/login`:
 *  - Isolated visual-QA fixture: draws the reference frame with the fixture's
 *    owner label and report badge, with no API calls.
 *  - Real visitor: `GET /api/admin/auth/session` must answer 200 for a live,
 *    unrevoked owner admin session. A 401/403 (anonymous, guest, member,
 *    expired or revoked owner session) sends the browser to `/admin/login`.
 *    Every page, queue and drawer action is additionally authorized by the
 *    API on each request; this gate only decides what the page shows.
 */
export interface AdminConsoleContext {
  readonly fixture: AdminQaFixture | null
  readonly session: AdminSessionResponse | null
  /** The session ended or was revoked while the console was open. */
  readonly onSessionLost: () => void
}

export interface AdminConsoleProps {
  active: AdminTabKey
  children: (context: AdminConsoleContext) => ReactNode
}

type GateState =
  | { readonly status: 'checking' }
  | { readonly status: 'ready' }
  | { readonly status: 'error'; readonly message: string | null }

export function AdminConsole({ active, children }: AdminConsoleProps) {
  const router = useRouter()
  const [gate, setGate] = useState<GateState>({ status: 'checking' })
  const [fixture, setFixture] = useState<AdminQaFixture | null>(null)
  const [session, setSession] = useState<AdminSessionResponse | null>(null)
  const [reportsCount, setReportsCount] = useState<number | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)

  const toLogin = useCallback(() => {
    router.replace('/admin/login')
  }, [router])

  useEffect(() => {
    let cancelled = false
    setGate({ status: 'checking' })
    const seed = readVisualQaFixture()?.admin
    if (seed) {
      setFixture(seed)
      setSession(null)
      setGate({ status: 'ready' })
      return () => {
        cancelled = true
      }
    }
    setFixture(null)
    fetchAdminSession()
      .then((next) => {
        if (cancelled) return
        setSession(next)
        setGate({ status: 'ready' })
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof ApiRequestError && (caught.status === 401 || caught.status === 403)) {
          toLogin()
          return
        }
        setGate({
          status: 'error',
          message:
            caught instanceof ApiRequestError && caught.status === 0
              ? 'We couldn\u2019t reach the server. Check your connection and try again.'
              : null,
        })
      })
    return () => {
      cancelled = true
    }
  }, [attempt, toLogin])

  // Reports badge: pending + in-review queue sizes, refreshed on navigation.
  const live = gate.status === 'ready' && fixture === null
  useEffect(() => {
    if (!live) return
    let cancelled = false
    Promise.all([
      fetchAdminReports({ tab: 'pending', limit: 50 }),
      fetchAdminReports({ tab: 'in_review', limit: 50 }),
    ])
      .then(([pending, inReview]) => {
        if (!cancelled) setReportsCount(pending.items.length + inReview.items.length)
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (caught instanceof ApiRequestError && (caught.status === 401 || caught.status === 403)) {
          toLogin()
        }
      })
    return () => {
      cancelled = true
    }
  }, [live, active, toLogin])

  if (gate.status === 'checking') {
    return (
      <div className="admin-main" data-admin-state="checking">
        <AdminState kind="loading" title="Checking owner session\u2026" />
      </div>
    )
  }

  if (gate.status === 'error') {
    return (
      <div className="admin-main" data-admin-state="error">
        <AdminState
          kind="error"
          title="The owner console could not be opened"
          message={gate.message ?? 'The server did not answer. Nothing was changed.'}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      </div>
    )
  }

  return (
    <AdminShell
      active={active}
      themeSwitcher={false}
      ownerLabel={fixture?.ownerLabel ?? 'Owner'}
      reportsCount={fixture ? fixture.reportsCount : reportsCount}
    >
      {children({ fixture, session, onSessionLost: toLogin })}
    </AdminShell>
  )
}
