/**
 * A listing's Property ID with a copy button, on the listing cards and in the
 * detail panel.
 *
 * The ID is the listing's `property_reference` exactly as the API returned it
 * (SE-<code> to the seller, BY-<code> to a buyer; the backend draws the code and
 * chooses the prefix). Nothing here makes one up, and a listing without one shows
 * nothing. On a card the ID is cut with an ellipsis (whole as its tooltip) so it
 * never widens the card; in the detail panel (`wrap`) it breaks onto the next line
 * instead. Either way the copy button copies the complete ID.
 */
import { useEffect, useState } from 'react'
import { Check, Copy, Link2, Share2 } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'

// Listings anyone may open from the shared address (the server decides; this only
// words the hint).
const PUBLIC_STATUSES = ['LISTED', 'UNDER_OFFER']

// The same fallback as the admin CopyButton: a hidden textarea where the async
// Clipboard API is unavailable (plain http on a LAN address, older browsers).
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    document.body.removeChild(area)
  }
}

/**
 * Copy Property Link and Share Property, on the seller's open listing. Both use the
 * listing's one address (`share_url`, from the API: <FRONTEND_ORIGIN>/property/SE-<code>);
 * Share opens the device's share sheet where there is one and copies the link otherwise.
 */
export function PropertyShareActions({ listing }) {
  const { t, td } = useLanguage()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const url = listing?.share_url
  if (!url) return null
  const copy = async () => {
    await copyText(url)
    setCopied(true)
  }
  const share = async () => {
    if (typeof navigator.share !== 'function') return copy()
    try {
      await navigator.share({ title: td(listing.title), url })
    } catch (error) {
      // Closing the share sheet is not a failure; anything else falls back to copying.
      if (error?.name !== 'AbortError') await copy()
    }
    return undefined
  }
  const buttonClass = 'inline-flex h-10 items-center gap-2 rounded-xl border border-oc-line px-4 text-sm font-bold text-oc-ink transition hover:bg-oc-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green'

  return (
    <div data-testid="property-share" className="flex w-full flex-wrap items-center gap-2">
      <button type="button" onClick={copy} className={buttonClass}>
        {copied ? <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
        {copied ? t('property.share.copied') : t('property.share.copy')}
      </button>
      <button type="button" onClick={share} className={buttonClass}>
        <Share2 className="h-4 w-4" aria-hidden="true" />
        {t('property.share.share')}
      </button>
      {!(PUBLIC_STATUSES.includes(listing.status) && String(listing.listing_type || '').toUpperCase() === 'SALE') && (
        <span className="text-xs font-medium text-oc-muted">{t('property.share.notPublic')}</span>
      )}
      <span className="sr-only" role="status" aria-live="polite">{copied ? t('property.share.copied') : ''}</span>
    </div>
  )
}

export default function PropertyId({ reference, wrap = false }) {
  const { t } = useLanguage()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  if (!reference) return null
  const value = String(reference)
  const copy = async (event) => {
    // A card opens on a click; copying the ID must not open it.
    event.stopPropagation()
    await copyText(value)
    setCopied(true)
  }

  return (
    <div data-testid="property-id" className="flex min-w-0 items-center gap-1.5 text-[11px]">
      <span className="shrink-0 font-semibold text-oc-muted">{t('property.id')}</span>
      {/* An ID reads left to right in every language. */}
      <span
        dir="ltr"
        title={value}
        className={`min-w-0 font-mono font-semibold text-oc-ink ${wrap ? 'break-all' : 'truncate'}`}
      >
        {value}
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? t('property.idCopied') : t('property.copyId')}
        title={copied ? t('property.idCopied') : t('property.copyId')}
        className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-oc-muted transition hover:bg-oc-sunken hover:text-oc-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status" aria-live="polite">{copied ? t('property.idCopied') : ''}</span>
    </div>
  )
}
