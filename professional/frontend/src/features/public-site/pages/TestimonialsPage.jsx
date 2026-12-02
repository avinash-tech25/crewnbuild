import { Quote } from 'lucide-react'
import SiteLayout from '../components/SiteLayout.jsx'
import PageHero from '../components/site/PageHero.jsx'
import CTASection from '../components/site/CTASection.jsx'
import { Container } from '../components/site/ui.jsx'
import { IMG } from '../components/site/data.js'
import { useLanguage } from '../../../i18n/LanguageContext.jsx'

// No testimonial is published yet, so the page says so rather than showing
// invented customers, quotes, ratings or figures.
export default function Testimonials() {
  const { t } = useLanguage()
  return (
    <SiteLayout>
      <PageHero
        eyebrow={t('site.testi.hero.eyebrow')}
        title={t('site.testi.hero.title')}
        highlight={t('site.testi.hero.highlight')}
        image={IMG.heroEngineer}
      />
      <section className="bg-[#fcfaf3] py-20 sm:py-24">
        <Container>
          <div role="status" className="mx-auto flex max-w-xl flex-col items-center rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center shadow-[0_14px_40px_-40px_rgba(15,23,42,0.6)]">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-brand-100 text-brand-600">
              <Quote className="h-7 w-7" aria-hidden="true" />
            </span>
            <p className="mt-4 font-display text-lg font-extrabold text-graphite">{t('site.testi.empty')}</p>
          </div>
        </Container>
      </section>
      <CTASection />
    </SiteLayout>
  )
}
