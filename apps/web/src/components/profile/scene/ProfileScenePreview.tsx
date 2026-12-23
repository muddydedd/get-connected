/**
 * Lightweight preview of a profile scene for cards and banners (P09.04).
 *
 * This module has no WebGL, three.js or React Three Fiber dependency: it is a
 * static artwork preview that can be rendered in any list or banner without
 * creating a canvas per participant. Only the full profile cover mounts the
 * live scene (see `ExclusiveScene`).
 */
export interface ProfileScenePreviewProps {
  /** Cover artwork URL, e.g. `/art/sword.png` or `/art/tape.png`. */
  cover: string
  slug: 'samurai' | 'sakura'
  /** Adds the `.tape` scanline overlay (the default for profile surfaces). */
  scanlines?: boolean
  /**
   * Optional background shorthand that replaces the plain `url(cover)`
   * background, for banners with their own gradient and crop (reference 13).
   */
  background?: string
  className?: string
}

export function ProfileScenePreview({
  cover,
  slug,
  scanlines = true,
  background,
  className,
}: ProfileScenePreviewProps) {
  return (
    <span
      className={[scanlines ? 'tape' : null, 'scene-preview', `scene-preview--${slug}`, className]
        .filter(Boolean)
        .join(' ')}
      style={{ background: background ?? `url("${cover}") center / cover no-repeat` }}
      aria-hidden="true"
      data-scene-preview={slug}
    />
  )
}
