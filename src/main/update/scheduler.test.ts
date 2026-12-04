import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UpdateStrategy } from './strategy'
import { startUpdateScheduler } from './scheduler'
import { MAC_INSTALLATION_RESUME_UPDATE_ARG } from '../../shared/mac-installation'

const status = { state: 'idle' as const, current: '0.5.1' }

const createStrategy = (): UpdateStrategy => ({
  getInstaller: vi.fn(async () => null),
  revealInstaller: vi.fn(async () => 'unavailable' as const),
  getStatus: vi.fn(() => status),
  check: vi.fn().mockResolvedValue(status),
  download: vi.fn().mockResolvedValue(status),
  cancel: vi.fn().mockResolvedValue(status),
  apply: vi.fn().mockResolvedValue(status)
})

describe('startUpdateScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('creates no remote timers for an unconfigured source while preserving local recovery status', async () => {
    const strategy = createStrategy()
    const ready = {
      state: 'ready' as const,
      current: '1.0.0',
      latest: '1.1.0',
      localPath: '/downloaded/installer',
      updatesConfigured: false
    }
    vi.mocked(strategy.getStatus).mockReturnValue(ready)
    strategy.getBackgroundDownloadOffer = vi.fn(() => ready)
    strategy.downloadInBackground = vi.fn().mockResolvedValue(ready)
    const background = {
      isInBackground: vi.fn(() => true),
      canDownload: vi.fn(async () => true)
    }
    const stop = startUpdateScheduler(strategy, 1_000, background)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1_000)
    expect(strategy.getStatus()).toBe(ready)
    expect(strategy.check).not.toHaveBeenCalled()
    expect(strategy.download).not.toHaveBeenCalled()
    expect(strategy.downloadInBackground).not.toHaveBeenCalled()
    expect(background.canDownload).not.toHaveBeenCalled()
    stop()
    stop()
  })

  it('resumes downloading once after an installation handoff, not on periodic checks', async () => {
    vi.spyOn(process, 'argv', 'get').mockReturnValue([MAC_INSTALLATION_RESUME_UPDATE_ARG])
    const strategy = createStrategy()
    vi.mocked(strategy.check).mockResolvedValue({
      state: 'available',
      current: '0.5.1',
      latest: '0.6.0'
    })
    const stop = startUpdateScheduler(strategy, 1_000)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(strategy.download).toHaveBeenCalledOnce()
    stop()
  })

  it('checks immediately and then at the requested interval', async () => {
    const strategy = createStrategy()
    const stop = startUpdateScheduler(strategy, 1_000)

    expect(strategy.check).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3_000)
    expect(strategy.check).toHaveBeenCalledTimes(4)

    stop()
  })

  it('stops future checks when the caller tears down the scheduler', async () => {
    const strategy = createStrategy()
    const stop = startUpdateScheduler(strategy, 1_000)

    await vi.advanceTimersByTimeAsync(1_000)
    stop()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(strategy.check).toHaveBeenCalledTimes(2)
  })

  it('only admits a still-current offer while the desktop remains in the background', async () => {
    const strategy = createStrategy()
    const offer = {
      state: 'available' as const,
      current: '1',
      latest: '2',
      totalBytes: 100,
      automaticDownloads: true
    }
    const getOffer = vi.fn<NonNullable<UpdateStrategy['getBackgroundDownloadOffer']>>(() => offer)
    strategy.getBackgroundDownloadOffer = getOffer
    strategy.downloadInBackground = vi.fn().mockResolvedValue(offer)
    const isInBackground = vi.fn().mockReturnValue(false)
    const canDownload = vi.fn().mockResolvedValue(false)
    const stop = startUpdateScheduler(strategy, undefined, { isInBackground, canDownload })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(canDownload).not.toHaveBeenCalled()
    isInBackground.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(strategy.downloadInBackground).not.toHaveBeenCalled()
    canDownload.mockImplementationOnce(async () => {
      getOffer.mockReturnValue(undefined)
      return true
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(strategy.downloadInBackground).not.toHaveBeenCalled()
    getOffer.mockReturnValue(offer)
    canDownload.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(strategy.downloadInBackground).toHaveBeenCalledExactlyOnceWith('2')
    stop()
  })
})
