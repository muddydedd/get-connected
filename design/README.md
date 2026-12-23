# Minimal Retro · Visual reference contract

The 54 approved PNGs describe resting states. The HTML files reproduce the original composition and include inline SVGs, text, sample data, layout geometry and sprite positions. They are read-only design aids. Implement a real accessible application using the matching phase prompts. Use the ZIP's numbered versions only. Earlier getconnected mockups are superseded.

## Reference order

1. Resolve IDs in `screens.json`. Its owner field is a phase number. Each record includes viewport, capture size, state and suggested route. The app may use an equivalent route with an explicit mapping.
2. Open the PNG and matching HTML. At 100% zoom use the exact CSS viewport. Read computed styles from `html/reference.css` plus the page’s inline styles. There are historical declarations earlier in the cascade. The rendered final rule wins. CSS aliases D, Pix, M and Bit refer to DM Sans, Jersey 10, IBM Plex Mono and Silkscreen.
3. Extract shared components, tokens and legitimate artwork into the product. Refactor decorative divs into semantic controls. Preserve visible appearance and routes for keyboard, touch, mouse and screen reader users. Give icon controls accessible names. Decorative window chrome can be aria-hidden. Close, dismiss and minimize controls shown as actionable must work with predictable focus restoration.
4. If a behavior is absent in a static view, expose it through the nearest named control. Never delete a feature to simplify a screenshot. Safety, authorization, legal text corrections and real behavior take precedence over illustrative dummy content. Document any necessary visual difference.

## Layout and artwork

- Use the final Minimal Retro type, primary button clipping and pixel heart logo. Preserve the precise pixel icons from the reference SVG markup. Do not add background grain to text, CRT distortion, new navigation columns, excessive cards or animated typography.
- Retain the subdued black/red default, blush cassette theme, monochrome and pure light options. A theme switch should not replace a chosen avatar or change the user’s gender or identity. Images 46–47 show self-view buttons. Images 14 and 45 show a nonfriend.
- Preserve the supplied anime and kitty avatars. Use 54 as the exact allowlist. `anime.png` is a 3×3 sprite and `mascots.png` a 4×4 sprite. Reuse only the approved crops in 54 with their background-size and position values. Do not expose the remaining cells or render the sheets themselves in the product. `kitty.png` is a standalone portrait. `sword.png` and `tape.png` are cover art. `hero.png` and `games.png` provide the bubble motif and invitation art. Preserve the supplied screen blend, filters and sizing.
- See `licenses/` for the bundled font and Pixelarticons notices. These design assets are for reference and development. Confirm public-use rights for artwork, including character-based graphics, before launch.
- Preserve the existing Ludo and Chess boards, colors, tokens, overlays and glyph silhouettes. Screen 12 relies on Segoe UI Symbol from the reference operating system. That system font is not distributed here. Check actual rendering on target systems and log fallbacks. Keep a valid game underneath invitations, including 51. Use the real group's backdrop, never allow four-person Chess.
- There are two phone references, 52 and 53. They are authoritative at 430×900. Other mobile, tablet, hover, loading and expanded states are derived. Use fluid widths, compact sheets, visible focus, tap targets, wrapping and keyboard-safe inputs. Never scale an entire desktop screenshot to fit a phone.

## Secondary behavior checklist

| Starting point | Reachable features |
|---|---|
| Logo, header and footer | Home, themes, login, signup, guest entry, games, matching explanation, FAQ, feedback, safety, terms and privacy |
| Member rail and avatar menu | Dashboard, room choice, friends, requests, messages, notifications, profile, settings, appearance, security, logout |
| Avatar and More about | Full identity and copy, academic information, allowed age, join date, hobbies, interests, friends, mutual friends, connection and game statistics |
| Member dialog and friend overflow | Add, accept, reject, cancel, remove, block, unblock, report, view profile and room/game invites. Guest attempts to add friends open 49 |
| Room header and overflow | All participants and permitted details, shared interests, rules and lives, report, block, leave, next match and reconnect |
| Gamepad and player controls | Eligible titles, invitations, consent, chat, clocks, history, sound, captured pieces, draw, promotion, result, restart and rematch |
| Settings and user recovery | Privacy choices, academic changes, password and question, backup codes, revocation and account deletion |
| Owner navigation, chart and table details | Active counts, throughput, queue health, appeals, evidence, sanctions, audit history, report status, usage trends, retention, feedback and archived items |

Test every path from a real entry point. Log exactly how to open it. Never use sample values as production metrics or account credentials. Long policy pages contain draft copy. Review it before deployment.

## Visual QA

The reference renders were generated with Playwright Core 1.66.1 and Edge 159.0.4402.55 on Windows. Use an isolated test account and local test environment. The comparison tool itself needs Node and the pngjs development dependency. From the product workspace root, with this folder at design/, run the following.

```sh
pnpm add -Dw pngjs@7.0.0
node design/qa/compare.cjs artifacts/actual 01 14 45 52 53
node design/qa/compare.cjs artifacts/actual
```

The first comparison checks the listed IDs. The second checks all 54. First create real captures in artifacts/actual using the matching manifest filenames. The following Playwright pattern belongs in your product tests. Implement the data setup, navigation and ready checks using the product’s actual contracts.

```ts
const context = await browser.newContext({
  viewport: screen.viewport,
  deviceScaleFactor: screen.dpr,
  isMobile: false,
  locale: 'en-US',
  timezoneId: 'Asia/Dhaka'
})
const page = await context.newPage()
// Set up the isolated role, fixture, time and theme. Navigate via real controls.
// Wait for your app's state-specific ready condition and all background artwork.
await page.evaluate(async () => {
  await document.fonts.ready
  await Promise.all(Array.from(document.images, image => image.decode()))
})
await page.screenshot({
  path: 'artifacts/actual/' + screen.file,
  fullPage: true,
  scale: 'device',
  animations: 'disabled',
  caret: 'hide'
})
await context.close()
```

Freeze dynamic fixtures, timestamps and animation phase without overriding actual layout or product logic. The original sample age uses a December 2026 reference date. Handle variable dates normally outside your visual tests. Compare geometry and text in addition to pixels. Store actual results separately for each run. The comparator uses a strict RGBA equality test and writes report.json plus changed-pixel overlays under the actual folder’s comparison/ directory. Nonzero exit means investigate. Report EXACT only at zero, DIFF when pixels changed, SIZE for dimension mismatch and UNVERIFIED for unavailable captures. Do not resize, blur, mask, rewrite fixtures to hide mismatches, or replace the expected PNGs. Ignore stale overlays from prior runs when reading the current report.

The included reference-render check measures only the portability of the supplied HTML. It provides no evidence about a newly built application.
