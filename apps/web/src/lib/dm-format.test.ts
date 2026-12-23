import { describe, expect, it } from 'vitest'
import type { DmConversationSummary } from '@getconnected/contracts'
import {
  INVITE_KIND_OPTIONS,
  dmMetaLine,
  formatClockTime,
  formatDayOnly,
  formatDmDayLabel,
  formatInviteCountdown,
  formatNotificationTime,
  inviteKindLabel,
  inviteKindOption,
  inviteSeatLabel,
  inviteThing,
  localDayOffset,
  sortConversations,
} from './dm-format'

/**
 * Pure display helpers for the private messages and notifications screens
 * (Phase 16, UI16; references 18 and 19).
 */

function localDate(year: number, monthIndex: number, day: number, hour = 12, minute = 0): Date {
  return new Date(year, monthIndex, day, hour, minute, 0, 0)
}

describe('dmMetaLine', () => {
  it('joins the university and gender shorthand with two spaces and a middle dot', () => {
    expect(dmMetaLine({ universityShortName: 'BRACU', gender: 'FEMALE' })).toBe('BRACU  \u00b7  F')
    expect(dmMetaLine({ universityShortName: 'NSU', gender: 'MALE' })).toBe('NSU  \u00b7  M')
  })

  it('falls back to the gender shorthand alone and to an empty string without a member', () => {
    expect(dmMetaLine({ universityShortName: null, gender: 'FEMALE' })).toBe('F')
    expect(dmMetaLine(null)).toBe('')
    expect(dmMetaLine(undefined)).toBe('')
  })
})

describe('timestamps', () => {
  const now = localDate(2026, 11, 21, 20, 41)

  it('formatClockTime renders a 12-hour clock and tolerates garbage', () => {
    const at = localDate(2026, 11, 21, 20, 41).toISOString()
    expect(formatClockTime(at)).toBe('8:41 PM')
    expect(formatClockTime(localDate(2026, 11, 21, 9, 5).toISOString())).toBe('9:05 AM')
    expect(formatClockTime('not-a-date')).toBe('')
  })

  it('localDayOffset counts whole local calendar days', () => {
    expect(localDayOffset(localDate(2026, 11, 21, 0, 5).toISOString(), now)).toBe(0)
    expect(localDayOffset(localDate(2026, 11, 20, 23, 55).toISOString(), now)).toBe(1)
    expect(localDayOffset(localDate(2026, 11, 19, 8, 0).toISOString(), now)).toBe(2)
    expect(localDayOffset('x', now)).toBeNull()
  })

  it('formatDayOnly names today, yesterday, the date and the year when it differs', () => {
    expect(formatDayOnly(localDate(2026, 11, 21, 9, 0).toISOString(), now)).toBe('Today')
    expect(formatDayOnly(localDate(2026, 11, 20, 9, 0).toISOString(), now)).toBe('Yesterday')
    expect(formatDayOnly(localDate(2026, 11, 12, 9, 0).toISOString(), now)).toBe('12 December')
    expect(formatDayOnly(localDate(2025, 11, 12, 9, 0).toISOString(), now)).toBe('12 December 2025')
    expect(formatDayOnly('x', now)).toBe('')
  })

  it('formatDmDayLabel combines the day and the time, as on reference 18', () => {
    expect(formatDmDayLabel(localDate(2026, 11, 21, 20, 41).toISOString(), now)).toBe(
      'Today, 8:41 PM',
    )
    expect(formatDmDayLabel(localDate(2026, 11, 20, 20, 41).toISOString(), now)).toBe(
      'Yesterday, 8:41 PM',
    )
    expect(formatDmDayLabel(localDate(2026, 11, 12, 20, 41).toISOString(), now)).toBe(
      '12 December, 8:41 PM',
    )
    expect(formatDmDayLabel('x', now)).toBe('')
  })

  it('formatNotificationTime follows the reference 19 ladder', () => {
    expect(formatNotificationTime(new Date(now.getTime() - 20_000).toISOString(), now)).toBe(
      'Just now',
    )
    expect(formatNotificationTime(new Date(now.getTime() - 8 * 60_000).toISOString(), now)).toBe(
      '8m ago',
    )
    expect(formatNotificationTime(new Date(now.getTime() - 15 * 60_000).toISOString(), now)).toBe(
      '15m ago',
    )
    expect(formatNotificationTime(new Date(now.getTime() - 60 * 60_000).toISOString(), now)).toBe(
      '1h ago',
    )
    expect(
      formatNotificationTime(new Date(now.getTime() - 2 * 60 * 60_000).toISOString(), now),
    ).toBe('2h ago')
    expect(
      formatNotificationTime(new Date(now.getTime() - 23 * 60 * 60_000).toISOString(), now),
    ).toBe('23h ago')
    expect(
      formatNotificationTime(new Date(now.getTime() - 30 * 60 * 60_000).toISOString(), now),
    ).toBe('Yesterday')
    expect(formatNotificationTime(localDate(2026, 11, 12, 9, 0).toISOString(), now)).toBe('12 Dec')
    expect(formatNotificationTime('x', now)).toBe('')
  })
})

describe('invite wording', () => {
  it('formatInviteCountdown clamps at zero and formats seconds, minutes and mixed values', () => {
    expect(formatInviteCountdown(-5000)).toBe('0s')
    expect(formatInviteCountdown(0)).toBe('0s')
    expect(formatInviteCountdown(400)).toBe('1s')
    expect(formatInviteCountdown(45_000)).toBe('45s')
    expect(formatInviteCountdown(60_000)).toBe('1m')
    expect(formatInviteCountdown(80_000)).toBe('1m 20s')
    expect(formatInviteCountdown(120_000)).toBe('2m')
  })

  it('inviteKindLabel names rooms and games', () => {
    expect(inviteKindLabel({ intent: 'ROOM', roomType: 'duo', gameType: null })).toBe('Duo room')
    expect(inviteKindLabel({ intent: 'ROOM', roomType: 'squad', gameType: null })).toBe(
      'Squad room',
    )
    expect(inviteKindLabel({ intent: 'GAME', roomType: 'duo', gameType: 'CHESS' })).toBe('Chess')
    expect(inviteKindLabel({ intent: 'GAME', roomType: 'squad', gameType: 'LUDO' })).toBe('Ludo')
    // A game invite without a stored game type still gets a safe label.
    expect(inviteKindLabel({ intent: 'GAME', roomType: 'duo', gameType: null })).toBe('Ludo')
  })

  it('inviteThing phrases what the invitation is for', () => {
    expect(inviteThing({ intent: 'ROOM', roomType: 'duo', gameType: null })).toBe('a Duo room')
    expect(inviteThing({ intent: 'ROOM', roomType: 'squad', gameType: null })).toBe('a Squad room')
    expect(inviteThing({ intent: 'GAME', roomType: 'duo', gameType: 'CHESS' })).toBe(
      'a game of Chess',
    )
    expect(inviteThing({ intent: 'GAME', roomType: 'squad', gameType: 'LUDO' })).toBe(
      'a game of Ludo',
    )
  })

  it('inviteSeatLabel words waiting, accepted and declined', () => {
    expect(inviteSeatLabel('PENDING')).toBe('Waiting')
    expect(inviteSeatLabel('ACCEPTED')).toBe('Accepted')
    expect(inviteSeatLabel('DECLINED')).toBe('Declined')
  })

  it('the four builder options map onto exactly one friend for duos and three for squads', () => {
    expect(INVITE_KIND_OPTIONS.map((option) => option.key)).toEqual([
      'duo',
      'chess',
      'squad',
      'ludo',
    ])
    const duo = inviteKindOption('duo')
    expect(duo).toMatchObject({ roomType: 'duo', intent: 'ROOM', gameType: null, seats: 1 })
    const chess = inviteKindOption('chess')
    expect(chess).toMatchObject({ roomType: 'duo', intent: 'GAME', gameType: 'CHESS', seats: 1 })
    const squad = inviteKindOption('squad')
    expect(squad).toMatchObject({ roomType: 'squad', intent: 'ROOM', gameType: null, seats: 3 })
    const ludo = inviteKindOption('ludo')
    expect(ludo).toMatchObject({ roomType: 'squad', intent: 'GAME', gameType: 'LUDO', seats: 3 })
    // Unknown keys fall back to the first (Duo) option rather than undefined.
    expect(inviteKindOption('nope' as never)).toBe(duo)
  })
})

function conversation(ref: string, updatedAt: string): DmConversationSummary {
  return {
    ref,
    other: {
      publicRef: '00000000-0000-4000-8000-000000000161',
      nickname: 'Nadia',
      tag: 'Y82A',
      avatarKey: 'av-02',
      universityShortName: 'BRACU',
      gender: 'FEMALE',
      online: true,
    },
    lastMessage: null,
    unreadCount: 0,
    canSend: true,
    updatedAt,
  }
}

describe('sortConversations', () => {
  it('orders newest activity first without mutating the input', () => {
    const rows = [
      conversation('a', '2026-12-20T10:00:00.000Z'),
      conversation('c', '2026-12-21T09:00:00.000Z'),
      conversation('b', '2026-12-21T10:00:00.000Z'),
    ]
    const frozen = rows.map((row) => row.ref)
    expect(sortConversations(rows).map((row) => row.ref)).toEqual(['b', 'c', 'a'])
    expect(rows.map((row) => row.ref)).toEqual(frozen)
  })
})
