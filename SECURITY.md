# Security Policy

ClinArc is a local-first desktop app that reads clinical study documents (protocol, schedule of
activities, informed consent form) on the user's computer and writes QA review reports. Source
documents never leave the device. All network traffic originates in the main process:

- the licensing control plane in licensed builds (seat activation, lease renewal, signed rule-pack
  downloads and optional content-free rule counters);
- the public ClinicalTrials.gov API when a user searches comparator studies in the study design
  workspace (search terms only);
- a local model on `127.0.0.1` (Ollama) for public evidence summaries, if the user runs one.

## Security boundaries

- **Source files** are opened read-only and hashed (SHA-256). Outputs go to a separate folder that
  must not overlap the source folder.
- **The renderer** runs sandboxed with context isolation. It can only load the app's own files;
  every other request is cancelled (`src/main/renderer-network-policy.ts`). It reaches the main
  process only through the typed bridge in `src/preload/index.ts`.
- **Saved session state** contains extracted document text and is encrypted with AES-256-GCM. The
  key is held by the OS credential store through Electron `safeStorage`.
- **Review records** form a SHA-256 hash chain covering decisions, reason codes, rationale digests
  and review time. Optional evidence bundles are encrypted with a passphrase-derived key (scrypt).
- **Licensing** uses Ed25519-signed leases and rule packs. Release builds pin the public key at
  build time and never accept a key supplied by the server.
- **Rule counters** are validated against a strict schema (rule ID, result type or reviewer
  decision type, rule-pack version) before sending. Decision counters carry the action and
  structured reason code only. Document text, quotes, notes, file names and paths cannot pass.

ClinArc is QA review support. It does not claim 21 CFR Part 11 certification and is not a medical
device.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability. Use GitHub's private
**Report a vulnerability** form on this repository's Security tab. Include the affected version or
commit, the operating system, the steps to reproduce, and the impact you observed.
