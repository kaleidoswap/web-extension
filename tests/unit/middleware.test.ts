import { describe, expect, it, vi } from 'vitest'
import { ConnectionError, type ProtocolType } from '@/protocols/types/base'
import {
  type MiddlewareDeps,
  withProtocolAdapter,
  withActiveAdapter,
  withResolvedAdapter,
} from '@/background/middleware'

function createMockAdapter(connected: boolean, name: ProtocolType = 'SPARK') {
  return {
    protocolName: name,
    isConnected: () => connected,
    // Stubs for the rest of IProtocolAdapter (not exercised by middleware)
  } as any
}

function createMockDeps(overrides: {
  adapters?: Record<string, ReturnType<typeof createMockAdapter>>
  activeProtocol?: string | null
  ensureFails?: boolean
} = {}): MiddlewareDeps {
  const {
    adapters = { SPARK: createMockAdapter(true, 'SPARK') },
    activeProtocol = 'SPARK',
    ensureFails = false,
  } = overrides

  return {
    protocolManager: {
      getAdapter: (protocol: string) => {
        const adapter = adapters[protocol]
        if (!adapter) throw new Error(`Unknown protocol: ${protocol}`)
        return adapter
      },
      getActiveAdapter: () => {
        if (!activeProtocol) throw new Error('No active protocol')
        const adapter = adapters[activeProtocol]
        if (!adapter) throw new Error(`No adapter for active protocol: ${activeProtocol}`)
        return adapter
      },
      getActiveProtocol: () => activeProtocol,
    } as any,
    ensureAdapterConnected: ensureFails
      ? vi.fn().mockRejectedValue(new Error('Connection failed'))
      : vi.fn().mockResolvedValue(undefined),
  }
}

describe('middleware', () => {
  describe('withProtocolAdapter', () => {
    it('calls ensureAdapterConnected with the given protocol', async () => {
      const deps = createMockDeps()
      await withProtocolAdapter(deps, 'SPARK')
      expect(deps.ensureAdapterConnected).toHaveBeenCalledWith('SPARK')
    })

    it('returns the adapter when it is connected', async () => {
      const sparkAdapter = createMockAdapter(true, 'SPARK')
      const deps = createMockDeps({ adapters: { SPARK: sparkAdapter } })
      const result = await withProtocolAdapter(deps, 'SPARK')
      expect(result).toBe(sparkAdapter)
    })

    it('throws ConnectionError when adapter is not connected', async () => {
      const deps = createMockDeps({
        adapters: { SPARK: createMockAdapter(false, 'SPARK') },
      })
      await expect(withProtocolAdapter(deps, 'SPARK')).rejects.toThrow(ConnectionError)
      await expect(withProtocolAdapter(deps, 'SPARK')).rejects.toThrow('Not connected')
    })

    it('propagates ensureAdapterConnected failures', async () => {
      const deps = createMockDeps({ ensureFails: true })
      await expect(withProtocolAdapter(deps, 'SPARK')).rejects.toThrow('Connection failed')
    })
  })

  describe('withActiveAdapter', () => {
    it('returns the active adapter when connected', () => {
      const sparkAdapter = createMockAdapter(true, 'SPARK')
      const deps = createMockDeps({ adapters: { SPARK: sparkAdapter } })
      const result = withActiveAdapter(deps)
      expect(result).toBe(sparkAdapter)
    })

    it('throws ConnectionError when active adapter is not connected', () => {
      const deps = createMockDeps({
        adapters: { SPARK: createMockAdapter(false, 'SPARK') },
      })
      expect(() => withActiveAdapter(deps)).toThrow(ConnectionError)
      expect(() => withActiveAdapter(deps)).toThrow('Not connected')
    })

    it('throws when no active protocol is set', () => {
      const deps = createMockDeps({ activeProtocol: null })
      expect(() => withActiveAdapter(deps)).toThrow()
    })
  })

  describe('withResolvedAdapter', () => {
    it('uses explicit protocol when provided', async () => {
      const rgbAdapter = createMockAdapter(true, 'RGB_LN')
      const sparkAdapter = createMockAdapter(true, 'SPARK')
      const deps = createMockDeps({
        adapters: { RGB_LN: rgbAdapter, SPARK: sparkAdapter },
        activeProtocol: 'SPARK',
      })
      const result = await withResolvedAdapter(deps, 'RGB_LN')
      expect(result).toBe(rgbAdapter)
      expect(deps.ensureAdapterConnected).toHaveBeenCalledWith('RGB_LN')
    })

    it('falls back to active protocol when protocol is null', async () => {
      const sparkAdapter = createMockAdapter(true, 'SPARK')
      const deps = createMockDeps({
        adapters: { SPARK: sparkAdapter },
        activeProtocol: 'SPARK',
      })
      const result = await withResolvedAdapter(deps, null)
      expect(result).toBe(sparkAdapter)
      expect(deps.ensureAdapterConnected).toHaveBeenCalledWith('SPARK')
    })

    it('falls back to active protocol when protocol is undefined', async () => {
      const sparkAdapter = createMockAdapter(true, 'SPARK')
      const deps = createMockDeps({
        adapters: { SPARK: sparkAdapter },
        activeProtocol: 'SPARK',
      })
      const result = await withResolvedAdapter(deps, undefined)
      expect(result).toBe(sparkAdapter)
    })

    it('throws ConnectionError when no active protocol and no explicit protocol', async () => {
      const deps = createMockDeps({ activeProtocol: null })
      await expect(withResolvedAdapter(deps, null)).rejects.toThrow(ConnectionError)
      await expect(withResolvedAdapter(deps, undefined)).rejects.toThrow('No active protocol')
    })

    it('throws ConnectionError when resolved adapter is not connected', async () => {
      const deps = createMockDeps({
        adapters: { SPARK: createMockAdapter(false, 'SPARK') },
        activeProtocol: 'SPARK',
      })
      await expect(withResolvedAdapter(deps, 'SPARK')).rejects.toThrow(ConnectionError)
    })
  })
})
