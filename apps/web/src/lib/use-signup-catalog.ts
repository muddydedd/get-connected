'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  HOBBY_LIMIT,
  SIGNUP_INTEREST_LIMIT,
  type MajorOption,
  type UniversityOption,
} from '@getconnected/contracts'
import type { HobbyChoice, InterestChoice } from '@/components/signup/InterestHobbyEditor'
import type { SignupQaFixture } from '@/lib/qa-fixture'
import { fetchCatalogPage } from '@/lib/signup-api'

/**
 * Catalog data for the signup journey (Phase 06).
 *
 * Every hook degrades gracefully: a failed request becomes an error flag the
 * UI can explain and retry, never a crash and never fake options. When a
 * visual-QA fixture is active the hook returns the fixture's options and does
 * not touch the network (captures stay isolated from the API).
 */

export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface CatalogLists {
  readonly interestOptions: readonly InterestChoice[]
  readonly hobbyOptions: readonly HobbyChoice[]
  readonly status: CatalogStatus
  readonly retry: () => void
}

/** Interests and hobby suggestions for step 4; fetched once when enabled. */
export function useSignupCatalogs(enabled: boolean, qa: SignupQaFixture | null): CatalogLists {
  const [status, setStatus] = useState<CatalogStatus>('idle')
  const [interests, setInterests] = useState<InterestChoice[]>([])
  const [hobbies, setHobbies] = useState<HobbyChoice[]>([])
  const [nonce, setNonce] = useState(0)
  const retry = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => {
    if (qa) return
    if (!enabled) return
    const controller = new AbortController()
    setStatus('loading')
    void (async () => {
      try {
        const [interestItems, hobbyItems] = await Promise.all([
          fetchCatalogPage('interests', {
            limit: Math.min(50, SIGNUP_INTEREST_LIMIT + 18),
            signal: controller.signal,
          }),
          fetchCatalogPage('hobbies', { limit: HOBBY_LIMIT * 2, signal: controller.signal }),
        ])
        if (controller.signal.aborted) return
        setInterests(
          interestItems.map((item) => ({
            slug: item.slug,
            label: item.label,
            category: item.category,
          })),
        )
        setHobbies(
          hobbyItems.map((item) => ({ slug: item.slug, label: item.label, tag: item.tag })),
        )
        setStatus('ready')
      } catch {
        if (controller.signal.aborted) return
        setStatus('error')
      }
    })()
    return () => controller.abort()
  }, [enabled, qa, nonce])

  if (qa) {
    return {
      interestOptions: qa.interestOptions ?? [],
      hobbyOptions: qa.hobbyOptions ?? [],
      status: 'ready',
      retry,
    }
  }
  return { interestOptions: interests, hobbyOptions: hobbies, status, retry }
}

export interface SearchOption {
  readonly value: string
  readonly label: string
  readonly meta?: string
  /** Catalog abbreviation when the option has one (majors: "CSE"). */
  readonly shortName?: string
}

export interface CatalogSearch {
  readonly options: readonly SearchOption[]
  readonly loading: boolean
  readonly error: boolean
  readonly retry: () => void
}

const SEARCH_DEBOUNCE_MS = 180

/**
 * Debounced server-side search for a catalog kind (`universities` or
 * `majors`). When `fixture` is provided (visual QA), the options are filtered
 * locally from the fixture and no request is made.
 */
export function useCatalogSearch(
  kind: 'universities' | 'majors',
  query: string,
  enabled: boolean,
  fixture: readonly SearchOption[] | null,
): CatalogSearch {
  const [options, setOptions] = useState<SearchOption[]>([])
  const [status, setStatus] = useState<CatalogStatus>('idle')
  const [nonce, setNonce] = useState(0)
  const retry = useCallback(() => setNonce((value) => value + 1), [])
  const requestId = useRef(0)

  const trimmed = query.trim()
  const fixtureKey = fixture
    ? fixture
        .map(
          (option) =>
            `${option.value}|${option.label}|${option.shortName ?? ''}|${option.meta ?? ''}`,
        )
        .join('\n')
    : null
  const fixtureRef = useRef(fixture)
  fixtureRef.current = fixture

  useEffect(() => {
    if (fixtureKey !== null) {
      const current = fixtureRef.current ?? []
      const q = trimmed.toLocaleLowerCase('en-US')
      setOptions(
        current.filter((option) => !q || option.label.toLocaleLowerCase('en-US').includes(q)),
      )
      setStatus('ready')
      return
    }
    if (!enabled) return
    const controller = new AbortController()
    const id = requestId.current + 1
    requestId.current = id
    setStatus('loading')
    const timer = setTimeout(
      () => {
        void (async () => {
          try {
            const items = await fetchCatalogPage(kind, {
              query: trimmed,
              limit: 12,
              signal: controller.signal,
            })
            if (controller.signal.aborted || requestId.current !== id) return
            if (kind === 'universities') {
              setOptions(
                (items as UniversityOption[]).map((item) => ({
                  value: item.slug,
                  label: item.label,
                  ...(item.city ? { meta: item.city } : {}),
                })),
              )
            } else {
              setOptions(
                (items as MajorOption[]).map((item) => ({
                  value: item.slug,
                  label: item.name,
                  meta: item.category,
                  ...(item.shortName ? { shortName: item.shortName } : {}),
                })),
              )
            }
            setStatus('ready')
          } catch {
            if (controller.signal.aborted || requestId.current !== id) return
            setOptions([])
            setStatus('error')
          }
        })()
      },
      trimmed ? SEARCH_DEBOUNCE_MS : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [kind, trimmed, enabled, fixtureKey, nonce])

  // 'idle' means the debounced request has not started yet, which is still a
  // loading state for an open panel.
  return {
    options,
    loading: status === 'idle' || status === 'loading',
    error: status === 'error',
    retry,
  }
}
