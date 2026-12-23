// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText, downloadTextFile, legacyCopy } from './browser-files'

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  setClipboard(undefined)
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('copyText with clipboard fallback (P06.06)', () => {
  it('uses the async Clipboard API when it is available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    const exec = vi.fn().mockReturnValue(true)
    document.execCommand = exec

    await expect(copyText('Muddy#4Y22')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('Muddy#4Y22')
    expect(exec).not.toHaveBeenCalled()
    expect(document.body.children).toHaveLength(0)
  })

  it('falls back to execCommand when the Clipboard API is missing', async () => {
    setClipboard(undefined)
    let copiedValue = ''
    const exec = vi.fn(() => {
      const area = document.querySelector('textarea')
      copiedValue = area?.value ?? ''
      return true
    })
    document.execCommand = exec

    await expect(copyText('Muddy#4Y22')).resolves.toBe(true)
    expect(exec).toHaveBeenCalledWith('copy')
    expect(copiedValue).toBe('Muddy#4Y22')
    // The temporary textarea is removed again.
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('falls back when the Clipboard API rejects (denied permission or insecure origin)', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
    setClipboard({ writeText })
    const exec = vi.fn().mockReturnValue(true)
    document.execCommand = exec

    await expect(copyText('ABCD-EFGH-JKLM')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('reports false when both paths fail and leaves no scratch element behind', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })
    document.execCommand = vi.fn().mockReturnValue(false)

    await expect(copyText('Muddy#4Y22')).resolves.toBe(false)
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('reports false when execCommand throws or is unavailable', () => {
    document.execCommand = vi.fn(() => {
      throw new Error('blocked')
    })
    expect(legacyCopy('x')).toBe(false)
    expect(document.querySelector('textarea')).toBeNull()

    // jsdom has no execCommand by default; removing it must not throw.
    delete (document as { execCommand?: unknown }).execCommand
    expect(legacyCopy('x')).toBe(false)
  })
})

describe('downloadTextFile (P06.06)', () => {
  it('saves a UTF-8 text file through an anchor and revokes the object URL', () => {
    vi.useFakeTimers()
    let captured: Blob | undefined
    const createObjectURL = vi.fn((blob: Blob) => {
      captured = blob
      return 'blob:getconnected/1'
    })
    const revokeObjectURL = vi.fn()
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    })

    let clicked: HTMLAnchorElement | undefined
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      clicked = document.querySelector<HTMLAnchorElement>('a[download]') ?? undefined
    })

    try {
      const result = downloadTextFile('getconnected-recovery-codes.txt', 'Account: Muddy#4Y22\n')
      expect(result).toEqual({ ok: true, url: 'blob:getconnected/1' })
      expect(click).toHaveBeenCalledTimes(1)
      expect(clicked?.download).toBe('getconnected-recovery-codes.txt')
      expect(clicked?.href).toBe('blob:getconnected/1')
      expect(clicked?.rel).toBe('noopener')
      // The temporary link is removed from the document.
      expect(document.querySelector('a[download]')).toBeNull()
      expect(captured).toBeInstanceOf(Blob)
      expect(captured?.type).toBe('text/plain;charset=utf-8')
      expect(revokeObjectURL).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1500)
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:getconnected/1')
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: originalCreate,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: originalRevoke,
        configurable: true,
        writable: true,
      })
    }
  })

  it('reports failure without throwing when object URLs or blob creation fail', () => {
    expect(downloadTextFile('codes.txt', 'x').ok).toBe(false)

    const originalCreate = URL.createObjectURL
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => {
        throw new Error('quota')
      }),
      configurable: true,
      writable: true,
    })
    try {
      expect(downloadTextFile('codes.txt', 'x').ok).toBe(false)
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: originalCreate,
        configurable: true,
        writable: true,
      })
    }
    expect(document.querySelector('a[download]')).toBeNull()
  })
})
