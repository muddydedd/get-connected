'use client'

import { useSyncExternalStore } from 'react'

/**
 * Room and game sound engine (Phase 14 P14.03, extended in Phase 17 P17.04).
 *
 * One small Web Audio synthesiser for every cue in the product:
 *
 *   - categories: match found, messages, notifications, dice, token moves,
 *     captures, chess moves, check and victory;
 *   - every sound is a short oscillator recipe (no audio files, no network);
 *   - the AudioContext is created lazily and only after a real user gesture
 *     (`installSoundUnlock` listens for the first pointer / key / touch), so
 *     browsers never auto-play anything and nothing is queued before consent;
 *   - a global mute plus one persisted mute per category (`gc:sound:prefs`);
 *     the global flag is mirrored to the legacy `gc:room:sound` key so the
 *     room header toggle and this panel always agree;
 *   - playback is de-duplicated by key (`notification:invite-...`) and
 *     throttled per category, so a reconnected socket that replays the same
 *     state never doubles a sound;
 *   - every failure is swallowed: no sound is better than a broken room.
 */

export type SoundCategory =
  'match' | 'message' | 'notification' | 'dice' | 'move' | 'capture' | 'chess' | 'check' | 'victory'

export interface SoundCategoryInfo {
  readonly key: SoundCategory
  readonly label: string
  readonly hint: string
}

/** Display order of the per-category mutes in the sound panel. */
export const SOUND_CATEGORIES: readonly SoundCategoryInfo[] = [
  { key: 'match', label: 'Match found', hint: 'A room or game is ready to start' },
  { key: 'message', label: 'Messages', hint: 'A new message in the room' },
  { key: 'notification', label: 'Notifications', hint: 'Invitations and friend updates' },
  { key: 'dice', label: 'Dice', hint: 'A dice roll in Ludo' },
  { key: 'move', label: 'Token moves', hint: 'A token moving on the board' },
  { key: 'capture', label: 'Captures', hint: 'A token sent back home' },
  { key: 'chess', label: 'Chess moves', hint: 'A piece moving in Chess' },
  { key: 'check', label: 'Check', hint: 'A king is in check' },
  { key: 'victory', label: 'Victory', hint: 'A game finishing with a winner' },
]

export interface SoundPrefs {
  /** Global mute. False silences every category at once. */
  readonly global: boolean
  readonly categories: Readonly<Record<SoundCategory, boolean>>
}

export type SoundPrefsListener = () => void

const PREFS_KEY = 'gc:sound:prefs'
const LEGACY_KEY = 'gc:room:sound'
const RECENT_KEY_LIMIT = 160

function categoriesAll(on: boolean): Record<SoundCategory, boolean> {
  const record = {} as Record<SoundCategory, boolean>
  for (const info of SOUND_CATEGORIES) record[info.key] = on
  return record
}

function defaultPrefs(): SoundPrefs {
  return { global: true, categories: categoriesAll(true) }
}

const FALLBACK_PREFS: SoundPrefs = defaultPrefs()

function loadPrefs(): SoundPrefs {
  if (typeof window === 'undefined') return FALLBACK_PREFS
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { global?: unknown; muted?: unknown }
      const categories = categoriesAll(true)
      if (Array.isArray(parsed.muted)) {
        for (const key of parsed.muted) {
          if (
            typeof key === 'string' &&
            (SOUND_CATEGORIES as readonly { key: string }[]).some((c) => c.key === key)
          ) {
            categories[key as SoundCategory] = false
          }
        }
      }
      return { global: parsed.global !== false, categories }
    }
    // Migration from the Phase 14 key: only the global toggle existed then.
    if (window.localStorage.getItem(LEGACY_KEY) === 'off') {
      return { global: false, categories: categoriesAll(true) }
    }
  } catch {
    // Storage unavailable (private mode): defaults apply.
  }
  return FALLBACK_PREFS
}

function persistPrefs(value: SoundPrefs): void {
  if (typeof window === 'undefined') return
  try {
    const muted = SOUND_CATEGORIES.filter((info) => !value.categories[info.key]).map(
      (info) => info.key,
    )
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ global: value.global, muted }))
    window.localStorage.setItem(LEGACY_KEY, value.global ? 'on' : 'off')
  } catch {
    // The preference still lives in memory for this tab.
  }
}

let prefs: SoundPrefs = loadPrefs()
const prefListeners = new Set<SoundPrefsListener>()

/** Snapshot for `useSyncExternalStore`; a new object only when a mute changes. */
export function readSoundPrefs(): SoundPrefs {
  return prefs
}

export function readServerSoundPrefs(): SoundPrefs {
  return FALLBACK_PREFS
}

export function subscribeSoundPrefs(listener: SoundPrefsListener): () => void {
  prefListeners.add(listener)
  return () => {
    prefListeners.delete(listener)
  }
}

function commitPrefs(next: SoundPrefs): void {
  prefs = next
  persistPrefs(next)
  for (const listener of prefListeners) {
    try {
      listener()
    } catch {
      // A subscriber error never breaks the toggle.
    }
  }
}

/** Global mute. Also mirrored to the legacy room key read by the chat store. */
export function setGlobalSound(on: boolean): void {
  if (prefs.global === on) return
  commitPrefs({ ...prefs, global: on })
}

/** Per-category mute (one of the nine cues). */
export function setCategorySound(category: SoundCategory, on: boolean): void {
  if (prefs.categories[category] === on) return
  commitPrefs({ ...prefs, categories: { ...prefs.categories, [category]: on } })
}

/** True only when the global mute is off and this category is not muted. */
export function isSoundEnabled(category: SoundCategory): boolean {
  return prefs.global && prefs.categories[category]
}

/** React binding for the sound panel (kept in sync with the header toggle). */
export function useSoundPrefs(): SoundPrefs {
  return useSyncExternalStore(subscribeSoundPrefs, readSoundPrefs, readServerSoundPrefs)
}

// ---------------------------------------------------------------------------
// Audio synthesis
// ---------------------------------------------------------------------------

interface SoundNote {
  readonly hz: number
  readonly at: number
  readonly dur: number
  readonly wave?: OscillatorType
  readonly gain?: number
}

interface SoundRecipe {
  readonly notes: readonly SoundNote[]
  /** Minimum gap between two plays of this category (anti-overlap). */
  readonly gapMs: number
}

const sine = (hz: number, at: number, dur = 0.14, gain = 0.045): SoundNote => ({
  hz,
  at,
  dur,
  gain,
})

const RECIPES: Readonly<Record<SoundCategory, SoundRecipe>> = {
  match: {
    notes: [sine(523.25, 0, 0.16), sine(659.25, 0.09, 0.16), sine(783.99, 0.18, 0.2, 0.05)],
    gapMs: 300,
  },
  message: { notes: [sine(880, 0, 0.12), sine(1174.66, 0.09, 0.12)], gapMs: 150 },
  notification: { notes: [sine(987.77, 0, 0.12), sine(1318.51, 0.1, 0.14)], gapMs: 200 },
  dice: {
    notes: [
      { hz: 196, at: 0, dur: 0.045, wave: 'triangle', gain: 0.06 },
      { hz: 262, at: 0.06, dur: 0.045, wave: 'triangle', gain: 0.05 },
      { hz: 196, at: 0.12, dur: 0.05, wave: 'triangle', gain: 0.05 },
    ],
    gapMs: 80,
  },
  move: { notes: [{ hz: 440, at: 0, dur: 0.07, wave: 'sine', gain: 0.04 }], gapMs: 45 },
  capture: { notes: [sine(392, 0, 0.1, 0.05), sine(293.66, 0.08, 0.14, 0.05)], gapMs: 80 },
  chess: { notes: [{ hz: 330, at: 0, dur: 0.06, wave: 'triangle', gain: 0.045 }], gapMs: 45 },
  check: { notes: [sine(698.46, 0, 0.1, 0.055), sine(698.46, 0.12, 0.14, 0.055)], gapMs: 200 },
  victory: {
    notes: [
      sine(523.25, 0, 0.18, 0.05),
      sine(659.25, 0.11, 0.18, 0.05),
      sine(783.99, 0.22, 0.18, 0.05),
      sine(1046.5, 0.33, 0.26, 0.055),
    ],
    gapMs: 400,
  },
}

type AudioContextFactory = () => AudioContext | null

let audioFactory: AudioContextFactory | null = null
let context: AudioContext | null = null
let unlocked = false
const recentKeys: string[] = []
const recentKeySet = new Set<string>()
const lastPlayedAt = new Map<SoundCategory, number>()

function createDefaultContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    return new Ctor()
  } catch {
    return null
  }
}

function ensureContext(): AudioContext | null {
  if (context) return context
  try {
    context = audioFactory ? audioFactory() : createDefaultContext()
  } catch {
    context = null
  }
  return context
}

/**
 * Creates (or resumes) the AudioContext. Returns true when audio is ready.
 * Called from the first real gesture by `installSoundUnlock`, and again from
 * every toggle so turning sound back on inside a click unlocks immediately.
 */
export function unlockAudio(): boolean {
  const current = ensureContext()
  if (!current) return false
  try {
    if (current.state === 'suspended') void current.resume().catch(() => undefined)
    unlocked = true
    return true
  } catch {
    return false
  }
}

/** True once a user gesture has unlocked audio in this tab. */
export function isAudioUnlocked(): boolean {
  return unlocked
}

/**
 * Listens for the first user gestures and unlocks audio. Kept for the whole
 * app lifetime (the AudioContext may be suspended again by the browser after
 * silence, and the next gesture resumes it). Returns an uninstall function.
 */
export function installSoundUnlock(): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onGesture = () => {
    unlockAudio()
  }
  window.addEventListener('pointerdown', onGesture, true)
  window.addEventListener('keydown', onGesture, true)
  window.addEventListener('touchstart', onGesture, true)
  return () => {
    window.removeEventListener('pointerdown', onGesture, true)
    window.removeEventListener('keydown', onGesture, true)
    window.removeEventListener('touchstart', onGesture, true)
  }
}

function rememberKey(key: string): boolean {
  if (recentKeySet.has(key)) return false
  recentKeys.push(key)
  recentKeySet.add(key)
  while (recentKeys.length > RECENT_KEY_LIMIT) {
    const oldest = recentKeys.shift()
    if (oldest !== undefined) recentKeySet.delete(oldest)
  }
  return true
}

export interface PlaySoundOptions {
  /**
   * Stable identifier of the thing that caused the sound (for example
   * `invite:<createdAt>:<by>:<game>`). A key plays at most once, which keeps
   * socket replays after a reconnect silent.
   */
  readonly key?: string
}

/**
 * Plays one cue when sound is unlocked, this category is not muted and the
 * throttle/dedupe window allows it. Returns true when a sound was scheduled.
 */
export function playSound(category: SoundCategory, options?: PlaySoundOptions): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (!isSoundEnabled(category)) return false
    if (!unlocked) return false
    const current = ensureContext()
    if (!current) return false
    if (current.state === 'suspended') void current.resume().catch(() => undefined)
    if (options?.key !== undefined && !rememberKey(options.key)) return false
    const now = Date.now()
    const recipe = RECIPES[category]
    const last = lastPlayedAt.get(category)
    if (last !== undefined && now - last < recipe.gapMs) return false
    lastPlayedAt.set(category, now)
    const start = current.currentTime + 0.01
    for (const note of recipe.notes) {
      const oscillator = current.createOscillator()
      const gain = current.createGain()
      oscillator.type = note.wave ?? 'sine'
      oscillator.frequency.value = note.hz
      const at = start + note.at
      const peak = note.gain ?? 0.045
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(peak, at + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + note.dur)
      oscillator.connect(gain)
      gain.connect(current.destination)
      oscillator.start(at)
      oscillator.stop(at + note.dur + 0.02)
    }
    return true
  } catch {
    // Audio is a nicety; no sound is better than a broken room.
    return false
  }
}

/** Soft two-tone chime for incoming room messages (kept for existing callers). */
export function playRoomChime(key?: string): void {
  playSound('message', key !== undefined ? { key } : undefined)
}

/** Test seam: replace the AudioContext factory (pass null to restore). */
export function __setAudioFactoryForTests(factory: AudioContextFactory | null): void {
  audioFactory = factory
}

/** Test seam: close and forget the context, unlocked state and dedupe memory. */
export function __resetSoundEngineForTests(): void {
  try {
    if (context && typeof context.close === 'function') void context.close().catch(() => undefined)
  } catch {
    // A fake context may not implement close.
  }
  context = null
  unlocked = false
  audioFactory = null
  recentKeys.length = 0
  recentKeySet.clear()
  lastPlayedAt.clear()
  prefs = loadPrefs()
}
