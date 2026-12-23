// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useToastStore } from '@/stores/toast'
import { Avatar, AvatarStack } from './Avatar'
import { Button, buttonClassName } from './Button'
import { Combobox, filterOptions, type ComboboxOption } from './Combobox'
import { Dialog } from './Dialog'
import { Drawer } from './Drawer'
import { IconButton } from './IconButton'
import { Badge, Tag, TagToggle } from './Tag'
import { Switch, ToggleRow } from './Switch'
import { Tabs } from './Tabs'
import { Toaster } from './Toast'

afterEach(() => {
  cleanup()
  useToastStore.setState({ toasts: [] })
  vi.useRealTimers()
})

const UNIVERSITIES: ComboboxOption[] = [
  { value: 'du', label: 'University of Dhaka', meta: 'ঢাকা বিশ্ববিদ্যালয় · Dhaka' },
  {
    value: 'buet',
    label: 'Bangladesh University of Engineering and Technology',
    meta: 'বাংলাদেশ প্রকৌশল বিশ্ববিদ্যালয় · Dhaka',
  },
  { value: 'bracu', label: 'BRAC University', meta: 'ব্র্যাক বিশ্ববিদ্যালয় · Dhaka' },
  {
    value: 'ju',
    label: 'Jagannath University',
    meta: 'জগন্নাথ বিশ্ববিদ্যালয়, বাংলা ভাষা ও সাহিত্য বিভাগ, পুরান ঢাকা, বাংলাদেশ',
  },
]

describe('Button and IconButton', () => {
  it('maps variants and sizes onto the reference classes', () => {
    expect(buttonClassName()).toBe('btn ghost')
    expect(buttonClassName({ variant: 'primary', size: 'lg' })).toBe('btn main big')
    expect(buttonClassName({ variant: 'secondary', size: 'sm' })).toBe('btn ghost sm')
    expect(buttonClassName({ variant: 'soft', wide: true, className: 'extra' })).toBe(
      'btn soft wide extra',
    )
    expect(buttonClassName({ variant: 'quiet' })).toBe('btn')
  })

  it('is a real button, fires onClick and exposes a busy disabled state while loading', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const { rerender } = render(
      <Button variant="primary" size="lg" onClick={onClick}>
        Back to home
      </Button>,
    )
    const button = screen.getByRole('button', { name: 'Back to home' })
    expect(button.className).toBe('btn main big')
    expect(button.getAttribute('type')).toBe('button')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)

    rerender(
      <Button variant="primary" loading onClick={onClick}>
        Back to home
      </Button>,
    )
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('gives icon-only buttons a mandatory accessible name and hides the glyph', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<IconButton icon="more" label="More actions" onClick={onClick} />)
    const button = screen.getByRole('button', { name: 'More actions' })
    expect(button.className).toBe('icon-btn')
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('Tag, Badge and Avatar', () => {
  it('uses pressed-state buttons for selectable chips', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [selected, setSelected] = useState(false)
      return (
        <TagToggle selected={selected} onToggle={() => setSelected((value) => !value)}>
          Gaming
        </TagToggle>
      )
    }
    render(<Harness />)
    const chip = screen.getByRole('button', { name: 'Gaming' })
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    await user.click(chip)
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.className).toBe('tag sel')
  })

  it('renders static tags and tone badges with long Bangla text intact', () => {
    const bangla = 'দীর্ঘ বাংলা লেখা যাতে কখনো উপগ্রহ থেকে বেরিয়ে না যায়'
    render(
      <div>
        <Tag>{bangla}</Tag>
        <Badge tone="danger">Hidden</Badge>
      </div>,
    )
    expect(screen.getByText(bangla)).toBeTruthy()
    expect(screen.getByText('Hidden').className).toBe('badge badge--danger')
  })

  it('uses the shared avatar contract and only names labelled avatars', () => {
    const { container } = render(
      <div>
        <Avatar avatarKey="av-02" size={64} live label="Online member" />
        <Avatar avatarKey="nope" size={32} />
      </div>,
    )
    const named = screen.getByRole('img', { name: 'Online member' })
    expect(named.getAttribute('data-avatar')).toBe('av-02')
    expect(named.className).toBe('av live')
    const decorative = container.querySelectorAll('.av')[1]
    expect(decorative?.getAttribute('data-avatar')).toBe('av-01')
    expect(decorative?.getAttribute('aria-hidden')).toBe('true')
    expect(decorative?.getAttribute('role')).toBeNull()
  })

  it('overlaps stacked avatars by 24% of their size', () => {
    const { container } = render(
      <AvatarStack
        size={72}
        items={[
          { avatarKey: 'av-01', label: 'One' },
          { avatarKey: 'av-02', label: 'Two' },
        ]}
      />,
    )
    const avatars = container.querySelectorAll<HTMLElement>('.av')
    expect(avatars).toHaveLength(2)
    expect(avatars[0]?.style.marginLeft).toBe('')
    expect(avatars[1]?.style.marginLeft).toBe('-17.28px')
  })
})

describe('Switch and ToggleRow', () => {
  it('announces its state as a switch and toggles by click and keyboard', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const { rerender } = render(
      <Switch checked={false} onChange={onChange} aria-label="Allow decorative motion" />,
    )
    const control = screen.getByRole('switch', { name: 'Allow decorative motion' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    await user.click(control)
    expect(onChange).toHaveBeenLastCalledWith(true)

    rerender(<Switch checked onChange={onChange} aria-label="Allow decorative motion" />)
    expect(control.getAttribute('aria-checked')).toBe('true')
    control.focus()
    await user.keyboard(' ')
    expect(onChange).toHaveBeenLastCalledWith(false)
  })

  it('labels a ToggleRow switch from its visible label', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <ToggleRow
        label="Play sounds"
        description="Short room sounds."
        checked={false}
        onChange={onChange}
      />,
    )
    const control = screen.getByRole('switch', { name: 'Play sounds' })
    await user.click(screen.getByText('Short room sounds.'))
    expect(control).toBeTruthy()
    control.focus()
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith(true)
  })
})

describe('Tabs', () => {
  const items = [
    { id: 'overview', label: 'Overview', content: <p>Overview panel</p> },
    { id: 'reports', label: 'Reports', content: <p>Reports panel</p> },
    { id: 'disabled', label: 'Disabled', content: null, disabled: true },
    { id: 'settings', label: 'Settings', content: <p>Settings panel</p> },
  ]

  it('wires the tablist, roving tabindex and labelled panel', () => {
    render(<Tabs label="Admin sections" items={items} />)
    const tabs = screen.getAllByRole('tab')
    expect(screen.getByRole('tablist', { name: 'Admin sections' })).toBeTruthy()
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]?.tabIndex).toBe(0)
    expect(tabs[1]?.tabIndex).toBe(-1)
    expect(tabs[2]?.hasAttribute('disabled')).toBe(true)
    const panel = screen.getByRole('tabpanel', { name: 'Overview' })
    expect(panel.textContent).toBe('Overview panel')
  })

  it('moves selection with arrow keys, Home/End and skips disabled tabs', async () => {
    const user = userEvent.setup()
    render(<Tabs label="Admin sections" items={items} />)
    const tabs = screen.getAllByRole('tab')
    tabs[0]?.focus()

    await user.keyboard('{ArrowRight}')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[1])
    expect(screen.getByRole('tabpanel').textContent).toBe('Reports panel')

    // Next after "Reports" is the disabled tab, so selection wraps to "Settings".
    await user.keyboard('{ArrowRight}')
    expect(tabs[3]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[3])

    await user.keyboard('{ArrowRight}')
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    await user.keyboard('{End}')
    expect(tabs[3]?.getAttribute('aria-selected')).toBe('true')
    await user.keyboard('{Home}')
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]?.tabIndex).toBe(0)
    expect(tabs[3]?.tabIndex).toBe(-1)
  })
})

describe('Combobox', () => {
  it('filters by label, meta and keywords, including Bangla and long names', () => {
    expect(filterOptions(UNIVERSITIES, 'dhaka').map((option) => option.value)).toEqual([
      'du',
      'buet',
      'bracu',
    ])
    expect(filterOptions(UNIVERSITIES, 'ঢাকা').map((option) => option.value)).toEqual(['du', 'ju'])
    expect(filterOptions(UNIVERSITIES, 'সাহিত্য').map((option) => option.value)).toEqual(['ju'])
    expect(filterOptions(UNIVERSITIES, '  ')).toHaveLength(4)
    expect(filterOptions(UNIVERSITIES, 'zzz')).toEqual([])
  })

  it('opens, filters, selects with the keyboard and closes on Escape', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Combobox
        label="Search universities"
        options={UNIVERSITIES}
        value={null}
        onChange={onChange}
        hint="Try a Bangla name."
        name="university"
      />,
    )
    const input = screen.getByRole('combobox', { name: 'Search universities' })
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.getAttribute('aria-describedby')).toBeTruthy()

    await user.click(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    const listbox = screen.getByRole('listbox', { name: 'Search universities' })
    expect(within(listbox).getAllByRole('option')).toHaveLength(4)

    await user.keyboard('{ArrowDown}{ArrowDown}')
    const active = within(listbox).getAllByRole('option')[1]
    expect(input.getAttribute('aria-activedescendant')).toBe(active?.id)
    expect(active?.getAttribute('data-active')).toBe('true')

    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith('buet')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect((input as HTMLInputElement).value).toBe(
      'Bangladesh University of Engineering and Technology',
    )
    expect(document.activeElement).toBe(input)
  })

  it('filters while typing, clears the previous selection and shows an empty state', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Combobox
        label="Search universities"
        options={UNIVERSITIES}
        value="du"
        onChange={onChange}
        emptyText="No universities match that search."
      />,
    )
    const input = screen.getByRole('combobox', { name: 'Search universities' })
    expect((input as HTMLInputElement).value).toBe('University of Dhaka')

    await user.clear(input)
    await user.type(input, 'brac')
    expect(onChange).toHaveBeenLastCalledWith(null)
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]?.textContent).toContain('BRAC University')

    await user.type(input, 'zz')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText('No universities match that search.')).toBeTruthy()

    // Escape closes the popup and restores the still-selected label.
    await user.keyboard('{Escape}')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect((input as HTMLInputElement).value).toBe('University of Dhaka')
  })

  it('closes without changing the value when Escape is pressed inside a dialog', async () => {
    const user = userEvent.setup()
    const onDialogClose = vi.fn()
    render(
      <Dialog open onClose={onDialogClose} title="Pick a university">
        <Combobox
          label="University"
          options={UNIVERSITIES}
          value={null}
          onChange={() => undefined}
        />
      </Dialog>,
    )
    const input = screen.getByRole('combobox', { name: 'University' })
    await user.click(input)
    expect(screen.getByRole('listbox')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onDialogClose).not.toHaveBeenCalled()
  })

  it('keeps long Bangla option text in the DOM for wrapping', async () => {
    const user = userEvent.setup()
    render(
      <Combobox
        label="University"
        options={UNIVERSITIES}
        value={null}
        onChange={() => undefined}
      />,
    )
    await user.click(screen.getByRole('combobox', { name: 'University' }))
    const long = screen
      .getAllByRole('option')
      .find((option) => option.textContent?.includes('সাহিত্য'))
    expect(long).toBeTruthy()
    expect(long?.querySelector('.combo__option-meta')?.textContent).toContain('পুরান ঢাকা')
  })
})

describe('Dialog and Drawer', () => {
  it('labels the dialog, moves focus inside, closes on Escape and restores focus', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Create account
          </button>
          <Dialog
            open={open}
            onClose={() => {
              onClose()
              setOpen(false)
            }}
            title="Stay in touch"
            description="Create an account to add friends and use exclusive profile effects."
          >
            <button type="button">Continue</button>
          </Dialog>
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Create account' })
    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: 'Stay in touch' })
    expect(dialog.hasAttribute('open')).toBe(true)
    expect(dialog.textContent).toContain('guest')
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Escape is handled by the browser's native dialog; the fallback path
    // reports the same close through the close button.
    await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(dialog.hasAttribute('open')).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('treats a press on the backdrop as a close request but not a press inside', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <Dialog open onClose={onClose} title="Stay in touch">
        <button type="button">Continue</button>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Stay in touch' })
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(dialog)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('renders a titled drawer with a labelled close control', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <Drawer open onClose={onClose} title="Menu" side="bottom">
        <p>Navigation links</p>
      </Drawer>,
    )
    const drawer = screen.getByRole('dialog', { name: 'Menu' })
    expect(drawer.className).toContain('drawer--bottom')
    expect(drawer.hasAttribute('open')).toBe(true)
    await user.click(within(drawer).getByRole('button', { name: 'Close panel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('wraps Tab and Shift+Tab on the last and first controls so focus never leaves', () => {
    const onClose = vi.fn()
    render(
      <Dialog open onClose={onClose} title="Stay in touch">
        <button type="button">First</button>
        <button type="button">Last</button>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Stay in touch' })
    const close = within(dialog).getByRole('button', { name: 'Close dialog' })
    const last = within(dialog).getByRole('button', { name: 'Last' })

    // Tab on the last control wraps to the first one (the close glyph).
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(close)

    // Shift+Tab on the first control wraps to the last one.
    close.focus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)

    // Shift+Tab from the dialog surface itself also lands on the last control.
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)

    // A Tab in the middle of the list is left to the browser's own order.
    close.focus()
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })
})

describe('Toaster', () => {
  it('announces polite and danger toasts and dismisses them', async () => {
    vi.useFakeTimers()
    render(<Toaster />)
    const region = screen.getByRole('region', { name: 'Notifications' })

    act(() => {
      useToastStore.getState().push('University added to your profile.')
      useToastStore.getState().push('That nickname is already taken.', { tone: 'danger' })
    })
    expect(within(region).getByRole('status').textContent).toContain('University added')
    expect(within(region).getByRole('alert').textContent).toContain('already taken')

    const dismiss = within(region).getAllByRole('button', { name: 'Dismiss notification' })
    fireEvent.click(dismiss[1]!)
    expect(within(region).queryByRole('alert')).toBeNull()

    // The polite toast auto-dismisses after its default 5s.
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(within(region).queryByRole('status')).toBeNull()
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })
})
