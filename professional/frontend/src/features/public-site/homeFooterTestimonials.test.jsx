/**
 * Neither website footer links to Testimonials; their other links are unchanged, and
 * the /testimonials page itself still opens at its address.
 */
import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedOut } from '../../test/renderApp.jsx'

const FIND = { timeout: 15000 }
const footerLinks = async () => within(await screen.findByRole('contentinfo', {}, FIND)).getAllByRole('link')

describe('the website footers', () => {
  it('the home page footer has no Testimonials link, and its Platform links are unchanged', async () => {
    installFakeServer({})
    renderApp('/', { auth: signedOut })
    const links = await footerLinks()
    expect(links.some((link) => link.getAttribute('href') === '/testimonials')).toBe(false)
    const platform = within(screen.getByRole('contentinfo')).getByRole('heading', { name: 'Platform' }).parentElement
    expect(within(platform).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['#roles', '#how', '#world', '/signup', '/login'])
  })

  it('the site footer has no Testimonials link, its Company links are unchanged, and /testimonials still opens', async () => {
    installFakeServer({})
    renderApp('/testimonials', { auth: signedOut })
    expect(await screen.findByText('Hear it from the people', { exact: false }, FIND)).toBeInTheDocument()
    const links = await footerLinks()
    expect(links.some((link) => link.getAttribute('href') === '/testimonials')).toBe(false)
    const company = within(screen.getByRole('contentinfo')).getByRole('heading', { name: 'Company' }).parentElement
    expect(within(company).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/about', '/projects', '/why-us', '/contact'])
  })
})
