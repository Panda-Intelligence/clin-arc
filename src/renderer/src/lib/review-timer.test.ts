import { describe, expect, it } from 'vitest'
import { ActiveTimeMeter, IDLE_LIMIT_MS } from './review-timer'

describe('ActiveTimeMeter', () => {
  it('counts only while running', () => {
    let now = 0
    const meter = new ActiveTimeMeter(() => now)
    meter.start()
    now = 10_000
    meter.pause()
    now = 50_000
    expect(meter.elapsed()).toBe(10_000)
    meter.start()
    now = 55_000
    expect(meter.elapsed()).toBe(15_000)
  })

  it('stops counting after the idle limit and resumes on input', () => {
    let now = 0
    const meter = new ActiveTimeMeter(() => now)
    meter.start()
    now = IDLE_LIMIT_MS + 60 * 60 * 1000 // an hour after the idle cut-off
    expect(meter.elapsed()).toBe(IDLE_LIMIT_MS)
    meter.touch()
    now += 5_000
    expect(meter.elapsed()).toBe(IDLE_LIMIT_MS + 5_000)
  })

  it('reset clears accumulated time', () => {
    let now = 0
    const meter = new ActiveTimeMeter(() => now)
    meter.start()
    now = 1_000
    meter.reset()
    expect(meter.elapsed()).toBe(0)
  })
})
