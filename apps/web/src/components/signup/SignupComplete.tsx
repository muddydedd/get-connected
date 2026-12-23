'use client'

import { useState } from 'react'
import type { RegisterResponse } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { copyText, downloadTextFile } from '@/lib/browser-files'
import { RECOVERY_FILE_NAME, RECOVERY_REMINDER, formatRecoveryCodesFile } from '@/lib/signup'
import { useToast } from '@/stores/toast'

export interface SignupCompleteProps {
  readonly result: RegisterResponse
}

/**
 * Step 6 — "You're all set!" (reference 44; P06.06).
 *
 * Rest state is the reference panel exactly: the full ID `Nickname#TAG` with
 * a copy control, the save reminder and the Download button. Recovery codes
 * are NOT in the DOM until the member clicks "Download recovery codes" (or
 * "Copy codes" once revealed), so a screenshot, a shared screen or the page
 * source before that action never contains them. The codes live only in this
 * component's memory and disappear when the page is left; the server stores
 * hashes only.
 *
 * "Open dashboard" is a staged link: it becomes a real link to `/dashboard`
 * as soon as Phase 13 registers the route.
 */
export function SignupComplete({ result }: SignupCompleteProps) {
  const { push } = useToast()
  const [revealed, setRevealed] = useState(false)
  const [codesCopied, setCodesCopied] = useState(false)

  const account = result.account
  const codes = result.recoveryCodes

  async function handleCopyId() {
    const copied = await copyText(account.handle)
    if (copied) {
      push('Full ID copied.')
    } else {
      push('Couldn\u2019t copy automatically. Select your ID and copy it instead.', {
        tone: 'danger',
      })
    }
  }

  function handleDownloadCodes() {
    // Reveal once, then save the same codes as a text file.
    setRevealed(true)
    const { ok } = downloadTextFile(
      RECOVERY_FILE_NAME,
      formatRecoveryCodesFile(account.handle, codes),
    )
    if (ok) {
      push('Recovery codes downloaded. Keep the file somewhere private.')
    } else {
      push('The download was blocked. Copy the codes shown below instead.', { tone: 'danger' })
    }
  }

  async function handleCopyCodes() {
    const copied = await copyText(codes.join('\n'))
    if (copied) {
      setCodesCopied(true)
      push('Recovery codes copied.')
    } else {
      push('Couldn\u2019t copy automatically. Select the codes and copy them instead.', {
        tone: 'danger',
      })
    }
  }

  return (
    <>
      <div className="signup__body">
        <div className="panel">
          <div className="signup__between">
            <h3>
              {account.nickname}
              <span className="red">{`#${account.tag}`}</span>
            </h3>
            <button
              type="button"
              className="signup__copy"
              aria-label="Copy your full ID"
              title="Copy your full ID"
              onClick={() => {
                void handleCopyId()
              }}
            >
              <PixelIcon name="copy" size={19} />
            </button>
          </div>
        </div>

        <b>Save your one-time recovery codes</b>
        <p>{RECOVERY_REMINDER}</p>

        <button type="button" className="btn wide" onClick={handleDownloadCodes}>
          <PixelIcon name="download" size={18} />
          Download recovery codes
        </button>

        {revealed && codes.length > 0 ? (
          <section className="signup__codes" aria-label="Your one-time recovery codes">
            <div className="signup__between">
              <b>Your recovery codes</b>
              <button
                type="button"
                className="signup__textlink"
                onClick={() => {
                  void handleCopyCodes()
                }}
              >
                <small className="red">{codesCopied ? 'Copied' : 'Copy codes'}</small>
              </button>
            </div>
            <ol className="signup__codes-list">
              {codes.map((code) => (
                <li key={code}>
                  <code>{code}</code>
                </li>
              ))}
            </ol>
            <small>
              Each code works once and was shown only now. Save the file or these codes somewhere
              private before you leave this page.
            </small>
          </section>
        ) : null}
      </div>

      <StagedLink className="btn main wide big" href="/dashboard" staged="dashboard">
        Open dashboard
      </StagedLink>
    </>
  )
}
