'use client'

import { useLiveOnline } from '@/stores/connection'
import { Avatar, type AvatarProps } from './Avatar'

export interface FriendAvatarProps extends AvatarProps {
  /** Public ref used to look up the live scoped friend status. */
  publicRef: string | null | undefined
}

/**
 * Avatar with a live friend-status dot (Phase 11, UI11). Shows the realtime
 * scoped status when the connection provider has one for this member and
 * falls back to the server-loaded presence otherwise (guests/anonymous never
 * receive friend statuses, so they always see the server-loaded value).
 */
export function FriendAvatar({ publicRef, live = false, ...rest }: FriendAvatarProps) {
  const online = useLiveOnline(publicRef, live)
  return <Avatar {...rest} live={online} />
}
