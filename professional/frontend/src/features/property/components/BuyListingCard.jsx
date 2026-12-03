/**
 * One listing for sale in the Buy results: the photo (or a placeholder), title, place
 * (locality, city under its one name, pincode), price, price per sq ft, built-up area, BHK, bathrooms, type, the Property ID,
 * and a large Get Owner Details button.
 *
 * Every value is the search card's own (search_service.py); the card has no street
 * address and no seller contact. Price per sq ft is worked out here from the price and
 * the built-up area (else the carpet area), and is left out when there is no area.
 * Clicking the card opens the same detail panel as before.
 */
import { Bath, BedDouble, Home, Phone } from 'lucide-react'
import { SmartImage } from '../../../shared/ui/ui.jsx'
import { CardChip, ListCard } from '../../../shared/ui/ListCard.jsx'
import { imageUrl } from '../../../shared/api/apiClient.js'
import { formatMoney } from '../../../shared/utils/countryConfig.js'
import { formatNumber } from '../../../shared/utils/formatters.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { bhkLabel, codeLabel } from './PropertyCard.jsx'
import PropertyId from './PropertyId.jsx'
import { canonicalCity } from '../indianCities.js'

/** The area a price per sq ft is worked out on: built-up, else carpet. */
export function pricingArea(listing) {
  const builtUp = Number(listing?.built_up_area || 0)
  if (builtUp > 0) return builtUp
  const carpet = Number(listing?.carpet_area || 0)
  return carpet > 0 ? carpet : 0
}

export function pricePerSqft(listing) {
  const area = pricingArea(listing)
  const price = Number(listing?.price || 0)
  return area > 0 && price > 0 ? Math.round(price / area) : 0
}

export default function BuyListingCard({ listing, onOpen, onGetOwnerDetails }) {
  const { t, td } = useLanguage()
  const cover = listing.cover_image_url || listing.images?.[0]?.image_url || ''
  const title = td(listing.title)
  // "Manuu, Hyderabad 500032": the place, its city under its one name (not India Post's
  // "Hyderabad City"), and the pincode, each where the listing has it.
  const place = [
    [listing.locality, canonicalCity(listing.city)].filter(Boolean).map((part) => td(part)).join(', '),
    listing.pincode,
  ].filter(Boolean).join(' ')
  const perSqft = pricePerSqft(listing)
  const builtUp = Number(listing.built_up_area || 0)
  const bhk = bhkLabel(listing, t)
  const baths = Number(listing.bathrooms || 0)

  return (
    <ListCard
      onClick={onOpen}
      label={title}
      title={title}
      subtitle={place || null}
      chips={[
        bhk && <CardChip key="bhk" icon={BedDouble}>{bhk}</CardChip>,
        baths > 0 && <CardChip key="bath" icon={Bath}>{t('property.bathShort', { count: baths })}</CardChip>,
        <CardChip key="type" tone="green">{codeLabel(t, 'property.type', listing.property_type, td) || t('property.property')}</CardChip>,
        listing.is_negotiable && <CardChip key="negotiable" tone="amber">{t('property.negotiable')}</CardChip>,
      ]}
      rows={[
        { key: 'price', label: t('property.price'), value: formatMoney(listing.price, listing.country) },
        {
          key: 'perSqft',
          label: t('property.buy.pricePerSqft'),
          value: perSqft ? t('property.buy.perSqftValue', { amount: formatMoney(perSqft, listing.country, { maximumFractionDigits: 0 }) }) : '–',
        },
        { key: 'builtUp', label: t('property.builtUpArea'), value: builtUp > 0 ? `${formatNumber(builtUp)} ${t('property.sqft')}` : '–' },
      ]}
      primary={(
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); onGetOwnerDetails(listing) }}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-oc-green px-5 text-sm font-extrabold text-white shadow-[0_11px_25px_rgba(18,107,69,.18)] transition hover:bg-oc-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green focus-visible:ring-offset-2 sm:w-auto"
        >
          <Phone className="h-4 w-4" aria-hidden="true" />
          {t('property.buy.getOwnerDetails')}
        </button>
      )}
    >
      <PropertyId reference={listing.property_reference} />
      {/* One fixed height, so every card in the list is the same size. */}
      <div data-card-part="photo" className="h-36 w-full overflow-hidden rounded-xl bg-oc-sunken">
        {cover ? (
          <SmartImage src={imageUrl(cover)} alt={title} className="h-36 w-full rounded-xl object-cover" />
        ) : (
          <div className="grid h-full place-items-center text-oc-faint" aria-hidden="true">
            <Home className="h-10 w-10" strokeWidth={1.5} />
          </div>
        )}
      </div>
    </ListCard>
  )
}
