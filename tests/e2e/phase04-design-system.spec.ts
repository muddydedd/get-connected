import { expect, test, type Page } from '@playwright/test'

/**
 * Phase 04 end-to-end checks: Minimal Retro components and the four themes.
 *
 * Runs against the production build (`next start`), in the installed Edge.
 * Covers the acceptance list of the phase: stories across reloads and first
 * paint without a flash, keyboard theme switching with focus return, the 404
 * and offline screens, 200% zoom, reduced motion, mobile touch targets,
 * contrast of the supplied tokens, and that a guest leaves nothing personal
 * (only `gc.theme` / `gc.motion`) in device storage.
 */

interface ThemeSpec {
  readonly key: string
  readonly label: string
  readonly scheme: 'dark' | 'light'
  /** Reference tokens that differ from Crimson Night. */
  readonly tokens: Readonly<Record<string, string>>
  readonly bodyBg: string
  readonly bodyColor: string
}

const CRIMSON_TOKENS = {
  '--bg': '#101013',
  '--box': '#19191d',
  '--soft': '#222227',
  '--txt': '#ece9e6',
  '--m': '#a9a6ae',
  '--line': '#2c2b31',
  '--accent': '#e5949e',
  '--hot': '#a34956',
  '--green': '#9cb7a3',
}

const THEMES: readonly ThemeSpec[] = [
  {
    key: 'CRIMSON_NIGHT',
    label: 'Crimson Night',
    scheme: 'dark',
    tokens: CRIMSON_TOKENS,
    bodyBg: 'rgb(16, 16, 19)',
    bodyColor: 'rgb(236, 233, 230)',
  },
  {
    key: 'SAKURA_PINK',
    label: 'Sakura Pink',
    scheme: 'light',
    tokens: {
      '--bg': '#fff8fa',
      '--box': '#f9ebf1',
      '--soft': '#f4e6eb',
      '--accent': '#98576f',
      '--txt': '#38232e',
      '--hot': '#86465f',
      '--line': '#ebdee4',
      '--m': '#795f6c',
      '--green': '#0d9568',
    },
    bodyBg: 'rgb(255, 248, 250)',
    bodyColor: 'rgb(56, 35, 46)',
  },
  {
    key: 'MONOCHROME',
    label: 'Monochrome',
    scheme: 'dark',
    tokens: { ...CRIMSON_TOKENS, '--hot': '#fafafa', '--accent': '#ddd' },
    bodyBg: 'rgb(16, 16, 19)',
    bodyColor: 'rgb(236, 233, 230)',
  },
  {
    key: 'PURE_LIGHT',
    label: 'Pure Light',
    scheme: 'light',
    tokens: {
      '--bg': '#fbfaf9',
      '--box': '#f2f1f0',
      '--soft': '#eae9e6',
      '--txt': '#28272b',
      '--hot': '#343438',
      '--m': '#696970',
      '--line': '#d8d7da',
      '--accent': '#313138',
    },
    bodyBg: 'rgb(251, 250, 249)',
    bodyColor: 'rgb(40, 39, 43)',
  },
]

interface PaintRecord {
  attribute: string
  theme: string | null
  motion: string | null
  /** True when <body> already existed when the attribute changed. */
  bodyExists: boolean
}

/**
 * Records every `data-theme` / `data-motion` change on <html> together with
 * whether the document body existed at that moment. The observer is installed
 * before any page script runs, so a theme set by the inline boot script in
 * <head> is recorded with `bodyExists: false` (before first paint); a theme
 * applied only after hydration is recorded with `bodyExists: true`.
 */
async function trackFirstPaint(page: Page) {
  await page.addInitScript(() => {
    const log: PaintRecord[] = []
    ;(window as unknown as { __gcPaint: PaintRecord[] }).__gcPaint = log
    // Observe the document itself: at document start the parser has not
    // created <html> yet, but the document node already exists.
    new MutationObserver((records) => {
      const root = document.documentElement
      for (const record of records) {
        if (record.type !== 'attributes' || record.target !== root) continue
        log.push({
          attribute: record.attributeName === 'data-motion' ? 'motion' : 'theme',
          theme: root?.getAttribute('data-theme') ?? null,
          motion: root?.getAttribute('data-motion') ?? null,
          bodyExists: document.body !== null,
        })
      }
    }).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-theme', 'data-motion'],
    })
  })
}

function paintLog(page: Page): Promise<PaintRecord[]> {
  return page.evaluate(() => (window as unknown as { __gcPaint?: PaintRecord[] }).__gcPaint ?? [])
}

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

const themeTrigger = (page: Page, label?: string) =>
  page.getByRole('button', {
    name: label ? `Change theme. Current theme: ${label}` : /^Change theme\. Current theme: /,
  })

test.describe('four themes', () => {
  for (const theme of THEMES) {
    test(`${theme.label} is applied before first paint, survives a reload and matches the reference tokens`, async ({
      page,
    }) => {
      const errors = trackErrors(page)
      await page.addInitScript((key) => {
        try {
          window.localStorage.setItem('gc.theme', key)
        } catch {
          // Storage is unavailable; the default theme is checked elsewhere.
        }
      }, theme.key)
      await trackFirstPaint(page)

      await page.goto('/')

      // The stored theme was set in <head>, before <body> existed.
      const first = await paintLog(page)
      expect(first.length).toBeGreaterThan(0)
      expect(first[0]?.theme).toBe(theme.key)
      expect(first[0]?.bodyExists).toBe(false)
      // Hydration did not flip the attribute afterwards.
      expect(new Set(first.map((entry) => entry.theme))).toEqual(new Set([theme.key]))

      // Hydration finished (the switcher announces the stored theme).
      await expect(themeTrigger(page, theme.label)).toHaveAttribute('aria-expanded', 'false')

      const applied = await page.evaluate(() => {
        const html = document.documentElement
        const styles = getComputedStyle(html)
        const body = getComputedStyle(document.body)
        const tokens: Record<string, string> = {}
        for (const name of [
          '--bg',
          '--box',
          '--soft',
          '--txt',
          '--m',
          '--line',
          '--accent',
          '--hot',
          '--green',
        ]) {
          tokens[name] = styles.getPropertyValue(name).trim()
        }
        return {
          dataset: html.getAttribute('data-theme'),
          colorScheme: styles.colorScheme,
          tokens,
          bodyBg: body.backgroundColor,
          bodyColor: body.color,
        }
      })
      expect(applied.dataset).toBe(theme.key)
      expect(applied.colorScheme).toBe(theme.scheme)
      expect(applied.tokens).toMatchObject(theme.tokens)
      expect(applied.bodyBg).toBe(theme.bodyBg)
      expect(applied.bodyColor).toBe(theme.bodyColor)

      // Reload: the theme is still the stored one, again from the first paint.
      await page.reload()
      await expect(themeTrigger(page, theme.label)).toBeVisible()
      const afterReload = await paintLog(page)
      expect(afterReload[0]?.theme).toBe(theme.key)
      expect(afterReload[0]?.bodyExists).toBe(false)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme.key)
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        theme.bodyBg,
      )

      // No hydration warnings or failed requests; only the theme key is stored.
      await page.waitForTimeout(150)
      expect(errors).toEqual([])
      expect(await page.evaluate(() => Object.keys(window.localStorage))).toEqual(['gc.theme'])
    })
  }

  test('with nothing stored, Crimson Night is the default on first paint', async ({ page }) => {
    const errors = trackErrors(page)
    await trackFirstPaint(page)
    await page.goto('/')
    const first = await paintLog(page)
    expect(first[0]?.theme).toBe('CRIMSON_NIGHT')
    expect(first[0]?.bodyExists).toBe(false)
    await expect(themeTrigger(page, 'Crimson Night')).toBeVisible()
    expect(await page.evaluate(() => window.localStorage.length)).toBe(0)
    expect(errors).toEqual([])
  })

  test('an unknown stored theme falls back to Crimson Night', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('gc.theme', 'NEON_GREEN')
    })
    await trackFirstPaint(page)
    await page.goto('/')
    expect(await page.locator('html').getAttribute('data-theme')).toBe('CRIMSON_NIGHT')
    expect((await paintLog(page))[0]?.theme).toBe('CRIMSON_NIGHT')
  })
})

test.describe('theme switcher keyboard flow', () => {
  test('opens from the keyboard, selects with arrows, persists and returns focus on Escape', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')
    await expect(themeTrigger(page, 'Crimson Night')).toBeVisible()
    // The trigger's accessible name follows the active theme, so later
    // interactions use the name-agnostic locator.
    const trigger = themeTrigger(page)

    await trigger.focus()
    await page.keyboard.press('Enter')
    const group = page.getByRole('radiogroup', { name: 'Theme' })
    await expect(group).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')

    const radios = group.getByRole('radio')
    await expect(radios).toHaveCount(4)
    await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')
    // Focus moved into the menu onto the active option.
    await expect(radios.nth(0)).toBeFocused()

    // Selection follows focus; the page changes immediately.
    await page.keyboard.press('ArrowDown')
    await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true')
    await expect(radios.nth(1)).toBeFocused()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
      'rgb(255, 248, 250)',
    )
    expect(await page.evaluate(() => window.localStorage.getItem('gc.theme'))).toBe('SAKURA_PINK')

    // Wrap-around to the last theme and back via End/Home.
    await page.keyboard.press('ArrowUp')
    await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('End')
    await expect(radios.nth(3)).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'PURE_LIGHT')
    await page.keyboard.press('ArrowDown')
    await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(radios.nth(2)).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'MONOCHROME')
    expect(await page.evaluate(() => window.localStorage.getItem('gc.theme'))).toBe('MONOCHROME')

    // Escape closes the menu and hands focus back to the trigger.
    await page.keyboard.press('Escape')
    await expect(group).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toHaveAccessibleName('Change theme. Current theme: Monochrome')

    // The choice survives a reload.
    await page.reload()
    await expect(themeTrigger(page, 'Monochrome')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'MONOCHROME')

    // A new tab in the same context picks the stored theme up as well.
    const second = await page.context().newPage()
    await second.goto('/')
    await expect(themeTrigger(second, 'Monochrome')).toBeVisible()
    await expect(second.locator('html')).toHaveAttribute('data-theme', 'MONOCHROME')
    await second.close()

    await page.waitForTimeout(150)
    expect(errors).toEqual([])
    expect(await page.evaluate(() => Object.keys(window.localStorage))).toEqual(['gc.theme'])
  })

  test('a pointer press outside closes the menu without changing the theme', async ({ page }) => {
    await page.goto('/')
    await expect(themeTrigger(page, 'Crimson Night')).toBeVisible()
    const trigger = themeTrigger(page)
    await trigger.click()
    const group = page.getByRole('radiogroup', { name: 'Theme' })
    await expect(group).toBeVisible()

    // Picking an option applies it straight away.
    await group.getByRole('radio', { name: /Sakura Pink/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')

    await page.locator('h1').click()
    await expect(group).toHaveCount(0)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
  })
})

test.describe('status screens', () => {
  test('an unknown route renders the custom 404 with a real 404 status', async ({ page }) => {
    const response = await page.goto('/missing')
    expect(response?.status()).toBe(404)

    await expect(page.locator('.status__code')).toHaveText('404')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page wandered off.')
    await expect(
      page.getByText('The link may be out of date, or the page may have moved.'),
    ).toBeVisible()
    const home = page.getByRole('link', { name: 'Back to home' })
    await expect(home).toHaveAttribute('href', '/')
    await expect(page.getByRole('link', { name: 'Need help?' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Send feedback' }).first()).toBeVisible()

    // Landmarks and accessible names are present.
    await expect(page.getByRole('banner')).toBeVisible()
    await expect(page.getByRole('main')).toBeVisible()
    await expect(page.getByRole('link', { name: 'getconnected \u2014 home' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Account and appearance' })).toBeVisible()

    // Keyboard: the skip link is the first stop, and "Back to home" recovers.
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
    await home.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
  })

  test('/offline renders the offline screen and Try again reloads when connected', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    const response = await page.goto('/offline')
    expect(response?.status()).toBe(200)

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('You\u2019re offline')
    await expect(
      page.getByText('Check your connection. We\u2019ll try to reconnect you automatically.'),
    ).toBeVisible()
    await expect(page).toHaveTitle(/You\u2019re offline/)
    await expect(page.locator('.tile svg')).toHaveAttribute('aria-hidden', 'true')

    await page.evaluate(() => {
      ;(window as unknown as { __gcReloaded: boolean }).__gcReloaded = false
      window.addEventListener('beforeunload', () => {
        sessionStorage.setItem('gc.test.reload', '1')
      })
    })
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.waitForLoadState('load')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('You\u2019re offline')

    await page.waitForTimeout(150)
    expect(errors).toEqual([])
  })

  test('losing the connection swaps any page for the offline boundary and coming back restores it', async ({
    page,
    context,
  }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')

    await context.setOffline(true)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('You\u2019re offline')
    // While offline, Try again reports instead of silently failing.
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Still offline' })).toHaveText(
      'Still offline. Check your connection and try again.',
    )

    await context.setOffline(false)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
  })

  test('the development gallery is not reachable in the production build', async ({ request }) => {
    for (const path of ['/lab', '/lab/shells/member']) {
      const response = await request.get(path)
      expect(response.status(), path).toBe(404)
    }
  })
})

test.describe('200% zoom and small screens', () => {
  for (const path of ['/', '/missing', '/offline']) {
    test(`${path} has no horizontal overflow at a 720x480 effective viewport (1440x960 at 200% zoom)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 720, height: 480 })
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

      const metrics = await page.evaluate(() => {
        const overflowing: string[] = []
        for (const element of document.querySelectorAll<HTMLElement>('body *')) {
          const rect = element.getBoundingClientRect()
          const style = getComputedStyle(element)
          if (style.display === 'none' || style.visibility === 'hidden') continue
          if (rect.width === 0 || rect.height === 0) continue
          // The visually hidden skip link sits off-screen until focused.
          if (element.classList.contains('skip-link')) continue
          if (rect.right > window.innerWidth + 1 || rect.left < -1) {
            overflowing.push(
              `${element.tagName.toLowerCase()}.${element.className} [${Math.round(rect.left)}, ${Math.round(rect.right)}]`,
            )
          }
        }
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          innerWidth: window.innerWidth,
          overflowing,
        }
      })
      expect(metrics.overflowing).toEqual([])
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
    })
  }

  test('long headings and the 404 code shrink to fit a 320px screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    for (const path of ['/', '/missing', '/offline']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const scroll = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }))
      expect(scroll.scrollWidth, path).toBeLessThanOrEqual(scroll.clientWidth)
    }
  })
})

test.describe('reduced motion', () => {
  test('animations and transitions are switched off when the visitor asks for reduced motion', async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' })
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')

    const state = await page.evaluate(() => {
      const durations = (value: string) =>
        value.split(',').map((part) => parseFloat(part) * (part.includes('ms') ? 0.001 : 1))
      const samples = Array.from(
        document.querySelectorAll<HTMLElement>('a, button, .btn, .tag, .switch'),
      )
      let maxTransition = 0
      for (const element of samples) {
        const style = getComputedStyle(element)
        for (const value of durations(style.transitionDuration)) {
          maxTransition = Math.max(maxTransition, value)
        }
        maxTransition = Math.max(maxTransition, ...durations(style.animationDuration))
      }
      const running = document
        .getAnimations()
        .filter((animation) => animation.playState === 'running')
      return { maxTransition, running: running.length }
    })
    // 0.01ms is the accessibility override used by base.css.
    expect(state.maxTransition).toBeLessThanOrEqual(0.00002)
    expect(state.running).toBe(0)
    await context.close()
  })

  test('without that preference, hover and focus transitions are short and finite', async ({
    page,
  }) => {
    await page.goto('/')
    const trigger = themeTrigger(page, 'Crimson Night')
    await expect(trigger).toBeVisible()
    const durations = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector<HTMLElement>('.btn.main')!)
      const parse = (value: string) =>
        value.split(',').map((part) => parseFloat(part) * (part.includes('ms') ? 0.001 : 1))
      return {
        transition: parse(style.transitionDuration),
        animationName: style.animationName,
      }
    })
    expect(Math.max(...durations.transition)).toBeGreaterThan(0)
    // Still short and finite. Phase 05 gave the landing CTA a 0.34s spring
    // lift (the studio-glass hover), so the ceiling sits just above that.
    expect(Math.max(...durations.transition)).toBeLessThanOrEqual(0.35)
    // Decorative looping motion is opt-in, so nothing animates at rest.
    expect(durations.animationName).toBe('none')
  })
})

test.describe('mobile touch targets', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  for (const path of ['/', '/missing', '/offline']) {
    test(`${path} keeps every visible control at least 44px tall`, async ({ page }) => {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

      const tooSmall = await page.evaluate(() => {
        const problems: string[] = []
        const controls = document.querySelectorAll<HTMLElement>(
          'a[href], button, [role="button"], input, select, textarea, [role="switch"], [role="tab"]',
        )
        for (const element of controls) {
          const rect = element.getBoundingClientRect()
          const style = getComputedStyle(element)
          if (style.display === 'none' || style.visibility === 'hidden') continue
          if (rect.width === 0 || rect.height === 0) continue
          if (element.classList.contains('skip-link')) continue
          const name =
            element.getAttribute('aria-label') || (element.textContent ?? '').trim().slice(0, 30)
          // Height is the touch-target measure; width must also reach 44px for
          // icon-only controls (no visible text at all).
          const iconOnly = (element.textContent ?? '').trim() === ''
          if (rect.height < 44 || (iconOnly && rect.width < 44)) {
            problems.push(
              `${element.tagName.toLowerCase()} "${name}" ${Math.round(rect.width)}x${Math.round(rect.height)}`,
            )
          }
        }
        return problems
      })
      expect(tooSmall).toEqual([])
    })
  }

  test('the theme menu options are full-width touch rows', async ({ page }) => {
    await page.goto('/')
    const trigger = themeTrigger(page, 'Crimson Night')
    await trigger.tap()
    const radios = page.getByRole('radio')
    await expect(radios).toHaveCount(4)
    for (let index = 0; index < 4; index += 1) {
      const box = await radios.nth(index).boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
    }
    // Tapping an option selects it and closes nothing behind the user's back.
    await radios.nth(1).tap()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
  })
})

test.describe('touch targets at 320px', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })

  test('the header keeps full-size controls on the smallest phone', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
    const boxes = await page.evaluate(() => {
      const pick = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)!
        const rect = element.getBoundingClientRect()
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          right: Math.round(rect.right),
          left: Math.round(rect.left),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }
      }
      return {
        theme: pick('.theme-switch .icon-btn'),
        login: pick('.head-link'),
        signup: pick('.site-head__side .btn'),
        header: pick('.site-head'),
        innerWidth: window.innerWidth,
      }
    })
    for (const control of [boxes.theme, boxes.login, boxes.signup]) {
      expect(control.width).toBeGreaterThanOrEqual(44)
      expect(control.height).toBeGreaterThanOrEqual(44)
      expect(control.left).toBeGreaterThanOrEqual(0)
      expect(control.right).toBeLessThanOrEqual(boxes.innerWidth)
    }
    expect(boxes.header.scrollWidth).toBeLessThanOrEqual(boxes.header.clientWidth)
  })
})

test.describe('contrast of the supplied tokens', () => {
  for (const theme of THEMES) {
    test(`${theme.label} text and CTA pairs meet WCAG AA`, async ({ page }) => {
      await page.addInitScript((key) => {
        window.localStorage.setItem('gc.theme', key)
      }, theme.key)
      await page.goto('/')
      await expect(themeTrigger(page, theme.label)).toBeVisible()

      const ratios = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement)
        const probe = document.createElement('span')
        document.body.appendChild(probe)
        const rgb = (value: string) => {
          const token = value.startsWith('var(')
            ? root.getPropertyValue(value.slice(4, -1)).trim()
            : value
          probe.style.color = token
          const computed = getComputedStyle(probe).color
          const match = computed.match(/rgba?\(([^)]+)\)/)
          const parts = (match?.[1] ?? '0,0,0')
            .split(/[,\s/]+/)
            .filter(Boolean)
            .map(Number)
          return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
        }
        const luminance = (channels: number[]) => {
          const [r, g, b] = channels.map((value) => {
            const c = value / 255
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
          }) as [number, number, number]
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const ratio = (a: string, b: string) => {
          const x = luminance(rgb(a))
          const y = luminance(rgb(b))
          return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
        }
        const main = document.querySelector<HTMLElement>('.btn.main')!
        const ghost = document.querySelector<HTMLElement>('.btn.ghost')!
        const mainStyle = getComputedStyle(main)
        const ghostStyle = getComputedStyle(ghost)
        const result = {
          'txt on bg': ratio('var(--txt)', 'var(--bg)'),
          'txt on box': ratio('var(--txt)', 'var(--box)'),
          'm on bg': ratio('var(--m)', 'var(--bg)'),
          'accent on bg': ratio('var(--accent)', 'var(--bg)'),
          'main button label': ratio(mainStyle.color, mainStyle.backgroundColor),
          'ghost button label on page': ratio(ghostStyle.color, 'var(--bg)'),
        }
        probe.remove()
        return result
      })

      expect(ratios['txt on bg']).toBeGreaterThanOrEqual(7)
      expect(ratios['txt on box']).toBeGreaterThanOrEqual(7)
      expect(ratios['m on bg']).toBeGreaterThanOrEqual(4.5)
      expect(ratios['accent on bg']).toBeGreaterThanOrEqual(4.5)
      expect(ratios['main button label']).toBeGreaterThanOrEqual(4.5)
      expect(ratios['ghost button label on page']).toBeGreaterThanOrEqual(4.5)
    })
  }
})

test.describe('guest privacy', () => {
  test('a guest journey stores only the theme and motion preferences on the device', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')

    // Use the product: pick a theme, reopen and close the menu, visit the
    // 404, follow the in-product link back home, open the offline screen.
    await expect(themeTrigger(page, 'Crimson Night')).toBeVisible()
    const trigger = themeTrigger(page)
    await trigger.click()
    await page.getByRole('radio', { name: /Pure Light/ }).click()
    await page.keyboard.press('Escape')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await page.goto('/missing')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page wandered off.')
    // The 404 document itself is expected here; anything else still counts.
    errors.length = 0
    await page.getByRole('link', { name: 'Back to home' }).click()
    await page.waitForURL('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')

    await page.goto('/offline')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    const storage = await page.evaluate(() => ({
      local: Object.keys(window.localStorage).sort(),
      session: Object.keys(window.sessionStorage),
      cookies: document.cookie,
    }))
    expect(storage.local).toEqual(['gc.theme'])
    expect(storage.session).toEqual([])
    expect(storage.cookies).toBe('')
    // The values are preference keys, not identifiers.
    expect(await page.evaluate(() => JSON.stringify(Object.entries(window.localStorage)))).toBe(
      JSON.stringify([['gc.theme', 'PURE_LIGHT']]),
    )

    // No session, guest or preference cookie is set by the web origin either.
    // The single cookie is Phase 13's short-lived anonymous-browser moderation
    // key (HttpOnly, unreadable from script, never an account or session).
    const contextCookies = await page.context().cookies()
    expect(
      contextCookies.map(({ name, httpOnly, sameSite, path, secure }) => ({
        name,
        httpOnly,
        sameSite,
        path,
        secure,
      })),
    ).toEqual([{ name: 'gc_browser', httpOnly: true, sameSite: 'Lax', path: '/', secure: false }])

    await page.waitForTimeout(150)
    expect(errors).toEqual([])
  })
})
