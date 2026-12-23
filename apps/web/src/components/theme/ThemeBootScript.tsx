import { THEME_BOOT_SCRIPT } from '@/lib/boot-script'

/**
 * Render-blocking inline script for <head> (Phase 04, P04.03). It applies the
 * guest's stored theme and motion flag before the first paint, so reloads
 * never flash the default theme and the server HTML stays deterministic.
 */
export function ThemeBootScript() {
  return <script id="gc-theme-boot" dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
}
