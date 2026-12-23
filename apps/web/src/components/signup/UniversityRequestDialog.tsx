'use client'

import { useEffect, useState, type FormEvent } from 'react'
import {
  createUniversityRequestSchema,
  type UniversityRequestReceipt,
} from '@getconnected/contracts'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { TextAreaField, TextField } from '@/components/ui/Field'
import { ApiRequestError, requestUniversity } from '@/lib/signup-api'

export interface UniversityRequestDialogProps {
  open: boolean
  onClose: () => void
}

type RequestField = 'name' | 'city' | 'website' | 'note'
type RequestErrors = Partial<Record<RequestField | 'form', string>>

/**
 * "Can't find your university?" (Phase 06, reference 41; P03.03 request API).
 * Sends POST /api/catalog/university-requests, which stores a PENDING request
 * for admin review. The dialog never claims a university was added: it only
 * confirms that the request was received.
 */
export function UniversityRequestDialog({ open, onClose }: UniversityRequestDialogProps) {
  const [name, setName] = useState('')
  const [city, setCity] = useState('')
  const [website, setWebsite] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<RequestErrors>({})
  const [submitting, setSubmitting] = useState(false)
  const [receipt, setReceipt] = useState<UniversityRequestReceipt | null>(null)

  useEffect(() => {
    if (!open) return
    setErrors({})
    setReceipt(null)
  }, [open])

  function clearError(field: RequestField) {
    setErrors((previous) => {
      if (!previous[field] && !previous.form) return previous
      const next = { ...previous }
      delete next[field]
      delete next.form
      return next
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    const parsed = createUniversityRequestSchema.safeParse({ name, city, website, note })
    if (!parsed.success) {
      const next: RequestErrors = {}
      for (const issue of parsed.error.issues) {
        const key = issue.path[0]
        if (key === 'name' || key === 'city' || key === 'website' || key === 'note') {
          next[key] ??= issue.message
        }
      }
      setErrors(next)
      return
    }
    setErrors({})
    setSubmitting(true)
    try {
      const result = await requestUniversity(parsed.data)
      setReceipt(result)
      setName('')
      setCity('')
      setWebsite('')
      setNote('')
    } catch (error) {
      if (error instanceof ApiRequestError) {
        if (error.status === 400 && error.issues.length > 0) {
          const next: RequestErrors = {}
          for (const issue of error.issues) {
            const key = issue.path.split('.')[0]
            if (key === 'name' || key === 'city' || key === 'website' || key === 'note') {
              next[key] ??= issue.message
            } else {
              next.form ??= issue.message
            }
          }
          setErrors(next)
        } else {
          setErrors({
            form:
              error.status === 0
                ? 'The request could not be sent. Check your connection and try again.'
                : 'The request could not be sent right now. Please try again later.',
          })
        }
      } else {
        setErrors({ form: 'The request could not be sent. Please try again.' })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Ask for your university"
      description="Tell us where you study. We review every request before a university joins the list."
      chromeLabel="university request"
      chromeIcon="campus"
      footer={
        receipt ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="university-request-form"
              loading={submitting}
            >
              Send request
            </Button>
          </>
        )
      }
    >
      {receipt ? (
        <div className="u-stack" role="status">
          <p>
            <b>Request received for {receipt.name}.</b>
          </p>
          <p>
            It is waiting for review. Once it is added, you will find it in the university list on
            this step.
          </p>
        </div>
      ) : (
        <form id="university-request-form" className="u-stack" noValidate onSubmit={handleSubmit}>
          <TextField
            label="University name"
            name="universityName"
            autoComplete="organization"
            placeholder="For example, Rangpur Engineering College"
            value={name}
            error={errors.name}
            disabled={submitting}
            onChange={(event) => {
              setName(event.target.value)
              clearError('name')
            }}
          />
          <TextField
            label="City (optional)"
            name="city"
            autoComplete="address-level2"
            placeholder="For example, Rangpur"
            value={city}
            error={errors.city}
            disabled={submitting}
            onChange={(event) => {
              setCity(event.target.value)
              clearError('city')
            }}
          />
          <TextField
            label="Website (optional)"
            name="website"
            inputMode="url"
            autoComplete="url"
            placeholder="example.edu.bd"
            value={website}
            error={errors.website}
            disabled={submitting}
            onChange={(event) => {
              setWebsite(event.target.value)
              clearError('website')
            }}
          />
          <TextAreaField
            label="Anything else? (optional)"
            name="note"
            rows={3}
            placeholder="A campus name, a short name or a link to the department list."
            value={note}
            error={errors.note}
            disabled={submitting}
            onChange={(event) => {
              setNote(event.target.value)
              clearError('note')
            }}
          />
          {errors.form ? (
            <small className="red" role="alert">
              {errors.form}
            </small>
          ) : null}
        </form>
      )}
    </Dialog>
  )
}
