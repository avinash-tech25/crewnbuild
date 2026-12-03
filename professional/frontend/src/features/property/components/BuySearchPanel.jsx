/**
 * The Buy tab of Buy & Sell, for the House Owner and the Builder alike.
 *
 * First the search bar (a city, up to three localities, Search). After Search, the
 * results: the filters beside them (above them on a phone), the number found, Sort by,
 * 24 cards a page, and Previous / Next. Everything chosen lives in the address
 * (useBuySearchState), so Back returns to the previous search.
 *
 * Listings come from GET /property-listings/search: for sale, published, any locality,
 * never the caller's own. A card opens the existing detail panel (`onOpenListing`);
 * its Get Owner Details button opens OwnerContactDialog. The Sell tab is not here.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { ChevronDown, ChevronLeft, ChevronRight, MapPinned, SearchX } from 'lucide-react'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'
import { CardGrid } from '../../../shared/ui/ListCard.jsx'
import { SkeletonGrid } from '../../../shared/ui/Skeleton.jsx'
import { DisclaimerNote } from '../../../shared/ui/DisclaimerNote.jsx'
import EmptyState from '../../../shared/dashboard/EmptyState.jsx'
import { searchPropertyListings } from '../propertyApi.js'
import useBuySearchState, { SORTS, toApiFilters } from '../useBuySearchState.js'
import { profileCity } from '../indianCities.js'
import LocalitySearchBar from './LocalitySearchBar.jsx'
import BuyFilterPanel from './BuyFilterPanel.jsx'
import BuyListingCard from './BuyListingCard.jsx'
import OwnerContactDialog from './OwnerContactDialog.jsx'

const EMPTY = { listings: [], total: 0, page: 1, page_size: 24, cities: [] }
const PROFILE_PATHS = { OWNER: '/owner/profile', BUILDER: '/contractor/profile-settings' }
const SORT_KEYS = { newest: 'property.buy.sort.newest', price_asc: 'property.buy.sort.priceAsc', price_desc: 'property.buy.sort.priceDesc' }

// `compact`: the Buy & Sell dashboards' layout (House Owner and Builder) -- a narrower, tighter filter panel, leaving the
// results more room. Without it the panel is unchanged.
export default function BuySearchPanel({ onOpenListing, compact = false }) {
  const { t } = useLanguage()
  const account = useSelector((state) => state.auth.user)
  const { search, update, runSearch, resetFilters } = useBuySearchState()
  const [result, setResult] = useState(EMPTY)
  const [cities, setCities] = useState([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [contactListing, setContactListing] = useState(null)
  const resultsRef = useRef(null)

  // One key for everything the results depend on; a newer search wins over an older answer.
  const apiFilters = toApiFilters(search)
  const searchKey = JSON.stringify(apiFilters)
  const requestRef = useRef(0)
  const load = useCallback(async () => {
    const requestId = ++requestRef.current
    setLoading(true)
    setFailed(false)
    try {
      // Before the first Search only the city list is needed; the same call gives it.
      const found = await searchPropertyListings(search.searched ? JSON.parse(searchKey) : {})
      if (requestId !== requestRef.current) return
      setResult({ ...EMPTY, ...found })
      if (Array.isArray(found?.cities)) setCities(found.cities)
    } catch {
      if (requestId === requestRef.current) { setResult(EMPTY); setFailed(true) }
    } finally {
      if (requestId === requestRef.current) setLoading(false)
    }
  }, [search.searched, searchKey])

  useEffect(() => { load() }, [load])

  const totalPages = Math.max(1, Math.ceil((result.total || 0) / (result.page_size || 24)))
  const goToPage = (page) => {
    update({ page })
    resultsRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="space-y-4" data-testid="buy-search">
      <LocalitySearchBar
        cities={cities}
        ownCity={profileCity(account, cities)}
        city={search.city}
        localities={search.localities}
        onSearch={runSearch}
      />

      {!search.searched ? (
        <EmptyState icon={MapPinned} title={t('property.buy.startTitle')} message={t('property.buy.startMessage')} />
      ) : (
        <div
          ref={resultsRef}
          className={`grid scroll-mt-20 gap-4 lg:items-start ${compact ? 'lg:grid-cols-[14rem_minmax(0,1fr)]' : 'lg:grid-cols-[17rem_minmax(0,1fr)]'}`}
        >
          <BuyFilterPanel search={search} onChange={update} onReset={resetFilters} compact={compact} />

          <section aria-labelledby="buy-results-heading" aria-busy={loading} className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="buy-results-heading" className="text-sm font-extrabold text-oc-ink" aria-live="polite">
                {loading ? t('property.buy.searching') : t(result.total === 1 ? 'property.buy.countOne' : 'property.buy.count', { count: result.total })}
              </h3>
              <label className="relative flex items-center gap-2 text-xs font-semibold text-oc-muted">
                {t('property.buy.sortBy')}
                <span className="relative">
                  <select
                    value={search.sort}
                    onChange={(event) => update({ sort: event.target.value })}
                    className="h-9 appearance-none rounded-xl border border-oc-line bg-white pe-8 ps-3 text-sm font-semibold text-oc-ink outline-none focus:border-ocbrand-400 focus:ring-2 focus:ring-ocbrand-100"
                  >
                    {SORTS.map((sort) => <option key={sort} value={sort}>{t(SORT_KEYS[sort])}</option>)}
                  </select>
                  <ChevronDown className="pointer-events-none absolute end-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                </span>
              </label>
            </div>

            {loading ? (
              <SkeletonGrid count={6} itemClassName="h-80" className="grid gap-5 md:grid-cols-2 xl:grid-cols-3" />
            ) : failed ? (
              <EmptyState icon={SearchX} title={t('property.buy.failedTitle')} message={t('property.buy.failedMessage')} />
            ) : result.listings.length ? (
              <>
                <CardGrid testId="property-feed-cards" label={t('property.buy.results')}>
                  {result.listings.map((listing) => (
                    <BuyListingCard
                      key={listing.id}
                      listing={listing}
                      onOpen={() => onOpenListing(listing)}
                      onGetOwnerDetails={setContactListing}
                    />
                  ))}
                </CardGrid>
                {totalPages > 1 && (
                  <nav aria-label={t('property.buy.pages')} className="flex items-center justify-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => goToPage(search.page - 1)}
                      disabled={search.page <= 1}
                      className="inline-flex h-9 items-center gap-1 rounded-xl border border-oc-line bg-white px-3 text-sm font-bold text-oc-ink transition hover:bg-oc-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" /> {t('property.buy.previous')}
                    </button>
                    <span className="px-2 text-xs font-semibold text-oc-muted">{t('property.buy.pageOf', { page: search.page, pages: totalPages })}</span>
                    <button
                      type="button"
                      onClick={() => goToPage(search.page + 1)}
                      disabled={search.page >= totalPages}
                      className="inline-flex h-9 items-center gap-1 rounded-xl border border-oc-line bg-white px-3 text-sm font-bold text-oc-ink transition hover:bg-oc-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-oc-green disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t('property.buy.next')} <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                    </button>
                  </nav>
                )}
                <DisclaimerNote kind="property" className="mt-3" />
              </>
            ) : (
              <EmptyState icon={SearchX} title={t('property.buy.emptyTitle')} message={t('property.buy.emptyMessage')} />
            )}
          </section>
        </div>
      )}

      {contactListing && (
        <OwnerContactDialog
          listing={contactListing}
          accountPhone={account?.phone || ''}
          profilePath={PROFILE_PATHS[account?.role] || ''}
          onClose={() => setContactListing(null)}
        />
      )}
    </div>
  )
}
