'use client'

import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { ConnectionScreen } from '@/components/status/ConnectionScreen'
import { StatusScreen } from '@/components/status/StatusScreen'
import {
  Avatar,
  AvatarStack,
  Badge,
  Button,
  ButtonLink,
  Combobox,
  Dialog,
  Drawer,
  EmptyState,
  IconButton,
  Skeleton,
  SkeletonText,
  Tabs,
  Tag,
  TagToggle,
  TextAreaField,
  TextField,
  ToggleRow,
  type DrawerSide,
} from '@/components/ui'
import { useAppearanceStore } from '@/stores/appearance'
import { useToastStore } from '@/stores/toast'

/**
 * Sample options for the development gallery only. They are real Bangladeshi
 * university names (with long Bangla forms for overflow checks), not user
 * fixtures and not product data. Product screens load real data in later
 * phases.
 */
const SAMPLE_UNIVERSITIES = [
  { value: 'du', label: 'University of Dhaka', meta: 'ঢাকা বিশ্ববিদ্যালয় · Dhaka' },
  {
    value: 'buet',
    label: 'Bangladesh University of Engineering and Technology',
    meta: 'বাংলাদেশ প্রকৌশল বিশ্ববিদ্যালয় · Dhaka',
  },
  { value: 'bracu', label: 'BRAC University', meta: 'ব্র্যাক বিশ্ববিদ্যালয় · Dhaka' },
  { value: 'ru', label: 'University of Rajshahi', meta: 'রাজশাহী বিশ্ববিদ্যালয় · Rajshahi' },
  { value: 'cu', label: 'University of Chittagong', meta: 'চট্টগ্রাম বিশ্ববিদ্যালয় · Chattogram' },
  {
    value: 'ju',
    label: 'Jagannath University, Department of Bangla Language and Literature',
    meta: 'জগন্নাথ বিশ্ববিদ্যালয়, বাংলা ভাষা ও সাহিত্য বিভাগ, পুরান ঢাকা, বাংলাদেশ',
  },
] as const

const SAMPLE_HOBBIES = ['Gaming', 'Music', 'Anime', 'Football', 'Cricket', 'Photography', 'Books']

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="lab-section" aria-labelledby={`lab-${id}`}>
      <h2 id={`lab-${id}`}>{title}</h2>
      <div className="u-col">{children}</div>
    </section>
  )
}

/** Dev-only component gallery. Never rendered in production (`/lab` 404s). */
export function DevGallery() {
  const [selectedUniversity, setSelectedUniversity] = useState<string | null>('du')
  const [hobbies, setHobbies] = useState<string[]>(['Music', 'Gaming'])
  const [notify, setNotify] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [drawerSide, setDrawerSide] = useState<DrawerSide | null>(null)
  const pushToast = useToastStore((state) => state.push)
  const motion = useAppearanceStore((state) => state.motion)
  const setMotion = useAppearanceStore((state) => state.setMotion)
  const theme = useAppearanceStore((state) => state.theme)

  function toggleHobby(hobby: string) {
    setHobbies((current) =>
      current.includes(hobby) ? current.filter((item) => item !== hobby) : [...current, hobby],
    )
  }

  return (
    <PublicShell footer>
      <div className="lab-wrap">
        <header className="u-col">
          <p className="ey">Development only</p>
          <h1>Component gallery</h1>
          <p>
            Every Minimal Retro v2 primitive in one place. This route is available only when the web
            app runs in development; production answers with the custom 404. Current theme:{' '}
            <b>{theme}</b>.
          </p>
          <nav className="u-row u-wrap" aria-label="Gallery sections">
            <Link className="text-link" href="/missing">
              /missing — custom 404
            </Link>
            <Link className="text-link" href="/offline">
              /offline — offline boundary
            </Link>
            {['public', 'member', 'game', 'profile', 'admin', 'settings'].map((variant) => (
              <Link key={variant} className="text-link" href={`/lab/shells/${variant}`}>
                {variant} shell
              </Link>
            ))}
          </nav>
        </header>

        <Section id="buttons" title="Buttons">
          <div className="u-row u-wrap">
            <Button variant="primary">Primary action</Button>
            <Button variant="primary" size="lg" leadingIcon={<PixelIcon name="home" size={18} />}>
              Large primary
            </Button>
            <ButtonLink href="/signup" variant="primary">
              Primary link
            </ButtonLink>
            <Button variant="secondary">Secondary</Button>
            <Button variant="secondary" size="sm">
              Small
            </Button>
            <Button variant="soft">Soft</Button>
            <Button variant="quiet">Quiet</Button>
          </div>
          <div className="u-row u-wrap">
            <Button variant="primary" loading>
              Loading
            </Button>
            <Button variant="secondary" disabled>
              Disabled
            </Button>
            <IconButton icon="more" label="More actions" />
            <IconButton icon="close" label="Close" />
            <Button
              variant="primary"
              wide
              leadingIcon={<PixelIcon name="send" size={21} />}
              className="lab-wide"
            >
              Wide primary
            </Button>
          </div>
          <p className="u-row u-wrap">
            <Link className="text-link" href="/signup">
              Text link
            </Link>
            <button type="button" className="text-link lab-raw-button">
              Raw button styled as link
            </button>
          </p>
        </Section>

        <Section id="tags" title="Tags and badges">
          <div className="u-row u-wrap">
            {SAMPLE_HOBBIES.map((hobby) => (
              <TagToggle
                key={hobby}
                selected={hobbies.includes(hobby)}
                onToggle={() => toggleHobby(hobby)}
                icon="interests"
              >
                {hobby}
              </TagToggle>
            ))}
          </div>
          <div className="u-row u-wrap">
            <Tag selected>Selected chip</Tag>
            <Tag>Static chip</Tag>
            <Tag className="tag--wrap">
              দীর্ঘ বাংলা লেখা যাতে কখনো উপগ্রহ থেকে বেরিয়ে না যায় এবং সুন্দরভাবে ভেঙে যায়
            </Tag>
          </div>
          <div className="u-row u-wrap">
            <Badge>12</Badge>
            <Badge tone="muted">Muted</Badge>
            <Badge tone="danger">Hidden</Badge>
          </div>
        </Section>

        <Section id="avatars" title="Avatars and presence">
          <div className="u-row u-wrap">
            {['av-01', 'av-02', 'av-05', 'av-08', 'av-11', 'av-16'].map((key) => (
              <Avatar key={key} avatarKey={key} size={48} label={`Sample avatar ${key}`} />
            ))}
          </div>
          <div className="u-row u-wrap">
            <Avatar avatarKey="av-03" size={64} live label="Online member" />
            <Avatar avatarKey="av-02" size={40} live label="Online member" />
            <AvatarStack
              items={[
                { avatarKey: 'av-02', label: 'Member one' },
                { avatarKey: 'av-01', label: 'Member two' },
                { avatarKey: 'av-11', label: 'Member three' },
              ]}
              size={72}
            />
            <span className="av-live-label">
              <span className="dot" aria-hidden="true" />
              <small>Online</small>
            </span>
          </div>
          <div className="u-row u-wrap">
            {['av-01', 'av-02', 'av-16', 'not-a-key'].map((key, index) => (
              <Avatar key={index} avatarKey={key} size={32} />
            ))}
          </div>
        </Section>

        <Section id="fields" title="Fields and controls">
          <div className="lab-grid">
            <TextField
              label="Display name"
              placeholder="How friends see you"
              hint="Up to 40 characters."
            />
            <TextField
              label="University"
              leadingIcon="university"
              defaultValue="University of Dhaka"
              hint="Shown on your profile."
            />
            <TextField
              label="Nickname"
              placeholder="e.g. Rafi"
              error="Nicknames need at least 2 characters."
              defaultValue="R"
            />
            <TextField label="Disabled field" defaultValue="Locked" disabled />
            <TextAreaField
              label="About you"
              placeholder="A sentence or two about what you study and what you enjoy."
              hint="Avoid sharing personal contact details."
            />
            <div className="u-col" style={{ gap: 14 }}>
              <ToggleRow
                label="Play sounds"
                description="Short room sounds for new messages and turns."
                checked={notify}
                onChange={setNotify}
              />
              <ToggleRow
                label="Allow decorative motion"
                description="Opt-in, low-amplitude drift for liquid artwork and profile covers."
                checked={motion}
                onChange={setMotion}
              />
            </div>
          </div>
          <div className="lab-grid">
            <Combobox
              label="Search universities"
              placeholder="Start typing a university name"
              options={SAMPLE_UNIVERSITIES}
              value={selectedUniversity}
              onChange={setSelectedUniversity}
              hint="Try Bangla, a short name, or arrow keys."
              name="university"
            />
            <Combobox
              label="Field with error"
              options={SAMPLE_UNIVERSITIES}
              value={null}
              onChange={() => undefined}
              error="Choose a university from the list."
            />
          </div>
        </Section>

        <Section id="tabs" title="Tabs">
          <Tabs
            label="Gallery tabs"
            items={[
              {
                id: 'overview',
                label: 'Overview',
                icon: 'adminOverview',
                content: <p>Panels are labelled by their tab and reachable by keyboard.</p>,
              },
              {
                id: 'reports',
                label: 'Reports',
                icon: 'adminReports',
                badge: <Badge>3</Badge>,
                content: <p>Badges can sit beside a tab label.</p>,
              },
              {
                id: 'disabled',
                label: 'Disabled',
                icon: 'lock',
                disabled: true,
                content: null,
              },
            ]}
          />
        </Section>

        <Section id="overlays" title="Dialog, drawer and toast">
          <div className="u-row u-wrap">
            <Button variant="primary" onClick={() => setDialogOpen(true)}>
              Open dialog
            </Button>
            <Button variant="secondary" onClick={() => setDrawerSide('right')}>
              Right drawer
            </Button>
            <Button variant="secondary" onClick={() => setDrawerSide('bottom')}>
              Bottom drawer
            </Button>
            <Button variant="soft" onClick={() => pushToast('University added to your profile.')}>
              Polite toast
            </Button>
            <Button
              variant="soft"
              onClick={() =>
                pushToast('That nickname is already taken. Try another.', { tone: 'danger' })
              }
            >
              Danger toast
            </Button>
          </div>

          <Dialog
            open={dialogOpen}
            onClose={() => setDialogOpen(false)}
            title="Stay in touch"
            description="Create an account to add friends and use exclusive profile effects."
          >
            <div className="u-center">
              <AvatarStack
                items={[
                  { avatarKey: 'av-02', label: 'Sample member one' },
                  { avatarKey: 'av-01', label: 'Sample member two' },
                  { avatarKey: 'av-11', label: 'Sample member three' },
                ]}
                size={72}
              />
            </div>
            <Button variant="primary" wide onClick={() => setDialogOpen(false)}>
              Create account
            </Button>
            <div className="u-center">
              <Button variant="quiet" size="sm" onClick={() => setDialogOpen(false)}>
                Continue as guest
              </Button>
            </div>
          </Dialog>

          <Drawer
            open={drawerSide !== null}
            onClose={() => setDrawerSide(null)}
            title={drawerSide === 'bottom' ? 'Sheet' : 'Menu'}
            side={drawerSide ?? 'right'}
          >
            <p>
              Drawers use the same focus containment, Escape handling and focus return as dialogs.
            </p>
            <Button variant="secondary" wide onClick={() => setDrawerSide(null)}>
              Close
            </Button>
          </Drawer>
        </Section>

        <Section id="loading" title="Skeletons and empty states">
          <div className="u-col">
            <SkeletonText lines={3} />
            <div className="u-row">
              <Skeleton circle width={44} height={44} />
              <Skeleton width={160} height={44} />
              <Skeleton width={96} height={44} />
            </div>
          </div>
          <EmptyState
            icon="search"
            title="No rooms match those filters"
            description="Try a different university, year or interest."
            action={<Button variant="secondary">Clear filters</Button>}
          />
        </Section>

        <Section id="motion" title="Opt-in motion">
          <div className="frame motion-demo" aria-hidden="true">
            <div className="motion-demo__art motion-art" />
          </div>
          <small>
            Decorative drift runs only when “Allow decorative motion” is on and the system has not
            asked for reduced motion. The resting frame is identical either way.
          </small>
        </Section>

        <Section id="status" title="Status screens">
          <div className="frame">
            <StatusScreen
              code="404"
              title="This page wandered off."
              description="The link may be out of date, or the page may have moved."
              action={
                <ButtonLink
                  href="/"
                  variant="primary"
                  size="lg"
                  leadingIcon={<PixelIcon name="home" size={18} />}
                >
                  Back to home
                </ButtonLink>
              }
            />
          </div>
          <p>
            The live offline screen is at{' '}
            <Link className="text-link" href="/offline">
              /offline
            </Link>
            . The connection shell below is the Phase 11 room building block.
          </p>
          <div className="frame">
            <ConnectionScreen />
          </div>
        </Section>
      </div>
    </PublicShell>
  )
}
