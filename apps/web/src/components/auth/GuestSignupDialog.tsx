'use client'

import Link from 'next/link'
import { AvatarStack } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import { useGateStore } from '@/stores/gate'

/**
 * Reference 49 uses the kitty portrait, the first anime cell and the mascot
 * at sheet position 66.67% 33.33% (`av-06`).
 */
const PROMPT_AVATARS = [{ avatarKey: 'av-02' }, { avatarKey: 'av-01' }, { avatarKey: 'av-06' }]

/**
 * Screen 49 - guest-only signup-benefits dialog (Phase 07, UI07/P07.05).
 *
 * Opened by every restricted feature while the visitor is a guest. Built on
 * the shared accessible `Dialog` (native modal, focus trap, Escape/backdrop
 * close, focus returns to the control that opened it). "Create account"
 * starts the signup journey at step 1 (`/signup`); "Continue as guest"
 * closes the prompt and hands focus straight back, leaving the guest exactly
 * where they were. Signing in later ends the guest identity server-side, so
 * no guest room survives sign-in.
 */
export function GuestSignupDialog() {
  const open = useGateStore((state) => state.open)
  const closeGate = useGateStore((state) => state.closeGate)

  return (
    <Dialog
      open={open}
      onClose={closeGate}
      title="Stay in touch"
      description="Create an account to add friends and use exclusive profile effects."
      chromeLabel="guest"
      chromeIcon="chats"
      closeLabel="Close and continue as guest"
      className="guest-prompt"
    >
      <AvatarStack items={PROMPT_AVATARS} size={72} className="guest-prompt__avatars" />
      <Link href="/signup" className="btn wide main" prefetch={false} onClick={() => closeGate()}>
        Create account
      </Link>
      <div className="u-center">
        <button type="button" className="guest-prompt__stay" onClick={() => closeGate()}>
          <small>Continue as guest</small>
        </button>
      </div>
    </Dialog>
  )
}
