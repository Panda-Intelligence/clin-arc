// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, getByRole, getByText, queryByText } from '@testing-library/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { LeadInbox } from './LeadInbox.tsx'

const originalActEnvironment=Object.getOwnPropertyDescriptor(globalThis,'IS_REACT_ACT_ENVIRONMENT')
const fetchMock=vi.fn<typeof fetch>()
const unauthorized=vi.fn(),mismatch=vi.fn()
let root: Root, container: HTMLDivElement, current=true
const lead={reference:'lead_12345678-1234-4123-8123-123456789012',email:'contact@example.test',organization:'Sponsor <script>',
  name:'Contact',topic:'pilot',seats:'1-5',status:'new',createdAtSec:1800000000}
beforeAll(() => Object.defineProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT',{configurable:true,value:true}))
beforeEach(() => {
  current=true;fetchMock.mockReset();unauthorized.mockReset();mismatch.mockReset();vi.stubGlobal('fetch',fetchMock)
  container=document.createElement('div');document.body.appendChild(container);root=createRoot(container)
})
afterEach(async () => {await act(async () => root.unmount());container.remove();vi.unstubAllGlobals()})
afterAll(() => {if(originalActEnvironment)Object.defineProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT',originalActEnvironment);else Reflect.deleteProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT')})
async function mount(): Promise<void> {
  await act(async () => root.render(<LeadInbox csrfToken="csrf-fixture" onUnauthorized={unauthorized} onSessionMismatch={mismatch} isCurrent={() => current}/>))
}
async function click(name: string): Promise<void> {await act(async () => fireEvent.click(getByRole(container,'button',{name})))}

it('loads private contact records on request and updates status with session CSRF', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({leads:[lead],nextCursor:null}))
    .mockResolvedValueOnce(Response.json({ok:true})).mockResolvedValueOnce(Response.json({leads:[],nextCursor:null}))
  await mount();expect(fetchMock).not.toHaveBeenCalled()
  await click('Refresh contact requests')
  expect(getByText(container,'Sponsor <script>')).toBeTruthy();expect(container.querySelector('script')).toBeNull()
  await click('Mark contacted')
  const [url,init]=fetchMock.mock.calls[1]
  expect(url).toBe('/v1/admin/leads/status')
  expect(init?.credentials).toBe('same-origin')
  expect(new Headers(init?.headers).get('x-clinarc-csrf')).toBe('csrf-fixture')
  expect(JSON.parse(String(init?.body))).toEqual({reference:lead.reference,status:'contacted'})
  expect(getByText(container,'No contact requests in this status.')).toBeTruthy()
})

it('ignores a late response after the operator session changes', async () => {
  let finish: ((response: Response) => void)|undefined
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {finish=resolve}))
  await mount();await click('Refresh contact requests')
  current=false
  await act(async () => finish?.(Response.json({leads:[lead],nextCursor:null})))
  expect(queryByText(container,'Sponsor <script>')).toBeNull()
})

it('routes an unreadable401 through session expiration without disclosing contact data', async () => {
  fetchMock.mockResolvedValueOnce(new Response('sign-in required',{status:401}))
  await mount();await click('Refresh contact requests')
  expect(unauthorized).toHaveBeenCalledOnce();expect(queryByText(container,'Sponsor <script>')).toBeNull()
})

it('preserves a failed update for manual state refresh and never repeats the mutation automatically', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({leads:[lead],nextCursor:null}))
    .mockRejectedValueOnce(new Error('network response was lost'))
  await mount();await click('Refresh contact requests');await click('Close request')
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(getByText(container,'Sponsor <script>')).toBeTruthy()
  expect(container.textContent).toContain('Refresh')
})
