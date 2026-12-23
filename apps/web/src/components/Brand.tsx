import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/brand'
import { prefetchFor } from '@/lib/navigation'

/**
 * Speech-bubble mark with three typing dots (Phase 04, P04.01; the dots replace
 * the reference heart by owner request). The pixel bubble outline is the
 * approved logo from design/html and its interior is a cut-out (`evenodd`), so
 * the page background shows through it. Inside the cut-out (x 5-27, y 8-22)
 * sit three round dots like a messaging typing indicator: centres x 10, 16,
 * 22 on y 15 with radius 2.1 - evenly spaced and centred in the bubble. The
 * wordmark is always lowercase "getconnected" and set in Jersey 10 at 32px by
 * the .brand class. Keep apps/web/src/app/icon.svg (the favicon) in step.
 */
export function BrandMark({ size = 31 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="var(--accent)"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fillRule="evenodd"
        d="M4 4H28V7H31V23H28V26H13V29H10V32H6V26H4V23H1V7H4Z M5 8V22H10V25H12V22H27V8Z"
      />
      <circle cx="10" cy="15" r="2.1" />
      <circle cx="16" cy="15" r="2.1" />
      <circle cx="22" cy="15" r="2.1" />
    </svg>
  )
}

export interface BrandProps {
  href?: string
  /** Accessible name; defaults to the wordmark plus "home". */
  label?: string
}

export function Brand({ href = '/', label = `${PRODUCT_NAME} — home` }: BrandProps) {
  return (
    <Link className="brand" href={href} aria-label={label} prefetch={prefetchFor(href)}>
      <BrandMark />
      {PRODUCT_NAME}
    </Link>
  )
}
