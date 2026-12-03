# W9: Dedicated ClinArc Electron-Builder Manifest, Runtime Zero-Egress Socket Audit, GitHub Actions CI & UK Legal Drafts

## Scope (`mvp-10` & `mvp-12` Engineering Deliverables)
1. **Minimal ClinArc Installer Configuration (`electron-builder.clinarc.yml` + `package.json`)**:
   - Dedicated `electron-builder` manifest (`com.clinarc.desktop`, `ClinArc`) bundling strictly `out/{main,preload,renderer}` + `resources/clinarc-rules/core-consistency-v1.json` + `LICENSE.txt`, excluding all non-MVP payloads, camera/microphone permissions, and auto-upload feeds (`publish: null`).
2. **Runtime Socket/DNS/HTTP Zero-Egress Audit (`scripts/clinarc-offline-and-package-audit.mjs` + `packaging-and-offline-audit.node.test.ts`)**:
   - Hooks `globalThis.fetch`, `http.request`, `https.request`, `net.Socket.prototype.connect`, `tls.connect`, and `dns.lookup` to assert strictly `0` network/DNS calls during full Protocol/SoA/ICF ingestion, 8-rule evaluation, human disposition, `scrypt` + `AES-256-GCM` QA report export, and EDC CSV draft export, plus zero-AGPL dependency and brand-redline verification.
3. **GitHub Actions CI Gate (`.github/workflows/clinarc-ci.yml`)**:
   - Automated CI gate on `clinarc-main` and `clinarc/**` branches running all desktop unit suites, zero-egress audit, Cloudflare D1/R2 + Ed25519 + `kumo-design` compliance suites, `tsc --noEmit`, Vite build, and `esbuild` TSX compilation.
4. **UK Jurisdiction Legal Drafts (`docs/clinarc/legal/*.md`)**:
   - Counsel-review templates for England & Wales B2B Subscription Terms of Service (UCTA 1977 liability cap, non-SaMD / non-Part 11 positioning, 72h offline grace & read-only expiry), UK GDPR / ICO field-by-field Privacy Notice, and Article 28 Technical Security Annex.
