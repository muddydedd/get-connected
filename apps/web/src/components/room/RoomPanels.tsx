'use client'

import type { KeyboardEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import { LIFELINES_MAX, type RoomMember, type RoomSnapshot } from '@getconnected/contracts'
import { PixelIcon, type IconName } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import {
  SOUND_CATEGORIES,
  setCategorySound,
  useSoundPrefs,
  type SoundCategory,
} from '@/lib/room-sound'
import {
  roomMemberAvatar,
  roomMemberHandle,
  roomMemberKey,
  roomMemberPresence,
  roomMemberSubline,
} from '@/lib/room-format'
import { remainingFromDeadline, useModerationStore } from '@/stores/moderation'

/**
 * Secondary surfaces of a live room (Phase 14, UI14/P14.01/P14.02).
 *
 * Everything here renders inside an accessible Drawer/Dialog owned by
 * RoomLive, so nothing is on screen at rest. The participant list and sheet
 * show only the safe member view the server sent: members expose their
 * `nickname#TAG`, presence (only when they share it) and academic labels;
 * guests show their nickname and the word "Guest" and nothing else.
 */

// ------------------------------------------------------------ overflow menu

export interface RoomMenuItem {
  readonly key: string
  readonly label: string
  readonly icon: IconName
}

export function RoomOverflowMenu({
  items,
  onSelect,
}: {
  items: readonly RoomMenuItem[]
  onSelect: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    itemRefs.current[0]?.focus()
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function close(returnFocus: boolean) {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  function choose(key: string) {
    close(true)
    onSelect(key)
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const nodes = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null)
    if (nodes.length === 0) return
    const index = nodes.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      nodes[(index + 1) % nodes.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      nodes[(index - 1 + nodes.length) % nodes.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      nodes[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      nodes[nodes.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div className="room-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="rail__link room-menu__trigger"
        aria-label="More room options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <PixelIcon name="more" size={21} />
      </button>
      {open ? (
        <div
          className="room-menu__panel"
          role="menu"
          aria-label="Room options"
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <button
              key={item.key}
              ref={(element) => {
                itemRefs.current[index] = element
              }}
              type="button"
              role="menuitem"
              className="room-menu__item"
              onClick={() => choose(item.key)}
            >
              <PixelIcon name={item.icon} size={15} />
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

// --------------------------------------------------------- participant list

export function RoomParticipantList({
  room,
  self,
  onSelect,
}: {
  room: RoomSnapshot
  self: RoomMember | null
  onSelect: (member: RoomMember) => void
}) {
  const selfKey = self ? roomMemberKey(self) : null
  return (
    <ul className="room-members">
      {room.members.map((member) => {
        const key = roomMemberKey(member)
        const isSelf = key === selfKey
        return (
          <li key={key}>
            <button
              type="button"
              className="room-member"
              data-member-key={key}
              onClick={() => onSelect(member)}
            >
              <Avatar
                avatarKey={roomMemberAvatar(member)}
                size={36}
                live={member.kind === 'member' && member.showPresence !== false}
              />
              <span className="room-member__text">
                <b>{roomMemberHandle(member)}</b>
                <small>{roomMemberSubline(member)}</small>
              </span>
              {isSelf ? <span className="room-member__you">You</span> : null}
              <PixelIcon name="chevronRight" size={14} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

// -------------------------------------------------------- participant sheet

export interface RoomParticipantActions {
  readonly viewProfile: (target: RoomMember) => void
  readonly addFriend: (target: RoomMember) => void
  readonly block: (target: RoomMember) => void
  readonly report: (target: RoomMember) => void
  readonly leaveRoom: () => void
  readonly nextMatch: () => void
}

export interface ActionFeedback {
  readonly tone: 'ok' | 'danger'
  readonly text: string
}

export function RoomParticipantSheet({
  target,
  self,
  busy,
  feedback,
  actions,
}: {
  target: RoomMember
  self: RoomMember | null
  busy: boolean
  feedback: ActionFeedback | null
  actions: RoomParticipantActions
}) {
  const isSelf = self !== null && roomMemberKey(self) === roomMemberKey(target)
  const member = target.kind === 'member'

  return (
    <div className="room-sheet" data-participant-sheet="true">
      <div className="room-sheet__person">
        <Avatar
          avatarKey={roomMemberAvatar(target)}
          size={56}
          live={member && target.showPresence !== false}
          label={roomMemberHandle(target)}
        />
        <div className="room-sheet__who">
          <b data-participant-handle="true">{roomMemberHandle(target)}</b>
          <small>{member ? roomMemberPresence(target) : 'Guest'}</small>
        </div>
      </div>

      {member ? (
        <>
          <dl className="room-sheet__facts">
            <div>
              <dt>Account ID</dt>
              <dd>{roomMemberHandle(target)}</dd>
            </div>
            <div>
              <dt>Presence</dt>
              <dd>{roomMemberPresence(target)}</dd>
            </div>
            <div>
              <dt>University</dt>
              <dd>{target.university ?? 'Not shared'}</dd>
            </div>
            <div>
              <dt>Department</dt>
              <dd>{target.department ?? 'Not shared'}</dd>
            </div>
          </dl>
          <p className="room-sheet__note mut">
            Only what a member chooses to share appears here. Department, university and presence
            stay hidden when they are not shared.
          </p>
        </>
      ) : (
        <p className="room-sheet__note mut">
          Guests do not have a profile, account ID or saved history. Only the nickname and
          &ldquo;Guest&rdquo; are shown.
        </p>
      )}

      {isSelf ? (
        <p className="room-sheet__note mut">This is you in this room.</p>
      ) : (
        <div className="room-sheet__actions">
          {member ? (
            <>
              <button
                type="button"
                className="btn ghost wide"
                onClick={() => actions.viewProfile(target)}
              >
                <PixelIcon name="person" size={15} />
                View profile
              </button>
              <button
                type="button"
                className="btn ghost wide"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => actions.addFriend(target)}
              >
                <PixelIcon name="personPlus" size={15} />
                {busy ? 'Sending\u2026' : 'Add friend'}
              </button>
              <button
                type="button"
                className="btn ghost wide room-sheet__danger"
                disabled={busy}
                onClick={() => actions.block(target)}
              >
                <PixelIcon name="shield" size={15} />
                Block
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="btn ghost wide"
            data-participant-action="report"
            disabled={busy}
            onClick={() => actions.report(target)}
          >
            <PixelIcon name="feedback" size={15} />
            Report
          </button>
        </div>
      )}

      {feedback ? (
        <p
          role={feedback.tone === 'danger' ? 'alert' : 'status'}
          className={
            feedback.tone === 'danger' ? 'room-sheet__feedback red' : 'room-sheet__feedback'
          }
        >
          {feedback.text}
        </p>
      ) : null}

      <div className="line" />
      <div className="room-sheet__actions">
        {!isSelf ? (
          <button type="button" className="btn ghost wide" onClick={actions.nextMatch}>
            <PixelIcon name="retry" size={15} />
            Next match
          </button>
        ) : null}
        <button type="button" className="btn ghost wide" onClick={actions.leaveRoom}>
          Leave room
        </button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------- small panels

/** Current lifelines for this browser tab, as last reported by the server. */
export function RoomLifelinesPanel() {
  const state = useModerationStore((store) => store.state)
  const deadlineMs = useModerationStore((store) => store.deadlineMs)
  const unavailable = useModerationStore((store) => store.unavailable)

  const paused =
    state?.penalty != null &&
    remainingFromDeadline(deadlineMs, Date.now(), state.penalty.penaltySeconds) > 0
  const lifelines = state ? (paused ? 0 : state.lifelinesRemaining) : null

  return (
    <div className="room-lives" data-room-lives="true">
      {lifelines === null ? (
        <p className="mut" role="status">
          {unavailable
            ? 'Lifelines are unavailable right now. Chat stays paused until the service answers.'
            : 'Checking your lifelines\u2026'}
        </p>
      ) : (
        <>
          <div className="room-lives__hearts" aria-hidden="true">
            {Array.from({ length: LIFELINES_MAX }, (_, index) => (
              <svg
                key={index}
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill={index < lifelines ? 'var(--accent)' : 'var(--line)'}
                xmlns="http://www.w3.org/2000/svg"
              >
                <path d="M12 22h-2v-2h2v2Zm-2-2H8v-2h2v2Zm4 0h-2v-2h2v2ZM8 18H6v-2h2v2Zm6 0h-2v-2h2v2Zm4 0h-2v-2h2v2ZM6 16H4v-2h2v2Zm8 0h-2v-2h2v2Zm6 0h-2v-2h2v2ZM4 14H2V8h2v6Zm10 0h-2v-2h2v2ZM20 14h-2V8h2v6ZM15 10h-2V8h2v2ZM6 8H4V6h2v2Zm2-2H6V4h2v2Zm4 0H8V4h4v2Zm4 0h-2V4h2v2Zm2 2h-2V6h2v2Z" />
              </svg>
            ))}
          </div>
          <p>
            <b>
              {lifelines} of {LIFELINES_MAX} lifelines remaining
            </b>
          </p>
          <p className="mut">
            {paused
              ? 'Chat is paused for you until the countdown ends. Blocked messages are never shown to anyone else.'
              : 'Every confirmed violation blocks that message and uses one lifeline. The fifth violation pauses chat for 10 minutes.'}
          </p>
        </>
      )}
    </div>
  )
}

/**
 * Sound preferences (Phase 14 P14.03; extended in Phase 17 P17.04).
 *
 * One global toggle (mirrored by the header Sound button and the `M` key)
 * plus one persisted mute per cue category: match found, messages,
 * notifications, dice, token moves, captures, chess moves, check and victory.
 * Every control is a native checkbox, so Space/Enter toggle it from the
 * keyboard; the global toggle is the first `.room-toggle` in the panel.
 */
export function RoomSoundPanel({
  soundOn,
  onChange,
}: {
  soundOn: boolean
  onChange: (on: boolean) => void
}) {
  const prefs = useSoundPrefs()
  return (
    <div className="room-sound">
      <label className="room-toggle">
        <input
          type="checkbox"
          checked={soundOn}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="room-toggle__track" aria-hidden="true">
          <span className="room-toggle__thumb" />
        </span>
        <span className="room-toggle__text">
          <b>Room sounds</b>
          <small>{soundOn ? 'On' : 'Muted'}</small>
        </span>
      </label>
      <p className="mut">
        When on, a soft cue plays for match found, new messages, invitations, dice, moves, captures,
        check and victory. Sounds only start after your first click or key press, and each cue plays
        once even after a reconnect. Messages are still announced on screen either way. Shortcut:
        press M to mute or unmute while you are in a room.
      </p>
      <fieldset className="sound-cats" disabled={!prefs.global}>
        <legend>Sound categories</legend>
        <ul className="sound-cats__list">
          {SOUND_CATEGORIES.map((info) => {
            const on = prefs.categories[info.key]
            return (
              <li key={info.key} className="sound-cats__row" data-sound-category={info.key}>
                <label className="sound-cat">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(event) =>
                      setCategorySound(info.key as SoundCategory, event.target.checked)
                    }
                  />
                  <span className="sound-cat__box" aria-hidden="true">
                    <PixelIcon name="check" size={13} />
                  </span>
                  <span className="sound-cat__text">
                    <b>{info.label}</b>
                    <small>{info.hint}</small>
                  </span>
                  <small className="sound-cat__state">{on ? 'On' : 'Muted'}</small>
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>
      {!prefs.global ? (
        <p className="mut" role="status">
          All sounds are muted. Turn Room sounds on to choose categories.
        </p>
      ) : null}
    </div>
  )
}
