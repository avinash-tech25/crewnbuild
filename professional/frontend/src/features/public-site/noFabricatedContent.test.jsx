/**
 * The public pages carry no invented testimonials or statistics: /testimonials says no
 * testimonial is published yet, and /why-us, /about and /projects keep their own
 * content without the made-up quotes or the "numbers behind the trust" block.
 */
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedOut } from '../../test/renderApp.jsx'

const FIND = { timeout: 15000 }
const open = (path) => {
  installFakeServer({})
  return renderApp(path, { auth: signedOut })
}
const expectNoFabrications = () => {
  expect(screen.queryByText(/numbers behind the trust/i)).toBeNull()
  expect(screen.queryByText(/Years of experience|Projects delivered|Engineers & architects|On-time delivery/)).toBeNull()
  expect(screen.queryByText(/Client stories/i)).toBeNull()
  expect(document.querySelector('blockquote')).toBeNull()
  // The six stock portraits the invented testimonials used (the About page's team keeps its own).
  for (const name of ['men-41', 'men-12', 'women-26', 'men-64', 'women-50', 'men-22']) {
    expect(document.querySelector(`img[src*="portrait-${name}"]`)).toBeNull()
  }
}

describe('no invented testimonials or statistics', () => {
  it('/testimonials shows the empty state and nothing invented', async () => {
    open('/testimonials')
    expect(await screen.findByText('Customer testimonials will appear here soon.', {}, FIND)).toBeInTheDocument()
    expect(screen.getByText('Hear it from the people', { exact: false })).toBeInTheDocument()
    expect(screen.queryByText(/decade of deliveries/)).toBeNull()
    expectNoFabrications()
    // The rest of the page is unchanged.
    expect(screen.getByText('Ready to break ground on your next project?')).toBeInTheDocument()
  })

  it.each([
    ['/why-us', 'On-Time, On-Budget'],
    ['/about', 'About CREWNBUILD'],
    ['/projects', 'The Garden Estate Villas'],
  ])('%s keeps its own content without invented testimonials or statistics', async (path, ownContent) => {
    open(path)
    expect((await screen.findAllByText(ownContent, {}, FIND)).length).toBeGreaterThan(0)
    expect(screen.getByText('Ready to break ground on your next project?')).toBeInTheDocument()
    expectNoFabrications()
  })
})
