'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { Avatar } from '@/components/ui/Avatar'
import { Header } from '@/components/shell/Header'
import { regenerateRecoveryCodesRequest } from '@/lib/auth-api'
import { copyText, downloadTextFile } from '@/lib/browser-files'
import { prefetchFor } from '@/lib/navigation'
import { ApiRequestError } from '@/lib/signup-api'
import { useSessionStore } from '@/stores/session'
import { useToast } from '@/stores/toast'
import { PasswordField } from './PasswordField'

const GUEST_TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

function guestExpiry(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'soon' : GUEST_TIME.format(date)
}

function formatReissuedCodes(handle: string, codes: readonly string[]): string {
  return [
    'getconnected - new recovery codes',
    `Account: ${handle}`,
    '',
    'These codes replace every earlier recovery code. Each new code works once and lets you reset your password.',
    '',
    ...codes.map((code) => `  ${code}`),
    '',
    'They are shown only now and cannot be viewed again. Keep them somewhere private.',
    'getconnected will never ask you for a recovery code by message, email or phone.',
    '',
  ].join('\n')
}

function RecoveryCodesPanel({ handle }: { handle: string }) {
  const { push } = useToast()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [codes, setCodes] = useState<readonly string[] | null>(null)
  const busyRef = useRef(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    if (!password) {
      setError('Enter your password to continue.')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await regenerateRecoveryCodesRequest(password)
      // The password and the old codes are no longer needed in memory.
      setPassword('')
      setCodes(result.recoveryCodes)
      push('New recovery codes are ready. Save them somewhere private.')
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        if (caught.status === 0) {
          setError('We couldn\u2019t reach the server. Check your connection and try again.')
        } else {
          setError(caught.message)
        }
      } else {
        setError('We couldn\u2019t reissue your recovery codes right now. Please try again.')
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function handleDownload() {
    if (!codes) return
    const { ok } = downloadTextFile(
      'getconnected-recovery-codes.txt',
      formatReissuedCodes(handle, codes),
    )
    push(
      ok
        ? 'Recovery codes downloaded. Keep the file somewhere private.'
        : 'The download was blocked. Copy the codes instead.',
      ok ? undefined : { tone: 'danger' },
    )
  }

  async function handleCopy() {
    if (!codes) return
    const copied = await copyText(codes.join('\n'))
    push(
      copied
        ? 'Recovery codes copied.'
        : 'Couldn\u2019t copy automatically. Select the codes instead.',
      copied ? undefined : { tone: 'danger' },
    )
  }

  return (
    <section className="account__section" aria-labelledby="account-recovery-heading">
      <h3 id="account-recovery-heading">Recovery codes</h3>
      <p>
        A recovery code is the extra proof needed to reset your password. Reissuing replaces every
        old code, so only the new set will work. Confirm your password to continue.
      </p>
      {codes ? (
        <div className="signup__codes" aria-label="Your new one-time recovery codes">
          <div className="signup__between">
            <b>Your new recovery codes</b>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                void handleCopy()
              }}
            >
              <PixelIcon name="copy" size={16} />
              Copy codes
            </button>
          </div>
          <ol className="signup__codes-list">
            {codes.map((code) => (
              <li key={code}>
                <code>{code}</code>
              </li>
            ))}
          </ol>
          <small>
            These codes are shown only now, and your previous codes no longer work. Save them
            somewhere private before you leave this page.
          </small>
          <button type="button" className="btn ghost" onClick={handleDownload}>
            <PixelIcon name="download" size={18} />
            Download codes
          </button>
        </div>
      ) : (
        <form
          className="account__form"
          noValidate
          onSubmit={handleSubmit}
          aria-label="Reissue recovery codes"
        >
          <PasswordField
            id="account-recovery-password"
            label="Confirm your password"
            name="current-password"
            autoComplete="current-password"
            placeholder="Your password"
            maxLength={128}
            value={password}
            error={error ?? undefined}
            disabled={busy}
            onChange={(event) => {
              setPassword(event.target.value)
              setError(null)
            }}
          />
          <button type="submit" className="btn ghost" disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Reissuing\u2026' : 'Regenerate recovery codes'}
          </button>
        </form>
      )}
    </section>
  )
}

/**
 * Truthful interim signed-in status view (`/account`, P07.05).
 *
 * This page reports what the server actually knows about the current
 * session: the member handle or the temporary guest nickname and when it
 * lapses. The dashboard and the settings pages shipped in Phase 08 (signing
 * in now lands on /dashboard); rooms (Phase 12) and the other member
 * destinations are still staged links with their honest notices. Recovery
 * codes can be reissued here after confirming the password.
 */
export function AccountView() {
  const router = useRouter()
  const session = useSessionStore((state) => state.session)
  const status = useSessionStore((state) => state.status)
  const hydrate = useSessionStore((state) => state.hydrate)
  const signOut = useSessionStore((state) => state.signOut)
  const endGuest = useSessionStore((state) => state.endGuest)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  async function handleSignOut() {
    if (busy) return
    setBusy(true)
    try {
      await signOut()
      router.replace('/login?logged-out=1')
    } catch {
      setBusy(false)
      setNotice('We couldn\u2019t log you out. Check your connection and try again.')
    }
  }

  async function handleEndGuest() {
    if (busy) return
    setBusy(true)
    try {
      await endGuest()
      setNotice('Guest session ended. Your nickname is gone.')
    } catch {
      setNotice('We couldn\u2019t end the guest session. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Header>
        <nav className="site-head__side" aria-label="Account">
          <Link className="head-link" href="/" prefetch={prefetchFor('/')}>
            Home
          </Link>
        </nav>
      </Header>
      <main className="signup account" data-ready={mounted ? 'true' : undefined}>
        <div className="account__col">
          {notice ? (
            <div className="signup__alert auth__notice" role="status">
              <small>{notice}</small>
            </div>
          ) : null}

          {!mounted || status === 'idle' || status === 'loading' ? (
            <>
              <div className="signup__heading">
                <h2>Your account</h2>
                <p role="status">{'Checking your session\u2026'}</p>
              </div>
            </>
          ) : session.role === 'member' ? (
            <>
              <div className="signup__heading">
                <h2>{'You\u2019re signed in'}</h2>
                <p>This is your real session on this device.</p>
              </div>
              <section className="flatpanel account__card" aria-label="Member session">
                <Avatar avatarKey={session.user.avatarKey} size={64} />
                <div className="account__who">
                  <b>{session.user.handle}</b>
                  <small>
                    {session.user.nickname}
                    {' \u00b7 '}Member account
                    {session.user.role === 'owner' ? ' \u00b7 Owner' : ''}
                  </small>
                </div>
              </section>
              <p>
                Your dashboard, profile, rooms and settings are open now. Games, chats and the other
                member destinations arrive in later updates; until then this page shows your session
                and lets you reissue recovery codes.
              </p>
              <div className="account__actions">
                <StagedLink className="btn main big" href="/dashboard" staged="dashboard">
                  Open dashboard
                </StagedLink>
                <StagedLink className="btn ghost big" href="/rooms" staged="rooms">
                  Start talking
                </StagedLink>
              </div>
              <RecoveryCodesPanel handle={session.user.handle} />
              <div className="line" />
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => {
                  void handleSignOut()
                }}
              >
                Log out
              </button>
            </>
          ) : session.role === 'guest' ? (
            <>
              <div className="signup__heading">
                <h2>{'You\u2019re here as a guest'}</h2>
                <p>Your nickname is live for this browser session only.</p>
              </div>
              <section className="flatpanel account__card" aria-label="Guest session">
                <span className="tile auth__tile" aria-hidden="true">
                  <PixelIcon name="ghost" size={21.6} />
                </span>
                <div className="account__who">
                  <b>{session.guest.nickname}</b>
                  <small>{`Guest session \u00b7 ends by ${guestExpiry(session.guest.expiresAt)}`}</small>
                </div>
              </section>
              <p>
                Nothing here is saved to an account: no profile, no friends and no message history.
                Create an account to keep your nickname, add friends and unlock profile effects.
              </p>
              <div className="account__actions">
                <StagedLink className="btn main big" href="/rooms" staged="rooms">
                  Choose a room
                </StagedLink>
                <Link className="btn ghost big" href="/signup" prefetch={prefetchFor('/signup')}>
                  Create an account
                </Link>
              </div>
              <div className="line" />
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => {
                  void handleEndGuest()
                }}
              >
                End session
              </button>
            </>
          ) : (
            <>
              <div className="signup__heading">
                <h2>{'You\u2019re not signed in'}</h2>
                <p>Log in to pick up where you left off, or continue with a nickname.</p>
              </div>
              <div className="account__actions">
                <Link className="btn main big" href="/login" prefetch={prefetchFor('/login')}>
                  Log in
                </Link>
                <Link className="btn ghost big" href="/signup" prefetch={prefetchFor('/signup')}>
                  Create an account
                </Link>
                <Link className="btn ghost big" href="/guest" prefetch={prefetchFor('/guest')}>
                  Continue as guest
                </Link>
              </div>
            </>
          )}
        </div>
      </main>
    </>
  )
}
