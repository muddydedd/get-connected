'use client'

import { useEffect, useRef, useState } from 'react'
import type { PrivacyPatch, SelfProfile, SelfSettings } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { MemberShell } from '@/components/shell/MemberShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Switch } from '@/components/ui/Switch'
import { updatePrivacyRequest } from '@/lib/profile-api'
import { ApiRequestError } from '@/lib/signup-api'
import { useProfileStore } from '@/stores/profile'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

interface Draft {
  showAge: boolean
  discoverable: boolean
  showPresence: boolean
  shareCommonInterests: boolean
}

function draftFrom(settings: SelfSettings): Draft {
  return {
    showAge: settings.ageVisibility === 'SHOWN',
    discoverable: settings.discoverable,
    showPresence: settings.showPresence,
    shareCommonInterests: settings.shareCommonInterests,
  }
}

function patchFrom(settings: SelfSettings, draft: Draft): PrivacyPatch {
  const patch: PrivacyPatch = {}
  const ageVisibility = draft.showAge ? 'SHOWN' : 'HIDDEN'
  if (ageVisibility !== settings.ageVisibility) patch.ageVisibility = ageVisibility
  if (draft.discoverable !== settings.discoverable) patch.discoverable = draft.discoverable
  if (draft.showPresence !== settings.showPresence) patch.showPresence = draft.showPresence
  if (draft.shareCommonInterests !== settings.shareCommonInterests) {
    patch.shareCommonInterests = draft.shareCommonInterests
  }
  return patch
}

function PrivacyWorkspace({ self }: { self: SelfProfile }) {
  const { push } = useToast()
  const applySettings = useProfileStore((state) => state.applySettings)
  const stored = self.settings
  const [draft, setDraft] = useState<Draft>(() => draftFrom(stored))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)

  // Keep the local switches in step when the server profile changes underneath.
  useEffect(() => {
    setDraft(draftFrom(stored))
  }, [stored])

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
    setError(null)
  }

  async function handleSave() {
    if (busyRef.current) return
    const next = patchFrom(stored, draft)
    if (Object.keys(next).length === 0) {
      push('Nothing to change.')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const { settings } = await updatePrivacyRequest(next)
      applySettings(settings)
      setDraft(draftFrom(settings))
      push('Privacy settings saved.')
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        setError(
          caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : caught.message,
        )
      } else {
        setError('We couldn\u2019t save your privacy settings right now. Please try again.')
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="u-col settings-section" data-ready="true">
      <h2>Privacy</h2>
      <div className="u-col" style={{ gap: 3 }}>
        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b id="privacy-age-label">Show my age</b>
            <small>Let students see your age on your profile.</small>
          </div>
          <div className="u-grow" />
          <Switch
            checked={draft.showAge}
            onChange={(next) => update('showAge', next)}
            disabled={busy}
            aria-labelledby="privacy-age-label"
          />
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b id="privacy-discovery-label">Profile discovery</b>
            <small>Allow others to find you with your full account ID.</small>
          </div>
          <div className="u-grow" />
          <Switch
            checked={draft.discoverable}
            onChange={(next) => update('discoverable', next)}
            disabled={busy}
            aria-labelledby="privacy-discovery-label"
          />
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b id="privacy-presence-label">Online status</b>
            <small>Let friends see when you are online.</small>
          </div>
          <div className="u-grow" />
          <Switch
            checked={draft.showPresence}
            onChange={(next) => update('showPresence', next)}
            disabled={busy}
            aria-labelledby="privacy-presence-label"
          />
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b id="privacy-interests-label">Share common interests</b>
            <small>Show shared interests to students in your room.</small>
          </div>
          <div className="u-grow" />
          <Switch
            checked={draft.shareCommonInterests}
            onChange={(next) => update('shareCommonInterests', next)}
            disabled={busy}
            aria-labelledby="privacy-interests-label"
          />
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b>Blocked users</b>
            <small>Manage accounts you have blocked.</small>
          </div>
          <div className="u-grow" />
          <StagedLink className="btn sm" href="/friends?tab=blocked" staged="blocks">
            <PixelIcon name="manage" size={18} />
            Manage
          </StagedLink>
        </div>
      </div>

      {error ? (
        <p className="field__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="u-row" style={{ gap: 0, justifyContent: 'end' }}>
        <button
          type="button"
          className="btn main"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => {
            void handleSave()
          }}
        >
          {busy ? 'Saving\u2026' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}

/**
 * `/settings/privacy` (P08.04, UI08; reference 23).
 *
 * Age visibility, profile discovery, online status and common-interest
 * sharing. The switches are enforced by the API when another member reads
 * the profile — the form only sends what actually changed. "Manage" for
 * blocked users points at the friends page owned by Phase 10 and shows its
 * honest "not open yet" notice until then.
 */
export function PrivacySettingsView() {
  const page = useMemberPage('privacy settings')

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="privacy settings" />
  }

  if (!page.self) {
    return (
      <MemberShell width={920} wrapClassName="shell-wrap--settings">
        {page.profileStatus === 'error' ? (
          <div className="u-col settings-error" role="alert" data-ready="true">
            <p>We couldn&rsquo;t load your profile right now.</p>
            <button type="button" className="btn ghost" onClick={page.reloadProfile}>
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className="mut">
            {'Loading your profile\u2026'}
          </p>
        )}
      </MemberShell>
    )
  }

  return (
    <SettingsShell active="privacy">
      <PrivacyWorkspace self={page.self} />
    </SettingsShell>
  )
}
