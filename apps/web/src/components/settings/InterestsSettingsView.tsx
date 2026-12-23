'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  PROFILE_HOBBY_LIMIT,
  type NormalizedHobby,
  type ProfileOptions,
  type SelfProfile,
} from '@getconnected/contracts'
import { PixelIcon, type IconName } from '@/components/PixelIcon'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { MemberShell } from '@/components/shell/MemberShell'
import { fetchProfileOptions, updateInterestsRequest } from '@/lib/profile-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { addHobbies, removeHobby, splitPastedHobbies } from '@/lib/signup'
import { ApiRequestError } from '@/lib/signup-api'
import { useProfileStore } from '@/stores/profile'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

/**
 * Interest chip glyphs on the settings screen (reference 20). The approved
 * render uses the reference sprite for every chip: "Gaming" shows the
 * headphones glyph, "Music" the note and "Books" the open book — the signup
 * step 4 capture (`INTEREST_ICONS` in lib/qa-fixture) keeps its own mapping.
 */
const SETTINGS_INTEREST_ICONS: Readonly<Record<string, IconName>> = {
  gaming: 'music',
  music: 'musicNote',
  anime: 'anime',
  photography: 'photography',
  movies: 'movies',
  technology: 'technology',
  football: 'football',
  books: 'university',
  cricket: 'cricket',
  art: 'art',
  ai: 'ai',
  travel: 'travel',
}

/** Selected slugs from the stored interest labels: the labels are what the profile DTO carries. */
function slugsFromLabels(labels: readonly string[], options: ProfileOptions): string[] {
  const byLabel = new Map(options.interests.map((interest) => [interest.label, interest.slug]))
  const picked: string[] = []
  for (const label of labels) {
    const slug = byLabel.get(label)
    if (slug && !picked.includes(slug)) picked.push(slug)
  }
  return picked
}

function initialHobbies(tags: readonly string[]): NormalizedHobby[] {
  return addHobbies([], tags, PROFILE_HOBBY_LIMIT).hobbies
}

interface WorkspaceProps {
  readonly self: SelfProfile
  readonly options: ProfileOptions | null
  readonly optionsError: string | null
  readonly onRetryOptions: () => void
}

function InterestsWorkspace({ self, options, optionsError, onRetryOptions }: WorkspaceProps) {
  const { push } = useToast()
  const applyProfile = useProfileStore((state) => state.applyProfile)
  const [selected, setSelected] = useState<string[]>(() =>
    options ? slugsFromLabels(self.interests, options) : [],
  )
  const [hobbies, setHobbies] = useState<NormalizedHobby[]>(() => initialHobbies(self.hobbies))
  const [input, setInput] = useState('')
  const [hobbyError, setHobbyError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const seeded = useRef(options !== null)

  // When the options arrive from the API after mount, seed the chosen chips
  // once from the member's stored interest labels.
  useEffect(() => {
    if (seeded.current || !options) return
    seeded.current = true
    setSelected(slugsFromLabels(self.interests, options))
  }, [options, self.interests])

  function toggleInterest(slug: string) {
    if (busy) return
    setFormError(null)
    setSelected((current) =>
      current.includes(slug) ? current.filter((item) => item !== slug) : [...current, slug],
    )
  }

  function commitHobbies(raw: readonly string[]) {
    const result = addHobbies(hobbies, raw, PROFILE_HOBBY_LIMIT)
    if (result.added > 0) setHobbies(result.hobbies)
    setHobbyError(result.error)
    setFormError(null)
    return result.added
  }

  function handleHobbyKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (input.trim()) {
        if (commitHobbies([input]) > 0) setInput('')
        return
      }
      const tokens = splitPastedHobbies(input)
      if (tokens.length > 0) commitHobbies(tokens)
      return
    }
    if (event.key === 'Backspace' && input === '' && hobbies.length > 0) {
      const last = hobbies[hobbies.length - 1]
      if (last) setHobbies(removeHobby(hobbies, last.key))
      setHobbyError(null)
    }
  }

  function togglePopular(tag: string) {
    if (busy) return
    setFormError(null)
    const hobby = initialHobbies([tag])[0]
    if (!hobby) return
    if (hobbies.some((item) => item.key === hobby.key)) {
      setHobbies(removeHobby(hobbies, hobby.key))
      setHobbyError(null)
      return
    }
    const result = addHobbies(hobbies, [tag], PROFILE_HOBBY_LIMIT)
    if (result.added > 0) setHobbies(result.hobbies)
    setHobbyError(result.error)
  }

  async function handleSave() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFormError(null)
    try {
      const { profile } = await updateInterestsRequest({
        interests: selected,
        hobbies: hobbies.map((hobby) => hobby.tag),
      })
      applyProfile(profile)
      push('Interests and hobbies saved.')
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        setFormError(
          caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : caught.message,
        )
      } else {
        setFormError('We couldn\u2019t save your interests right now. Please try again.')
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const interestList = options?.interests ?? []
  const popular = options?.popularHobbies ?? []
  const chosenKeys = new Set(hobbies.map((hobby) => hobby.key))

  return (
    <div className="u-col settings-section" data-ready="true">
      <h2>Interests &amp; hobbies</h2>
      <div className="u-col" style={{ gap: 23 }}>
        <p>Choose what you enjoy. We’ll look for students with similar interests.</p>

        {options ? (
          <div className="signup__chips" role="group" aria-label="Interests">
            {interestList.map((interest) => {
              const isSelected = selected.includes(interest.slug)
              const icon = SETTINGS_INTEREST_ICONS[interest.slug]
              return (
                <button
                  key={interest.slug}
                  type="button"
                  className={isSelected ? 'tag sel' : 'tag'}
                  aria-pressed={isSelected}
                  disabled={busy}
                  onClick={() => toggleInterest(interest.slug)}
                >
                  {icon ? <PixelIcon name={icon} size={15} /> : null}
                  {interest.label}
                </button>
              )
            })}
          </div>
        ) : optionsError ? (
          <div className="signup-editor__status">
            <small role="alert">{optionsError}</small>
            <button type="button" className="signup__textlink" onClick={onRetryOptions}>
              <small className="red">Try again</small>
            </button>
          </div>
        ) : (
          <small role="status">{'Loading interests\u2026'}</small>
        )}

        <div className="line" />

        <h4>Hobbies</h4>
        <div className="u-col" style={{ gap: 8 }}>
          <div className="input" data-invalid={hobbyError ? 'true' : undefined}>
            <PixelIcon name="sliders" size={19} />
            <input
              id="settings-hobby-input"
              className="input__field"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label="Add a hobby"
              aria-invalid={hobbyError ? true : undefined}
              placeholder="Type a #hobby and press Enter"
              disabled={busy || !options}
              value={input}
              onChange={(event) => {
                setInput(event.target.value)
                setHobbyError(null)
              }}
              onKeyDown={handleHobbyKeyDown}
            />
          </div>
          {hobbyError ? (
            <span className="field__error" role="alert">
              {hobbyError}
            </span>
          ) : null}
        </div>

        {hobbies.length > 0 ? (
          <div className="row-tags" role="list" aria-label="Your hobbies">
            {hobbies.map((hobby) => (
              <span key={hobby.key} className="tag sel signup__hobby" role="listitem">
                <span>{hobby.tag}</span>
                <button
                  type="button"
                  className="signup__hobby-remove"
                  aria-label={`Remove ${hobby.tag}`}
                  disabled={busy}
                  onClick={() => {
                    setHobbies(removeHobby(hobbies, hobby.key))
                    setHobbyError(null)
                  }}
                >
                  {' \u00D7'}
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {popular.length > 0 ? (
          <>
            <small>Popular right now</small>
            <div className="row-tags" role="group" aria-label="Popular hobbies">
              {popular.map((hobby) => {
                const isSelected = chosenKeys.has(
                  hobby.tag.replace(/^#+/u, '').toLocaleLowerCase('en-US'),
                )
                return (
                  <button
                    key={hobby.slug}
                    type="button"
                    className={isSelected ? 'tag sel' : 'tag'}
                    aria-pressed={isSelected}
                    disabled={busy || !options}
                    onClick={() => togglePopular(hobby.tag)}
                  >
                    {hobby.tag}
                  </button>
                )
              })}
            </div>
          </>
        ) : null}
      </div>

      {formError ? (
        <p className="field__error" role="alert">
          {formError}
        </p>
      ) : null}

      <div className="u-row" style={{ gap: 0, justifyContent: 'end' }}>
        <button
          type="button"
          className="btn main"
          disabled={busy || !options}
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
 * `/settings/interests` (P08.03, UI08; reference 20).
 *
 * Interest chips and typed hobby hashtags backed by `GET /api/profile/options`
 * and `PUT /api/profile/interests`. Saving replaces the member's interests
 * and hobbies — the same source of truth signup writes and matching reads —
 * and nothing private is sent back to the browser beyond the member's own
 * profile.
 */
export function InterestsSettingsView() {
  const page = useMemberPage('interest settings')
  const qa = useMemo(() => readVisualQaFixture(), [])
  const fixtureOptions = qa?.member?.options ?? null
  const [options, setOptions] = useState<ProfileOptions | null>(fixtureOptions)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const [optionsNonce, setOptionsNonce] = useState(0)

  useEffect(() => {
    if (fixtureOptions) return
    if (page.stage !== 'ready') return
    const controller = new AbortController()
    void (async () => {
      try {
        const body = await fetchProfileOptions(controller.signal)
        if (controller.signal.aborted) return
        setOptions(body)
        setOptionsError(null)
      } catch (caught) {
        if (controller.signal.aborted) return
        setOptionsError(
          caught instanceof ApiRequestError && caught.status === 0
            ? 'We couldn\u2019t reach the server to load the interest list.'
            : 'We couldn\u2019t load the interest list right now.',
        )
      }
    })()
    return () => controller.abort()
  }, [page.stage, fixtureOptions, optionsNonce])

  const retryOptions = useCallback(() => {
    setOptionsError(null)
    setOptionsNonce((value) => value + 1)
  }, [])

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="interest settings" />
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
    <SettingsShell active="interests">
      <InterestsWorkspace
        self={page.self}
        options={options}
        optionsError={optionsError}
        onRetryOptions={retryOptions}
      />
    </SettingsShell>
  )
}
