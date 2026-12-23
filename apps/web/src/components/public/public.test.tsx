// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GUIDELINES, POLICY_REVIEW, SAFETY } from '@/lib/public-content'
import { LEGAL_LINKS, STAGED_NOTICES } from '@/lib/public-links'
import { useConnectionStore } from '@/stores/connection'
import { useEntryStore } from '@/stores/entry'
import { usePresenceStore } from '@/stores/presence'
import { useStagedNoticeStore } from '@/stores/staged-notice'
import { HeroCta } from './HeroCta'
import { PolicyPage } from './PolicyPage'
import { PublicFooter } from './PublicFooter'
import { StagedLink } from './StagedLink'
import { StagedNoticeHost } from './StagedNoticeHost'

function renderFooter() {
  return render(<PublicFooter />)
}

function reset() {
  cleanup()
  usePresenceStore.setState({ online: null })
  useConnectionStore.setState({ status: 'idle', stale: false })
  useEntryStore.setState({ role: 'anonymous' })
  useStagedNoticeStore.setState({ key: null })
  delete window.__GC_QA__
}

beforeEach(reset)
afterEach(reset)

describe('StagedLink', () => {
  it('renders a notice button instead of a dead link while a route is not built yet', async () => {
    // Every shipped entry point is live since Phase 22 (P22.03); the gate is
    // exercised with a destination that is not in IMPLEMENTED_ROUTES.
    const user = userEvent.setup()
    render(
      <>
        <StagedLink href="/not-built-yet" staged="games" className="btn ghost">
          Open games
        </StagedLink>
        <StagedNoticeHost />
      </>,
    )
    const control = screen.getByRole('button', { name: 'Open games' })
    expect(control.className).toBe('btn ghost')
    expect(control.getAttribute('data-staged')).toBe('games')
    expect(control.getAttribute('aria-haspopup')).toBe('dialog')
    expect(screen.queryByRole('link', { name: 'Open games' })).toBeNull()

    await user.click(control)
    const dialog = screen.getByRole('dialog', { name: STAGED_NOTICES.games.title })
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.textContent).toContain(STAGED_NOTICES.games.body)
    expect(dialog.textContent).toContain('not open yet')

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the notice open when the menu that owns the trigger closes', async () => {
    // Account menu and drawer items close their popover before the notice opens
    // (Phase 08): the root-level host still shows the same honest dialog.
    const user = userEvent.setup()
    const view = render(
      <>
        <StagedLink
          href="/not-built-yet"
          staged="games"
          className="btn ghost"
          // Choosing the item closes its popover: the trigger unmounts first.
          onNavigate={() => view.rerender(<StagedNoticeHost />)}
        >
          Play games
        </StagedLink>
        <StagedNoticeHost />
      </>,
    )
    await user.click(screen.getByRole('button', { name: 'Play games' }))
    expect(screen.queryByRole('button', { name: 'Play games' })).toBeNull()
    const dialog = screen.getByRole('dialog', { name: STAGED_NOTICES.games.title })
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.textContent).toContain(STAGED_NOTICES.games.body)
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders a real link with the same classes once the route is implemented', () => {
    render(
      <StagedLink href="/guidelines" staged="signup" className="btn ghost">
        Sign up
      </StagedLink>,
    )
    const link = screen.getByRole('link', { name: 'Sign up' })
    expect(link.getAttribute('href')).toBe('/guidelines')
    expect(link.className).toBe('btn ghost')
    expect(link.getAttribute('data-staged')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('HeroCta', () => {
  it('routes guests and anonymous visitors to the live nickname entry', () => {
    render(<HeroCta />)
    const cta = screen.getByRole('link', { name: /Start talking/ })
    expect(cta.className).toBe('btn main big hero__cta')
    expect(cta.getAttribute('href')).toBe('/guest')
    expect(cta.getAttribute('data-staged')).toBeNull()
    act(() => useEntryStore.getState().setRole('guest'))
    expect(screen.getByRole('link', { name: /Start talking/ }).getAttribute('href')).toBe('/guest')
    expect(STAGED_NOTICES.guest.title).toMatch(/not open yet/i)
  })

  it('routes signed-in members straight to the live room chooser (Phase 12)', () => {
    render(
      <>
        <HeroCta />
        <StagedNoticeHost />
      </>,
    )
    act(() => useEntryStore.getState().setRole('member'))
    // /rooms shipped in Phase 12: the same control is now a real link and no
    // longer opens the "not open yet" notice.
    const cta = screen.getByRole('link', { name: /Start talking/ })
    expect(cta.getAttribute('href')).toBe('/rooms')
    expect(cta.getAttribute('data-staged')).toBeNull()
    expect(cta.className).toBe('btn main big hero__cta')
  })
})

describe('PublicFooter', () => {
  it('shows a truthful label instead of an invented count while no real aggregate is known', () => {
    render(<PublicFooter />)
    expect(screen.getByText('Checking online count…')).toBeTruthy()
    expect(screen.queryByText(/\d+ online/)).toBeNull()
  })

  it('distinguishes a real zero, an unavailable service and a stale last-known count', () => {
    // Connected with nobody else online: zero is a real value.
    act(() => {
      useConnectionStore.setState({ status: 'connected', stale: false })
      usePresenceStore.setState({ online: 0 })
    })
    const { unmount } = renderFooter()
    expect(screen.getByText('0 online')).toBeTruthy()
    expect(screen.queryByText(/reconnecting/)).toBeNull()
    unmount()

    // Service unavailable and no value was ever received: no number is shown.
    act(() => {
      useConnectionStore.setState({ status: 'unavailable', stale: true })
      usePresenceStore.setState({ online: null })
    })
    const unavailable = renderFooter()
    expect(screen.getByText('Online count unavailable')).toBeTruthy()
    expect(screen.queryByText(/\d+ online/)).toBeNull()
    unavailable.unmount()

    // A drop after a real count keeps that count, dimmed, marked as stale.
    act(() => {
      useConnectionStore.setState({ status: 'reconnecting', stale: true })
      usePresenceStore.setState({ online: 42 })
    })
    renderFooter()
    expect(screen.getByText(/^42 online/).textContent).toContain('reconnecting…')
    expect(document.querySelector('.footer__online')?.getAttribute('data-stale')).toBe('true')
  })

  it('shows the reference count when the isolated QA fixture provides one', () => {
    window.__GC_QA__ = { onlineCount: 1284 }
    render(<PublicFooter />)
    expect(screen.getByText('1,284 online')).toBeTruthy()
    expect(screen.queryByText(/Checking online count/)).toBeNull()
  })

  it('lists How it works, Games, Guidelines and Feedback in the reference order', () => {
    render(<PublicFooter />)
    const nav = screen.getByRole('navigation', { name: 'Footer' })
    const controls = within(nav).getAllByRole('button')
    expect(controls.map((control) => control.textContent)).toEqual([
      'How it works',
      'Games',
      'Guidelines',
    ])
    for (const control of controls) {
      expect(control.className).toBe('footer__item')
      expect(control.getAttribute('aria-haspopup')).toBe('dialog')
    }
    // Feedback went live in Phase 15: it is a real link to the private form,
    // and it is the only footer link that navigates (the rest open dialogs).
    const links = within(nav).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['Feedback'])
    expect(links[0]?.getAttribute('href')).toBe('/feedback')
    expect(links[0]?.className).toBe('footer__item')
    expect(links[0]?.getAttribute('aria-haspopup')).toBeNull()
  })

  it('opens How it works with the Duo/Squad, Matching, Profiles and FAQ tabs', async () => {
    const user = userEvent.setup()
    render(<PublicFooter />)
    await user.click(screen.getByRole('button', { name: 'How it works' }))
    const dialog = screen.getByRole('dialog', { name: 'How it works' })
    expect(dialog.hasAttribute('open')).toBe(true)
    const tabs = within(dialog).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Duo & Squad',
      'Matching',
      'Profiles',
      'FAQ',
    ])
    expect(dialog.textContent).toContain('A Duo room is a one-to-one chat with another student.')

    await user.click(within(dialog).getByRole('tab', { name: 'FAQ' }))
    expect(within(dialog).getByRole('tab', { name: 'FAQ' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(dialog.textContent).toContain('Do I need an account to start?')
  })

  it('opens Games with the Ludo, Chess and Starting a game tabs and the in-room hint', async () => {
    const user = userEvent.setup()
    render(<PublicFooter />)
    await user.click(screen.getByRole('button', { name: 'Games' }))
    const dialog = screen.getByRole('dialog', { name: 'Games' })
    const tabs = within(dialog).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Ludo', 'Chess', 'Starting a game'])
    expect(dialog.textContent).toContain('Games are started from the gamepad inside a room.')
    await user.click(within(dialog).getByRole('tab', { name: 'Chess' }))
    expect(dialog.textContent).toContain('A two-player game played in a Duo room')
  })

  it('lists every legal document in the Guidelines dialog with working links and the review note', async () => {
    const user = userEvent.setup()
    render(<PublicFooter />)
    await user.click(screen.getByRole('button', { name: 'Guidelines' }))
    const dialog = screen.getByRole('dialog', { name: 'Guidelines' })
    expect(dialog.hasAttribute('open')).toBe(true)
    const links = within(dialog).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      LEGAL_LINKS.map((doc) => doc.href),
    )
    expect(links.map((link) => link.querySelector('.legal-list__label')?.textContent)).toEqual(
      LEGAL_LINKS.map((doc) => doc.label),
    )
    expect(dialog.textContent).toContain(POLICY_REVIEW.note)

    // Following a legal link closes the dialog so the page is not left inert.
    // (jsdom cannot navigate; the listener only keeps the test output clean.)
    const first = links[0] as HTMLElement
    first.addEventListener('click', (event) => event.preventDefault())
    await user.click(first)
    expect(dialog.hasAttribute('open')).toBe(false)
  })
})

describe('PolicyPage', () => {
  it('renders a policy draft with back navigation and the legal-documents strip', () => {
    render(
      <PolicyPage
        title={GUIDELINES.title}
        sections={GUIDELINES.sections}
        currentPath="/guidelines"
      />,
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Community guidelines')
    const back = screen.getByRole('link', { name: /Back to home/ })
    expect(back.getAttribute('href')).toBe('/')
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(GUIDELINES.sections.map((section) => section.heading))
    const legal = screen.getByRole('navigation', { name: 'Legal documents' })
    expect(legal.getAttribute('data-legal-style')).toBe('overlay')
    const links = within(legal).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      LEGAL_LINKS.map((doc) => doc.href),
    )
    const current = links.filter((link) => link.getAttribute('aria-current') === 'page')
    expect(current.map((link) => link.getAttribute('href'))).toEqual(['/guidelines'])
  })

  it('shows the legal links inline on /safety with the draft note', () => {
    render(
      <PolicyPage
        title={SAFETY.title}
        sections={SAFETY.sections}
        currentPath={SAFETY.path}
        legal="inline"
      >
        <p className="policy__note">{POLICY_REVIEW.note}</p>
      </PolicyPage>,
    )
    const legal = screen.getByRole('navigation', { name: 'Legal documents' })
    expect(legal.getAttribute('data-legal-style')).toBe('inline')
    expect(screen.getAllByRole('navigation', { name: 'Legal documents' })).toHaveLength(1)
    const current = within(legal)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page')
    expect(current.map((link) => link.getAttribute('href'))).toEqual(['/safety'])
    expect(screen.getByText(POLICY_REVIEW.note).className).toBe('policy__note')
  })
})
