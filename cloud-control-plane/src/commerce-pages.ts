// Server-rendered pricing and post-payment pages. Plain HTML forms, no client JavaScript, so they
// work with a strict CSP and without third-party scripts.

import {
  ACTIVATION_CODE_TTL_DAYS,
  activationDeepLink,
  checkoutConfigured,
  PLANS,
  priceIdFor,
  type CommerceEnv,
  type Fulfilment
} from './commerce.ts'

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  )

const STYLE = `
:root{color-scheme:light dark;--fg:#16211f;--muted:#5b6865;--line:#d6dedc;--card:#fff;--bg:#f4f7f6;--accent:#0f6b5f}
@media(prefers-color-scheme:dark){:root{--fg:#e7eeec;--muted:#a3b1ae;--line:#2c3836;--card:#18201f;--bg:#101615;--accent:#5fc4b4}}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:1040px;margin:0 auto;padding:48px 20px}h1{font-size:2rem;margin:0 0 8px}p.lead{color:var(--muted);margin:0 0 32px;max-width:640px}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:12px}
.price{font-size:1.6rem;font-weight:650}.price small{font-size:.9rem;font-weight:400;color:var(--muted)}
.muted{color:var(--muted);font-size:.92rem}label{font-size:.9rem;display:flex;flex-direction:column;gap:4px}
input,select{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
button,.button{font:inherit;font-weight:600;padding:10px 14px;border-radius:8px;border:0;background:var(--accent);color:#fff;cursor:pointer;text-align:center;text-decoration:none}
button:focus-visible,.button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.notice{border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:var(--card);margin-bottom:24px}
code.key{font-size:1.4rem;letter-spacing:.05em;padding:10px 14px;border:1px dashed var(--accent);border-radius:8px;display:inline-block;user-select:all}
footer{margin-top:40px;color:var(--muted);font-size:.85rem}`

export const PAGE_HEADERS: HeadersInit = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://checkout.stripe.com; base-uri 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff'
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}<footer>ClinArc is QA review support for clinical study documents. Documents stay on your computer. Questions: <a href="mailto:support@clinarc.io">support@clinarc.io</a></footer></main></body></html>`
}

const gbp = (n: number): string => `£${n.toLocaleString('en-GB')}`

export function renderPricingPage(env: CommerceEnv, notice?: string): string {
  const live = checkoutConfigured(env)
  const cards = (['individual', 'team', 'study'] as const).map((id) => {
    const plan = PLANS[id]
    const available =
      live &&
      (id === 'study'
        ? Boolean(priceIdFor(env, id, 'year'))
        : Boolean(priceIdFor(env, id, 'month') || priceIdFor(env, id, 'year')))
    const price =
      id === 'study'
        ? `${gbp(plan.displayGbp.once!)} <small>per study</small>`
        : `${gbp(plan.displayGbp.year!)} <small>per ${id === 'team' ? 'seat / ' : ''}year</small>`
    const intervals =
      id === 'study'
        ? '<input type="hidden" name="interval" value="year">'
        : `<label>Billing<select name="interval">${priceIdFor(env, id, 'year') ? `<option value="year">Annual (${gbp(plan.displayGbp.year!)})</option>` : ''}${priceIdFor(env, id, 'month') ? `<option value="month">Monthly (${gbp(plan.displayGbp.month!)})</option>` : ''}</select></label>`
    const seats =
      plan.minSeats === plan.maxSeats
        ? `<input type="hidden" name="seats" value="${plan.minSeats}">`
        : `<label>Seats (${plan.minSeats}–${plan.maxSeats})<input type="number" name="seats" min="${plan.minSeats}" max="${plan.maxSeats}" value="${plan.minSeats}" required></label>`
    const cta =
      id === 'individual'
        ? 'Start 14-day free trial'
        : id === 'study'
          ? 'Buy study pass'
          : 'Buy team plan'
    return `<section class="card" aria-labelledby="plan-${id}"><h2 id="plan-${id}" style="margin:0">${plan.name}</h2><div class="price">${price}</div><p class="muted" style="margin:0">${escapeHtml(plan.summary)}</p>${
      available
        ? `<form method="post" action="/v1/checkout/session" style="display:flex;flex-direction:column;gap:10px"><input type="hidden" name="plan" value="${id}">${intervals}${seats}<label>Work email (optional)<input type="email" name="email" autocomplete="email"></label><button type="submit">${cta}</button></form>`
        : '<p class="muted">Online purchase is not available yet. Write to <a href="mailto:support@clinarc.io">support@clinarc.io</a>.</p>'
    }</section>`
  })
  const enterprise = `<section class="card" aria-labelledby="plan-enterprise"><h2 id="plan-enterprise" style="margin:0">Enterprise / CRO</h2><div class="price">from £25,000 <small>per year</small></div><p class="muted" style="margin:0">Site licence, SSO, validation document pack, deployment support. Paid pilots from £4,000, credited in full against an annual contract.</p><a class="button" href="mailto:support@clinarc.io?subject=ClinArc%20Enterprise">Talk to us</a></section>`
  return page(
    'ClinArc pricing',
    `<h1>ClinArc pricing</h1><p class="lead">Catch Protocol, SoA &amp; ICF contradictions locally. Your documents never leave your computer. Prices exclude VAT where applicable. Founding-customer codes can be entered at checkout.</p>${notice ? `<div class="notice" role="status">${escapeHtml(notice)}</div>` : ''}<div class="grid">${cards.join('')}${enterprise}</div>`
  )
}

export function renderCheckoutReturnPage(result: Fulfilment): string {
  if (result.status === 'pending') {
    return page(
      'Finishing your purchase',
      `<h1>Finishing your purchase…</h1><p class="lead">Stripe has not confirmed the payment yet. Refresh this page in a few seconds.</p>`
    )
  }
  if (result.status === 'not_paid') {
    return page(
      'Payment not completed',
      `<h1>Payment not completed</h1><p class="lead">Stripe has not received the payment. No charge was made. <a href="/pricing">Back to pricing</a></p>`
    )
  }
  const seats = result.seats ?? 1
  const emailLine =
    result.emailStatus === 'sent'
      ? 'We have also emailed the code from support@clinarc.io.'
      : 'Copy the code now; it is shown here for 24 hours.'
  const codeBlock = result.activationCode
    ? `<p><code class="key">${escapeHtml(result.activationCode)}</code></p><p><a class="button" href="${escapeHtml(activationDeepLink(result.activationCode))}">Open in ClinArc</a></p><p class="muted">${emailLine}</p>`
    : `<p class="lead">The activation code is no longer shown here. ${result.emailStatus === 'sent' ? 'Use the code in your email' : 'Write to support@clinarc.io'} if you need it again.</p>`
  return page(
    'Your ClinArc activation code',
    `<h1>Thank you — your purchase is complete</h1>${codeBlock}<ol><li>Install ClinArc on each reviewer's computer.</li><li>Open ClinArc, choose the license button in the top bar, and enter the code.</li><li>The code activates up to ${seats} computer${seats > 1 ? 's' : ''} and expires in ${ACTIVATION_CODE_TTL_DAYS} days if unused.</li></ol>`
  )
}
