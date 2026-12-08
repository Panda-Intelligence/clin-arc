// Sends content-free rule/status counters to the licensing control plane. Every payload is checked
// against the strict MinimalCloudEventPayload schema (bounded codes only — no text, quotes, paths or
// identifiers from documents) before it is queued. Failures are dropped; counters never block work.

import {
  MinimalCloudEventPayloadSchema,
  type MinimalCloudEventPayload
} from '../shared/clinarc/contracts.ts'

const MAX_QUEUE = 500
const BATCH_DELAY_MS = 5_000

export class UsageCounterSender {
  readonly #origin: string
  readonly #fetchFn: typeof fetch
  readonly #isEnabled: () => boolean
  readonly #queue: MinimalCloudEventPayload[] = []
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(options: { origin: string; isEnabled: () => boolean; fetchFn?: typeof fetch }) {
    this.#origin = new URL(options.origin).origin
    this.#isEnabled = options.isEnabled
    this.#fetchFn = options.fetchFn ?? fetch
  }

  get pendingCount(): number {
    return this.#queue.length
  }

  enqueue(candidate: unknown): boolean {
    if (!this.#isEnabled()) return false
    const parsed = MinimalCloudEventPayloadSchema.safeParse(candidate)
    if (!parsed.success || this.#queue.length >= MAX_QUEUE) return false
    this.#queue.push(parsed.data)
    if (this.#timer === undefined) {
      this.#timer = setTimeout(() => void this.flush(), BATCH_DELAY_MS)
    }
    return true
  }

  async flush(): Promise<void> {
    this.#timer = undefined
    const batch = this.#queue.splice(0, this.#queue.length)
    if (!this.#isEnabled()) return
    for (const event of batch) {
      try {
        await this.#fetchFn(`${this.#origin}/v1/events/minimal`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event)
        })
      } catch {
        // Offline: counters are best-effort.
      }
    }
  }
}
