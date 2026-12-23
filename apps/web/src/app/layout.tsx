import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import { SessionBoot } from '@/components/auth/SessionBoot'
import { StagedNoticeHost } from '@/components/public/StagedNoticeHost'
import { AmbientLayer } from '@/components/shell/AmbientLayer'
import { OfflineBoundary } from '@/components/status/OfflineBoundary'
import { RealtimeBoundary } from '@/components/status/RealtimeBoundary'
import { ThemeBootScript } from '@/components/theme/ThemeBootScript'
import { ThemeProvider } from '@/components/theme/ThemeProvider'
import { Toaster } from '@/components/ui/Toast'
import { PRODUCT_DESCRIPTION, PRODUCT_NAME, PRODUCT_TAGLINE } from '@/lib/brand'
import './globals.css'

export const metadata: Metadata = {
  title: {
    default: `${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`,
    template: `%s · ${PRODUCT_NAME}`,
  },
  description: PRODUCT_DESCRIPTION,
  applicationName: PRODUCT_NAME,
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#101013',
}

/**
 * Root layout (Phase 04). The theme boot script runs in <head>, before the
 * body is parsed, so the guest's stored theme is on <html> at first paint.
 * `suppressHydrationWarning` is limited to <html>, whose data attributes the
 * boot script and the appearance store own.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/jersey-10-latin-400-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/dm-sans-latin-wght-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/ibm-plex-mono-latin-400-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/silkscreen-latin-400-normal.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <ThemeBootScript />
      </head>
      <body>
        <ThemeProvider>
          <AmbientLayer />
          <OfflineBoundary>
            <RealtimeBoundary>{children}</RealtimeBoundary>
          </OfflineBoundary>
          <SessionBoot />
          <StagedNoticeHost />
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  )
}
