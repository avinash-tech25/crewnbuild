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
import { Check, Copy } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'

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
