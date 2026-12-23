// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readVisualQaFixture } from './qa-fixture'

/**
 * Phase 22 (P22.03): the visual-QA fixture channel is a test-only adapter and
 * must be dead on a deployed origin.
 */
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('visual-QA fixture channel gating (P22.03)', () => {
  it('returns null when no fixture object is installed', () => {
    delete (window as { __GC_QA__?: unknown }).__GC_QA__
    expect(readVisualQaFixture()).toBeNull()
  })

  it('honours an injected fixture on a loopback origin (capture servers, E2E, local preview)', () => {
    const fixture = { onlineCount: 1284 }
    const fake = { location: { hostname: '127.0.0.1' }, __GC_QA__: fixture }
    vi.stubGlobal('window', fake)
    expect(readVisualQaFixture()).toEqual(fixture)
  })

  it('is dead on a deployed hostname: a visitor setting window.__GC_QA__ sees no fixture data', () => {
    for (const hostname of ['getconnected.example', 'app.getconnected.com.bd', '192.168.0.10']) {
      vi.stubGlobal('window', {
        location: { hostname },
        __GC_QA__: { onlineCount: 9999, member: { profile: { nickname: 'Fake' } } },
      })
      expect(readVisualQaFixture(), hostname).toBeNull()
    }
  })

  it('stays available on a deployed hostname only in a bundle built for visual capture', () => {
    vi.stubEnv('NEXT_PUBLIC_VISUAL_QA', '1')
    const fixture = { chess: { roomId: 'qa' } }
    vi.stubGlobal('window', { location: { hostname: 'capture.example' }, __GC_QA__: fixture })
    expect(readVisualQaFixture()).toEqual(fixture)

    // Any other value of the build flag leaves the channel closed.
    vi.stubEnv('NEXT_PUBLIC_VISUAL_QA', '0')
    expect(readVisualQaFixture()).toBeNull()
  })

  it('never reads a fixture during server rendering', () => {
    vi.stubGlobal('window', undefined)
    expect(readVisualQaFixture()).toBeNull()
  })
})
