# Design — Cloudflare Kumo Control-Plane Dashboard

- **Runtime**: Cloudflare Worker (`cloud-control-plane/src/worker.ts`) with EU D1 (`CONTROL_PLANE_DB`), EU R2 (`RULE_PACK_BUCKET`), and Worker Static Assets (`ASSETS -> ./dist/client`).
- **Admin Endpoints**: Constant-time SHA-256 `timingSafeEqual` bearer authentication guarding `/v1/admin/overview`, `/v1/admin/leases/issue`, `/v1/admin/rules/sign`, and `/v1/admin/ledger/upsert`.
- **UI System**: `@cloudflare/kumo` (`Toasty`, `Breadcrumbs`, `Tabs`, `Banner`, `Grid`, `LayerCard`, `Table`, `Badge`, `Meter`, `Toolbar`, `InputGroup`, `Select`, `Switch`, `SensitiveInput`, `ClipboardText`, `InlineCopyText`, `Dialog`, `Empty`) + `@phosphor-icons/react`.
