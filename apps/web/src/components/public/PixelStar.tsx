export interface PixelStarProps {
  /** Rendered width and height in CSS pixels. */
  size: number
  /** Horizontal position as a percentage of the parent. */
  left: string
  /** Vertical position as a percentage of the parent. */
  top: string
  color: string
}

/** Four-point pixel sparkle from the landing hero (reference 01). */
const SPARKLE_PATH = 'M5 0h2v4h1v1h4v2H8v1H7v4H5V8H4V7H0V5h4V4h1z'

/**
 * Decorative star of the landing page's sparse pixel field and hero plate
 * (Phase 05, P05.02). Purely presentational: hidden from assistive tech and
 * never interactive.
 */
export function PixelStar({ size, left, top, color }: PixelStarProps) {
  return (
    <svg
      className="star"
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill={color}
      style={{ left, top }}
      aria-hidden="true"
      focusable="false"
    >
      <path d={SPARKLE_PATH} />
    </svg>
  )
}
