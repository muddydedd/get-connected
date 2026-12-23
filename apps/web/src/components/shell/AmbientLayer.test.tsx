// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AmbientLayer } from './AmbientLayer'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-ambient')
  document.documentElement.style.removeProperty('--ambient-x')
  document.documentElement.style.removeProperty('--ambient-y')
})

describe('AmbientLayer', () => {
  it('is not in the DOM at rest so first paint stays unchanged', () => {
    render(<AmbientLayer />)
    expect(document.querySelector('.ambient')).toBeNull()
    expect(document.documentElement.dataset.ambient).toBeUndefined()
  })

  it('mounts the texture on the first pointer move and follows the pointer', async () => {
    render(<AmbientLayer />)
    act(() => {
      fireEvent.pointerMove(window, { clientX: 100, clientY: 200 })
    })
    const layer = document.querySelector<HTMLElement>('.ambient')
    expect(layer).toBeTruthy()
    expect(layer?.getAttribute('aria-hidden')).toBe('true')
    await waitFor(() => expect(document.documentElement.dataset.ambient).toBe('on'))
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--ambient-x')).toMatch(/%$/),
    )
    expect(document.documentElement.style.getPropertyValue('--ambient-y')).toMatch(/%$/)
  })

  it('activates from the keyboard as well', async () => {
    render(<AmbientLayer />)
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' })
    })
    expect(document.querySelector('.ambient')).toBeTruthy()
    await waitFor(() => expect(document.documentElement.dataset.ambient).toBe('on'))
  })

  it('removes the layer state and listeners on unmount', async () => {
    const view = render(<AmbientLayer />)
    act(() => {
      fireEvent.pointerMove(window, { clientX: 50, clientY: 60 })
    })
    await waitFor(() => expect(document.documentElement.dataset.ambient).toBe('on'))
    view.unmount()
    expect(document.documentElement.dataset.ambient).toBeUndefined()
    expect(document.documentElement.style.getPropertyValue('--ambient-x')).toBe('')
    // A later pointer move must not resurrect anything after unmount.
    fireEvent.pointerMove(window, { clientX: 10, clientY: 10 })
    expect(document.querySelector('.ambient')).toBeNull()
  })
})
