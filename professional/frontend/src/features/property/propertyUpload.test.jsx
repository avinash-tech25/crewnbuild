/**
 * Add Property uploads: each tile shows its own progress and failure, in words that
 * never repeat the server's storage details, and Retry sends the same file again.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import { installFakeServer } from '../../test/fakeServer.js'
import { renderApp, signedInAs } from '../../test/renderApp.jsx'
import { OWNER, ownerDashboardServer } from '../owner/ownerTestData.js'

const FIND = { timeout: 15000 }
const UPLOAD = 'POST /files/upload'
const photo = (name = 'house.jpg') => new File(['jpg'], name, { type: 'image/jpeg' })
const video = () => new File(['mp4'], 'walk.mp4', { type: 'video/mp4' })

beforeAll(() => {
  // jsdom has no scrollIntoView; the Add Property button scrolls the form into view.
  Element.prototype.scrollIntoView = () => {}
})

/** The Sell tab with the Add Property form open; `replies` answer the uploads in turn. */
async function openForm(user, replies) {
  const server = installFakeServer(ownerDashboardServer({
    'GET /property-listings': { data: { property_types: [], cities: [], listings: [] } },
    'GET /property-listings/mine': { data: [] },
    [UPLOAD]: (_request, requests) => {
      const reply = replies[requests.filter((request) => request.method === 'POST' && request.path === '/files/upload').length - 1]
      return typeof reply === 'function' ? reply() : reply
    },
  }))
  renderApp('/owner/buy-sell?tab=sell', { auth: signedInAs(OWNER) })
  await user.click(await screen.findByRole('button', { name: /Add Property/ }, FIND))
  await screen.findByPlaceholderText('Property title', {}, FIND)
  return server
}

const input = (name) => screen.getByLabelText(name)
// The failure shown beside a tile: the alert in the same wrapper as its file input.
const alertBeside = (name) => within(input(name).closest('label').parentElement).queryByRole('alert')

describe('Add Property uploads', () => {
  it('says the storage refused the server (not the file), hides S3 wording, and Retry sends the same photo', async () => {
    const user = userEvent.setup()
    const server = await openForm(user, [
      { status: 503, data: { detail: 'File storage is unavailable: The AWS Access Key Id you provided does not exist in our records.' } },
      { data: { url: '/files/0190a8b2-4c1e-7aa0-9f00-0000000000a9' } },
    ])
    await user.upload(input(/Upload cover photo/), photo())
    const failure = await waitFor(() => {
      const shown = alertBeside(/Upload cover photo/)
      expect(shown).not.toBeNull()
      return shown
    })
    expect(failure).toHaveTextContent('Cover photo not uploaded')
    expect(failure).toHaveTextContent(/refused our server’s access/)
    expect(screen.queryByText(/Access Key|AWS/)).not.toBeInTheDocument()
    // Only this tile says so.
    expect(alertBeside(/Upload more photos/)).toBeNull()
    expect(alertBeside(/Upload Video/)).toBeNull()

    await user.click(within(failure).getByRole('button', { name: /Retry/ }))
    expect(await screen.findByText('Cover photo added')).toBeInTheDocument()
    expect(alertBeside(/Cover photo added/)).toBeNull()
    const sent = server.calls(UPLOAD)
    expect(sent).toHaveLength(2)
    expect(sent[1].data.get('file').name).toBe('house.jpg')
  })

  it('gives the size limit the server names for photos that are too large', async () => {
    const user = userEvent.setup()
    await openForm(user, [{ status: 413, data: { detail: 'Files must be 10 MB or smaller' } }])
    await user.upload(input(/Upload more photos/), [photo('a.jpg'), photo('b.jpg')])
    await waitFor(() => expect(alertBeside(/Upload more photos/)).toHaveTextContent('Photos not uploaded'))
    expect(alertBeside(/Upload more photos/)).toHaveTextContent('This file is too large. The limit is 10 MB.')
    expect(alertBeside(/Upload cover photo/)).toBeNull()
  })

  it('names the video formats for an unsupported video, and says storage is unavailable without its settings', async () => {
    const user = userEvent.setup()
    await openForm(user, [
      { status: 415, data: { detail: 'Only MP4, MOV, and WebM videos are allowed' } },
      { status: 503, data: { detail: 'File storage is not configured. Set AWS_SITE_VIDEOS_BUCKET_IN in the backend environment file.' } },
    ])
    await user.upload(input(/Upload Video/), video())
    await waitFor(() => expect(alertBeside(/Upload Video/)).toHaveTextContent('Video not uploaded'))
    expect(alertBeside(/Upload Video/)).toHaveTextContent('Choose an MP4, MOV or WebM video.')
    await user.click(within(alertBeside(/Upload Video/)).getByRole('button', { name: /Retry/ }))
    await waitFor(() => expect(alertBeside(/Upload Video/)).toHaveTextContent('File storage is unavailable right now'))
    expect(screen.queryByText(/AWS_|environment file/)).not.toBeInTheDocument()
  })

  it('says the server could not be reached when no answer comes back', async () => {
    const user = userEvent.setup()
    await openForm(user, [() => { throw new Error('Network Error') }])
    await user.upload(input(/Upload cover photo/), photo())
    await waitFor(() => expect(alertBeside(/Upload cover photo/)).toHaveTextContent('Could not reach the server'))
  })

  it('falls back to a plain message for any other failure, naming the photo type for a photo', async () => {
    const user = userEvent.setup()
    await openForm(user, [
      { status: 400, data: { detail: 'Uploaded file is empty' } },
      { status: 415, data: { detail: 'The file contents do not match its declared type' } },
    ])
    await user.upload(input(/Upload cover photo/), photo())
    await waitFor(() => expect(alertBeside(/Upload cover photo/)).toHaveTextContent('The upload did not complete. Please try again.'))
    await user.upload(input(/Upload cover photo/), photo())
    await waitFor(() => expect(alertBeside(/Upload cover photo/)).toHaveTextContent('Choose a JPG, PNG or WebP photo.'))
  })

  it('shows the upload in progress on its tile and holds both save buttons until it ends', async () => {
    const user = userEvent.setup()
    let finish
    await openForm(user, [() => new Promise((resolve) => { finish = () => resolve({ data: { url: '/files/0190a8b2-4c1e-7aa0-9f00-0000000000b9' } }) })])
    await user.upload(input(/Upload Video/), video())
    expect(await screen.findByText('Uploading video…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Save as draft/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Save & publish/ })).toBeDisabled()
    finish()
    expect(await screen.findByText('Video added')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Save as draft/ })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
