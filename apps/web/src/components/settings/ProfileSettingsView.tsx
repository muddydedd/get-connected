'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  AVATAR_KEYS,
  PROFILE_BIO_MAX,
  type Gender,
  type ProfileUpdateRequest,
  type SelfProfile,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { SignupCombobox } from '@/components/signup/SignupCombobox'
import { MemberShell } from '@/components/shell/MemberShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Avatar } from '@/components/ui/Avatar'
import { TextField } from '@/components/ui/Field'
import { cn } from '@/lib/cn'
import { fetchProfileOptions, updateAvatarRequest, updateProfileRequest } from '@/lib/profile-api'
import { GENDER_LABEL } from '@/lib/profile-format'
import { readVisualQaFixture, type SignupQaFixture } from '@/lib/qa-fixture'
import { validateCustomMajor, validateNickname, type MajorState } from '@/lib/signup'
import { ApiRequestError } from '@/lib/signup-api'
import { useCatalogSearch, type SearchOption } from '@/lib/use-signup-catalog'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useToast } from '@/stores/toast'
import { MemberPageStatus } from './MemberPageStatus'
import { useMemberPage } from './use-member-page'

const CUSTOM_MAJOR_PREFIX = 'custom:'

interface UniversityChoice {
  readonly slug: string
  readonly name: string
}

interface FormErrors {
  nickname?: string
  bio?: string
  university?: string
  major?: string
  form?: string
}

function fixtureOptions(
  qa: SignupQaFixture | null,
  kind: 'universities' | 'majors',
): SearchOption[] | null {
  if (!qa) return null
  if (kind === 'universities') {
    const uni = qa.university
    return uni ? [{ value: uni.slug, label: uni.name ?? uni.label }] : []
  }
  const major = qa.major
  return major
    ? [
        {
          value: major.slug ?? `${CUSTOM_MAJOR_PREFIX}${major.name}`,
          label: major.name,
          ...(major.shortName ? { shortName: major.shortName } : {}),
        },
      ]
    : []
}

function initialUniversity(self: SelfProfile): UniversityChoice | null {
  const uni = self.academic?.university
  return uni ? { slug: uni.slug, name: uni.name } : null
}

function initialMajor(self: SelfProfile): MajorState | null {
  const department = self.academic?.department
  if (!department) return null
  return department.isCustom
    ? { kind: 'custom', name: department.name }
    : {
        kind: 'catalog',
        slug: department.slug,
        name: department.name,
        shortName: department.shortName,
      }
}

/** What the Department field shows: the abbreviation ("CSE") like reference 15, else the full name. */
function majorDisplayValue(major: MajorState | null): string {
  if (!major) return ''
  if (major.kind === 'catalog') return major.shortName?.trim() || major.name
  return major.name
}

/** "Edit profile" form (reference 15). The tag is read-only and never submitted. */
function EditProfileForm({
  self,
  ready,
  onOpenGallery,
}: {
  self: SelfProfile
  ready: boolean
  onOpenGallery: () => void
}) {
  const { push } = useToast()
  const applyProfile = useProfileStore((state) => state.applyProfile)
  const refreshSession = useSessionStore((state) => state.refresh)

  const [nickname, setNickname] = useState(self.nickname)
  const [bio, setBio] = useState(self.bio ?? '')
  const [gender, setGender] = useState<Gender>(self.gender)
  const [university, setUniversity] = useState<UniversityChoice | null>(() =>
    initialUniversity(self),
  )
  const [universityQuery, setUniversityQuery] = useState(() => initialUniversity(self)?.name ?? '')
  const [universityOpen, setUniversityOpen] = useState(false)
  const [major, setMajor] = useState<MajorState | null>(() => initialMajor(self))
  const [majorQuery, setMajorQuery] = useState(() => majorDisplayValue(initialMajor(self)))
  const [majorOpen, setMajorOpen] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const qa = useMemo(() => readVisualQaFixture(), [])
  const universityFixture = useMemo(() => fixtureOptions(qa?.signup ?? null, 'universities'), [qa])
  const majorFixture = useMemo(() => fixtureOptions(qa?.signup ?? null, 'majors'), [qa])

  const universitySearch = useCatalogSearch(
    'universities',
    universityQuery,
    universityOpen && !universityFixture,
    universityFixture,
  )
  const majorSearch = useCatalogSearch(
    'majors',
    majorQuery,
    majorOpen && !majorFixture,
    majorFixture,
  )

  const majorOptions = useMemo<SearchOption[]>(() => {
    const base = [...majorSearch.options]
    const custom = validateCustomMajor(majorQuery)
    if (custom.ok) {
      const lowered = custom.name.toLocaleLowerCase('en-US')
      const exists = base.some((option) => option.label.toLocaleLowerCase('en-US') === lowered)
      if (!exists) {
        base.push({
          value: `${CUSTOM_MAJOR_PREFIX}${custom.name}`,
          label: custom.name,
          meta: 'Custom department or major',
        })
      }
    }
    return base
  }, [majorSearch.options, majorQuery])

  function clearError(field: keyof FormErrors) {
    setErrors((previous) => {
      if (!previous[field]) return previous
      const next = { ...previous }
      delete next[field]
      return next
    })
  }

  function handleUniversityText(text: string) {
    setUniversityQuery(text)
    setUniversity((current) => (current && text !== current.name ? null : current))
    clearError('university')
  }

  function handleUniversitySelect(option: SearchOption) {
    setUniversity({ slug: option.value, name: option.label })
    setUniversityQuery(option.label)
    clearError('university')
  }

  function handleMajorText(text: string) {
    setMajorQuery(text)
    setMajor((current) => (current && text !== majorDisplayValue(current) ? null : current))
    clearError('major')
  }

  function handleMajorSelect(option: SearchOption) {
    if (option.value.startsWith(CUSTOM_MAJOR_PREFIX)) {
      const name = option.value.slice(CUSTOM_MAJOR_PREFIX.length)
      setMajor({ kind: 'custom', name })
      setMajorQuery(name)
    } else {
      const next: MajorState = {
        kind: 'catalog',
        slug: option.value,
        name: option.label,
        ...(option.shortName ? { shortName: option.shortName } : {}),
      }
      setMajor(next)
      setMajorQuery(majorDisplayValue(next))
    }
    clearError('major')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    const next: FormErrors = {}
    const trimmedNickname = nickname.trim()
    const nicknameError = validateNickname(trimmedNickname)
    if (nicknameError) next.nickname = nicknameError
    if (bio.length > PROFILE_BIO_MAX) {
      next.bio = `Bio must be at most ${PROFILE_BIO_MAX} characters.`
    }
    if (!university) next.university = 'Choose your university.'
    if (!major) next.major = 'Choose your department or major.'
    setErrors(next)
    if (Object.keys(next).length > 0 || !university || !major) return

    const payload: ProfileUpdateRequest = {
      nickname: trimmedNickname,
      gender,
      bio: bio.trim() === '' ? null : bio,
      universitySlug: university.slug,
      major:
        major.kind === 'catalog'
          ? { kind: 'catalog', slug: major.slug }
          : { kind: 'custom', name: major.name },
    }
    busyRef.current = true
    setBusy(true)
    try {
      const { profile } = await updateProfileRequest(payload)
      applyProfile(profile)
      void refreshSession()
      setNickname(profile.nickname)
      setBio(profile.bio ?? '')
      push('Profile updated.')
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        if (caught.status === 0) {
          setErrors({
            form: 'We couldn\u2019t reach the server. Check your connection and try again.',
          })
        } else if (caught.issues.length > 0) {
          const mapped: FormErrors = {}
          for (const issue of caught.issues) {
            if (issue.path.startsWith('nickname')) mapped.nickname ??= issue.message
            else if (issue.path.startsWith('bio')) mapped.bio ??= issue.message
            else if (issue.path.startsWith('universitySlug')) mapped.university ??= issue.message
            else if (issue.path.startsWith('major')) mapped.major ??= issue.message
            else mapped.form ??= issue.message
          }
          setErrors(mapped)
        } else {
          setErrors({ form: caught.message })
        }
      } else {
        setErrors({ form: 'We couldn\u2019t save your profile right now. Please try again.' })
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <div className="u-col settings-section" data-ready={ready ? 'true' : undefined}>
      <h2>Edit profile</h2>
      <form className="u-col settings-form" style={{ gap: 33 }} noValidate onSubmit={handleSubmit}>
        <div className="u-col" style={{ gap: 23 }}>
          <div className="u-row" style={{ gap: 12 }}>
            <Avatar avatarKey={self.avatarKey} size={86} label="Your avatar" />
            <div className="u-col" style={{ gap: 3 }}>
              <b>Your avatar</b>
              <small>Choose artwork from the gallery.</small>
            </div>
            <div className="u-grow" />
            <button type="button" className="btn sm" onClick={onOpenGallery} disabled={busy}>
              <PixelIcon name="gallery" size={18} />
              Change avatar
            </button>
          </div>

          <div className="line" />

          <div className="settings-form__two">
            <TextField
              id="profile-nickname"
              label="Display name"
              leadingIcon="settingsProfile"
              value={nickname}
              autoComplete="nickname"
              maxLength={20}
              disabled={busy}
              error={errors.nickname}
              onChange={(event) => {
                setNickname(event.target.value)
                clearError('nickname')
              }}
            />
            <div className="field">
              <label className="field__label" htmlFor="profile-tag">
                Unique tag
              </label>
              <div className="input">
                <PixelIcon name="sliders" size={19} />
                <input
                  id="profile-tag"
                  className="input__field"
                  type="text"
                  value={`#${self.tag}`}
                  readOnly
                  aria-describedby="profile-tag-hint"
                />
                <PixelIcon name="lock" size={19} />
              </div>
              <span id="profile-tag-hint" className="sr-only">
                Your unique tag is permanent and cannot be changed.
              </span>
            </div>
          </div>

          <SignupCombobox
            id="profile-university"
            label="University"
            icon="campus"
            placeholder="Search for your university"
            value={universityQuery}
            onValueChange={handleUniversityText}
            options={universitySearch.options}
            selectedValue={university?.slug ?? null}
            onSelect={handleUniversitySelect}
            open={universityOpen}
            onOpenChange={setUniversityOpen}
            loading={universitySearch.loading}
            failed={universitySearch.error}
            onRetry={universitySearch.retry}
            emptyText="No universities match that search."
            error={errors.university}
            disabled={busy}
          />

          <div className="settings-form__two">
            <SignupCombobox
              id="profile-major"
              label="Department"
              icon="university"
              placeholder="Search or type your department"
              value={majorQuery}
              onValueChange={handleMajorText}
              options={majorOptions}
              selectedValue={major && major.kind === 'catalog' ? major.slug : null}
              onSelect={handleMajorSelect}
              open={majorOpen}
              onOpenChange={setMajorOpen}
              loading={majorSearch.loading}
              failed={majorSearch.error}
              onRetry={majorSearch.retry}
              emptyText="No departments match that search. Type at least 2 characters to add your own."
              error={errors.major}
              disabled={busy}
            />
            <div className="field">
              <label className="field__label" htmlFor="profile-gender">
                Gender
              </label>
              <div className="input">
                <div className="u-grow">
                  <select
                    id="profile-gender"
                    className="settings-select"
                    value={gender}
                    disabled={busy}
                    onChange={(event) => setGender(event.target.value as Gender)}
                  >
                    {(['MALE', 'FEMALE'] as const).map((value) => (
                      <option key={value} value={value}>
                        {GENDER_LABEL[value]}
                      </option>
                    ))}
                  </select>
                </div>
                <PixelIcon name="chevronDown" size={19} />
              </div>
            </div>
          </div>

          <TextField
            id="profile-bio"
            label="Bio"
            leadingIcon="edit"
            value={bio}
            maxLength={PROFILE_BIO_MAX}
            placeholder="Say something about yourself"
            disabled={busy}
            error={errors.bio}
            autoComplete="off"
            onChange={(event) => {
              setBio(event.target.value)
              clearError('bio')
            }}
          />
        </div>

        {errors.form ? (
          <p className="field__error" role="alert">
            {errors.form}
          </p>
        ) : null}

        <div className="u-row" style={{ gap: 0, justifyContent: 'end' }}>
          <button type="submit" className="btn main" disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Saving\u2026' : 'Save changes'}
          </button>
        </div>
      </form>
    </div>
  )
}

/** Avatar gallery (reference 54): the 16 allowlisted avatars, one circle ring on the choice. */
function AvatarGallery({ self, onDone }: { self: SelfProfile; onDone: () => void }) {
  const { push } = useToast()
  const applyProfile = useProfileStore((state) => state.applyProfile)
  const refreshSession = useSessionStore((state) => state.refresh)
  const [selected, setSelected] = useState(self.avatarKey)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busyRef.current) onDone()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onDone])

  async function handleSave() {
    if (busyRef.current) return
    if (selected === self.avatarKey) {
      onDone()
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const { profile } = await updateAvatarRequest(selected)
      applyProfile(profile)
      void refreshSession()
      push('Avatar updated.')
      onDone()
    } catch (caught) {
      setError(
        caught instanceof ApiRequestError && caught.status === 0
          ? 'We couldn\u2019t reach the server. Check your connection and try again.'
          : caught instanceof ApiRequestError
            ? caught.message
            : 'We couldn\u2019t save your avatar right now. Please try again.',
      )
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <MemberShell width={615} wrapClassName="shell-wrap--gallery">
      <div className="u-col gallery" data-ready="true" style={{ gap: 44 }}>
        <div className="u-between">
          <h2>Choose an avatar</h2>
          <button
            type="button"
            className="btn main"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => {
              void handleSave()
            }}
          >
            {busy ? 'Saving\u2026' : 'Save'}
          </button>
        </div>
        <div className="gallery__grid" role="group" aria-label="Avatars">
          {AVATAR_KEYS.map((key, index) => {
            const isSelected = key === selected
            return (
              <div className="center" key={key}>
                <button
                  type="button"
                  className={cn('gallery__pick', isSelected && 'gallery__pick--selected')}
                  aria-label={`Avatar ${index + 1}`}
                  aria-pressed={isSelected}
                  disabled={busy}
                  onClick={() => setSelected(key)}
                >
                  <Avatar avatarKey={key} size={93} />
                </button>
              </div>
            )
          })}
        </div>
        {error ? (
          <p className="field__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </MemberShell>
  )
}

/**
 * `/settings/profile` (P08.03, UI08; references 15 and 54).
 *
 * One page, two states: the Edit profile form and, opened with "Change
 * avatar" (or the QA fixture for reference 54), the avatar gallery. Avatar
 * changes persist only an allowlisted avatar id through `PUT /api/profile/avatar`;
 * the unique tag is shown read-only and is never part of a payload.
 */
export function ProfileSettingsView() {
  const page = useMemberPage('profile settings')
  const [mounted, setMounted] = useState(false)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const closeGallery = useCallback(() => setGalleryOpen(false), [])

  useEffect(() => {
    setGalleryOpen(Boolean(readVisualQaFixture()?.member?.avatarPickerOpen))
    setMounted(true)
  }, [])

  // Prefetch the interest/hobby options alongside the form when the real API is in use.
  useEffect(() => {
    if (page.stage !== 'ready' || readVisualQaFixture()) return
    const controller = new AbortController()
    void fetchProfileOptions(controller.signal).catch(() => undefined)
    return () => controller.abort()
  }, [page.stage])

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="profile settings" />
  }

  if (!page.self) {
    return (
      <MemberShell width={920} wrapClassName="shell-wrap--settings">
        {page.profileError && page.profileStatus === 'error' ? (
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

  if (galleryOpen) {
    return <AvatarGallery self={page.self} onDone={closeGallery} />
  }

  const openGallery = () => setGalleryOpen(true)

  return (
    <SettingsShell active="profile">
      <EditProfileForm
        key={`${page.self.avatarKey}-${page.self.nickname}-${page.self.tag}`}
        self={page.self}
        ready={mounted}
        onOpenGallery={openGallery}
      />
    </SettingsShell>
  )
}
