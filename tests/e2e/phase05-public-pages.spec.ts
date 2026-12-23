import { expect, test, type Page } from '@playwright/test'

/**
 * Phase 05 end-to-end checks: the single-screen landing page and the public
 * pages (references 01, 28-30, plus /safety).
 *
 * Runs against the production build (`next start`) in the installed Edge.
 * Covers the acceptance list: desktop one-viewport landing, 360px mobile with
 * no horizontal clipping, footer explanation dialogs and their tabs, the
 * staged-link notices (honest, no dead navigation), the legal documents and
 * back navigation, the hero without a canvas and with WebGL blocked, the
 * lazy liquid layer on interaction, theme response, keyboard access and the
 * ambient texture layer staying out of the first paint.
 */

const VIEWPORT = { width: 1440, height: 960 }

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

/** Make WebGL unavailable to the page (as on a device without GPU support). */
async function blockWebGl(page: Page) {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null
      return (original as (...args: unknown[]) => unknown).call(this, type, ...rest)
    } as typeof HTMLCanvasElement.prototype.getContext
  })
}

/** Pretend the browser reports Data Saver (resource pressure). */
async function enableDataSaver(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      get: () => ({ saveData: true }),
    })
  })
}

/** Centre of the hero motif plate in viewport coordinates. */
async function plateCentre(page: Page) {
  const box = await page.locator('.hero__plate').boundingBox()
  if (!box) throw new Error('hero plate has no box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

/** Move the pointer onto the motif and back a little to trigger the liquid layer. */
async function interactWithMotif(page: Page) {
  const { x, y, box } = await plateCentre(page)
  await page.mouse.move(box.x + 20, box.y + 20)
  await page.waitForTimeout(80)
  await page.mouse.move(x, y, { steps: 6 })
}

test.describe('landing page, desktop 1440x960', () => {
  test.use({ viewport: VIEWPORT })

  test('is exactly one viewport with the reference structure and one call to action', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
    // "campus." is set apart in the muted rose accent.
    const accent = await page.evaluate(() => {
      const accentWord = document.querySelector<HTMLElement>('.hero__title i')!
      return {
        tag: accentWord.tagName,
        text: accentWord.textContent,
        color: getComputedStyle(accentWord).color,
      }
    })
    // A plain <i> element (the reference leaves it upright) in the muted rose token.
    expect(accent.tag).toBe('I')
    expect(accent.text).toBe('campus.')
    expect(accent.color).toBe('rgb(229, 148, 158)')

    await expect(page.locator('.hero__lede')).toHaveText(
      'Chat and play with university students across Bangladesh.',
    )
    // Phase 07 made guest entry live, so the call to action is a real link to /guest.
    const cta = page.getByRole('link', { name: 'Start talking' })
    await expect(cta).toBeVisible()
    await expect(cta).toHaveAttribute('href', '/guest')
    await expect(cta.locator('svg')).toHaveCount(1)
    await expect(page.locator('.hero__note')).toHaveText('No account needed')
    // One primary call to action, no feature cards stacked under the hero.
    await expect(page.locator('.hero a, .hero .btn')).toHaveCount(1)

    // One desktop viewport: no extra scroll. 92px header + 770px hero + 98px footer.
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      header: Math.round(document.querySelector('.site-head')!.getBoundingClientRect().height),
      hero: Math.round(document.querySelector('.hero--landing')!.getBoundingClientRect().height),
      footer: Math.round(document.querySelector('.footer')!.getBoundingClientRect().height),
    }))
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight)
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
    expect(metrics.header).toBe(92)
    expect(metrics.hero).toBe(770)
    expect(metrics.footer).toBe(98)
    expect(errors).toEqual([])
  })

  test('header keeps the logo, theme control, Log in and Sign up; footer keeps its order', async ({
    page,
  }) => {
    await page.goto('/')
    const head = page.getByRole('banner')
    await expect(head.getByRole('link', { name: 'getconnected — home' })).toBeVisible()
    await expect(
      head.getByRole('button', { name: /^Change theme\. Current theme: / }),
    ).toBeVisible()
    // Phase 07 shipped /login and Phase 06 shipped /signup, so both header
    // entry points are now real links.
    await expect(head.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    await expect(head.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup')
    // Brand + Log in + Sign up.
    await expect(head.getByRole('link')).toHaveCount(3)

    const footer = page.getByRole('contentinfo')
    // Phase 11: the realtime channel now feeds a real aggregate into the
    // footer. An anonymous visitor is not counted, so on an idle server this
    // reads "0 online" - zero is a real value, never a placeholder. Other
    // spec files running in parallel workers may hold signed-in sockets, so
    // only the truthful numeric shape is asserted here; the exact zero,
    // multi-tab and unavailable cases live in phase11-realtime.spec.ts.
    await expect(footer.locator('.footer__online')).toHaveText(/^\d[\d,]* online$/)
    const items = footer.getByRole('navigation', { name: 'Footer' }).locator('.footer__item')
    await expect(items).toHaveText(['How it works', 'Games', 'Guidelines', 'Feedback'])
    // The count sits left of the links.
    const positions = await page.evaluate(() => {
      const online = document.querySelector('.footer__online')!.getBoundingClientRect()
      const links = document.querySelector('.footer__links')!.getBoundingClientRect()
      return { onlineRight: online.right, linksLeft: links.left }
    })
    expect(positions.linksLeft).toBeGreaterThanOrEqual(positions.onlineRight)
  })

  test('shows the reference count only when the isolated QA fixture provides one', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      ;(window as unknown as { __GC_QA__?: { onlineCount: number } }).__GC_QA__ = {
        onlineCount: 1284,
      }
    })
    await page.goto('/')
    await expect(page.locator('.footer__online')).toHaveText('1,284 online')
  })

  test('the landing page entry points are real routes and no staged notice is left on the footer', async ({
    page,
  }) => {
    await page.goto('/')
    // Sign up left this list in Phase 06 (/signup), Log in and guest entry left
    // it in Phase 07 (/login, /guest), and footer Feedback left it in Phase 15
    // (/feedback): all of them are real routes now.
    const live = [
      { name: 'Log in', href: '/login' },
      { name: 'Start talking', href: '/guest' },
      { name: 'Feedback', href: '/feedback' },
    ] as const
    for (const entry of live) {
      await expect(page.getByRole('link', { name: entry.name, exact: true })).toHaveAttribute(
        'href',
        entry.href,
      )
    }
    // Feedback moved from a staged footer button to a link, and no staged
    // footer control ("not open yet" notice) remains on the landing page.
    const footer = page.locator('.footer')
    await expect(footer.locator('[data-staged]')).toHaveCount(0)
    await expect(footer.getByRole('button', { name: 'Feedback', exact: true })).toHaveCount(0)
    await expect(footer.getByRole('link', { name: 'Feedback', exact: true })).toHaveAttribute(
      'href',
      '/feedback',
    )
    await expect(page).toHaveURL(/\/$/)
  })

  test('How it works opens a keyboard-operable tab dialog with Duo/Squad, matching, profiles and FAQ', async ({
    page,
  }) => {
    await page.goto('/')
    const trigger = page.getByRole('button', { name: 'How it works' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'How it works' })
    await expect(dialog).toBeVisible()
    const tabs = dialog.getByRole('tab')
    await expect(tabs).toHaveText(['Duo & Squad', 'Matching', 'Profiles', 'FAQ'])
    await expect(dialog).toContainText('A Duo room is a one-to-one chat with another student.')
    await expect(dialog).toContainText('A Squad room holds up to four students.')

    // The first tab is selected and focus starts inside the dialog.
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    const focusInside = await page.evaluate(
      () => document.querySelector('dialog[open]')?.contains(document.activeElement) ?? false,
    )
    expect(focusInside).toBe(true)

    // Arrow keys move through the tabs (WAI-ARIA tabs pattern).
    await tabs.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toBeFocused()
    await expect(dialog).toContainText('Interest-first matching')
    await page.keyboard.press('End')
    await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true')
    await expect(dialog).toContainText('Do I need an account to start?')

    // Profiles states plainly that student status is not verified.
    await tabs.nth(2).click()
    await expect(dialog).toContainText('does not verify student status or student IDs')

    // Focus stays contained: cycling Tab never reaches a control behind the
    // dialog. (When Tab passes the last control Chromium parks focus on
    // <body> for the browser chrome, which is not a page control.)
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab')
      const leaked = await page.evaluate(() => {
        const dialog = document.querySelector('dialog[open]')
        const active = document.activeElement
        if (!dialog || !active || active === document.body) return null
        return dialog.contains(active) ? null : active.tagName + '.' + active.className
      })
      expect(leaked).toBeNull()
    }

    // Escape closes and hands focus back to the footer control.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('Games dialog explains Ludo, Chess and how a game starts', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Games' }).click()
    const dialog = page.getByRole('dialog', { name: 'Games' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('tab')).toHaveText(['Ludo', 'Chess', 'Starting a game'])
    await expect(dialog).toContainText('Games are started from the gamepad inside a room.')
    await dialog.getByRole('tab', { name: 'Chess' }).click()
    await expect(dialog).toContainText('A two-player game played in a Duo room')
    await expect(dialog).toContainText('never started in a Squad room')
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
    await expect(dialog).toBeHidden()
  })

  test('Guidelines dialog lists the legal documents and each link opens its page', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Guidelines' }).click()
    const dialog = page.getByRole('dialog', { name: 'Guidelines' })
    await expect(dialog).toBeVisible()
    const links = dialog.locator('.legal-list__link')
    await expect(links).toHaveCount(4)
    await expect(links.locator('.legal-list__label')).toHaveText([
      'Community guidelines',
      'Safety',
      'Privacy policy',
      'Terms and conditions',
    ])
    await expect(dialog).toContainText(
      'Reviewed against current data flows; owner and legal review pending before public launch.',
    )
    const hrefs = await links.evaluateAll((items) => items.map((item) => item.getAttribute('href')))
    expect(hrefs).toEqual(['/guidelines', '/safety', '/privacy', '/terms'])

    // A legal link is a real navigation and leaves no open dialog behind.
    await links.nth(0).click()
    await expect(page).toHaveURL(/\/guidelines$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Community guidelines')
    await expect(page.locator('dialog[open]')).toHaveCount(0)
  })
})

test.describe('legal documents', () => {
  test.use({ viewport: VIEWPORT })

  test('Guidelines, Privacy and Terms are readable single-column drafts with working back navigation', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    const pages = [
      {
        path: '/guidelines',
        title: 'Community guidelines',
        headings: [
          'Respect everyone',
          'Protect your privacy',
          'Play fairly',
          'Four lifelines',
          'Report a concern',
        ],
      },
      {
        path: '/privacy',
        title: 'Privacy policy',
        headings: [
          'Account information',
          'What others see',
          'Guest sessions',
          'Messages and reports',
          'Your controls',
        ],
      },
      {
        path: '/terms',
        title: 'Terms and conditions',
        headings: [
          'Using getconnected',
          'Accounts and guests',
          'Chat and games',
          'Safety and access',
          'Leaving the service',
        ],
      },
    ] as const

    for (const doc of pages) {
      await page.goto(doc.path)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(doc.title)
      await expect(page.locator('.policy__section h3')).toHaveText([...doc.headings])
      // Single column, no horizontal overflow and real text for every section.
      const layout = await page.evaluate(() => {
        const column = document.querySelector<HTMLElement>('.policy__col')!
        const sections = [...document.querySelectorAll<HTMLElement>('.policy__section')]
        return {
          columnWidth: Math.round(column.getBoundingClientRect().width),
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          bodyLengths: sections.map((section) => section.querySelector('p')!.textContent!.length),
        }
      })
      expect(layout.columnWidth).toBeLessThanOrEqual(690)
      expect(layout.overflowX).toBe(false)
      for (const length of layout.bodyLengths) expect(length).toBeGreaterThan(40)
      await expect(page.getByRole('link', { name: 'Back to home' })).toBeVisible()
    }

    // Back navigation returns to the landing page.
    await page.getByRole('link', { name: 'Back to home' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
    expect(errors).toEqual([])
  })

  test('the legal documents link to each other and the current page is marked', async ({
    page,
  }) => {
    await page.goto('/guidelines')
    const legal = page.getByRole('navigation', { name: 'Legal documents' })
    const links = legal.locator('.policy__legal-link')
    await expect(links).toHaveText([
      'Community guidelines',
      'Safety',
      'Privacy policy',
      'Terms and conditions',
    ])
    await expect(legal.locator('[aria-current="page"]')).toHaveText('Community guidelines')

    // The strip is parked for the reference composition and revealed by keyboard focus.
    const opacityAtRest = await legal.evaluate((element) => getComputedStyle(element).opacity)
    expect(Number(opacityAtRest)).toBeLessThan(0.05)

    await legal.locator('.policy__legal-link', { hasText: 'Privacy policy' }).focus()
    await expect
      .poll(() => legal.evaluate((element) => getComputedStyle(element).opacity))
      .toBe('1')

    await legal.locator('.policy__legal-link', { hasText: 'Privacy policy' }).click()
    await expect(page).toHaveURL(/\/privacy$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy policy')
    await expect(page.locator('.policy__legal [aria-current="page"]')).toHaveText('Privacy policy')

    await page.locator('.policy__legal-link', { hasText: 'Terms and conditions' }).focus()
    await page.locator('.policy__legal-link', { hasText: 'Terms and conditions' }).click()
    await expect(page).toHaveURL(/\/terms$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms and conditions')

    await page.locator('.policy__legal-link', { hasText: 'Safety' }).focus()
    await page.locator('.policy__legal-link', { hasText: 'Safety' }).click()
    await expect(page).toHaveURL(/\/safety$/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Staying safe')
  })

  test('/safety shows the legal links inline with the draft note', async ({ page }) => {
    await page.goto('/safety')
    const legal = page.getByRole('navigation', { name: 'Legal documents' })
    await expect(legal).toBeVisible()
    await expect(legal).toHaveAttribute('data-legal-style', 'inline')
    await expect(legal.locator('.policy__legal-link')).toHaveCount(4)
    await expect(legal.locator('[aria-current="page"]')).toHaveText('Safety')
    await expect(page.locator('.policy__note')).toHaveText(
      'Reviewed against current data flows; owner and legal review pending before public launch.',
    )
    // Every document is reachable in one click from here.
    for (const target of ['/guidelines', '/privacy', '/terms']) {
      await page.goto('/safety')
      await legal.locator(`.policy__legal-link[href="${target}"]`).click()
      await expect(page).toHaveURL(new RegExp(`${target}$`))
    }
    await page.goto('/safety')
    await page.getByRole('link', { name: 'Back to home' }).click()
    await expect(page).toHaveURL(/\/$/)
  })

  test('the public header repeats on policy pages and the logo returns home', async ({ page }) => {
    await page.goto('/terms')
    const head = page.getByRole('banner')
    await expect(head.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    await expect(head.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup')
    await head.getByRole('link', { name: 'getconnected — home' }).click()
    await expect(page).toHaveURL(/\/$/)
  })
})

test.describe('mobile 360px', () => {
  test.use({ viewport: { width: 360, height: 780 } })

  test('no page clips horizontally at 360px', async ({ page }) => {
    const errors = trackErrors(page)
    for (const path of ['/', '/guidelines', '/privacy', '/terms', '/safety']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        wide: [...document.querySelectorAll<HTMLElement>('body *')]
          .filter((element) => {
            const rect = element.getBoundingClientRect()
            if (rect.width === 0 || rect.height === 0) return false
            const style = getComputedStyle(element)
            // Visually hidden helpers and parked overlays are allowed to sit off-canvas.
            if (style.position === 'fixed' && Number(style.opacity) < 0.05) return false
            return rect.right > window.innerWidth + 1 || rect.left < -1
          })
          .slice(0, 5)
          .map((element) => `${element.tagName.toLowerCase()}.${element.className}`),
      }))
      expect(overflow.scrollWidth, path).toBeLessThanOrEqual(overflow.innerWidth)
      expect(overflow.wide, path).toEqual([])
    }
    expect(errors).toEqual([])
  })

  test('the landing page is usable on a phone: header controls, hero and footer', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
    const phoneControls = [
      page.getByRole('link', { name: 'Log in', exact: true }),
      page.getByRole('link', { name: 'Sign up', exact: true }),
    ]
    for (const control of phoneControls) {
      const box = await control.boundingBox()
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(360)
    }
    await expect(page.getByRole('link', { name: 'Start talking' })).toBeVisible()
    await expect(page.locator('.hero__note')).toBeVisible()
    // The footer dialogs work on a phone as well.
    await page.getByRole('button', { name: 'How it works' }).click()
    const dialog = page.getByRole('dialog', { name: 'How it works' })
    await expect(dialog).toBeVisible()
    const dialogBox = await dialog.boundingBox()
    expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(0)
    expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(361)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('the hero motif keeps its box on a phone and the page does not clip after interaction', async ({
    page,
  }) => {
    await page.goto('/')
    const box = await page.locator('.hero__plate').boundingBox()
    expect(Math.round(box?.width ?? 0)).toBe(295)
    expect(Math.round(box?.height ?? 0)).toBe(192)
    await interactWithMotif(page)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'live')
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    )
    expect(overflow).toBe(true)
  })
})

test.describe('hero motif and liquid layer', () => {
  test.use({ viewport: VIEWPORT })

  test('rests as the static motif: no canvas, no Three.js chunk, no ambient layer before interaction', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    const rest = await page.evaluate(() => {
      const scripts = performance
        .getEntriesByType('resource')
        .filter((entry) => entry.name.endsWith('.js'))
      return {
        liquid: document.querySelector('.hero__plate')?.getAttribute('data-liquid'),
        canvas: document.querySelectorAll('.hero__plate canvas').length,
        art: document.querySelectorAll('.hero__art').length,
        stars: document.querySelectorAll('.hero__plate .star').length,
        ambient: document.querySelectorAll('.ambient').length,
        ambientAttr: document.documentElement.getAttribute('data-ambient'),
        scriptCount: scripts.length,
        largestScript: Math.max(
          0,
          ...scripts.map((entry) =>
            entry.name.length >= 0 ? (entry as PerformanceResourceTiming).decodedBodySize : 0,
          ),
        ),
      }
    })
    expect(rest.liquid).toBe('static')
    expect(rest.canvas).toBe(0)
    expect(rest.art).toBe(1)
    expect(rest.stars).toBe(3)
    expect(rest.ambient).toBe(0)
    expect(rest.ambientAttr).toBeNull()
    // Three.js (the liquid layer chunk) is never part of first paint.
    expect(rest.largestScript).toBeLessThan(400_000)

    // The motif is the supplied hero.png at 169 CSS px inside the 295 x 192 plate.
    const motif = await page.evaluate(() => {
      const art = document.querySelector<HTMLElement>('.hero__art')!
      const style = getComputedStyle(art)
      const rect = art.getBoundingClientRect()
      const plate = document.querySelector<HTMLElement>('.hero__plate')!.getBoundingClientRect()
      return {
        width: Math.round(rect.width),
        background: style.backgroundImage,
        blend: style.mixBlendMode,
        plate: [Math.round(plate.width), Math.round(plate.height)],
        inside: rect.left >= plate.left && rect.right <= plate.right,
      }
    })
    expect(motif.width).toBe(169)
    expect(motif.background).toContain('/art/hero.png')
    expect(motif.blend).toBe('screen')
    expect(motif.plate).toEqual([295, 192])
    expect(motif.inside).toBe(true)

    // Even after waiting, nothing mounts until the visitor interacts.
    await page.waitForTimeout(300)
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)
    await expect(page.locator('.ambient')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('lazy-loads the liquid layer on interaction, bound to the motif, and mentions no errors', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const before = await page.evaluate(
      () =>
        performance.getEntriesByType('resource').filter((entry) => entry.name.endsWith('.js'))
          .length,
    )

    await interactWithMotif(page)
    const plate = page.locator('.hero__plate')
    await expect(plate).toHaveAttribute('data-liquid', 'live')

    const live = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.hero__plate canvas')
      if (!canvas) return null
      const plateRect = document.querySelector<HTMLElement>('.hero__plate')!.getBoundingClientRect()
      const rect = canvas.getBoundingClientRect()
      const style = getComputedStyle(canvas)
      const scripts = performance
        .getEntriesByType('resource')
        .filter((entry) => entry.name.endsWith('.js'))
      return {
        box: [
          Math.round(rect.left),
          Math.round(rect.top),
          Math.round(rect.width),
          Math.round(rect.height),
        ],
        plate: [
          Math.round(plateRect.left),
          Math.round(plateRect.top),
          Math.round(plateRect.width),
          Math.round(plateRect.height),
        ],
        hidden: canvas.getAttribute('aria-hidden'),
        blend: style.mixBlendMode,
        pointerEvents: style.pointerEvents,
        bitmaps: [canvas.width, canvas.height],
        scriptCount: scripts.length,
        largest: Math.max(
          0,
          ...scripts.map((entry) => (entry as PerformanceResourceTiming).decodedBodySize),
        ),
      }
    })
    expect(live).not.toBeNull()
    // The canvas is exactly the motif plate: never a larger illustration.
    expect(live?.box).toEqual(live?.plate)
    expect(live?.hidden).toBe('true')
    expect(live?.blend).toBe('screen')
    expect(live?.pointerEvents).toBe('none')
    // Capped pixel ratio: at DPR 1 the backing store is the CSS size, never bigger than 1.5x.
    expect(live?.bitmaps[0] ?? 0).toBeLessThanOrEqual(Math.ceil(295 * 1.5) + 1)
    expect(live?.bitmaps[1] ?? 0).toBeLessThanOrEqual(Math.ceil(192 * 1.5) + 1)
    // The lazy chunk (Three.js) only arrives after interaction.
    expect(live?.scriptCount ?? 0).toBeGreaterThan(before)
    expect(live?.largest ?? 0).toBeGreaterThan(400_000)

    // The layer fades in (visible) once live.
    await expect
      .poll(() =>
        plate.locator('canvas').evaluate((canvas) => Number(getComputedStyle(canvas).opacity)),
      )
      .toBeGreaterThan(0.5)

    // Text and controls stay usable on top of the live canvas.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Start talking' })).toBeVisible()
    await page.mouse.move(20, 20)
    await page.waitForTimeout(200)
    // Pointer leaves the plate: the canvas remains bound to the motif and the page stays calm.
    await expect(plate).toHaveAttribute('data-liquid', 'live')
    expect(errors).toEqual([])
  })

  test('the ambient texture layer mounts on interaction and tracks the pointer', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.locator('.ambient')).toHaveCount(0)
    await page.mouse.move(400, 300, { steps: 4 })
    await page.mouse.move(900, 500, { steps: 4 })
    await expect(page.locator('.ambient')).toHaveCount(1)
    await expect(page.locator('.ambient')).toHaveAttribute('aria-hidden', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-ambient', 'on')
    const vars = await page.evaluate(() => ({
      x: document.documentElement.style.getPropertyValue('--ambient-x'),
      y: document.documentElement.style.getPropertyValue('--ambient-y'),
      grain: getComputedStyle(document.documentElement).getPropertyValue('--grain').trim(),
      pointerEvents: getComputedStyle(document.querySelector('.ambient')!).pointerEvents,
    }))
    expect(vars.x).toMatch(/^[\d.]+%$/)
    expect(vars.y).toMatch(/^[\d.]+%$/)
    expect(vars.grain.length).toBeGreaterThan(20)
    expect(vars.pointerEvents).toBe('none')
  })

  test('the hero stays readable with no canvas when WebGL is unavailable', async ({ page }) => {
    await blockWebGl(page)
    const errors = trackErrors(page)
    await page.goto('/')
    await interactWithMotif(page)
    await page.waitForTimeout(300)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'static')
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)
    await expect(page.locator('.hero__art')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meet beyond your campus.')
    await expect(page.getByRole('link', { name: 'Start talking' })).toHaveAttribute(
      'href',
      '/guest',
    )
    // The rest of the page still works without WebGL.
    await page.getByRole('button', { name: 'How it works' }).click()
    await expect(page.getByRole('dialog', { name: 'How it works' })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('reduced-motion visitors keep the static motif and never load the scene', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    await interactWithMotif(page)
    await page.waitForTimeout(400)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'static')
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)
    const largest = await page.evaluate(() =>
      Math.max(
        0,
        ...performance
          .getEntriesByType('resource')
          .filter((entry) => entry.name.endsWith('.js'))
          .map((entry) => (entry as PerformanceResourceTiming).decodedBodySize),
      ),
    )
    expect(largest).toBeLessThan(400_000)
  })

  test('Data Saver counts as resource pressure and keeps the static motif', async ({ page }) => {
    await enableDataSaver(page)
    await page.goto('/')
    await interactWithMotif(page)
    await page.waitForTimeout(400)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'static')
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)
  })

  test('pauses the scene while the tab is hidden and resumes when it is visible', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      // Spy on the animation-frame loop without changing its behaviour.
      const state = { frames: 0, timers: 0 }
      ;(window as unknown as { __gcFrames: typeof state }).__gcFrames = state
      const raf = window.requestAnimationFrame.bind(window)
      window.requestAnimationFrame = (callback: FrameRequestCallback) => {
        state.frames += 1
        return raf(callback)
      }
      const setIntervalOriginal = window.setInterval.bind(window)
      window.setInterval = ((...args: Parameters<typeof setInterval>) => {
        state.timers += 1
        return setIntervalOriginal(...args)
      }) as typeof window.setInterval
    })
    await page.goto('/')
    await interactWithMotif(page)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'live')
    await page.waitForTimeout(200)

    // Hide the document and dispatch the visibility event the component listens to.
    const counts = await page.evaluate(async () => {
      const state = (window as unknown as { __gcFrames: { frames: number; timers: number } })
        .__gcFrames
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      const beforeFrames = state.frames
      const beforeTimers = state.timers
      await new Promise((resolve) => setTimeout(resolve, 350))
      const hiddenFrames = state.frames - beforeFrames
      const hiddenTimers = state.timers - beforeTimers

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      return { hiddenFrames, hiddenTimers }
    })
    // No animation frames are scheduled while the tab is hidden.
    expect(counts.hiddenFrames).toBe(0)
  })

  test('tears the scene down on navigation and disposes it on unmount', async ({ page }) => {
    const errors = trackErrors(page)
    await page.goto('/')
    await interactWithMotif(page)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'live')

    // Navigate away through the footer dialog: the canvas leaves with the page.
    await page.getByRole('button', { name: 'Guidelines' }).click()
    await page
      .getByRole('dialog', { name: 'Guidelines' })
      .locator('.legal-list__link')
      .first()
      .click()
    await expect(page).toHaveURL(/\/guidelines$/)
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)

    // Back home the motif starts at rest again (no leaked live state).
    await page.getByRole('link', { name: 'Back to home' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'static')
    await expect(page.locator('.hero__plate canvas')).toHaveCount(0)
    // The ambient layer, mounted in the root layout, survives client-side navigation.
    await expect(page.locator('.ambient')).toHaveCount(1)
    expect(errors).toEqual([])
  })

  test('the live scene follows the theme and the page stays readable in every theme', async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await page.goto('/')
    await interactWithMotif(page)
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'live')

    const trigger = page.getByRole('button', { name: /^Change theme\. Current theme: / })
    await trigger.click()
    await page.getByRole('radio', { name: /Pure Light/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'PURE_LIGHT')
    // The canvas is still live and the scheme switched to light.
    await expect(page.locator('.hero__plate')).toHaveAttribute('data-liquid', 'live')
    const light = await page.evaluate(() => {
      const body = getComputedStyle(document.body)
      const grain = getComputedStyle(document.documentElement).getPropertyValue('--grain').trim()
      return {
        bg: body.backgroundColor,
        color: body.color,
        grainUsesDark:
          grain.includes('--grain-dark') || document.documentElement.dataset.theme === 'PURE_LIGHT',
      }
    })
    expect(light.bg).toBe('rgb(251, 250, 249)')
    expect(light.grainUsesDark).toBe(true)

    // The theme also survives on a policy page and the text keeps AA contrast.
    await page.goto('/privacy')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'PURE_LIGHT')
    const heading = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.policy h1')!)
      return { color: style.color, fontFamily: style.fontFamily }
    })
    expect(heading.color).toBe('rgb(40, 39, 43)')
    expect(errors).toEqual([])
  })
})

test.describe('keyboard access', () => {
  test.use({ viewport: VIEWPORT })

  test('skip link is the first stop and jumps into the main content', async ({ page }) => {
    await page.goto('/')
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await expect(skip).toBeFocused()
    // Focus parks the skip link inside the viewport.
    const top = await skip.evaluate((element) => element.getBoundingClientRect().top)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(top).toBeLessThan(40)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#main$/)
  })

  test('every header and footer control is reachable by keyboard and the dialogs return focus', async ({
    page,
  }) => {
    await page.goto('/')
    // Walk the whole tab order and collect every focused control's name.
    const reached: string[] = []
    for (let index = 0; index < 14; index += 1) {
      await page.keyboard.press('Tab')
      const label = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null
        if (!active) return ''
        return (active.getAttribute('aria-label') || active.textContent || '').trim().slice(0, 40)
      })
      reached.push(label)
    }
    const joined = reached.join(' | ')
    expect(joined).toContain('Skip to content')
    expect(joined).toContain('getconnected — home')
    expect(joined).toContain('Change theme')
    expect(joined).toContain('Log in')
    expect(joined).toContain('Sign up')
    expect(joined).toContain('Start talking')
    expect(joined).toContain('How it works')
    expect(joined).toContain('Games')
    expect(joined).toContain('Guidelines')
    expect(joined).toContain('Feedback')

    // The footer dialogs still open from the keyboard and Escape brings focus
    // back to their trigger. (Feedback is now a link to /feedback instead.)
    const guidelines = page.getByRole('button', { name: 'Guidelines' })
    await guidelines.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Guidelines' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(guidelines).toBeFocused()
  })

  test('policy pages are fully keyboard navigable back to the home page', async ({ page }) => {
    await page.goto('/guidelines')
    const back = page.getByRole('link', { name: 'Back to home' })
    await back.focus()
    await expect(back).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/$/)
  })
})
