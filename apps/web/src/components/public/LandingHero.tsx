import { PRODUCT_DESCRIPTION } from '@/lib/brand'
import { HeroCta } from './HeroCta'
import { HeroMotif } from './HeroMotif'
import { PixelStar } from './PixelStar'

/** Sparse pixel stars behind the hero content (reference 01); decorative only. */
const FIELD_STARS = [
  { size: 8, left: '17%', top: '27%', color: '#3f393f' },
  { size: 5, left: '80%', top: '22%', color: '#625053' },
  { size: 5, left: '25%', top: '66%', color: '#3f393f' },
  { size: 8, left: '74%', top: '75%', color: '#625053' },
  { size: 5, left: '34%', top: '20%', color: '#3f393f' },
  { size: 5, left: '66%', top: '30%', color: '#625053' },
  { size: 8, left: '10%', top: '51%', color: '#3f393f' },
  { size: 5, left: '91%', top: '65%', color: '#625053' },
] as const

/**
 * Single-viewport landing hero (Phase 05, UI05/P05.01/P05.02).
 *
 * Reference 01: 770px hero under the 92px header, 98px footer below it, so
 * the desktop page is exactly one 960px viewport. The artwork is the real
 * hero.png motif (HeroMotif); the headline is a real h1 with "campus." in the
 * muted rose accent; one call to action and the "No account needed" note.
 */
export function LandingHero() {
  return (
    <section className="hero hero--landing" aria-labelledby="home-title">
      <div className="pixelfield" aria-hidden="true">
        {FIELD_STARS.map((star) => (
          <PixelStar key={`${star.left}-${star.top}`} {...star} />
        ))}
      </div>
      <HeroMotif />
      <h1 id="home-title" className="hero__title">
        Meet beyond your <i>campus.</i>
      </h1>
      <p className="hero__lede">{PRODUCT_DESCRIPTION}</p>
      <HeroCta />
      <p className="hero__note">No account needed</p>
    </section>
  )
}
