# Releasing ClinArc

Releases are built and published by `.github/workflows/clinarc-release.yml` when a version tag is pushed. The repository is public, so every GitHub Release is public.

## Two kinds of release

| Tag                            | Published as | Builds                                                                                     |
| ------------------------------ | ------------ | ------------------------------------------------------------------------------------------ |
| `v0.2.0-beta.1` (has a suffix) | Pre-release  | Unsigned **evaluation** builds, unless the signed-release conditions below are met         |
| `v1.0.0` (no suffix)           | Release      | Signed, notarized, **licensed** builds only. The workflow stops if they cannot be produced |

Evaluation builds have no licensing key, so purchase codes cannot activate them. Use pre-releases for demos and trials, not for paying customers.

## Publishing a preview

```bash
git checkout clinarc/main && git pull
npm version 0.2.0-beta.1 --no-git-tag-version
git commit -am "chore(release): 0.2.0-beta.1"   # through a PR, as usual
git tag v0.2.0-beta.1 && git push origin v0.2.0-beta.1
```

The workflow then:

1. **Plan.** Checks that the tag matches `package.json` and decides signed or unsigned (`scripts/clinarc-release.mjs plan`).
2. **Verify.** Runs typecheck, lint, the node and renderer suites, and the offline audit.
3. **Build.** Runs `clinarc-release-candidate.yml` for macOS arm64, macOS x64 and Windows x64. Each platform audits the app archive, writes checksums and a receipt, and runs the packaged smoke test.
4. **Publish.** Re-hashes every installer against its platform's checksum list, writes one `SHA256SUMS.txt` and the release notes (download table plus GitHub's change list), and creates the release.

To rebuild an existing tag: `gh workflow run clinarc-release.yml --ref v0.2.0-beta.1`. A rebuild replaces the assets and keeps the release text.

## Customer releases (signed)

A `vX.Y.Z` tag publishes only when all of these hold:

- `docs/clinarc/pilot-readiness-decision.md` reads `## Decision: GO` (currently HOLD).
- The repository variable `CLINARC_RELEASE_APPROVED_SHA` names the tagged commit.
- The repository variable `CLINARC_PILOT_PUBLIC_KEY_PEM` holds the Ed25519 public key whose private half is the production Worker's `ED25519_PRIVATE_KEY_PEM`.
- These are set as **repository** secrets. The plan job checks them before any environment is entered, so environment-only secrets would read as missing:
  - macOS: `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. They come from an Apple Developer ID Application certificate and an app-specific password.
  - Windows: `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, plus the variable `CLINARC_WINDOWS_CERT_THUMBPRINT`.

With those in place a `-beta` tag also produces signed, licensed builds.

The download link on the pricing page and in purchase emails (`DOWNLOAD_URL` on the Worker) should point at `https://github.com/Panda-Intelligence/clin-arc/releases/latest`. That page shows the newest non-pre-release.
