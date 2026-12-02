/**
 * Get Owner Details: the buyer confirms the mobile number on their own account (filled
 * in from the session) and the owner's phone is shown, with a call link.
 *
 * The number is sent to POST /property-listings/{id}/owner-contact; the server checks it
 * against the account, limits how often it may be asked, records the request and tells
 * the owner. Nothing here keeps either number after the dialog closes, and neither is
 * written to the address or to browser storage.
 *
 * States: confirm -> sending -> shown, or a message for a different number, an invalid
 * number, no number on the account, the limit (try later), a listing no longer for sale,
 * or any other failure. A confirm dialog in the house style: max-w-md, z-dialog, focus
 * kept inside, Escape or the backdrop closes it, focus returns to the button that opened it.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Loader2, Phone, ShieldCheck, X } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { revealOwnerContact } from '../propertyApi.js'

const NUMBER = /^[6-9]\d{9}$/
const digits = (value) => String(value || '').replace(/[\s-]/g, '')

/** Which message a refusal reads as, by status and the server's own detail. */
export function ownerContactErrorKey(error) {
  const status = error?.response?.status
  const detail = String(error?.response?.data?.detail || '')
  if (status === 429) return 'property.owner.error.limit'
  if (status === 422) return 'property.owner.error.invalid'
  if (status === 404) return 'property.owner.error.gone'
  if (status === 400 && detail.startsWith('Add your mobile number')) return 'property.owner.error.noAccountPhone'
  if (status === 400 && detail.startsWith('Enter the mobile number')) return 'property.owner.error.notYours'
  if (status === 400 && detail.startsWith('This is your own')) return 'property.owner.error.own'
  return 'property.owner.error.failed'
}

export default function OwnerContactDialog({ listing, accountPhone = '', profilePath = '', onClose }) {
  const { t, td } = useLanguage()
  const titleId = useId()
  const fieldId = useId()
  const dialogRef = useRef(null)
  const inputRef = useRef(null)
  const callRef = useRef(null)
  const [phone, setPhone] = useState(digits(accountPhone))
  const [sending, setSending] = useState(false)
  const [errorKey, setErrorKey] = useState('')
  const [owner, setOwner] = useState(null)

  // Focus the number on open; give focus back to whatever opened the dialog on close.
  useEffect(() => {
    const opener = document.activeElement
    inputRef.current?.focus()
    return () => { if (opener && typeof opener.focus === 'function') opener.focus() }
  }, [])

  // Escape closes it wherever focus is (after the answer the form, and its field, are gone).
  useEffect(() => {
    const onEscape = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [onClose])

  const onKeyDown = (event) => {
    if (event.key !== 'Tab' || !dialogRef.current) return
    // Keep Tab inside the dialog.
    const focusable = [...dialogRef.current.querySelectorAll('button:not([disabled]), a[href], input:not([disabled])')]
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  const submit = async (event) => {
    event.preventDefault()
    const entered = digits(phone)
    if (!NUMBER.test(entered)) {
      setErrorKey('property.owner.error.invalid')
      return
    }
    setSending(true)
    setErrorKey('')
    try {
      setOwner(await revealOwnerContact(listing.id, entered))
    } catch (error) {
      setErrorKey(ownerContactErrorKey(error))
    } finally {
      setSending(false)
    }
  }

  const ownerPhone = owner?.owner_phone || ''
  // The answer replaces the form: focus moves to the call link (or the dialog) with it.
  useEffect(() => {
    if (owner) (callRef.current || dialogRef.current)?.focus()
  }, [owner])

  return (
    <div className="fixed inset-0 z-dialog grid place-items-center p-3 sm:p-6" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="owner-contact-dialog"
        className="relative w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
      >
        <header className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{listing.property_reference}</p>
            <h3 id={titleId} className="font-display text-base font-extrabold text-slate-950">{t('property.buy.getOwnerDetails')}</h3>
            <p className="truncate text-xs text-oc-muted" title={td(listing.title)}>{td(listing.title)}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('dash.common.close')}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {owner ? (
          <div className="space-y-3" role="status" aria-live="polite">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-xs font-semibold text-emerald-800">{t('property.owner.ownerLabel')}</p>
              <p className="mt-0.5 truncate font-display text-base font-extrabold text-oc-ink">{owner.owner_name || t('property.owner.ownerFallback')}</p>
              {ownerPhone ? (
                <a
                  ref={callRef}
                  href={`tel:+91${ownerPhone}`}
                  className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-oc-green px-5 text-sm font-extrabold text-white transition hover:bg-oc-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green focus-visible:ring-offset-2"
                  data-testid="owner-phone"
                >
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  {t('property.owner.call', { phone: `+91 ${ownerPhone}` })}
                </a>
              ) : (
                <p className="mt-2 text-sm text-oc-muted">{t('property.owner.noPhone')}</p>
              )}
            </div>
            <p className="text-[11px] text-oc-muted">{t('property.owner.recordedNote')}</p>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-3">
            <p className="text-sm text-oc-ink">{t('property.owner.intro')}</p>
            <div>
              <label htmlFor={fieldId} className="mb-1 block text-xs font-semibold text-oc-muted">{t('property.owner.yourMobile')}</label>
              <div className="flex items-center rounded-xl border border-oc-line bg-white focus-within:border-ocbrand-400 focus-within:ring-2 focus-within:ring-ocbrand-100">
                <span className="ps-3 text-sm font-semibold text-oc-muted">+91</span>
                <input
                  ref={inputRef}
                  id={fieldId}
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  maxLength={12}
                  value={phone}
                  onChange={(event) => { setPhone(event.target.value.replace(/[^\d\s-]/g, '')); setErrorKey('') }}
                  aria-invalid={Boolean(errorKey)}
                  aria-describedby={errorKey ? `${fieldId}-error` : `${fieldId}-hint`}
                  className="h-11 min-w-0 flex-1 rounded-xl border-0 bg-transparent px-2 text-sm font-semibold text-oc-ink outline-none"
                />
              </div>
              {errorKey ? (
                <p id={`${fieldId}-error`} role="alert" className="mt-1 text-[11px] font-bold text-warm">
                  {t(errorKey)}
                  {errorKey === 'property.owner.error.noAccountPhone' && profilePath && (
                    <> <Link to={profilePath} className="underline">{t('property.owner.openProfile')}</Link></>
                  )}
                </p>
              ) : (
                <p id={`${fieldId}-hint`} className="mt-1 text-[11px] text-oc-muted">{t('property.owner.hint')}</p>
              )}
            </div>
            <p className="flex items-start gap-1.5 text-[11px] text-oc-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-oc-green" aria-hidden="true" />
              {t('property.owner.privacyNote')}
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-10 items-center rounded-xl border border-oc-line px-4 text-sm font-bold text-oc-ink transition hover:bg-oc-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green"
              >
                {t('dash.common.cancel')}
              </button>
              <button
                type="submit"
                disabled={sending}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-oc-green px-5 text-sm font-extrabold text-white transition hover:bg-oc-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sending && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t('property.owner.confirm')}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
