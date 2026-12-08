# ClinArc operator-led evaluation pilots

## Current delivery boundary

The administrator dashboard can create a 30-day evaluation organization, its owner invitation,
a manual trial entitlement and an activation code in one D1 transaction. This operation does not
charge a customer, create a Stripe subscription, send email, publish an installer or change the
pilot readiness decision. The current readiness decision remains authoritative.

Use business organization labels and contact email addresses only. These are operational contact
data stored in D1, separate from local clinical documents. Do not enter patient data, document
content or confidential study names. The customer record and operational audit require the
operator's normal access and retention procedures.

## API and account boundary

| Endpoint | Authority | Behavior |
| --- | --- | --- |
| POST /v1/admin/sponsor/pilots | Existing Admin bearer or OIDC + CSRF | Create organization, owner invite, manual entitlement and code atomically |
| GET /v1/admin/sponsor/pilots | Existing Admin authority | List contact, expiry, capacity and activated seat count; no activation secrets |
| GET /v1/sponsor/account | Current organization owner session | Show only that organization's evaluation account and masked workstation seats |
| POST /v1/sponsor/seats/release | Current owner session + Origin + CSRF | Release the selected seat and audit the change atomically |

Creation accepts only requestId (UUID), organizationLabel, contactEmail and maxSeats (integer
1–25). Duration is fixed at 30 days. Unknown fields are rejected. requestId makes an uncertain
retry detect the already-created organization without creating another grant. A duplicate
returns PILOT_ALREADY_CREATED and the organization ID; one-time secrets are never replayed.
Refresh the list after a timeout. If delivery was lost, the operator can use the existing
activation-code and owner-access controls to issue replacements.

Organization and subscription identifiers are generated on the server. The pilot_ subscription
namespace is separate from Stripe's sub_ namespace. The Stripe event parser rejects a pilot
identifier before recording a billing event. Database constraints keep the manual grant's
original end and entitlement source immutable. Paid conversion needs a separate paid
entitlement and an explicitly reviewed account handoff; Checkout, invoices, VAT calculation
and automatic conversion are not implemented by this pilot flow.

The owner invitation is a single-use bearer credential, valid for 30 minutes. Deliver it only
to the intended owner. The existing reset-owner-access operation revokes their previous
sessions and issues a replacement invitation. Sponsor owner/member sessions remain separate
from Google/Microsoft administrator identity.

## Seat and expiry guarantees

The initial code is redeemable within the 30-day grant. Replacement codes cannot increase
the total account capacity: a database trigger enforces the account limit across all codes.
Each seat retains its original issuing code; release restores only that code's capacity.

Activation, refresh and administrator-issued pilot leases cap their offline deadline at the
original pilot end. Requesting 168 hours of administrative grace does not extend a pilot.
The existing generic paid-subscription grace setting remains an integer from 1 through 168
hours, with a 72-hour default. This bounded setting is not an indefinite air-gap capability.

Customer self-release rechecks the current owner membership and session in the database write.
Another tenant, ordinary member, expired session, or missing CSRF token cannot release the
seat. Successful release stops future renewal. An already signed offline lease retains its
previous expiry; there is no claim of immediate revocation on an offline workstation.

The pilot list shows activated seats/capacity and marks accounts expiring within seven days.
It uses entitlement and seat records, with no additional clinical usage telemetry. Reminders
and delivery remain manual. No outbound message is sent by these screens.

## Installer delivery metadata

Optional Worker configuration PILOT_RELEASE_MANIFEST_JSON supplies an operator-reviewed
release descriptor:

```json
{
  "version": "1.4.1",
  "artifacts": [
    {
      "platform": "macos-arm64",
      "url": "https://github.com/Panda-Intelligence/clin-arc/releases/download/EXAMPLE/ClinArc.zip",
      "sha256": "REPLACE_WITH_64_LOWERCASE_HEX_DIGITS",
      "signing": "internal-unsigned"
    }
  ]
}
```

This example is not a download that exists and must not be used as production configuration.
The parser accepts one to three unique platforms (macos-arm64, macos-x64, windows-x64),
a semantic version, fixed HTTPS URLs on clinarc.io/app.clinarc.io or this repository's GitHub
release-download path, and exact SHA-256 values. Credentials, query tokens, fragments,
unapproved hosts and platform/signing mismatches are rejected. Signing labels are
developer-id-notarized, authenticode or internal-unsigned. These are operator declarations
from reviewed release receipts, not a second signature verifier.

With missing or invalid configuration, the dashboard and handoff explicitly say that installer
delivery is not configured and show no download links. CI artifact receipts do not become
public release URLs automatically. The operator must verify signing/notarization, approved
distribution and the exact artifact bytes before populating this configuration.

Delivery copy contains the one-time activation code, owner link and expiry, seat capacity,
evaluation deadline, and any configured release URLs/checksums. Save it before leaving the
page, then use the approved manual handoff process. The application only prepares the copy.

## Verification

The SQLite-backed pilot-accounts.node.test.ts exercises atomic rollback, idempotency,
tenant and member isolation, CSRF, session revocation during release, original-code capacity,
aggregate account capacity, Stripe namespace isolation and the signed pilot expiry.
PilotProvisioning.test.tsx covers one-time delivery, duplicate in-flight suppression,
stale-session secret suppression and explicit release confirmation.

These are internal operations HTTP capabilities, not research CLI/MCP tools. No clinical
documents are processed or uploaded by the account routes.
