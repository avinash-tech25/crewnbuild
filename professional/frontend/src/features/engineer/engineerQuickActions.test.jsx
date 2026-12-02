/**
 * The Site Engineer dashboard's Quick Actions: View Suppliers and Find Opportunities
 * carry a picture like Order Product and Book a Technician, and a picture that fails
 * to load still gives way to the action's own icon.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { Briefcase, PackageSearch, ShoppingCart, Wrench } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { QuickActionCard } from '../owner/components/OwnerOverviewSection.jsx'

const card = (id, icon, extra = {}) => {
  const onClick = vi.fn()
  render(<QuickActionCard action={{ id, label: id, hint: `${id} hint`, icon, onClick, ...extra }} compact />)
  return { button: screen.getByTestId(`owner-quick-${id}`), onClick }
}
const picture = (button) => button.querySelector('img')?.getAttribute('src')

describe('the Site Engineer quick actions', () => {
  it('shows a picture on every card, as Order Product and Book a Technician do', () => {
    expect(picture(card('order', ShoppingCart).button)).toBe('/landing/owner-quick/materials.png')
    expect(picture(card('technician', Wrench).button)).toBe('/landing/owner-quick/technician.png')
    expect(picture(card('suppliers', PackageSearch, { tone: 'construction' }).button)).toBe('/landing/owner-quick/suppliers.png')
    const { button, onClick } = card('opportunities', Briefcase, { tone: 'buySell' })
    expect(picture(button)).toBe('/landing/owner-quick/site-monitor.png')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('falls back to the icon when a picture cannot load', () => {
    const { button } = card('suppliers', PackageSearch, { tone: 'construction' })
    fireEvent.error(button.querySelector('img'))
    expect(button.querySelector('img')).toBeNull()
    expect(button.querySelector('svg')).toBeTruthy()
  })
})
