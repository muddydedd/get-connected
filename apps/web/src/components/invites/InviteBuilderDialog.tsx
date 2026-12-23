'use client'

import { useEffect, useId, useState } from 'react'
import type { MemberBadge, RoomInviteView } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { INVITE_KIND_OPTIONS, inviteKindOption, type InviteKind } from '@/lib/dm-format'
import { createInvite } from '@/lib/invites-api'
import { ApiRequestError } from '@/lib/signup-api'
import { useToast } from '@/stores/toast'

/**
 * Invite builder (Phase 16, UI16; P16.04/P16.05).
 *
 * The single place a member starts a private room invitation. Duo (or a game
 * of Chess) needs exactly one accepted friend; Squad (or Ludo) needs exactly
 * three. Only the caller's accepted friends are offered, the needed number of
 * seats is enforced here and again by the server, and the same
 * `POST /api/invites` path carries `intent: 'GAME'` invitations so Phase 17
 * games reuse these private rooms without a second pipeline. Nothing is ever
 * filled with a stranger: every seat must be accepted by a friend.
 */
export interface InviteBuilderDialogProps {
  /** Friends that may be picked (the caller's accepted friends). */
  readonly candidates: readonly MemberBadge[]
  /** Friends picked already (for example the row or chat the dialog opened from). */
  readonly presetRefs?: readonly string[]
  /** DIRECT conversation the invitation was sent from, when any. */
  readonly conversationRef?: string | null
  /** Kind highlighted first (defaults to Duo room). */
  readonly initialKind?: InviteKind
  /** Locks the kind choices (the chat header only offers the pair options). */
  readonly lockKind?: boolean
  readonly onClose: () => void
  readonly onCreated?: (invite: RoomInviteView) => void
}

function errorCopy(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

export function InviteBuilderDialog({
  candidates,
  presetRefs = [],
  conversationRef = null,
  initialKind = 'duo',
  lockKind = false,
  onClose,
  onCreated,
}: InviteBuilderDialogProps) {
  const { push } = useToast()
  const optionLabelId = useId()
  const [kind, setKind] = useState<InviteKind>(initialKind)
  const option = inviteKindOption(kind)
  const candidateRefs = candidates.map((member) => member.publicRef)
  const candidateKey = candidateRefs.join('|')

  function initialSelection(forKind: InviteKind): string[] {
    const needed = inviteKindOption(forKind).seats
    const allowed = new Set(candidateRefs)
    const picked: string[] = []
    for (const ref of presetRefs) {
      if (allowed.has(ref) && !picked.includes(ref) && picked.length < needed) picked.push(ref)
    }
    return picked
  }

  const [selected, setSelected] = useState<readonly string[]>(() => initialSelection(kind))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [triedSubmit, setTriedSubmit] = useState(false)

  // If the candidate list itself changes (for example a friend was removed in
  // another tab), drop selections that are no longer offered.
  useEffect(() => {
    const allowed = new Set(candidateKey ? candidateKey.split('|') : [])
    setSelected((current) => {
      const next = current.filter((ref) => allowed.has(ref))
      return next.length === current.length ? current : next
    })
  }, [candidateKey])

  function chooseKind(next: InviteKind) {
    if (lockKind) return
    const needed = inviteKindOption(next).seats
    setKind(next)
    setError(null)
    setSelected((current) => {
      const allowed = new Set(candidateRefs)
      const base = current.filter((ref) => allowed.has(ref))
      if (base.length >= needed) return base.slice(0, needed)
      for (const ref of presetRefs) {
        if (base.length >= needed) break
        if (allowed.has(ref) && !base.includes(ref)) base.push(ref)
      }
      return base
    })
  }

  function toggle(ref: string) {
    setError(null)
    setSelected((current) => {
      if (current.includes(ref)) return current.filter((item) => item !== ref)
      if (current.length >= option.seats) return current
      return [...current, ref]
    })
  }

  const full = selected.length === option.seats

  async function submit() {
    if (busy) return
    setTriedSubmit(true)
    if (!full) return
    setBusy(true)
    setError(null)
    try {
      const result = await createInvite({
        inviteeRefs: [...selected],
        roomType: option.roomType,
        intent: option.intent,
        ...(option.gameType ? { gameType: option.gameType } : {}),
        ...(conversationRef ? { conversationRef } : {}),
      })
      const names = result.invite.seats
        .filter((seat) => seat.status === 'PENDING')
        .map((seat) => seat.member.nickname)
      push(
        option.seats === 1
          ? `Invited ${names[0] ?? 'your friend'}.`
          : `Invited ${names.join(', ')}. The room forms when everyone accepts.`,
      )
      onCreated?.(result.invite)
    } catch (caught) {
      const message = errorCopy(caught, 'We couldn\u2019t send that invitation just now.')
      setError(message)
      push(message, { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const heading =
    option.intent === 'GAME'
      ? `Invite to play ${option.gameType === 'CHESS' ? 'Chess' : 'Ludo'}`
      : `Invite to a ${option.label}`
  const neededCopy =
    option.seats === 1
      ? 'Pick one accepted friend. The private Duo room opens as soon as they accept.'
      : 'Pick three accepted friends. The private Squad room opens only when all three accept \u2014 no seat is ever filled by a stranger.'

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose()
      }}
      title={heading}
      description={neededCopy}
      chromeLabel="invite"
      chromeIcon="games"
      footer={
        <div className="u-row u-wrap">
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn main"
            disabled={busy || !full}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
          >
            {busy ? 'Sending\u2026' : 'Send invitation'}
            <PixelIcon name="send" size={15} />
          </button>
        </div>
      }
    >
      <div className="u-col invite-builder" style={{ gap: 16 }}>
        {!lockKind ? (
          <div className="u-col" style={{ gap: 8 }}>
            <small id={optionLabelId}>Invitation type</small>
            <div
              className="u-row u-wrap invite-builder__kinds"
              role="group"
              aria-labelledby={optionLabelId}
            >
              {INVITE_KIND_OPTIONS.map((item) => {
                const disabled = item.seats > candidates.length && item.key !== kind
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={
                      item.key === kind
                        ? 'tag sel invite-builder__kind'
                        : 'tag invite-builder__kind'
                    }
                    aria-pressed={item.key === kind}
                    disabled={busy || disabled}
                    onClick={() => chooseKind(item.key)}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
        <div className="u-col" style={{ gap: 8 }}>
          <small>
            {selected.length} of {option.seats} {option.seats === 1 ? 'friend' : 'friends'} picked
          </small>
          {candidates.length === 0 ? (
            <p className="mut">
              You have no accepted friends to invite yet. Send a friend request first.
            </p>
          ) : (
            <div className="u-col invite-builder__list" role="group" aria-label="Accepted friends">
              {candidates.map((member) => {
                const checked = selected.includes(member.publicRef)
                const blockedByLimit = !checked && full
                return (
                  <button
                    key={member.publicRef}
                    type="button"
                    className="u-row invite-builder__friend"
                    aria-pressed={checked}
                    disabled={busy || blockedByLimit}
                    data-checked={checked ? 'true' : undefined}
                    onClick={() => toggle(member.publicRef)}
                  >
                    <Avatar avatarKey={member.avatarKey} size={34} />
                    <b>
                      {member.nickname}
                      <span className="mut invite-dialog__tag">{`#${member.tag}`}</span>
                    </b>
                    <div className="u-grow" />
                    <PixelIcon name={checked ? 'checkboxCheck' : 'checkbox'} size={18} />
                  </button>
                )
              })}
            </div>
          )}
        </div>
        {error ? (
          <p className="field__error" role="alert">
            {error}
          </p>
        ) : triedSubmit && !full ? (
          <p className="mut" role="status">
            {option.seats === 1
              ? 'Pick one friend before sending.'
              : 'Pick three friends before sending.'}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
