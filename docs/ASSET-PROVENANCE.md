# Asset provenance

Phase 09 (P09.04) requires an asset provenance file: every image, font, glyph and
generated texture that the profile scenes and profile surfaces show must be
traceable to a source. This file is the register. Update it whenever an asset
is added, replaced or removed.

All paths are relative to the repository root. `design/` is the read-only kit
and is never edited or referenced at runtime; product assets are byte copies
served from `apps/web/public/`.

## 1. Artwork (`apps/web/public/art/`)

Every file is a **byte-identical copy** of `design/assets/<name>` (SHA-256
compared on 2026-12-19; the first 16 hex digits are listed). Nothing was
recoloured, cropped, resized or re-encoded; crops and saturation are applied in
CSS / WebGL at render time.

| File          | Size (bytes) | SHA-256 (first 16) | Identical to                | Used by                                                                                                                                                                                            |
| ------------- | -----------: | ------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sword.png`   |    1,464,289 | `1A7FEE541DEECFCD` | `design/assets/sword.png`   | Crimson Samurai cover banner (`scene/registry.ts` → `PROFILE_SCENES.CRIMSON_SAMURAI.cover`, references 14, 53, 46–47 self view); appearance collection preview tile (`AppearanceSettingsView.tsx`) |
| `tape.png`    |    1,738,475 | `A0B8D74F6E5F0D40` | `design/assets/tape.png`    | Sakura Cassette cover banner (`PROFILE_SCENES.SAKURA_CASSETTE.cover`, references 45, 52); appearance collection preview tile                                                                       |
| `kitty.png`   |    1,003,053 | `8CC670535DA0C86C` | `design/assets/kitty.png`   | Avatar sprite sheet: `av-02` kitty cell (references 45, 52; `packages/contracts/src/avatar.ts`) and other allowlisted kitty cells                                                                  |
| `anime.png`   |    2,904,715 | `DD6E4AAE567600C7` | `design/assets/anime.png`   | Avatar sprite sheet: mature anime cells incl. `av-01` (references 14, 53); `packages/contracts/src/avatar.ts`                                                                                      |
| `mascots.png` |    2,185,841 | `979C4170F39A79D5` | `design/assets/mascots.png` | Avatar sprite sheet: mascot cells (`av-04`…`av-06` etc.); `packages/contracts/src/avatar.ts`                                                                                                       |
| `hero.png`    |    1,518,696 | `103EEC3F993B4F00` | `design/assets/hero.png`    | Landing hero motif (Phase 05; carried in the register for completeness)                                                                                                                            |

Not copied: `design/assets/games.png` (no product screen in Phases 01–09 uses
it; it stays available in the kit for the games phases).

Rules observed by the Phase 09 code:

- Covers are never restyled into new art. At rest the cover banner paints the
  supplied PNG as its own background at `center / cover`, with the reference
  saturation filter (`saturate(0.33)`; `saturate(0)` in Pure Light) on the same
  element, under the `.tape` scanline overlay. The kitty avatar, anime avatar,
  pixel bow and pixel sword sit in their reference positions and sizes.
- The live WebGL scene is a transparent overlay inside the banner; the static
  artwork is always beneath it and is the only thing shown when effects are
  off, motion is reduced, WebGL is unavailable or the context is lost.
- No character is redrawn, recoloured or replaced. No dragon, samurai kitten,
  photoreal portrait or other new artwork was introduced.
- Contribution (not art): all shapes animated by the live scenes are
  procedural sprites generated in memory (section 4).

### Ownership status of the artwork

`design/README.md` states that the bundled design assets are for reference and
development and that **public-use rights for the artwork, including
character-based graphics, must be confirmed before launch**. That owner
decision is still open (it is carried in `PROJECT_PROGRESS.md` under legal
copy / artwork rights) and is not resolved by this file.

## 2. Fonts (`apps/web/public/fonts/`)

Byte-identical copies of `design/assets/*.woff2` (SHA-256 compared
2026-12-19); the licence texts in `apps/web/public/fonts/licenses/` are
byte-identical copies of `design/licenses/*.txt` and are served unmodified.

| File                                    | Size (bytes) | SHA-256 (first 16) | Licence file                  | Cascade role (`styles/fonts.css`)                                                      |
| --------------------------------------- | -----------: | ------------------ | ----------------------------- | -------------------------------------------------------------------------------------- |
| `jersey-10-latin-400-normal.woff2`      |       13,276 | `A606EB9B440ABE73` | `jersey-10.txt` (SIL OFL)     | Display headings and wordmark                                                          |
| `dm-sans-latin-wght-normal.woff2`       |       36,932 | `9FEA608A947E6702` | `dm-sans.txt` (SIL OFL)       | Body copy                                                                              |
| `ibm-plex-mono-latin-400-normal.woff2`  |       14,648 | `7CED53420784C93C` | `ibm-plex-mono.txt` (SIL OFL) | Metadata, tags and controls                                                            |
| `silkscreen-latin-400-normal.woff2`     |        8,404 | `E6C72EA470224920` | `silkscreen.txt` (SIL OFL)    | Uppercase labels                                                                       |
| `space-grotesk-latin-wght-normal.woff2` |       22,288 | `0640890476FC1198` | `space-grotesk.txt` (SIL OFL) | Reference `S` face: chess board coordinates on screen 12 (`--font-ui`, added Phase 19) |

Kit fonts not shipped because the product cascade does not use them:
`instrument-serif`, `plus-jakarta-sans` (their notices remain in the kit only).
Profile typography uses the four original faces; the `#TAG` mono label, caption
and heading spacing were matched against the reference renders with these exact
files. Space Grotesk was added byte-identically in Phase 19 because the screen
12 board art draws its 12px 700 rank/file coordinates in the reference `S`
face; nothing else uses it.

## 3. Vector glyphs (inline SVG)

| Glyph                                                                                                                                                                                                                                      | Where                                                      | Source / licence                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dots` (profile options trigger), `sword` (Crimson Samurai badge), `window`, `minimize`, `maximize`, `close`, `copy`, `edit`, `personPlus`, `chats`, `back`, `chevronRight`, `chevronDown`, `bell`, `menu`, collection and interest glyphs | `apps/web/src/components/PixelIcon.tsx`                    | 24×24 paths copied verbatim from the Minimal Retro v2 reference markup (`design/html/`), which uses **Pixelarticons** by Gerrit Halfmann, MIT licence. Licence text: `apps/web/public/fonts/licenses/Pixelarticons.txt`, served at `/fonts/licenses/Pixelarticons.txt`. |
| Pixel bow (Sakura Cassette badge, 23×19, two paths)                                                                                                                                                                                        | `apps/web/src/components/profile/CollectionBadge.tsx`      | Copied from the reference profile markup (`design/html/45-sakura-profile.html`); colours are fills `#c27994` and `#fce2eb` as in the reference.                                                                                                                         |
| Wordmark, retro window controls and other shell glyphs                                                                                                                                                                                     | `apps/web/src/components/PixelIcon.tsx` / brand components | Same Pixelarticons set (Phase 04).                                                                                                                                                                                                                                      |

The Phase 09 glyph fix: the `menu` path's last sub-path was corrected to three
hollow dots (`…zm0 8v2h-2v-2zm0 8v2h-2v-2z`) to match references 52/53; `menu`
is used only by `MobileNav`.

## 4. Runtime-generated scene textures (no files, no network)

The live R3F scenes add **no image files and no network requests**. Every
texture is drawn into an in-memory `<canvas>` when a scene mounts and is
disposed with its material when the scene unmounts:

| Generator (`apps/web/src/components/profile/scene/kit.ts`) | Shapes                                                                                                                                                               | Used by                                                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `createSpriteTexture(shape)`                               | `soft` and `spark` (radial gradient; spark adds a cross), `petal` (rotated ellipse gradient), `heart` (two circles + triangle), `cloud` (large soft radial gradient) | Particle layers in `collections.ts`: Samurai embers / edge embers; Sakura petals / hearts / sparkles / clouds |
| `createGlintBarTexture()`                                  | Soft-edged horizontal highlight bar (vertical gradient masked by a horizontal `destination-in` gradient)                                                             | `GlintSweep`: Samurai blade glint and red edge sheen; Sakura liquid highlight and ribbon                      |

Materials are `THREE.SpriteMaterial` / `THREE.MeshBasicMaterial` instances
created per scene mount; lights come from `SCENE_LIGHT_RIGS` in `kit.ts`
(`SceneLighting.tsx`). Particle starting positions come from the deterministic
`SeededRandom` (mulberry32) in `kit.ts`, so layouts are stable between
mounts. `disposeSceneContents` releases every geometry, material and texture
and reports the counts into `window.__GC_SCENE_METRICS__`.

No external HDRI, model, texture pack, font or icon CDN is loaded anywhere in
the scenes.

## 5. Missing assets

None for Phase 09. All six reference screens (14, 45, 46, 47, 52, 53) were
captured from the production build against the supplied PNG references and
compared pixel for pixel (`docs/UI-COVERAGE.md`). No placeholder, generated
substitute or third-party replacement was used for any reference asset.

## 6. Dependencies that draw

| Package              | Version | Licence | Role                                                                        |
| -------------------- | ------- | ------- | --------------------------------------------------------------------------- |
| `three`              | 0.187.0 | MIT     | WebGL renderer, scene graph, disposal                                       |
| `@react-three/fiber` | 9.8.2   | MIT     | React renderer for the two scene components (`SamuraiScene`, `SakuraScene`) |

`@react-three/drei` is not installed and not used.
