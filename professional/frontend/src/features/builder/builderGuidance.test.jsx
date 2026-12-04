/*
 * Builder dashboard: the scrolling guidance line at the top of Requests, Find
 * Clients, My Partners and Buy & Sell -- each section shows its own message,
 * switching sections switches it, and the other pages carry none.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { location, renderApp, signedInAs } from '../../test/renderApp.jsx'
import { BUILDER, builderDashboardServer } from './builderTestData.js'

const FIND = { timeout: 15000 }
const MESSAGES = {
  requests: 'View the requests you have sent to homeowners and suppliers here. View and manage requests received from homeowners and suppliers.',
  findClients: 'Find homeowners and send connection requests. Find suppliers and send requests to work with them.',
  myPartners: 'View and manage your connected site engineers and suppliers. Access your existing partner information here.',
  buySell: 'Explore buying and selling opportunities. View relevant requests and manage your existing buy and sell activities.',
}

function openBuilder(path) {
  installFakeServer(builderDashboardServer({}))
  renderApp(path, { auth: signedInAs(BUILDER) })
}

// The one guidance note on screen (its sr-only copy carries the message once).
const guidance = () => screen.queryAllByRole('note').map((note) => note.querySelector('.sr-only')?.textContent).filter(Boolean)

describe('Builder dashboard: guidance messages', () => {
  it.each([
    ['/contractor/requests', MESSAGES.requests],
    ['/contractor/find-clients', MESSAGES.findClients],
    ['/contractor/my-site-engineers', MESSAGES.myPartners],
    ['/contractor/buy-sell', MESSAGES.buySell],
  ])('%s shows its own message', async (path, message) => {
    openBuilder(path)
    await waitFor(() => expect(guidance()).toEqual([message]), FIND)
  })

  it('switches the message with the section and shows none on the home page', async () => {
    const user = userEvent.setup()
    openBuilder('/contractor/requests')
    await waitFor(() => expect(guidance()).toEqual([MESSAGES.requests]), FIND)
    await user.click(screen.getByRole('button', { name: /^Find Clients/ }))
    await waitFor(() => expect(guidance()).toEqual([MESSAGES.findClients]))
    await user.click(screen.getByRole('button', { name: /^My Partners/ }))
    await waitFor(() => expect(guidance()).toEqual([MESSAGES.myPartners]))
    await user.click(screen.getByRole('button', { name: /^Buy & Sell/ }))
    await waitFor(() => expect(guidance()).toEqual([MESSAGES.buySell]))
    await user.click(screen.getByRole('button', { name: /^Dashboard/ }))
    await waitFor(() => expect(location.current.pathname).toBe('/contractor'))
    expect(guidance()).toEqual([])
  })
})
