// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SOUND_CATEGORIES,
  __resetSoundEngineForTests,
  __setAudioFactoryForTests,
  installSoundUnlock,
  isAudioUnlocked,
  isSoundEnabled,
  playRoomChime,
  playSound,
  readSoundPrefs,
  setCategorySound,
  setGlobalSound,
} from './room-sound'

/**
 * Phase 17 sound engine tests (P17.04): audio stays silent until a real user
 * gesture unlocks it, the global and per-category mutes are honoured and
 * persisted, and keyed/throttled playback never doubles a cue.
 */

interface FakeAudio {
  readonly osc: number
  readonly resumes: number
  readonly context: AudioContext
}

function installFakeAudio(): FakeAudio {
  const counts = { osc: 0, resumes: 0 }
  const context = {
    state: 'suspended' as AudioContextState,
    currentTime: 0,
    destination: {},
    resume: () => {
      counts.resumes += 1
      context.state = 'running'
      return Promise.resolve()
    },
    close: () => Promise.resolve(),
    createOscillator: () => {
      counts.osc += 1
      return {
        type: 'sine',
        frequency: { value: 0 },
        connect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      }
    },
    createGain: () => ({
      gain: {
        setValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
    }),
  }
  __setAudioFactoryForTests(() => context as unknown as AudioContext)
  return {
    get osc() {
      return counts.osc
    },
    get resumes() {
      return counts.resumes
    },
    context: context as unknown as AudioContext,
  }
}

beforeEach(() => {
  window.localStorage.clear()
  __resetSoundEngineForTests()
})

afterEach(() => {
  __resetSoundEngineForTests()
  vi.useRealTimers()
})

describe('sound unlock', () => {
  it('plays nothing before a gesture and everything after unlockAudio', () => {
    const audio = installFakeAudio()
    expect(isAudioUnlocked()).toBe(false)
    expect(playSound('match')).toBe(false)
    expect(audio.osc).toBe(0)

    // The unlock listener is installed per app shell; a key press is a gesture.
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(isAudioUnlocked()).toBe(true)
    expect(audio.resumes).toBe(1)

    expect(playSound('match')).toBe(true)
    // match = three-note recipe.
    expect(audio.osc).toBe(3)
    uninstall()
  })
})

describe('mutes', () => {
  it('honours the global mute, persists it and mirrors the legacy room key', () => {
    const audio = installFakeAudio()
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

    setGlobalSound(false)
    expect(isSoundEnabled('message')).toBe(false)
    expect(readSoundPrefs().global).toBe(false)
    expect(playSound('message')).toBe(false)
    expect(audio.osc).toBe(0)
    expect(window.localStorage.getItem('gc:room:sound')).toBe('off')
    const stored = JSON.parse(window.localStorage.getItem('gc:sound:prefs') ?? '{}') as {
      global?: boolean
      muted?: string[]
    }
    expect(stored.global).toBe(false)
    expect(stored.muted).toEqual([])

    setGlobalSound(true)
    expect(window.localStorage.getItem('gc:room:sound')).toBe('on')
    expect(playSound('message')).toBe(true)
    uninstall()
  })

  it('mutes one category without touching the others and reloads them on reset', () => {
    const audio = installFakeAudio()
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

    setCategorySound('dice', false)
    expect(isSoundEnabled('dice')).toBe(false)
    expect(isSoundEnabled('victory')).toBe(true)
    expect(playSound('dice')).toBe(false)
    expect(playSound('victory')).toBe(true)
    expect(audio.osc).toBeGreaterThan(0)

    const stored = JSON.parse(window.localStorage.getItem('gc:sound:prefs') ?? '{}') as {
      muted?: string[]
    }
    expect(stored.muted).toEqual(['dice'])

    // A fresh page load reads the persisted per-category mute back.
    __resetSoundEngineForTests()
    expect(readSoundPrefs().categories.dice).toBe(false)
    expect(readSoundPrefs().categories.message).toBe(true)
    uninstall()
  })

  it('migrates the Phase 14 room key (off) to the global mute', () => {
    window.localStorage.setItem('gc:room:sound', 'off')
    __resetSoundEngineForTests()
    expect(readSoundPrefs().global).toBe(false)
    expect(window.localStorage.getItem('gc:sound:prefs')).toBeNull()
  })

  it('covers all nine cue categories', () => {
    expect(SOUND_CATEGORIES.map((info) => info.key)).toEqual([
      'match',
      'message',
      'notification',
      'dice',
      'move',
      'capture',
      'chess',
      'check',
      'victory',
    ])
  })
})

describe('dedupe and throttling', () => {
  it('plays a keyed cue at most once, even when the same state is replayed', () => {
    const audio = installFakeAudio()
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z'))
    expect(playSound('notification', { key: 'invite:1' })).toBe(true)
    const afterFirst = audio.osc
    vi.advanceTimersByTime(1000)
    expect(playSound('notification', { key: 'invite:1' })).toBe(false)
    expect(audio.osc).toBe(afterFirst)
    // A different invitation does ring.
    expect(playSound('notification', { key: 'invite:2' })).toBe(true)
    expect(audio.osc).toBeGreaterThan(afterFirst)
    uninstall()
  })

  it('throttles bursts inside one category while letting other categories through', () => {
    const audio = installFakeAudio()
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z'))
    expect(playSound('move', { key: 'm1' })).toBe(true)
    const afterFirst = audio.osc
    // Two moves in the same millisecond: the second is dropped.
    expect(playSound('move', { key: 'm2' })).toBe(false)
    expect(audio.osc).toBe(afterFirst)
    // A capture in that same instant is a different category and plays.
    expect(playSound('capture', { key: 'c1' })).toBe(true)
    expect(audio.osc).toBeGreaterThan(afterFirst)
    vi.advanceTimersByTime(60)
    expect(playSound('move', { key: 'm3' })).toBe(true)
    uninstall()
  })

  it('keeps playRoomChime as the message cue alias', () => {
    const audio = installFakeAudio()
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    playRoomChime()
    // message = two-note recipe.
    expect(audio.osc).toBe(2)
    uninstall()
  })

  it('never throws when the AudioContext factory fails', () => {
    __setAudioFactoryForTests(() => {
      throw new Error('no audio device')
    })
    const uninstall = installSoundUnlock()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(isAudioUnlocked()).toBe(false)
    expect(() => playSound('victory')).not.toThrow()
    expect(playSound('victory')).toBe(false)
    uninstall()
  })
})
