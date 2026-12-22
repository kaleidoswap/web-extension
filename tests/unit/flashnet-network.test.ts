import { describe, expect, it } from 'vitest'

import {
  getFlashnetNetworkForSpark,
  getFlashnetUsdbTokenAddress,
  isUsdbTokenAddress,
  USDB_TOKEN_ADDRESS,
} from '@/protocols/types/flashnet'

describe('flashnet network helpers', () => {
  it('matches Flashnet mainnet and regtest to the Spark network', () => {
    expect(getFlashnetNetworkForSpark('mainnet')).toBe('mainnet')
    expect(getFlashnetNetworkForSpark('MAINNET')).toBe('mainnet')
    expect(getFlashnetNetworkForSpark('regtest')).toBe('regtest')
    expect(getFlashnetNetworkForSpark('REGTEST')).toBe('regtest')
  })

  it('rejects unsupported Spark test chains for Flashnet', () => {
    expect(getFlashnetNetworkForSpark('testnet')).toBeNull()
    expect(getFlashnetNetworkForSpark('signet')).toBeNull()
    expect(getFlashnetNetworkForSpark(undefined)).toBeNull()
  })

  it('returns the USDB token address for the active Flashnet network', () => {
    expect(getFlashnetUsdbTokenAddress('mainnet')).toBe(USDB_TOKEN_ADDRESS.mainnet)
    expect(getFlashnetUsdbTokenAddress('regtest')).toBe(USDB_TOKEN_ADDRESS.regtest)
  })

  it('recognizes canonical and network-specific USDB token ids', () => {
    expect(isUsdbTokenAddress(USDB_TOKEN_ADDRESS.mainnet)).toBe(true)
    expect(isUsdbTokenAddress('btknrt1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qp48s74')).toBe(true)
    expect(isUsdbTokenAddress('btkn1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqzlgvdr')).toBe(false)
  })
})
