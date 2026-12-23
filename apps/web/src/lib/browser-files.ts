/**
 * Small browser side-effect helpers for the signup completion step (P06.06):
 * copy to clipboard with a legacy fallback and download a text file.
 */

/**
 * Copy `text` to the clipboard. Uses the async Clipboard API when available
 * and permitted; otherwise (insecure origin, older browser, denied
 * permission) falls back to a temporary off-screen textarea with
 * `document.execCommand('copy')`. Resolves true only when a copy succeeded.
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text)
      return true
    } catch {
      // Permission denied or insecure context: try the legacy path.
    }
  }
  return legacyCopy(text)
}

/** Legacy clipboard path; exported separately so tests can exercise it directly. */
export function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.left = '-9999px'
  area.style.opacity = '0'
  document.body.appendChild(area)
  let copied: boolean
  try {
    area.focus()
    area.select()
    area.setSelectionRange(0, text.length)
    copied = typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    area.remove()
  }
  return copied
}

export interface DownloadResult {
  readonly ok: boolean
  /** The object URL that was created (revoked shortly after the click). */
  readonly url?: string
}

/** Save `text` as a UTF-8 text file through a temporary anchor and object URL. */
export function downloadTextFile(fileName: string, text: string): DownloadResult {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return { ok: false }
  if (typeof URL.createObjectURL !== 'function') return { ok: false }
  let url: string
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    url = URL.createObjectURL(blob)
  } catch {
    return { ok: false }
  }
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(url), 1500)
    }
    return { ok: true, url }
  } catch {
    return { ok: false, url }
  }
}
