import { useRef, useState, type ReactElement } from 'react'
import { Banner, Button, Surface, Text } from '@cloudflare/kumo'
import { dashboardErrorMessage, requestAdminJson } from './admin-client.ts'

interface Lead {
  reference: string
  email: string
  organization: string
  name: string | null
  topic: string
  seats: string | null
  status: 'new' | 'contacted' | 'closed'
  createdAtSec: number
}

export function LeadInbox({ csrfToken, onUnauthorized, onSessionMismatch, isCurrent }: {
  csrfToken: string
  onUnauthorized: () => void
  onSessionMismatch: () => void
  isCurrent: () => boolean
}): ReactElement {
  const [leads,setLeads]=useState<Lead[]>([])
  const [status,setStatus]=useState<Lead['status']>('new')
  const [cursor,setCursor]=useState<string|null>(null)
  const [loaded,setLoaded]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const inFlight=useRef(false)
  const identity={csrfToken,onUnauthorized,onSessionMismatch}
  async function load(next?: string, update?: { reference: string; status: Lead['status'] }): Promise<void> {
    if(inFlight.current) return
    inFlight.current=true;setBusy(true);setError('')
    try {
      if(update) await requestAdminJson('/v1/admin/leads/status',identity,update)
      if(!isCurrent()) return
      const query=new URLSearchParams({status})
      if(next) query.set('cursor',next)
      const page=await requestAdminJson<{ leads: Lead[]; nextCursor: string|null }>('/v1/admin/leads?'+query,identity)
      if(!isCurrent()) return
      setLeads(page.leads);setCursor(page.nextCursor);setLoaded(true)
    } catch(ex) {
      if(isCurrent()) setError(dashboardErrorMessage(ex))
    } finally {
      inFlight.current=false
      if(isCurrent()) setBusy(false)
    }
  }
  return <Surface className="mx-auto mb-8 grid max-w-5xl gap-3 rounded-xl p-5">
    <Text as="h2" variant="heading3">Contact requests</Text>
    <p>Business contact details are retained for 90 days. Follow up manually; this inbox does not send email.</p>
    <div className="flex flex-wrap items-center gap-3">
      <label>Status <select aria-label="Contact request status" value={status} disabled={busy}
        onChange={(event) => {setStatus(event.target.value as Lead['status']);setLeads([]);setCursor(null);setLoaded(false)}}>
        <option value="new">New</option><option value="contacted">Contacted</option><option value="closed">Closed</option>
      </select></label>
      <Button disabled={busy} onClick={() => void load()}>Refresh contact requests</Button>
      {cursor && <Button disabled={busy} variant="secondary" onClick={() => void load(cursor)}>Next page</Button>}
    </div>
    {error && <Banner variant="error">{error}</Banner>}
    {loaded && leads.length===0 && <p>No contact requests in this status.</p>}
    {leads.map((lead) => <article key={lead.reference} className="grid gap-2 rounded border p-3">
      <strong>{lead.organization}</strong>
      <span>{lead.name ? `${lead.name} · ` : ''}{lead.email}</span>
      <span>{lead.topic}{lead.seats ? ` · ${lead.seats} seats` : ''} · {new Date(lead.createdAtSec*1000).toISOString()}</span>
      <code>{lead.reference}</code>
      <div className="flex gap-3">
        {lead.status!=='contacted' && <Button disabled={busy} variant="secondary" onClick={() => void load(undefined,{reference:lead.reference,status:'contacted'})}>Mark contacted</Button>}
        {lead.status!=='closed' && <Button disabled={busy} variant="secondary" onClick={() => void load(undefined,{reference:lead.reference,status:'closed'})}>Close request</Button>}
        {lead.status==='closed' && <Button disabled={busy} variant="secondary" onClick={() => void load(undefined,{reference:lead.reference,status:'new'})}>Reopen request</Button>}
      </div>
    </article>)}
  </Surface>
}
