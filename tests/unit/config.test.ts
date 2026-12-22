import { describe, expect, it } from 'vitest'

import {
  ARKADE_SERVER_URLS,
  DEPRECATED_SIGNET_ARKADE_SERVER_URL,
  LEGACY_ARKADE_SERVER_URL,
  resolveArkadeServerUrl,
} from '@/lib/config'

describe('Arkade server URL helpers', () => {
  it('keeps the legacy mutinynet default for signet', () => {
    expect(resolveArkadeServerUrl('signet', LEGACY_ARKADE_SERVER_URL)).toBe(ARKADE_SERVER_URLS.signet)
  })

  it('maps the deprecated signet operator URL back to the current signet default', () => {
    expect(resolveArkadeServerUrl('signet', DEPRECATED_SIGNET_ARKADE_SERVER_URL)).toBe(
      ARKADE_SERVER_URLS.signet,
    )
  })

  it('maps known built-in Arkade URLs to the selected mainnet default', () => {
    expect(resolveArkadeServerUrl('mainnet', LEGACY_ARKADE_SERVER_URL)).toBe(ARKADE_SERVER_URLS.mainnet)
    expect(resolveArkadeServerUrl('mainnet', ARKADE_SERVER_URLS.signet)).toBe(ARKADE_SERVER_URLS.mainnet)
  })

  it('preserves custom Arkade operator URLs', () => {
    expect(resolveArkadeServerUrl('mainnet', 'https://custom-operator.example')).toBe('https://custom-operator.example')
  })
})
