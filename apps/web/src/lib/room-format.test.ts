import { describe, expect, it } from 'vitest'
import type { RoomEndedEvent, RoomMember } from '@getconnected/contracts'
import {
  roomConnectedLabel,
  roomEndedCopy,
  roomMemberAcademics,
  roomMemberAvatar,
  roomMemberHandle,
  roomMemberKey,
  roomMemberLabel,
  roomMemberPresence,
  roomMemberSubline,
  roomRematchLabel,
  roomSendErrorCopy,
  roomTitle,
} from './room-format'

/**
 * Room display helpers (Phase 14, P14.02).
 *
 * Members show `Nadia#Y82A`, their university shorthand and gender shorthand
 * (`Nadia · BRACU · F`) and only the academic fields they actually carry.
 * Guests are shown as their nickname plus the word "Guest" and nothing else:
 * no tag, university, department or presence is ever invented.
 */

const NADIA: RoomMember = {
  kind: 'member',
  publicRef: 'm-nadia',
  nickname: 'Nadia',
  avatarKey: 'av-02',
  tag: 'Y82A',
  university: 'BRACU',
  gender: 'F',
  department: 'BBA',
  showPresence: true,
}

const RAFI: RoomMember = {
  kind: 'member',
  publicRef: 'm-rafi',
  nickname: 'Rafi',
  avatarKey: 'av-03',
  tag: '7K2M',
  university: null,
  gender: null,
  department: null,
  showPresence: false,
}

const GUEST: RoomMember = { kind: 'guest', guestId: 'g-1', nickname: 'NightOwl' }

describe('room member identity helpers (P14.02)', () => {
  it('keys members by publicRef and guests by guestId', () => {
    expect(roomMemberKey(NADIA)).toBe('m:m-nadia')
    expect(roomMemberKey(GUEST)).toBe('g:g-1')
  })

  it('shows the full nickname#TAG for members and only the nickname for guests', () => {
    expect(roomMemberHandle(NADIA)).toBe('Nadia#Y82A')
    expect(roomMemberHandle(GUEST)).toBe('NightOwl')
    // A member view without the optional tag never gets a made-up one.
    const { tag: _tag, ...withoutTag } = NADIA as Extract<RoomMember, { kind: 'member' }>
    void _tag
    expect(roomMemberHandle(withoutTag)).toBe('Nadia')
  })

  it('builds the compact label with university and gender shorthand', () => {
    expect(roomMemberLabel(NADIA)).toBe('Nadia \u00b7 BRACU \u00b7 F')
    expect(roomMemberLabel(RAFI)).toBe('Rafi')
    expect(roomMemberLabel(GUEST)).toBe('NightOwl \u00b7 Guest')
  })

  it('never gives a guest a member avatar key', () => {
    expect(roomMemberAvatar(NADIA)).toBe('av-02')
    expect(roomMemberAvatar(GUEST)).toBe('av-01')
  })

  it('lists academics only from shared fields', () => {
    expect(roomMemberAcademics(NADIA)).toEqual(['BRACU', 'BBA', 'Female'])
    expect(roomMemberAcademics(RAFI)).toEqual([])
    expect(roomMemberAcademics(GUEST)).toEqual([])
  })

  it('respects the presence-sharing setting and hides presence for guests', () => {
    expect(roomMemberPresence(NADIA)).toBe('In this room')
    expect(roomMemberPresence(RAFI)).toBe('Presence hidden')
    expect(roomMemberPresence(GUEST)).toBe('Guest \u00b7 visiting')
    expect(roomMemberSubline(NADIA)).toBe('Online \u00b7 BRACU \u00b7 F')
    expect(roomMemberSubline(RAFI)).toBe('Presence hidden')
    expect(roomMemberSubline(GUEST)).toBe('Guest')
  })

  it('titles the two room types and counts the group', () => {
    expect(roomTitle('duo')).toBe('Duo')
    expect(roomTitle('squad')).toBe('Squad')
    expect(roomConnectedLabel(4)).toBe('4 connected')
    expect(roomRematchLabel('duo')).toBe('Find another Duo')
    expect(roomRematchLabel('squad')).toBe('Find another room')
    expect(roomRematchLabel(null)).toBe('Find another room')
  })
})

describe('failed draft copy (P14.03)', () => {
  it('explains every refusal code in plain language', () => {
    expect(roomSendErrorCopy('MESSAGE_BLOCKED')).toContain('broke the room rules')
    expect(roomSendErrorCopy('PENALTY_ACTIVE')).toContain('paused')
    expect(roomSendErrorCopy('SPAM_THROTTLED')).toContain('slow down')
    expect(roomSendErrorCopy('MODERATION_UNAVAILABLE')).toContain('safety check')
    expect(roomSendErrorCopy('ROOM_UNAVAILABLE')).toContain('no longer open')
    expect(roomSendErrorCopy('VALIDATION_ERROR')).toContain('could not be accepted')
    expect(roomSendErrorCopy(undefined)).toContain('connection dropped')
    // Nothing claims the rejected text was delivered.
    for (const code of ['MESSAGE_BLOCKED', 'UNAVAILABLE', undefined]) {
      expect(roomSendErrorCopy(code)).toMatch(/^Not sent/)
    }
  })
})

describe('after-room copy (P14.05)', () => {
  const self: RoomMember = { kind: 'guest', guestId: 'g-self', nickname: 'Tiger' }
  const other: RoomMember = { kind: 'guest', guestId: 'g-other', nickname: 'NightOwl' }
  const at = '2026-12-21T10:05:00.000Z'

  function ended(overrides: Partial<RoomEndedEvent>): RoomEndedEvent {
    return { roomId: 'room-1', reason: 'left', at, by: other, ...overrides }
  }

  it('says who left, with a fresh-search hint in every case', () => {
    expect(roomEndedCopy(ended({}), self).title).toBe('NightOwl left the room')
    expect(roomEndedCopy(ended({ by: self }), self).title).toBe('You left the room')
    for (const reason of ['left', 'penalty', 'blocked', 'timeout', 'closed'] as const) {
      const copy = roomEndedCopy(ended({ reason, by: null }), self)
      expect(copy.title.length).toBeGreaterThan(0)
      expect(copy.detail).toContain('fresh search')
    }
  })

  it('distinguishes a block made by you from one made by someone else', () => {
    expect(roomEndedCopy(ended({ reason: 'blocked', by: self }), self).title).toBe(
      'You blocked a participant',
    )
    expect(roomEndedCopy(ended({ reason: 'blocked', by: other }), self).title).toBe('Room closed')
  })

  it('never blames a person for a timeout', () => {
    const copy = roomEndedCopy(ended({ reason: 'timeout', by: null }), self)
    expect(copy.title).toBe('Room closed')
    expect(copy.body).toContain('did not reconnect in time')
  })
})
