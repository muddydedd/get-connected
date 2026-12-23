'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Tabs, type TabItem } from '@/components/ui/Tabs'
import { prefetchFor } from '@/lib/navigation'
import { GAMES_INFO, HOW_IT_WORKS, POLICY_REVIEW, type InfoSection } from '@/lib/public-content'
import {
  FOOTER_INFO_LINKS,
  FOOTER_ROUTE_LINKS,
  LEGAL_LINKS,
  type FooterInfoItem,
} from '@/lib/public-links'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { useConnectionStore } from '@/stores/connection'
import { usePresenceStore } from '@/stores/presence'
import { StagedLink } from './StagedLink'

type FooterDialog = FooterInfoItem['key'] | null

const countFormat = new Intl.NumberFormat('en-US')

function InfoSections({ sections }: { sections: readonly InfoSection[] }) {
  return (
    <div className="info-sections">
      {sections.map((section) => (
        <section key={section.heading} className="info-section">
          <h3>{section.heading}</h3>
          {section.paragraphs?.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          {section.points ? (
            <ul className="info-points">
              {section.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </div>
  )
}

function infoTabs(tabs: typeof HOW_IT_WORKS): readonly TabItem[] {
  return tabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    content: <InfoSections sections={tab.sections} />,
  }))
}

const HOW_TABS = infoTabs(HOW_IT_WORKS)
const GAME_TABS = infoTabs(GAMES_INFO)

/**
 * Landing footer (Phase 05, P05.04; reference 01).
 *
 * Left: the online count with its pixel presence glyph. The number is only
 * shown when a real aggregate exists in the presence store (written by the
 * Phase 11 connection provider from `presence:site` / snapshots, or by the
 * isolated visual-QA fixture). "0 online" is a real value; while no count is
 * known the slot says "Checking online count…" and when the service is
 * unavailable it says "Online count unavailable" - no invented number is ever
 * rendered. If the live channel drops after a count was known, the last real
 * count stays visible, dimmed, with a "reconnecting…" suffix.
 *
 * Right: How it works, Games, Guidelines and Feedback. The first three open
 * accessible dialogs (Duo/Squad, matching, profiles and FAQ; Ludo and Chess;
 * the legal-documents list with Community guidelines, Safety, Privacy policy
 * and Terms and conditions). Feedback is a real link to the private form at
 * `/feedback` (live since Phase 15).
 */
export function PublicFooter() {
  const online = usePresenceStore((state) => state.online)
  const setOnline = usePresenceStore((state) => state.setOnline)
  const connection = useConnectionStore((state) => state.status)
  const stale = useConnectionStore((state) => state.stale)
  const [dialog, setDialog] = useState<FooterDialog>(null)

  // Visual QA fixture only: the isolated capture scenario seeds the reference
  // count ("1,284 online only in test"). A normal visit has no fixture.
  useEffect(() => {
    const fixture = readVisualQaFixture()
    if (fixture && typeof fixture.onlineCount === 'number') setOnline(fixture.onlineCount)
  }, [setOnline])

  const close = () => setDialog(null)

  const label =
    online !== null
      ? `${countFormat.format(online)} online`
      : connection === 'unavailable'
        ? 'Online count unavailable'
        : 'Checking online count…'
  const showStale = stale && online !== null

  return (
    <footer className="footer">
      <div className="footer__online" data-stale={showStale ? 'true' : undefined}>
        <PixelIcon name="online" size={17} />
        <span>
          {label}
          {showStale ? <span className="footer__stale">{' · reconnecting…'}</span> : null}
        </span>
      </div>

      <nav className="footer__links" aria-label="Footer">
        {FOOTER_INFO_LINKS.map((item) => (
          <button
            key={item.key}
            type="button"
            className="footer__item"
            aria-haspopup="dialog"
            onClick={() => setDialog(item.key)}
          >
            {item.label}
          </button>
        ))}
        {FOOTER_ROUTE_LINKS.map((item) => (
          <StagedLink key={item.key} href={item.href} staged={item.key} className="footer__item">
            {item.label}
          </StagedLink>
        ))}
      </nav>

      <Dialog
        open={dialog === 'how'}
        onClose={close}
        title="How it works"
        chromeLabel="how it works"
        chromeIcon="chats"
        footer={
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
        }
      >
        <Tabs label="How it works" items={HOW_TABS} className="info-tabs" />
      </Dialog>

      <Dialog
        open={dialog === 'games'}
        onClose={close}
        title="Games"
        chromeLabel="games"
        chromeIcon="games"
        footer={
          <>
            <p className="info-hint">Games are started from the gamepad inside a room.</p>
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        }
      >
        <Tabs label="Games" items={GAME_TABS} className="info-tabs" />
      </Dialog>

      <Dialog
        open={dialog === 'guidelines'}
        onClose={close}
        title="Guidelines"
        chromeLabel="legal documents"
        chromeIcon="shield"
        footer={
          <>
            <p className="info-hint">{POLICY_REVIEW.note}</p>
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        }
      >
        <ul className="legal-list">
          {LEGAL_LINKS.map((doc) => (
            <li key={doc.href}>
              <Link
                href={doc.href}
                className="legal-list__link"
                prefetch={prefetchFor(doc.href)}
                onClick={close}
              >
                <span className="legal-list__label">{doc.label}</span>
                <span className="legal-list__summary">{doc.summary}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Dialog>
    </footer>
  )
}
