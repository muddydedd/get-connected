import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LIQUID_BUDGET } from './hero-liquid'

/**
 * Phase 05 unit tests: the liquid layer's rendering budget and teardown
 * contract (P05.03). Node environment - no WebGL is created here.
 */
describe('liquid hero budget', () => {
  it('caps pixel ratio, draw calls and frame rate and defines a rest threshold', () => {
    expect(LIQUID_BUDGET.maxPixelRatio).toBeLessThanOrEqual(1.5)
    expect(LIQUID_BUDGET.maxDrawCalls).toBe(1)
    expect(LIQUID_BUDGET.frameIntervalMs).toBeGreaterThanOrEqual(1000 / 30)
    expect(LIQUID_BUDGET.restFade).toBeGreaterThan(0)
  })

  it('starts fully transparent so the resting frame never changes the static motif', () => {
    const source = readFileSync(fileURLToPath(new URL('./hero-liquid.ts', import.meta.url)), 'utf8')
    expect(source).toMatch(/uFade:\s*\{\s*value:\s*0\s*\}/)
    // Every visible term of the fragment shader is scaled by uFade.
    expect(source).toContain('centre.a * uFade')
  })

  it('releases GPU resources and handles context loss', () => {
    const source = readFileSync(fileURLToPath(new URL('./hero-liquid.ts', import.meta.url)), 'utf8')
    for (const call of [
      'geometry.dispose()',
      'material.dispose()',
      'image.dispose()',
      'renderer.dispose()',
      'renderer.forceContextLoss()',
      "addEventListener('webglcontextlost'",
      "removeEventListener('webglcontextlost'",
      'resizeObserver?.disconnect()',
      'cancelAnimationFrame(raf)',
    ]) {
      expect(source, call).toContain(call)
    }
  })
})
