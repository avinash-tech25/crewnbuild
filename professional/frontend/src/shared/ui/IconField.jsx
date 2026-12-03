/**
 * A form control in a bordered box with a green line icon on a light-green strip: the
 * same height, radius, focus ring and disabled look for every field that uses it (Add
 * Property, Create Project). The control inside takes FIELD_CONTROL (text) or
 * SELECT_CONTROL (a select draws ~4px of its own padding, so it gets less and its text
 * lines up with the inputs').
 *
 *   <IconField icon={MapPin}><input className={FIELD_CONTROL} /></IconField>
 *
 * `invalid` draws it red (a value the form rejected); `tall` puts the icon at the top for
 * a textarea; `as="label"` makes the whole box the control's label; `className` places it
 * in the form's grid (a column span).
 */
const CONTROL = 'h-9 w-full min-w-0 flex-1 bg-transparent text-sm text-oc-ink outline-none placeholder:text-oc-faint disabled:cursor-not-allowed'
export const FIELD_CONTROL = `${CONTROL} px-3`
export const SELECT_CONTROL = `${CONTROL} cursor-pointer pe-2 ps-2`

export function IconField({ icon: Icon, as: Box = 'div', invalid = false, tall = false, className = '', children }) {
  return (
    <Box
      className={`flex min-w-0 overflow-hidden rounded-xl border transition focus-within:ring-2 has-[:disabled]:bg-oc-sunken ${
        invalid
          ? 'border-red-500 bg-red-50 ring-1 ring-red-200 focus-within:ring-red-200'
          : 'border-oc-line bg-white focus-within:border-ocbrand-400 focus-within:ring-ocbrand-100'
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`flex w-10 shrink-0 justify-center border-e text-oc-green ${invalid ? 'border-red-200 bg-red-100/60' : 'border-oc-line bg-oc-mint'} ${tall ? 'pt-2.5' : 'items-center'}`}
      >
        <Icon className="h-4 w-4" strokeWidth={1.75} />
      </span>
      {children}
    </Box>
  )
}
