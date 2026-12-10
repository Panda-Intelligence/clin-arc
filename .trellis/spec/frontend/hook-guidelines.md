# Hook Guidelines

> Custom hook patterns and IPC event subscription safety.

## Rules

1. **Idempotent IPC Subscriptions**: Every `window.clinarc.on*(listener)` call inside `useEffect` MUST return its disposer function so listeners never leak across remounts or StrictMode double-invocations.
2. **Stale-Async Request Guards**: Track monotonic request sequence numbers (`const requestId = ++requestRef.current`) whenever an async IPC read can race with project/session switching or unmount.
3. **Window listeners**: A `keydown` or other `window` listener added in `useEffect` must be removed in its cleanup; keep shortcut logic in `@/lib/shortcuts`.
