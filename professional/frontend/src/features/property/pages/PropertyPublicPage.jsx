/**
 * A listing's shared address, /property/:reference (SE-<code>): the same page for the
 * seller and for every buyer.
 *
 * Signed out it shows the server's public preview of a published listing for sale:
 * title, type, city and state, price, a short description, a few facts and up to six
 * photos. The server leaves out the address, the seller, contact details and every id,
 * so there is nothing here to hide. View Full Property Details sends the visitor to
 * Sign In with this address as returnTo (the existing safe return), and back here after.
 *
 * Signed in, the full listing is read from the existing detail rules (by reference) and
 * opened in the same detail panel as Buy & Sell. The seller's own draft, which has no
 * public preview, opens that way too. A reference the server does not answer for is the
 * not-found page, at the same address. A House Owner or Builder who is not the seller can
 * send the seller an enquiry from that panel, exactly as from Buy & Sell.
 */
import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Bath, BedDouble, Compass, Eye, Home, Layers, Loader2, MapPin, Maximize2, Send, Sofa } from 'lucide-react'
import { Brand, buttonClass } from '../../public-site/components/landing/shared.jsx'
import NotFoundPage from '../../public-site/pages/NotFoundPage.jsx'
import LanguageSelector from '../../../shared/ui/LanguageSelector.jsx'
import { Skeleton } from '../../../shared/ui/Skeleton.jsx'
import { CardChip } from '../../../shared/ui/ListCard.jsx'
import { DisclaimerNote } from '../../../shared/ui/DisclaimerNote.jsx'
import { SmartImage } from '../../../shared/ui/ui.jsx'
import BudgetInWords from '../../../shared/ui/BudgetInWords.jsx'
import { imageUrl } from '../../../shared/api/apiClient.js'
import { useAuth } from '../../../shared/auth/useAuth.js'
import { useProfileGate, useResumeGatedAction } from '../../../shared/hooks/useProfileGate.js'
import { formatMoney } from '../../../shared/utils/countryConfig.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { areaLabel, bhkLabel, codeLabel, facingLabel } from '../components/PropertyCard.jsx'
import PropertyDetailPanel from '../components/PropertyDetailPanel.jsx'
import PropertyId from '../components/PropertyId.jsx'
import { fetchPropertyByReference, fetchPublicProperty, sendPropertyRequest } from '../propertyApi.js'

export default function PropertyPublicPage() {
  const { reference = '' } = useParams()
  const { t, td } = useLanguage()
  const { status, user } = useAuth()
  const { requireCompleteProfile } = useProfileGate()
  const navigate = useNavigate()
  const location = useLocation()
  // 'loading' | 'ready' | 'missing', for the preview and (signed in) the full listing.
  const [preview, setPreview] = useState({ state: 'loading', listing: null })
  const [full, setFull] = useState({ state: 'loading', listing: null })
  const [fullOpen, setFullOpen] = useState(false)
  const [activePhoto, setActivePhoto] = useState(0)

  useEffect(() => {
    let cancelled = false
    setPreview({ state: 'loading', listing: null })
    fetchPublicProperty(reference)
      .then((listing) => { if (!cancelled) setPreview({ state: 'ready', listing }) })
      .catch(() => { if (!cancelled) setPreview({ state: 'missing', listing: null }) })
    return () => { cancelled = true }
  }, [reference])

  // Signed in: the full listing, under the detail endpoint's rules, opened at once (this
  // is also where a visitor lands back after signing in).
  useEffect(() => {
    if (status === 'checking') return undefined
    if (status !== 'authenticated') {
      setFull({ state: 'missing', listing: null })
      return undefined
    }
    let cancelled = false
    setFull({ state: 'loading', listing: null })
    fetchPropertyByReference(reference)
      .then((listing) => {
        if (cancelled) return
        setFull({ state: 'ready', listing })
        setFullOpen(true)
      })
      .catch(() => { if (!cancelled) setFull({ state: 'missing', listing: null }) })
    return () => { cancelled = true }
  }, [reference, status])

  const viewFull = () => {
    if (status === 'authenticated' && full.listing) {
      setFullOpen(true)
      return
    }
    // The existing sign-in returns here (afterSignInPath accepts only a same-site path,
    // and a shared property only for a House Owner or Builder).
    navigate('/login', { state: { returnTo: location.pathname } })
  }
  // Get Started: the existing sign-up, which comes back here the same way.
  const getStarted = () => navigate('/signup', { state: { returnTo: location.pathname } })
  // Signed in with a role that has no Buy & Sell (the server refused the full listing):
  // no sign-in button, which would sign them out; the preview stays.
  const otherRole = status === 'authenticated' && full.state === 'missing' && Boolean(preview.listing)

  // The enquiry, exactly as in the Buy & Sell panel (PropertyBuySellHub): the same API,
  // the same complete-profile gate and resume, the same messages. Nothing is sent until
  // Send Request is pressed; a second enquiry is refused by the server (409).
  const [offerAmount, setOfferAmount] = useState('')
  const [sendingRequest, setSendingRequest] = useState(false)
  const [requestMessage, setRequestMessage] = useState('')
  const sendRequest = async (listingId = full.listing?.id, offer = offerAmount) => {
    if (!listingId || sendingRequest) return
    if (requireCompleteProfile('sendPropertyEnquiry', { listingId, offer })) return
    setSendingRequest(true)
    setRequestMessage('')
    try {
      await sendPropertyRequest(listingId, offer)
      setRequestMessage(t('property.request.sent'))
    } catch (error) {
      setRequestMessage(td(error.response?.data?.detail) || t('property.request.failed'))
    } finally {
      setSendingRequest(false)
    }
    // Re-read so the panel reflects the enquiry that now exists.
    try {
      setFull({ state: 'ready', listing: await fetchPropertyByReference(reference) })
    } catch {
      /* the panel keeps what it showed */
    }
  }
  useResumeGatedAction({
    sendPropertyEnquiry: ({ listingId, offer }) => sendRequest(listingId, offer),
  })
  // Only someone the server gave the full listing (a House Owner or Builder), and never
  // the seller on their own listing.
  const canEnquire = status === 'authenticated' && Boolean(full.listing) && full.listing.seller_id !== user?.id

  const listing = preview.listing
  const settled = preview.state !== 'loading' && full.state !== 'loading' && status !== 'checking'
  if (settled && !listing && !full.listing) return <NotFoundPage />

  const photos = listing?.photos || []
  const shownPhoto = photos[Math.min(activePhoto, photos.length - 1)]
  const place = listing ? [listing.city, listing.state].filter(Boolean).map((part) => td(part)).join(', ') : ''
  const facts = listing ? [
    areaLabel(listing, t) && { key: 'area', icon: Maximize2, text: areaLabel(listing, t) },
    bhkLabel(listing, t) && { key: 'bhk', icon: BedDouble, text: bhkLabel(listing, t) },
    Number(listing.bathrooms) > 0 && { key: 'bath', icon: Bath, text: t('property.bathShort', { count: listing.bathrooms }) },
    Number(listing.floors) > 0 && { key: 'floors', icon: Layers, text: `${listing.floors} ${t('property.floors')}` },
    listing.furnishing && { key: 'furnishing', icon: Sofa, text: codeLabel(t, 'property.furnishing', listing.furnishing, td) },
    listing.facing && { key: 'facing', icon: Compass, text: facingLabel(t, listing.facing, td) },
  ].filter(Boolean) : []

  return (
    <div className="flex min-h-svh flex-col bg-oc-paper px-[8%] py-5 text-oc-ink max-wide:px-4">
      <div className="flex flex-wrap items-center justify-between gap-3 gap-y-2">
        <Brand />
        <span className="ms-auto">
          <LanguageSelector compact variant="light" />
        </span>
      </div>

      <main className="mx-auto mt-6 w-full max-w-page">
        {!listing ? (
          // Loading, or the seller's own unpublished listing (shown in the panel below).
          <div className="grid gap-5 md:grid-cols-2" role="status" aria-busy={!settled}>
            <Skeleton className="h-64 w-full md:h-80" />
            <div className="space-y-3">
              <Skeleton className="h-8 w-3/4" />
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-24 w-full" />
            </div>
          </div>
        ) : (
          <article className="grid gap-6 rounded-2xl border border-oc-line bg-white p-4 shadow-ocsoft sm:p-6 md:grid-cols-2">
            <div className="min-w-0">
              {shownPhoto ? (
                <>
                  <SmartImage src={imageUrl(shownPhoto)} alt={td(listing.title)} className="h-64 w-full rounded-xl bg-oc-sunken object-contain md:h-80" />
                  {photos.length > 1 && (
                    <div className="mt-2 flex gap-2 overflow-x-auto">
                      {photos.map((photo, index) => (
                        <button
                          key={photo}
                          type="button"
                          onClick={() => setActivePhoto(index)}
                          aria-label={`${t('property.photo')} ${index + 1}`}
                          className={`h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green ${
                            index === activePhoto ? 'border-oc-green' : 'border-oc-line hover:border-ocbrand-200'
                          }`}
                        >
                          <SmartImage src={imageUrl(photo)} alt="" className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="grid h-64 w-full place-items-center rounded-xl border border-dashed border-oc-line bg-oc-sunken text-oc-faint md:h-80">
                  <Home className="h-10 w-10" strokeWidth={1.5} aria-hidden="true" />
                  <span className="sr-only">{t('property.noPhotos')}</span>
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-col">
              <p className="text-xs font-bold uppercase tracking-wide text-oc-muted">
                {codeLabel(t, 'property.type', listing.property_type, td) || t('property.property')}
                {listing.listing_type ? ` · ${codeLabel(t, 'property.listing', listing.listing_type, td)}` : ''}
              </p>
              <h1 className="mt-1 break-words text-2xl font-extrabold leading-tight text-oc-ink">{td(listing.title)}</h1>
              {place && (
                <p className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-oc-muted">
                  <MapPin className="h-4 w-4 shrink-0 text-oc-green" aria-hidden="true" />
                  {place}
                </p>
              )}
              <p className="mt-3 font-display text-2xl font-bold text-oc-deep">{formatMoney(listing.price, listing.country)}</p>
              {listing.is_negotiable && <p className="text-xs font-semibold text-oc-muted">{t('property.negotiable')}</p>}
              <div className="mt-2"><PropertyId reference={listing.property_reference} wrap /></div>
              {facts.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {facts.map((fact) => <CardChip key={fact.key} icon={fact.icon}>{fact.text}</CardChip>)}
                </div>
              )}
              {listing.description && (
                <section className="mt-4">
                  <h2 className="text-sm font-extrabold text-oc-ink">{t('property.about')}</h2>
                  <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed text-oc-muted">{td(listing.description)}</p>
                </section>
              )}

              <div className="mt-auto pt-5">
                {otherRole ? (
                  <p className="text-xs font-medium text-oc-muted">{t('property.public.buySellOnly')}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={viewFull} className={`${buttonClass} w-full sm:w-auto`}>
                      <Eye size={16} aria-hidden="true" />
                      {t('property.public.viewFull')}
                    </button>
                    {status !== 'authenticated' && (
                      <button
                        type="button"
                        onClick={getStarted}
                        className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-full border border-oc-line bg-white px-6 text-xs font-extrabold text-oc-ink transition-colors duration-200 hover:bg-oc-mint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green sm:w-auto"
                      >
                        {t('landing.nav.start')}
                      </button>
                    )}
                  </div>
                )}
                {status !== 'authenticated' && (
                  <p className="mt-2 text-xs text-oc-muted">{t('property.public.signInHint')}</p>
                )}
              </div>
            </div>
          </article>
        )}
        <DisclaimerNote kind="property" className="mt-4" />
      </main>

      {fullOpen && full.listing && (
        <PropertyDetailPanel
          listing={full.listing}
          onClose={() => (listing ? setFullOpen(false) : navigate('/'))}
          footer={canEnquire ? (
            // The Buy & Sell panel's buyer footer, unchanged.
            <div className="flex w-full flex-wrap items-center gap-2">
              <div className="w-40">
                <input
                  type="number"
                  min="1"
                  value={offerAmount}
                  onChange={(event) => setOfferAmount(event.target.value)}
                  placeholder={t('property.request.offerPh')}
                  aria-label={t('property.request.offerPh')}
                  className="w-full rounded-xl border border-oc-line px-3 py-2 text-sm outline-none focus:border-ocbrand-400"
                />
                <BudgetInWords value={offerAmount} country={full.listing.country} />
              </div>
              <button
                type="button"
                disabled={sendingRequest}
                onClick={() => sendRequest()}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-oc-green px-4 text-sm font-bold text-white shadow-[0_11px_25px_rgba(18,107,69,.18)] transition hover:-translate-y-0.5 hover:bg-oc-deep disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sendingRequest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {t('property.request.send')}
              </button>
              {requestMessage && <span className="text-xs font-semibold text-oc-deep">{requestMessage}</span>}
            </div>
          ) : null}
        />
      )}
    </div>
  )
}
