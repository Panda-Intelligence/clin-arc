# Frontend Development Guidelines (ClinArc Renderer)

> Authoritative frontend conventions for `src/renderer/` in ClinArc.

## Overview

ClinArc's desktop UI runs inside an isolated, sandboxed Electron renderer (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) built with React 19, TypeScript, Tailwind CSS v4, Radix UI / shadcn primitives, Zustand stores, and `i18next`.

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Directory Structure](./directory-structure.md) | Renderer module layout and boundary rules | Active |
| [Component Guidelines](./component-guidelines.md) | Shared UI primitives, `ErrorNotice`, `SplitButton`, a11y | Active |
| [Hook Guidelines](./hook-guidelines.md) | Custom hooks, IPC subscriptions, cleanup discipline | Active |
| [State Management](./state-management.md) | Zustand stores vs local component state | Active |
| [Quality Guidelines](./quality-guidelines.md) | 8-locale i18n rules, copy redlines, testing gates | Active |
| [Type Safety](./type-safety.md) | Shared Zod contracts (`src/shared/clinarc/`), preload typing | Active |
