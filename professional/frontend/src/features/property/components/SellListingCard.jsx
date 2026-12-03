/**
 * One of the seller's own listings, as a card on the Sell tab.
 *
 * The shared list card (ListCard): the photo as the avatar and, at a fixed
 * height, in the body; the title and place; price and property type; "For
 * sale / For rent", Negotiable, three facts and the photo count as chips; then
 * one button. Every value is the listing's own. The button
 * (and the card) opens the same detail panel as before, where Edit, the status
 * moves and Delete live -- nothing about what they do has changed.
 */
import { Bath, BedDouble, Camera, Compass, Eye, Home, ImagePlus, Layers, MapPin, Maximize2, Plus, Sofa, SlidersHorizontal } from 'lucide-react'
import { SmartImage } from '../../../shared/ui/ui.jsx'
import { CardAvatar, CardChip, CardStatus, ListCard, cardButtonClass } from '../../../shared/ui/ListCard.jsx'
import { statusLabel } from '../../../shared/dashboard/StatusPill.jsx'
import { imageUrl } from '../../../shared/api/apiClient.js'
import { formatMoney } from '../../../shared/utils/countryConfig.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { areaLabel, bhkLabel, codeLabel, facingLabel } from './PropertyCard.jsx'
import PropertyId from './PropertyId.jsx'

// A listing that is not simply live says so, in its own colour.
const SHOWN_STATUSES = ['draft', 'under_offer', 'sold', 'withdrawn']

// `browse`: the same card for a listing on the Buy tab -- no status badge
// (every listing there is live) and one View Details button, since only the
// seller can manage a listing.
// `compact`: the Buy & Sell dashboards' layout (the reference design) -- the photo large on the
// left beside the title, place and chips, then price, type and Property ID, then the
// buttons. The same values and the same panel; without it the card is unchanged.
export default function SellListingCard({ listing, onOpen, browse = false, compact = false }) {
  if (compact) return <CompactListingCard listing={listing} onOpen={onOpen} browse={browse} />
  return <ListingCard listing={listing} onOpen={onOpen} browse={browse} />
}

// Every value a listing card shows, read once from the listing.
function useListingFacts(listing, maxFacts) {
  const { t, td } = useLanguage()
  const cover = listing.cover_image_url || listing.images?.[0]?.image_url || ''
  const photoCount = listing.images?.length || (cover ? 1 : 0)
  const status = String(listing.status || '').toLowerCase()
  const place = [
    [listing.city, listing.state].filter(Boolean).map((part) => td(part)).join(', '),
    listing.pincode,
  ].filter(Boolean).join(' - ')

  // The first three facts the seller gave, each in its own box.
  const bhk = bhkLabel(listing, t)
  const area = areaLabel(listing, t)
  const facts = [
    area ? { key: 'area', icon: Maximize2, text: area } : null,
    bhk ? { key: 'bhk', icon: BedDouble, text: bhk } : null,
    Number(listing.bathrooms) > 0 ? { key: 'bath', icon: Bath, text: t('property.bathShort', { count: listing.bathrooms }) } : null,
    listing.facing ? { key: 'facing', icon: Compass, text: facingLabel(t, listing.facing, td) } : null,
    listing.furnishing ? { key: 'furnishing', icon: Sofa, text: codeLabel(t, 'property.furnishing', listing.furnishing, td) } : null,
    Number(listing.floors) > 0 ? { key: 'floors', icon: Layers, text: `${listing.floors} ${t('property.floors')}` } : null,
  ].filter(Boolean).slice(0, maxFacts)
  return { t, td, cover, photoCount, status, place, facts, title: td(listing.title) }
}

function ListingCard({ listing, onOpen, browse }) {
  const { t, td, cover, photoCount, status, place, facts, title } = useListingFacts(listing, 3)
  const open = (event) => { event.stopPropagation(); onOpen?.() }

  return (
    <ListCard
      onClick={onOpen}
      label={title}
      avatar={(
        <CardAvatar
          src={cover ? imageUrl(cover) : ''}
          alt={title}
          fallback={<Home className="h-5 w-5" strokeWidth={1.5} aria-hidden="true" />}
        />
      )}
      title={title}
      subtitle={place || null}
      // A listing that is not simply live says so (the seller's own cards only).
      status={!browse && SHOWN_STATUSES.includes(status) ? <CardStatus status={status}>{statusLabel(listing.status, t)}</CardStatus> : null}
      rows={[
        { key: 'price', label: t('property.price'), value: formatMoney(listing.price, listing.country) },
        { key: 'type', label: t('property.type'), value: codeLabel(t, 'property.type', listing.property_type, td) || t('property.property') },
      ]}
      chips={[
        <CardChip key="listing" tone="green">{codeLabel(t, 'property.listing', listing.listing_type, td) || t('property.listing.SALE')}</CardChip>,
        listing.is_negotiable && <CardChip key="negotiable" tone="amber">{t('property.negotiable')}</CardChip>,
        ...facts.map((fact) => <CardChip key={fact.key} icon={fact.icon}>{fact.text}</CardChip>),
        photoCount > 0 && <CardChip key="photos" icon={Camera}>{t(photoCount === 1 ? 'property.photosCountOne' : 'property.photosCount', { count: photoCount })}</CardChip>,
      ]}
      primary={browse ? (
        <button type="button" onClick={open} className={cardButtonClass('primary')}>
          <Eye className="h-3.5 w-3.5" /> {t('property.viewDetails')}
        </button>
      ) : (
        <button type="button" onClick={open} className={cardButtonClass('primary')}>
          <SlidersHorizontal className="h-3.5 w-3.5" /> {t('property.viewManage')}
        </button>
      )}
    >
      <PropertyId reference={listing.property_reference} />
      {/* The photo, at one fixed height so every card in the list is the same size. */}
      <div className="h-14 w-full overflow-hidden rounded-xl bg-oc-sunken">
        {cover ? (
          <SmartImage src={imageUrl(cover)} alt={title} className="h-14 w-full rounded-xl object-cover" />
        ) : !browse ? (
          // The seller's own listing: opens the panel, where Edit adds photos.
          <button
            type="button"
            onClick={open}
            className="flex h-full w-full items-center justify-center gap-1.5 rounded-xl text-xs font-bold text-oc-green transition hover:bg-oc-mint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-oc-green"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> {t('property.addPhotos')}
          </button>
        ) : (
          <div className="grid h-full place-items-center text-oc-faint"><Home className="h-8 w-8" strokeWidth={1.5} /></div>
        )}
      </div>
    </ListCard>
  )
}

// The compact card, with the anatomy every list card has (data-card / data-card-part,
// full width, no set height), so it stays uniform with its neighbours. Like ListCard,
// a click anywhere opens it except on a button inside, and the title is the keyboard
// and screen-reader target.
function CompactListingCard({ listing, onOpen, browse }) {
  const { t, td, cover, photoCount, status, place, facts, title } = useListingFacts(listing, 4)
  const open = (event) => { event.stopPropagation(); onOpen?.() }
  const chips = [
    !browse && SHOWN_STATUSES.includes(status) && <CardStatus key="status" status={status}>{statusLabel(listing.status, t)}</CardStatus>,
    <CardChip key="listing" tone="green">{codeLabel(t, 'property.listing', listing.listing_type, td) || t('property.listing.SALE')}</CardChip>,
    listing.is_negotiable && <CardChip key="negotiable" tone="amber">{t('property.negotiable')}</CardChip>,
    ...facts.map((fact) => <CardChip key={fact.key} icon={fact.icon}>{fact.text}</CardChip>),
    photoCount > 0 && <CardChip key="photos" icon={Camera}>{t(photoCount === 1 ? 'property.photosCountOne' : 'property.photosCount', { count: photoCount })}</CardChip>,
  ].filter(Boolean)

  return (
    <article
      data-card="list"
      aria-label={title}
      onClick={onOpen ? (event) => { if (!event.target.closest('button, a, input, select, textarea, label')) onOpen(event) } : undefined}
      className={`list-card flex w-full min-w-0 flex-col overflow-hidden rounded-2xl border border-oc-line bg-white p-4 shadow-ocsoft ${onOpen ? 'cursor-pointer' : ''}`}
    >
      <header data-card-part="header" className="flex min-w-0 items-start gap-3">
        <span data-card-part="avatar" className="grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-xl border border-oc-line bg-oc-mint text-oc-green">
          {cover
            ? <SmartImage src={imageUrl(cover)} alt={title} className="h-full w-full object-cover" />
            : <Home className="h-5 w-5" strokeWidth={1.5} aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <h3 className="min-w-0 truncate text-[15px] font-extrabold leading-snug text-oc-ink" title={title}>
              <button
                type="button"
                onClick={onOpen}
                className="max-w-full truncate rounded text-start align-top focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green focus-visible:ring-offset-2"
              >
                {title}
              </button>
            </h3>
            {/* The price beside the title, so the chips' second line costs no height. */}
            <p className="shrink-0 text-sm font-extrabold text-oc-ink">
              <span className="sr-only">{t('property.price')}: </span>
              {formatMoney(listing.price, listing.country)}
            </p>
          </div>
          {place && (
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-oc-muted" title={place}>
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{place}</span>
            </p>
          )}
        </div>
      </header>

      <div data-card-part="body" className="mt-3 flex min-w-0 flex-col gap-1">
        {/* The full width of the card, not the column beside the photo, so every chip reads
            whole: slightly smaller chips that wrap instead of being cut. */}
        <div
          data-card-part="chips"
          className="mb-0.5 flex min-w-0 flex-wrap gap-1 [&>span]:px-2 [&>span]:text-[10px] [&_svg]:h-3 [&_svg]:w-3"
        >
          {chips}
        </div>
        <dl className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt className="truncate font-semibold text-oc-muted">{t('property.type')}</dt>
          <dd className="truncate text-end font-bold text-oc-ink">{codeLabel(t, 'property.type', listing.property_type, td) || t('property.property')}</dd>
        </dl>
        <PropertyId reference={listing.property_reference} />
      </div>

      <footer data-card-part="footer" className="mt-3 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-oc-line pt-3">
        {/* The seller's own listing: photos are added in the panel's Edit, as before. */}
        {!browse && (
          <button type="button" onClick={open} className={`${cardButtonClass('secondary')} border-0 bg-oc-mint text-oc-green hover:bg-ocbrand-100`}>
            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" /> <Plus className="-me-1 h-3 w-3" aria-hidden="true" />{t('property.addPhotos')}
          </button>
        )}
        <button type="button" onClick={open} className={`${cardButtonClass('secondary')} ms-auto border-oc-green/40 text-oc-green hover:bg-oc-mint`}>
          {browse
            ? <><Eye className="h-3.5 w-3.5" aria-hidden="true" /> {t('property.viewDetails')}</>
            : <><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" /> {t('property.viewManage')}</>}
        </button>
      </footer>
    </article>
  )
}
