// Measures active review time for the selected finding. Time only accrues while the window is
// visible and focused, and stops after IDLE_LIMIT_MS without keyboard or pointer input, so an
// unattended screen does not inflate the effort figures used for the pilot evaluation.

import { useCallback, useEffect, useRef } from 'react'

export const IDLE_LIMIT_MS = 3 * 60 * 1000

export class ActiveTimeMeter {
  #accumulated = 0
  #runningSince: number | undefined
  #lastInput: number
  readonly #now: () => number

  constructor(now: () => number = () => Date.now()) {
    this.#now = now
    this.#lastInput = now()
  }

  start(): void {
    this.#lastInput = this.#now()
    this.#runningSince ??= this.#now()
  }

  pause(): void {
    if (this.#runningSince === undefined) return
    this.#accumulated += this.#activeSince(this.#runningSince)
    this.#runningSince = undefined
  }

  /** Records user input; resumes counting if idle had stopped it. */
  touch(): void {
    const now = this.#now()
    if (this.#runningSince !== undefined && now - this.#lastInput > IDLE_LIMIT_MS) {
      // Close the interval at the idle cut-off and start a fresh one now.
      this.#accumulated += this.#activeSince(this.#runningSince)
      this.#runningSince = now
    }
    this.#lastInput = now
  }

  elapsed(): number {
    return (
      this.#accumulated +
      (this.#runningSince === undefined ? 0 : this.#activeSince(this.#runningSince))
    )
  }

  reset(): void {
    this.#accumulated = 0
    this.#runningSince = undefined
  }

  #activeSince(since: number): number {
    const end = Math.min(this.#now(), this.#lastInput + IDLE_LIMIT_MS)
    return Math.max(0, end - since)
  }
}

/** Returns functions to read and restart the active time for the current selection. */
export function useReviewTimer(selectionKey: string | null): {
  readElapsedMs: () => number
  restart: () => void
} {
  const meterRef = useRef<ActiveTimeMeter | null>(null)
  meterRef.current ??= new ActiveTimeMeter()

  useEffect(() => {
    const meter = meterRef.current!
    meter.reset()
    if (selectionKey === null) return
    if (document.visibilityState === 'visible' && document.hasFocus()) meter.start()

    const onActive = (): void => {
      if (document.visibilityState === 'visible') meter.start()
    }
    const onInactive = (): void => meter.pause()
    const onVisibility = (): void =>
      document.visibilityState === 'visible' ? onActive() : onInactive()
    const onInput = (): void => meter.touch()

    window.addEventListener('focus', onActive)
    window.addEventListener('blur', onInactive)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('keydown', onInput)
    window.addEventListener('pointerdown', onInput)
    window.addEventListener('wheel', onInput, { passive: true })
    return () => {
      meter.pause()
      window.removeEventListener('focus', onActive)
      window.removeEventListener('blur', onInactive)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('keydown', onInput)
      window.removeEventListener('pointerdown', onInput)
      window.removeEventListener('wheel', onInput)
    }
  }, [selectionKey])

  const readElapsedMs = useCallback(() => Math.round(meterRef.current!.elapsed()), [])
  const restart = useCallback(() => {
    const meter = meterRef.current!
    meter.reset()
    if (document.visibilityState === 'visible') meter.start()
  }, [])
  return { readElapsedMs, restart }
}
