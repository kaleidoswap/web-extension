import { describe, expect, it } from 'vitest'

import { buildWalletStatePayload } from '@/background/wallet-state'

function makeProtocolManager(params: {
  spark?: boolean
  arkade?: boolean
  rgb?: boolean
  active?: 'RGB' | 'SPARK' | 'ARKADE' | null
}) {
  const adapters = {
    SPARK: { isConnected: () => !!params.spark },
    ARKADE: { isConnected: () => !!params.arkade },
    RGB: { isConnected: () => !!params.rgb },
  }

  return {
    getAdapter(protocol: 'RGB' | 'SPARK' | 'ARKADE') {
      return adapters[protocol]
    },
    getActiveProtocol() {
      return params.active ?? null
    },
  } as any
}

describe('buildWalletStatePayload', () => {
  it('reports unlock-in-progress without losing RLN configured state', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({ spark: false, arkade: false, rgb: false, active: null }),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: true,
      unlocking: true,
    })

    expect(payload.walletStatus).toBe('unlocking')
    expect(payload.rgbConfigured).toBe(true)
    expect(payload.protocols.rgb).toBe('unconfigured')
  })

  it('reports connected state from active adapters and preserves active protocol', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({ spark: true, arkade: false, rgb: false, active: 'SPARK' }),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: false,
    })

    expect(payload.walletStatus).toBe('connected')
    expect(payload.protocols.spark).toBe('connected')
    expect(payload.protocols.arkade).toBe('error')
    expect(payload.activeProtocol).toBe('SPARK')
  })

  it('reports a turned-off Spark or Arkade as unconfigured, never as an error', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({ spark: false, arkade: false, rgb: false, active: null }),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: false,
      sparkEnabled: false,
      arkadeEnabled: false,
      connecting: true,
    })

    expect(payload.protocols.spark).toBe('unconfigured')
    expect(payload.protocols.arkade).toBe('unconfigured')
  })

  it('reports configured protocols as connecting while connects are in flight', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({ spark: true, arkade: false, rgb: false, active: 'SPARK' }),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: true,
      rgbL1Configured: false,
      liquidConfigured: false,
      connecting: true,
    })

    expect(payload.walletStatus).toBe('connected')
    expect(payload.protocols.spark).toBe('connected')
    expect(payload.protocols.arkade).toBe('connecting')
    expect(payload.protocols.rgb).toBe('connecting')
    expect(payload.protocols.liquid).toBe('unconfigured')
  })

  it('keeps a saved RLN URL out of connecting while RGB runs on L1', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({}),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: true,
      rgbL1Configured: true,
      connecting: true,
    })

    expect(payload.walletStatus).toBe('unlocking')
    expect(payload.protocols.rgb).toBe('unconfigured')
    expect(payload.protocols.rgbL1).toBe('connecting')
  })

  it('reports a still-disconnected protocol as error once connects settle', () => {
    const payload = buildWalletStatePayload({
      protocolManager: makeProtocolManager({ spark: true }),
      walletMnemonic: 'test mnemonic',
      rgbConfigured: false,
      connecting: false,
    })

    expect(payload.protocols.arkade).toBe('error')
  })
})
