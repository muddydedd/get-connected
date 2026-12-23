// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INITIAL_APPEARANCE_STATE,
  registerAccountThemeSync,
  useAppearanceStore,
} from '@/stores/appearance'
import { ThemeSwitcher } from './ThemeSwitcher'

function reset() {
  cleanup()
  registerAccountThemeSync(null)
  useAppearanceStore.setState(INITIAL_APPEARANCE_STATE)
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-motion')
}

beforeEach(reset)
afterEach(reset)

describe('ThemeSwitcher', () => {
  it('renders a labelled trigger in its resting state', () => {
    render(<ThemeSwitcher />)
    const trigger = screen.getByRole('button', {
      name: 'Change theme. Current theme: Crimson Night',
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('hydrates the stored device theme after mount without hydrating mismatches', () => {
    window.localStorage.setItem('gc.theme', 'MONOCHROME')
    render(<ThemeSwitcher />)
    // ThemeProvider calls hydrate() in a mount effect; the boot script has
    // already set the attribute before paint, so nothing visibly changes.
    act(() => useAppearanceStore.getState().hydrate())
    expect(document.documentElement.getAttribute('data-theme')).toBe('MONOCHROME')
    expect(
      screen.getByRole('button', { name: 'Change theme. Current theme: Monochrome' }),
    ).toBeTruthy()
  })

  it('opens a radio group on click and focuses the active theme', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitcher />)
    const trigger = screen.getByRole('button', { name: /Change theme/ })
    await user.click(trigger)

    const group = screen.getByRole('radiogroup', { name: 'Theme' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((radio) => radio.textContent?.replace('Active', '').trim())).toEqual([
      'Crimson Night',
      'Sakura Pink',
      'Monochrome',
      'Pure Light',
    ])
    expect(radios[0]?.getAttribute('aria-checked')).toBe('true')
    expect(radios[1]?.getAttribute('aria-checked')).toBe('false')
    expect(document.activeElement).toBe(radios[0])
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('opens from the keyboard with ArrowDown', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitcher />)
    await user.tab()
    const trigger = screen.getByRole('button', { name: /Change theme/ })
    expect(document.activeElement).toBe(trigger)
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('radiogroup')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[0])
  })

  it('moves and selects with arrow keys, persisting the theme on the device', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitcher />)
    await user.click(screen.getByRole('button', { name: /Change theme/ }))
    const group = screen.getByRole('radiogroup')

    await user.keyboard('{ArrowDown}')
    expect(screen.getAllByRole('radio')[1]?.getAttribute('aria-checked')).toBe('true')
    expect(document.documentElement.getAttribute('data-theme')).toBe('SAKURA_PINK')
    expect(window.localStorage.getItem('gc.theme')).toBe('SAKURA_PINK')

    // Wrap-around in both directions.
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(screen.getAllByRole('radio')[3]?.getAttribute('aria-checked')).toBe('true')
    expect(window.localStorage.getItem('gc.theme')).toBe('PURE_LIGHT')

    await user.keyboard('{Home}')
    expect(screen.getAllByRole('radio')[0]?.getAttribute('aria-checked')).toBe('true')
    await user.keyboard('{End}')
    expect(screen.getAllByRole('radio')[3]?.getAttribute('aria-checked')).toBe('true')

    // Only the two appearance keys ever appear in device storage.
    expect(Object.keys(window.localStorage).sort()).toEqual(['gc.theme'])
    expect(group.contains(document.activeElement)).toBe(true)
  })

  it('closes on Escape and returns focus to the trigger, keeping the choice', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitcher />)
    const trigger = screen.getByRole('button', { name: /Change theme/ })
    await user.click(trigger)
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-label')).toBe('Change theme. Current theme: Sakura Pink')
    expect(useAppearanceStore.getState().theme).toBe('SAKURA_PINK')
  })

  it('selects a theme with Enter or a click on an option', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitcher />)
    await user.click(screen.getByRole('button', { name: /Change theme/ }))
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(useAppearanceStore.getState().theme).toBe('MONOCHROME')
    expect(document.documentElement.getAttribute('data-theme')).toBe('MONOCHROME')

    await user.click(screen.getByRole('radio', { name: /Pure Light/ }))
    expect(useAppearanceStore.getState().theme).toBe('PURE_LIGHT')
    expect(window.localStorage.getItem('gc.theme')).toBe('PURE_LIGHT')
  })

  it('closes on a pointer press outside and on Tab', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <ThemeSwitcher />
        <button type="button">Outside</button>
      </div>,
    )
    await user.click(screen.getByRole('button', { name: /Change theme/ }))
    expect(screen.getByRole('radiogroup')).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('radiogroup')).toBeNull()

    await user.click(screen.getByRole('button', { name: /Change theme/ }))
    await user.tab()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('lets a signed-in account theme win over the device theme (Phase 08 hook)', async () => {
    const user = userEvent.setup()
    const sync = vi.fn()
    registerAccountThemeSync(sync)
    window.localStorage.setItem('gc.theme', 'SAKURA_PINK')

    render(<ThemeSwitcher />)
    act(() => useAppearanceStore.getState().hydrate())
    expect(useAppearanceStore.getState().theme).toBe('SAKURA_PINK')

    // Phase 08 loads the member's saved account theme.
    act(() => useAppearanceStore.getState().setAccountTheme('PURE_LIGHT'))
    expect(
      await screen.findByRole('button', { name: 'Change theme. Current theme: Pure Light' }),
    ).toBeTruthy()
    expect(document.documentElement.getAttribute('data-theme')).toBe('PURE_LIGHT')

    // Changing the theme while signed in syncs to the account and never
    // overwrites the guest device key.
    await user.click(screen.getByRole('button', { name: /Change theme/ }))
    await user.keyboard('{Home}')
    expect(useAppearanceStore.getState().theme).toBe('CRIMSON_NIGHT')
    expect(sync).toHaveBeenCalledWith('CRIMSON_NIGHT')
    expect(window.localStorage.getItem('gc.theme')).toBe('SAKURA_PINK')
    expect(document.documentElement.getAttribute('data-theme')).toBe('CRIMSON_NIGHT')

    // Signing out falls back to the device preference.
    act(() => useAppearanceStore.getState().setAccountTheme(null))
    expect(document.documentElement.getAttribute('data-theme')).toBe('SAKURA_PINK')
    expect(
      screen.getByRole('button', { name: 'Change theme. Current theme: Sakura Pink' }),
    ).toBeTruthy()
  })
})
