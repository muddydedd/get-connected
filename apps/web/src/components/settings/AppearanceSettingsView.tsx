'use client'

import { useRef, useState } from 'react'
import type { ProfileCollection, SelfProfile, ThemeKey } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { MemberShell } from '@/components/shell/MemberShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Switch } from '@/components/ui/Switch'
import { cn } from '@/lib/cn'
import { THEMES } from '@/lib/preferences'
import { updateAppearanceRequest } from '@/lib/profile-api'
import { ApiRequestError } from '@/lib/signup-api'
import { useAppearanceStore } from '@/stores/appearance'
import { useProfileStore } from '@/stores/profile'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

interface CollectionMeta {
  readonly key: ProfileCollection
  readonly label: string
  readonly art: string
}

/** The two approved effect collections (reference 21). */
const COLLECTIONS: readonly CollectionMeta[] = [
  { key: 'CRIMSON_SAMURAI', label: 'Crimson Samurai', art: '/art/sword.png' },
  { key: 'SAKURA_CASSETTE', label: 'Sakura Cassette', art: '/art/tape.png' },
]

function AppearanceWorkspace({ self }: { self: SelfProfile }) {
  const { push } = useToast()
  const applySettings = useProfileStore((state) => state.applySettings)
  const setTheme = useAppearanceStore((state) => state.setTheme)

  const initial = self.settings
  const [theme, setThemeDraft] = useState<ThemeKey>(initial.theme)
  const [collection, setCollection] = useState<ProfileCollection>(initial.profileCollection)
  const [effectsEnabled, setEffectsEnabled] = useState(initial.effectsEnabled)
  const [reduceMotion, setReduceMotion] = useState(initial.reduceMotion)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)

  function chooseTheme(key: ThemeKey) {
    if (busy) return
    setThemeDraft(key)
    setError(null)
    // Preview at once and sync the account theme so it follows the member to
    // every device that signs in (P08.04).
    setTheme(key)
  }

  async function handleSave() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const { settings } = await updateAppearanceRequest({
        theme,
        profileCollection: collection,
        effectsEnabled,
        reduceMotion,
      })
      applySettings(settings)
      push('Appearance saved.')
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        setError(
          caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : caught.message,
        )
      } else {
        setError('We couldn\u2019t save your appearance right now. Please try again.')
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="u-col settings-section" data-ready="true">
      <h2>Appearance</h2>
      <div className="u-col" style={{ gap: 23 }}>
        <h4>Site theme</h4>
        <div className="theme-grid" role="group" aria-label="Site theme">
          {THEMES.map((meta) => {
            const isSelected = meta.key === theme
            return (
              <div className="u-col" style={{ gap: 7 }} key={meta.key}>
                <button
                  type="button"
                  className={cn('theme-tile', isSelected && 'theme-tile--selected')}
                  style={{ background: meta.swatch }}
                  aria-pressed={isSelected}
                  aria-label={meta.label}
                  disabled={busy}
                  onClick={() => chooseTheme(meta.key)}
                >
                  <PixelIcon
                    name={meta.icon === 'crimson' ? 'themeCrimson' : 'sun'}
                    size={22}
                    style={{ color: meta.swatchIcon }}
                  />
                </button>
                <div className="u-center">
                  <small>{meta.label}</small>
                </div>
              </div>
            )
          })}
        </div>

        <h4>Profile effects</h4>
        <div className="collection-grid" role="group" aria-label="Profile effects">
          {COLLECTIONS.map((meta) => {
            const isSelected = meta.key === collection
            return (
              <div
                key={meta.key}
                className={cn('collection-panel', isSelected && 'collection-panel--selected')}
              >
                <button
                  type="button"
                  className="collection-panel__art"
                  style={{ backgroundImage: `url(${meta.art})` }}
                  aria-label={`${meta.label} collection`}
                  aria-pressed={isSelected}
                  disabled={busy}
                  onClick={() => {
                    setCollection(meta.key)
                    setError(null)
                  }}
                />
                <div className="u-between collection-panel__head">
                  <button
                    type="button"
                    className="collection-panel__name"
                    aria-pressed={isSelected}
                    disabled={busy}
                    onClick={() => {
                      setCollection(meta.key)
                      setError(null)
                    }}
                  >
                    <b>{meta.label}</b>
                  </button>
                  <span className="u-row collection-panel__meta" style={{ gap: 10 }}>
                    {isSelected ? (
                      <span className="u-row collection-panel__effects" style={{ gap: 8 }}>
                        <small id="effects-toggle-label">Effects</small>
                        <Switch
                          checked={effectsEnabled}
                          onChange={(next) => {
                            setEffectsEnabled(next)
                            setError(null)
                          }}
                          disabled={busy}
                          aria-labelledby="effects-toggle-label"
                        />
                      </span>
                    ) : null}
                    <PixelIcon
                      name={isSelected ? 'checkboxCheck' : 'collectionEmpty'}
                      size={19}
                      style={{ color: isSelected ? 'var(--accent)' : '#777' }}
                    />
                  </span>
                </div>
              </div>
            )
          })}
        </div>

        <div className="item settings-item">
          <div className="u-col" style={{ gap: 5, maxWidth: 490 }}>
            <b id="reduce-motion-label">Reduce motion</b>
            <small>Use still artwork instead of animations.</small>
          </div>
          <div className="u-grow" />
          <Switch
            checked={reduceMotion}
            onChange={(next) => {
              setReduceMotion(next)
              setError(null)
            }}
            disabled={busy}
            aria-labelledby="reduce-motion-label"
          />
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
 * `/settings/appearance` (P08.04, UI08; reference 21).
 *
 * Four site themes, two profile effect collections, effects on/off and
 * reduced motion. The theme previews (and syncs) immediately; Save persists
 * all four preferences together so the member's choice follows them to any
 * device they sign in on.
 */
export function AppearanceSettingsView() {
  const page = useMemberPage('appearance settings')

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="appearance settings" />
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
    <SettingsShell active="appearance">
      <AppearanceWorkspace key={page.self.tag} self={page.self} />
    </SettingsShell>
  )
}
