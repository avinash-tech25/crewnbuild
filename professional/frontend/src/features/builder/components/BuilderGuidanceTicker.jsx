// A compact line of guidance that scrolls right to left at the top of a Builder
// dashboard section. Screen readers get the message once (the sr-only copy); the
// moving copies are decorative. With reduced motion the line stands still and wraps.
//
// The text is repeated six times so half the track is always wider than the page:
// the `marquee` keyframes move the track by -50%, which then loops without a gap.
const COPIES = [0, 1, 2, 3, 4, 5]

export default function BuilderGuidanceTicker({ message }) {
  return (
    <div role="note" className="overflow-hidden rounded-lg border border-oc-line bg-white/70 py-1.5 text-xs font-semibold text-oc-muted">
      <span className="sr-only">{message}</span>
      <div aria-hidden="true" className="flex w-max animate-marquee [animation-duration:60s] motion-reduce:hidden">
        {COPIES.map((copy) => (
          <span key={copy} className="whitespace-nowrap px-8">{message}</span>
        ))}
      </div>
      <p aria-hidden="true" className="hidden px-4 motion-reduce:block">{message}</p>
    </div>
  )
}
