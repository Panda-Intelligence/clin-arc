# Hook Guidelines

> Custom hook patterns and IPC event subscription safety.

## Rules

1. **Idempotent IPC Subscriptions**: Every `window.api.*.on*(listener)` call inside `useEffect` MUST return its disposer function so listeners never leak across remounts or StrictMode double-invocations.
2. **Stale-Async Request Guards**: Track monotonic request sequence numbers (`const requestId = ++requestRef.current`) whenever an async IPC read can race with project/session switching or unmount.
3. **Shallow Store Selectors**: Use narrow selectors (`useProjectStore((s) => s.projects)`) or `useShallow` from `zustand/react/shallow` when selecting derived arrays/objects to avoid unnecessary re-renders.
