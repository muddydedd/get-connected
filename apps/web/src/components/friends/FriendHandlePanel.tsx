'use client'

import { useState, type FormEvent } from 'react'
import {
  friendMetaLine,
  type FriendLookupResponse,
  type FriendsOverview,
  type ProfileRelationship,
} from '@getconnected/contracts'
import { Avatar } from '@/components/ui/Avatar'
import { TextField } from '@/components/ui/Field'
import { lookupFriendByHandle, sendFriendRequestByHandle } from '@/lib/friends-api'
import { ApiRequestError } from '@/lib/signup-api'
import { useLiveOnline } from '@/stores/connection'
import { useToast } from '@/stores/toast'

export type HandlePanelMode = 'add' | 'search'

export interface FriendHandlePanelProps {
  readonly mode: HandlePanelMode
  readonly onClose: () => void
  readonly onOverview: (overview: FriendsOverview) => void
}

const HANDLE_HINT =
  'Enter the full account ID, including # and the four-character tag (like Name#TAG).'

/** `Name#TAG`-shaped enough to send; the server still validates the exact account. */
function looksComplete(value: string): boolean {
  return /^.{2,20}#[A-Za-z0-9]{4}$/u.test(value)
}

function messageFor(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.status === 400) return HANDLE_HINT
    if (caught.message) return caught.message
  }
  return fallback
}

function relationshipLabel(relationship: ProfileRelationship): string {
  switch (relationship) {
    case 'SELF':
      return 'This is you'
    case 'FRIENDS':
      return 'Already friends'
    case 'REQUEST_SENT':
      return 'Request sent'
    case 'REQUEST_RECEIVED':
      return 'Waiting for your answer under Requests'
    default:
      return ''
  }
}

/**
 * Compact full-handle panel shared by "Add friend" and the search glyph
 * (Phase 10, UI10).
 *
 * - add:    type a complete `Name#TAG`, send the request directly. Crossed
 *           invitations come back as an immediate friendship (the API rule);
 *           every unsuccessful handle gets the same generic answer, so a
 *           blocked member can never be told that a block exists.
 * - search: preview exactly one account first (avatar, university, shared
 *           interests as allowed by their privacy settings) and send from the
 *           preview when the relationship is NONE.
 */
export function FriendHandlePanel({ mode, onClose, onOverview }: FriendHandlePanelProps) {
  const { push } = useToast()
  const [handle, setHandle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<FriendLookupResponse | null>(null)
  // Only accepted friends appear in the scoped status list, so a stranger's
  // preview always falls back to the server-loaded presence.
  const previewLive = useLiveOnline(
    preview?.member.publicRef,
    preview?.member.presence === 'ONLINE',
  )

  async function send(target: string): Promise<boolean> {
    try {
      const result = await sendFriendRequestByHandle(target)
      onOverview(result.overview)
      push(
        result.outcome === 'ACCEPTED'
          ? 'You\u2019re now friends \u2014 they had already sent you a request.'
          : `Friend request sent to ${target}.`,
      )
      return true
    } catch (caught) {
      setError(
        messageFor(caught, 'We couldn\u2019t send that request right now. Please try again.'),
      )
      return false
    }
  }

  async function submitAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const value = handle.trim()
    if (!looksComplete(value)) {
      setError(HANDLE_HINT)
      return
    }
    setBusy(true)
    setError(null)
    const sent = await send(value)
    setBusy(false)
    if (sent) onClose()
  }

  async function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const value = handle.trim()
    if (!looksComplete(value)) {
      setError(HANDLE_HINT)
      setPreview(null)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const found = await lookupFriendByHandle(value)
      setPreview(found)
    } catch (caught) {
      setPreview(null)
      setError(messageFor(caught, 'We couldn\u2019t search right now. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function sendFromPreview() {
    if (busy || !preview) return
    const target = `${preview.member.nickname}#${preview.member.tag}`
    setBusy(true)
    setError(null)
    const sent = await send(target)
    setBusy(false)
    if (sent) {
      setPreview((current) =>
        current
          ? {
              ...current,
              relationship: current.relationship === 'NONE' ? 'REQUEST_SENT' : current.relationship,
            }
          : current,
      )
    }
  }

  const isAdd = mode === 'add'
  return (
    <section
      id="friends-panel"
      className="friends-panel"
      aria-label={isAdd ? 'Add friend by account ID' : 'Search by account ID'}
      data-panel={mode}
    >
      <form className="friends-panel__form" onSubmit={isAdd ? submitAdd : submitSearch} noValidate>
        <TextField
          containerClassName="friends-panel__field"
          label="Account ID"
          hideLabel
          name="handle"
          placeholder="Name#TAG"
          hint="Full account ID, including # and the four-character tag."
          error={error ?? undefined}
          value={handle}
          onChange={(event) => setHandle(event.target.value)}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={40}
        />
        <div className="friends-panel__buttons">
          <button type="submit" className="btn main sm" disabled={busy}>
            {busy
              ? isAdd
                ? 'Sending\u2026'
                : 'Checking\u2026'
              : isAdd
                ? 'Send request'
                : 'Search'}
          </button>
          <button type="button" className="btn ghost sm" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
      {preview ? (
        <div className="friends-preview" data-relationship={preview.relationship}>
          {preview.relationship === 'FRIENDS' || preview.relationship === 'REQUEST_SENT' ? (
            <p className="friends-preview__note" role="status">
              {preview.relationship === 'REQUEST_SENT' && handle.trim() !== ''
                ? `Request sent to ${preview.member.nickname}#${preview.member.tag}.`
                : relationshipLabel(preview.relationship)}
            </p>
          ) : null}
          <div className="friends-preview__row">
            <Avatar avatarKey={preview.member.avatarKey} size={45} live={previewLive} />
            <div className="friends-row__who">
              <b>
                {preview.member.nickname}
                <span className="mut friends-row__tag">{`#${preview.member.tag}`}</span>
              </b>
              <small className="friends-row__meta">
                {friendMetaLine(preview.member, preview.sharedInterests)}
              </small>
            </div>
            <div className="u-grow" />
            {preview.relationship === 'NONE' ? (
              <button
                type="button"
                className="btn ghost sm"
                disabled={busy}
                onClick={() => {
                  void sendFromPreview()
                }}
              >
                Send request
              </button>
            ) : (
              <small>{relationshipLabel(preview.relationship)}</small>
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
}
