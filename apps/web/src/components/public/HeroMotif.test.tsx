// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const createLiquidHero = vi.fn()
vi.mock('./hero-liquid', () => ({
  createLiquidHero: (...args: unknown[]) => createLiquidHero(...args),
  LIQUID_BUDGET: {
    maxPixelRatio: 1.5,
    maxDrawCalls: 1,
    frameIntervalMs: 1000 / 30,
    restFade: 0.012,
  },
}))

import { HeroMotif } from './HeroMotif'

interface FakeScene {
  setPointer: ReturnType<typeof vi.fn>
  setActive: ReturnType<typeof vi.fn>
  setTheme: ReturnType<typeof vi.fn>
  setPaused: ReturnType<typeof vi.fn>
  isRunning: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}

let scenes: FakeScene[] = []
let lostHandlers: Array<() => void> = []
let reducedMotion = false
let webglSupported = true

function makeScene(): FakeScene {
  return {
    setPointer: vi.fn(),
    setActive: vi.fn(),
    setTheme: vi.fn(),
    setPaused: vi.fn(),
    isRunning: vi.fn(() => false),
    dispose: vi.fn(),
  }
}

function stubMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion: reduce') ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

beforeEach(() => {
  reducedMotion = false
  webglSupported = true
  scenes = []
  lostHandlers = []
  createLiquidHero.mockReset()
  createLiquidHero.mockImplementation(
    async (_canvas: HTMLCanvasElement, options: { onLost?: () => void }) => {
      const scene = makeScene()
      scenes.push(scene)
      if (options.onLost) lostHandlers.push(options.onLost)
      return scene
    },
  )
  stubMatchMedia()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    webglSupported ? ({} as never) : null,
  )
  document.documentElement.removeAttribute('data-motion')
  document.documentElement.removeAttribute('data-theme')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function plate(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.hero__plate')
  if (!element) throw new Error('hero plate not rendered')
  return element
}

describe('HeroMotif fallback and resting state', () => {
  it('renders only the static motif (no canvas, no Three.js import) before interaction', async () => {
    render(<HeroMotif />)
    const host = plate()
    expect(host.getAttribute('data-liquid')).toBe('static')
    expect(host.querySelector('.hero__art')).toBeTruthy()
    expect(host.querySelectorAll('.star')).toHaveLength(3)
    expect(host.querySelector('canvas')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(createLiquidHero).not.toHaveBeenCalled()
  })

  it('keeps the static motif for reduced-motion visitors and never loads the scene', async () => {
    reducedMotion = true
    render(<HeroMotif />)
    fireEvent.pointerEnter(plate(), { clientX: 10, clientY: 10 })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(createLiquidHero).not.toHaveBeenCalled()
    expect(plate().getAttribute('data-liquid')).toBe('static')
    expect(plate().querySelector('canvas')).toBeNull()
  })

  it('keeps the static motif when the visitor has turned decorative motion off', async () => {
    document.documentElement.dataset.motion = 'off'
    render(<HeroMotif />)
    fireEvent.pointerEnter(plate(), { clientX: 10, clientY: 10 })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(createLiquidHero).not.toHaveBeenCalled()
    expect(plate().querySelector('canvas')).toBeNull()
  })

  it('keeps the static motif when WebGL is unavailable', async () => {
    webglSupported = false
    render(<HeroMotif />)
    fireEvent.pointerEnter(plate(), { clientX: 10, clientY: 10 })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(createLiquidHero).not.toHaveBeenCalled()
    expect(plate().getAttribute('data-liquid')).toBe('static')
    expect(plate().querySelector('canvas')).toBeNull()
    // The static ornament stays: the artwork and its stars are still there.
    expect(plate().querySelector('.hero__art')).toBeTruthy()
    expect(plate().querySelectorAll('.star')).toHaveLength(3)
  })

  it('stays on the static motif when the scene fails to start', async () => {
    createLiquidHero.mockRejectedValueOnce(new Error('context creation failed'))
    render(<HeroMotif />)
    await act(async () => {
      fireEvent.pointerEnter(plate(), { clientX: 10, clientY: 10 })
    })
    await waitFor(() => expect(createLiquidHero).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(plate().querySelector('canvas')).toBeNull())
    expect(plate().getAttribute('data-liquid')).toBe('static')
    expect(screen.queryByRole('img')).toBeNull()
  })
})

describe('HeroMotif liquid layer lifecycle', () => {
  it('lazy-loads on first pointer interaction, follows the pointer and starts active', async () => {
    render(<HeroMotif />)
    const host = plate()
    // jsdom has no layout: give the 295 x 192 plate its real box so pointer
    // coordinates can be normalised against it.
    host.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 295,
        bottom: 192,
        width: 295,
        height: 192,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
    await act(async () => {
      fireEvent.pointerEnter(host, { clientX: 20, clientY: 10 })
    })
    await waitFor(() => expect(host.getAttribute('data-liquid')).toBe('live'))
    expect(createLiquidHero).toHaveBeenCalledTimes(1)
    const canvas = host.querySelector('canvas')
    expect(canvas).toBeTruthy()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(canvas?.className).toBe('hero-liquid')
    const scene = scenes[0] as FakeScene
    expect(scene.setActive).toHaveBeenCalledWith(true)
    expect(scene.setPaused).toHaveBeenCalledWith(false)
    expect(scene.setTheme).toHaveBeenCalledWith('#e5949e')

    // A second interaction reuses the live scene, and leaving deactivates it.
    scene.setPointer.mockClear()
    fireEvent.pointerMove(host, { clientX: 147.5, clientY: 96 })
    expect(scene.setPointer).toHaveBeenLastCalledWith(0.5, 0.5)
    fireEvent.pointerLeave(host)
    expect(scene.setActive).toHaveBeenLastCalledWith(false)
    expect(createLiquidHero).toHaveBeenCalledTimes(1)
  })

  it('retints the scene when the theme changes on <html>', async () => {
    render(<HeroMotif />)
    const host = plate()
    await act(async () => {
      fireEvent.pointerEnter(host, { clientX: 20, clientY: 10 })
    })
    await waitFor(() => expect(host.getAttribute('data-liquid')).toBe('live'))
    const scene = scenes[0] as FakeScene
    scene.setTheme.mockClear()
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'PURE_LIGHT')
      await Promise.resolve()
    })
    await waitFor(() => expect(scene.setTheme).toHaveBeenCalled())
  })

  it('pauses while the tab is hidden and resumes when visible again', async () => {
    render(<HeroMotif />)
    const host = plate()
    await act(async () => {
      fireEvent.pointerEnter(host, { clientX: 20, clientY: 10 })
    })
    await waitFor(() => expect(host.getAttribute('data-liquid')).toBe('live'))
    const scene = scenes[0] as FakeScene
    scene.setPaused.mockClear()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(scene.setPaused).toHaveBeenCalledWith(true)
    hidden.mockReturnValue(false)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(scene.setPaused).toHaveBeenCalledWith(false)
    hidden.mockRestore()
  })

  it('falls back to the static motif and disposes the scene when the context is lost', async () => {
    render(<HeroMotif />)
    const host = plate()
    await act(async () => {
      fireEvent.pointerEnter(host, { clientX: 20, clientY: 10 })
    })
    await waitFor(() => expect(host.getAttribute('data-liquid')).toBe('live'))
    const scene = scenes[0] as FakeScene
    await act(async () => {
      lostHandlers[0]?.()
    })
    await waitFor(() => expect(host.querySelector('canvas')).toBeNull())
    expect(host.getAttribute('data-liquid')).toBe('static')
    expect(host.querySelector('.hero__art')).toBeTruthy()
    expect(scene.dispose).toHaveBeenCalledTimes(1)
  })

  it('disposes the scene and its GPU resources on unmount', async () => {
    const view = render(<HeroMotif />)
    const host = plate()
    await act(async () => {
      fireEvent.pointerEnter(host, { clientX: 20, clientY: 10 })
    })
    await waitFor(() => expect(host.getAttribute('data-liquid')).toBe('live'))
    const scene = scenes[0] as FakeScene
    view.unmount()
    expect(scene.dispose).toHaveBeenCalledTimes(1)
  })
})
