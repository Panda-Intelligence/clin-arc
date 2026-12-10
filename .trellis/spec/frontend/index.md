# Frontend Development Guidelines (ClinArc Renderer)

> Authoritative frontend conventions for `src/renderer/` in ClinArc.

## Overview

ClinArc's desktop UI runs inside an isolated, sandboxed Electron renderer (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) built with React 19, TypeScript, Tailwind CSS v4, Radix UI primitives and `i18next`. State is React component state; the only bridge to the main process is `window.clinarc` (`src/preload/index.ts`).

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Directory Structure](./directory-structure.md) | Renderer module layout and boundary rules | Active |
| [Component Guidelines](./component-guidelines.md) | Shared UI primitives, `ErrorNotice`, visual language, keyboard, a11y | Active |
| [Hook Guidelines](./hook-guidelines.md) | Custom hooks, IPC subscriptions, cleanup discipline | Active |
| [State Management](./state-management.md) | Component state and session generation guards | Active |
| [Quality Guidelines](./quality-guidelines.md) | 8-locale i18n rules, copy redlines, testing gates | Active |
| [Type Safety](./type-safety.md) | Shared Zod contracts (`src/shared/clinarc/`), preload typing | Active |
