import type { RoomEndedEvent, RoomMember, RoomType } from '@getconnected/contracts'

/**
 * Display helpers for live rooms (Phase 14, P14.02).
 *
 * Members are shown as `Nadia#Y82A` with their university shorthand and
 * gender shorthand (`Nadia · BRACU · F`) where the room data carries them.
 * Guests only ever show their nickname and the word "Guest": they have no
 * tag, university, department or presence to share.
 */

/** Stable in-room identity key for a member view (`m:<publicRef>` / `g:<guestId>`). */
export function roomMemberKey(member: RoomMember): string {
  return member.kind === 'member' ? `m:${member.publicRef}` : `g:${member.guestId}`
}

/** Full account id for members (`Nadia#Y82A`); guests only their nickname. */
export function roomMemberHandle(member: RoomMember): string {
  if (member.kind === 'guest') return member.nickname
  return member.tag ? `${member.nickname}#${member.tag}` : member.nickname
}

/** Compact chat label above a Squad bubble: `Nadia · BRACU · F` or `Rafi · Guest`. */
export function roomMemberLabel(member: RoomMember): string {
  if (member.kind === 'guest') return `${member.nickname} \u00b7 Guest`
  const parts = [member.nickname]
  if (member.university) parts.push(member.university)
  if (member.gender) parts.push(member.gender)
  return parts.join(' \u00b7 ')
}

/** Avatar key used to draw a participant: guests get the neutral fallback. */
export function roomMemberAvatar(member: RoomMember): string {
  return member.kind === 'member' ? member.avatarKey : 'av-01'
}

/** Academic labels for the participant sheet (empty for guests). */
export function roomMemberAcademics(member: RoomMember): string[] {
  if (member.kind === 'guest') return []
  const labels: string[] = []
  if (member.university) labels.push(member.university)
  if (member.department) labels.push(member.department)
  if (member.gender) labels.push(member.gender === 'F' ? 'Female' : 'Male')
  return labels
}

/**
 * Presence line for the participant sheet. Presence is only shown when the
 * member shares it (Phase 08 setting); guests never expose presence.
 */
export function roomMemberPresence(member: RoomMember): string {
  if (member.kind === 'guest') return 'Guest \u00b7 visiting'
  return member.showPresence === false ? 'Presence hidden' : 'In this room'
}

/** Heading for the room header: `Squad` / `Duo`. */
export function roomTitle(roomType: RoomType): string {
  return roomType === 'duo' ? 'Duo' : 'Squad'
}

/** Number of connected members shown under the group name. */
export function roomConnectedLabel(count: number): string {
  return `${count} connected`
}

/**
 * Second line of a participant row: presence first (only when the member
 * shares it), then the compact academic label. Guests get exactly "Guest".
 */
export function roomMemberSubline(member: RoomMember): string {
  if (member.kind === 'guest') return 'Guest'
  const parts: string[] = []
  parts.push(member.showPresence === false ? 'Presence hidden' : 'Online')
  if (member.university) parts.push(member.university)
  if (member.gender) parts.push(member.gender)
  return parts.join(' \u00b7 ')
}

/**
 * Plain-language explanation under a failed draft. The failed text never left
 * this tab, so nothing here claims it was delivered.
 */
export function roomSendErrorCopy(code: string | undefined): string {
  switch (code) {
    case 'MESSAGE_BLOCKED':
      return 'Not sent \u2014 it broke the room rules. Only you can see this draft.'
    case 'PENALTY_ACTIVE':
      return 'Not sent \u2014 chat is paused for now.'
    case 'SPAM_THROTTLED':
      return 'Not sent \u2014 slow down a little, then retry.'
    case 'MODERATION_UNAVAILABLE':
      return 'Not sent \u2014 chat is paused until the safety check answers.'
    case 'ROOM_UNAVAILABLE':
      return 'Not sent \u2014 this room is no longer open.'
    case 'VALIDATION_ERROR':
      return 'Not sent \u2014 this message could not be accepted.'
    default:
      return 'Not sent \u2014 the connection dropped. Retry when you are back.'
  }
}

/** Heading for the fresh-search panel after a room ends. */
export function roomRematchLabel(roomType: RoomType | null | undefined): string {
  return roomType === 'duo' ? 'Find another Duo' : 'Find another room'
}

/** Title and body for the after-room panel; depends on why the room ended. */
export function roomEndedCopy(
  event: RoomEndedEvent,
  self: RoomMember | null,
): {
  readonly title: string
  readonly body: string
  readonly detail: string
} {
  const bySelf =
    event.by !== null &&
    self !== null &&
    event.by.kind === self.kind &&
    (event.by.kind === 'member' && self.kind === 'member'
      ? event.by.publicRef === self.publicRef
      : event.by.kind === 'guest' && self.kind === 'guest'
        ? event.by.guestId === self.guestId
        : false)
  switch (event.reason) {
    case 'left':
      return bySelf
        ? {
            title: 'You left the room',
            body: 'The room has ended for everyone. Nobody was left waiting in a half-empty room.',
            detail: 'Start a fresh search whenever you are ready.',
          }
        : {
            title: `${event.by?.nickname ?? 'A participant'} left the room`,
            body: 'The room has ended for everyone. Nobody was left waiting in a half-empty room.',
            detail: 'Start a fresh search whenever you are ready.',
          }
    case 'penalty':
      return {
        title: 'Room closed',
        body: 'The room ended because of a moderation penalty.',
        detail: 'You can start a fresh search whenever you are ready.',
      }
    case 'blocked':
      return bySelf
        ? {
            title: 'You blocked a participant',
            body: 'The room ended for everyone so you no longer share a space with them.',
            detail: 'You can start a fresh search whenever you are ready.',
          }
        : {
            title: 'Room closed',
            body: 'The room ended because a participant blocked someone or was blocked.',
            detail: 'You can start a fresh search whenever you are ready.',
          }
    case 'timeout':
      return {
        title: 'Room closed',
        body: 'A participant did not reconnect in time, so the room has ended instead of holding a seat they may never return to.',
        detail: 'You can start a fresh search whenever you are ready.',
      }
    default:
      return {
        title: 'Room closed',
        body: 'This room has ended.',
        detail: 'You can start a fresh search whenever you are ready.',
      }
  }
}
