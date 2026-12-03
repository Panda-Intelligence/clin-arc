# State Management

> Zustand store patterns and persistence ownership.

## Store Conventions

- **Authoritative Main Process**: Durable state (SQLite via Prisma, local encrypted SQLCipher/file artifacts, review decisions, export bundles) lives in `src/main/`. Renderer Zustand stores (`src/renderer/src/stores/*`) cache projections and coordinate optimistic UI locks.
- **Immutable Source Principle**: Never mutate uploaded clinical document metadata in place; bind every review session and finding to an explicit document SHA-256 + `versionId`.
- **Resettable Initial State**: Export `createInitial*State()` from every Zustand store so `.render.test.tsx` suites can reset stores cleanly in `beforeEach`.
