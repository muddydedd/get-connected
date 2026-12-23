import Link from 'next/link'
import type { ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { prefetchFor } from '@/lib/navigation'
import { LEGAL_LINKS } from '@/lib/public-links'
import type { PolicySection } from '@/lib/public-content'

export interface PolicyPageProps {
  title: string
  sections: readonly PolicySection[]
  /** Route of this document; marked current in the legal-documents navigation. */
  currentPath: string
  /**
   * `overlay`: the reference composition only; the legal-documents links stay
   * available to keyboard and screen-reader users through a focus-revealed
   * strip (the footer "Guidelines" dialog lists them visibly on every page).
   * `inline`: the links are shown in the column (used by /safety, which has no
   * reference PNG).
   */
  legal?: 'overlay' | 'inline'
  /** Extra content rendered inside the column below the sections. */
  children?: ReactNode
}

/**
 * Single-column policy layout shared by /guidelines, /privacy, /terms and
 * /safety (Phase 05, UI05/P05.04; references 28-30).
 *
 * Reference geometry: a 690px column centred under the 92px header, 52px top
 * and 60px bottom padding, 36px between the back link, the h1 and each
 * section; each section has a 30px pixel heading and 9px gap to its
 * paragraph. "Back to home" is a real link to `/`.
 */
export function PolicyPage({
  title,
  sections,
  currentPath,
  legal = 'overlay',
  children,
}: PolicyPageProps) {
  const legalNav = (
    <nav className="policy__legal" aria-label="Legal documents" data-legal-style={legal}>
      <span className="policy__legal-label" aria-hidden="true">
        Legal documents
      </span>
      {LEGAL_LINKS.map((doc) => (
        <Link
          key={doc.href}
          href={doc.href}
          className="policy__legal-link"
          aria-current={doc.href === currentPath ? 'page' : undefined}
          prefetch={prefetchFor(doc.href)}
        >
          {doc.label}
        </Link>
      ))}
    </nav>
  )

  return (
    <PublicShell>
      <article className="policy" aria-labelledby="policy-title">
        <div className="policy__col">
          <Link className="policy__back" href="/">
            <PixelIcon name="back" size={17} />
            Back to home
          </Link>
          <h1 id="policy-title">{title}</h1>
          {sections.map((section) => (
            <section key={section.heading} className="policy__section">
              <h3>{section.heading}</h3>
              <p>{section.body}</p>
            </section>
          ))}
          {children}
          {legal === 'inline' ? legalNav : null}
        </div>
        {legal === 'overlay' ? legalNav : null}
      </article>
    </PublicShell>
  )
}
