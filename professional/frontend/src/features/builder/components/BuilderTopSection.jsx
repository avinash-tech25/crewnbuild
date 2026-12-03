import HeroConstructionScene from '../../../shared/dashboard/HeroConstructionScene.jsx'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'

// The Builder's welcome banner, in the House Owner banner's style: a building under
// construction on the left, a green rule, the same greeting and line, and the
// construction scene (crane, villa, hills) on the right. The shared DashboardHero
// is not used here, so the other dashboards' banners are unchanged.
export function ContractorTopSection({
  userShell,
}) {
  const { t, td } = useLanguage()
  return (
    <div className="space-y-2">
      <section
        className="relative isolate overflow-hidden rounded-2xl border border-oc-green/45 shadow-[0_18px_50px_-40px_rgba(8,62,43,0.45)]"
        style={{ backgroundImage: 'linear-gradient(100deg, #F4F7F5 0%, #EEF6F1 55%, #DCEFE3 100%)' }}
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 -z-10 hidden w-[44%] lg:block">
          <HeroConstructionScene className="h-full w-full" />
        </div>
        <div className="relative flex items-center gap-2.5 px-3 py-2 sm:gap-3 sm:px-4">
          <img src="/landing/owner-quick/construction.png" alt="" aria-hidden="true" width="448" height="321" className="hidden h-12 w-auto shrink-0 object-contain sm:block lg:h-14" />
          <span aria-hidden="true" className="hidden h-9 w-[3px] shrink-0 rounded-full bg-oc-green sm:block" />
          <div className="min-w-0 lg:max-w-[52%]">
            <h1 className="font-display text-base font-extrabold leading-tight tracking-tight text-[#083E2B] sm:text-lg">
              {t('dash.contractor.hero.welcome', { name: td(userShell.name) })}
            </h1>
            <p className="mt-0.5 max-w-2xl text-[11px] leading-4 text-[#3d5246] sm:text-xs">{t('dash.contractor.hero.sub')}</p>
          </div>
        </div>
      </section>
    </div>
  )
}
