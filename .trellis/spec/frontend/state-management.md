# State Management

> Where state lives and how the workbench guards against stale results.

## Conventions

- **Authoritative Main Process**: Durable state (saved review sessions and their event hash chain,
  settings, licence lease, exports and evidence bundles) lives in `src/main/`. The renderer holds
  React component state only; there is no global store. `ClinArcReviewWorkbench` owns the session
  projection and passes props down.
- **Immutable Source Principle**: Never mutate source document metadata in place; every review
  session and finding stays bound to the document SHA-256 the main process reported.
- **Tests**: suites mock `window.clinarc` with a full `ClinArcBridgeApi` object per test (see
  `ClinArcReviewWorkbench.test.tsx`); no state needs resetting between tests beyond `cleanup()`.


## ClinArc review session projections

### Scope

ClinArcReviewWorkbench owns the current local review projection, document path inputs, reviewer draft, evidence bundle controls and saved-session list. The backend remains authoritative for durable clinical state.

### Existing operations

runPreCheck, loadSession, recordDisposition, exportQaReport, exportEdcDraft and verifyEvidenceBundle keep their existing window.clinarc signatures. Native file and directory pickers also belong to the session generation in which they were opened.

### Contracts

- Starting a load or pre-check synchronously increments the session generation and clears activeSnapshotRef before scheduling React state updates. An event handler from the previous render cannot start a mutation using an obsolete snapshot during the commit boundary.
- Applying a snapshot replaces all Protocol/SoA/ICF path values from its sources. A missing role or legacy missing sources means an empty input; it never means retaining the previous session's document.
- Snapshot transition clears finding selection, anchor, filter, rationale, bundle passphrase, last encrypted bundle path, verification result and session messages.
- Every asynchronous completion and failure checks its captured generation. The same sessionId used for a new pre-check still starts a new generation. Unmount invalidates the generation and active snapshot.
- Initial saved-session discovery and subsequent refreshes share a monotonically increasing list request sequence. Only the latest request may publish its list; retain the initial effect's active check and each refresh's session-generation check.
- This guards frontend acceptance of results; it does not cancel an IPC already sent or reverse its original backend side effects.

### Validation matrix

| Event | Required projection |
| --- | --- |
| Restore B without SoA/ICF after A contained them | B inputs for missing roles are empty; B's next pre-check has no A source |
| Restore a legacy snapshot without sources | No previous document paths survive |
| Old QA/EDC/verify/disposition/load/run/picker resolves after switching | No old result, error, bundle path or follow-up list refresh is accepted |
| Old snapshot button handler fires before the new React commit | No old-snapshot operation is sent |
| Initial or earlier list request finishes after a newer refresh | Newer saved-session entries stay visible |
| Current-session review/export/verify | Existing operations continue normally |

### Good / Base / Bad cases

Good: A has Protocol and SoA, B has only Protocol; restoring B clears SoA and all evidence controls, then verification uses B's output path after a new passphrase is entered.

Base: current-session disposition, QA export, EDC export and evidence verification continue to call their existing IPC methods and display their current results.

Bad: mutating only roles present in B or checking only sessionId permits A's paths or asynchronous results to survive a snapshot boundary.

### Required evidence

ClinArcReviewWorkbench.session.test.tsx drives the real component with deferred IPC responses. It asserts actual subsequent IPC arguments and visible results, including same-ID reruns, restore failures, native picker completion, synchronous stale handlers, unmount, and both initial-versus-refresh and refresh-versus-refresh list ordering. Keep positive current-session operation tests.

### Wrong vs correct

Wrong: loop over new sources and update only matching role setters; keep a last bundle path independently of its loaded session.

Correct: replace every role value, reset session-owned evidence state at the boundary, and accept completion only while its captured generation remains current. A separate list request sequence prevents an earlier read from overwriting a more recent list in the same generation.
