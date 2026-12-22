import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  clearBtknTokenMetadataCache,
  getBtknTokenMetadata,
  getBtknTokenMetadataIndex,
} from '@/protocols/spark/btkn-token-list'

describe('btkn token list metadata', () => {
  afterEach(() => {
    clearBtknTokenMetadataCache()
    vi.restoreAllMocks()
  })

  it('resolves token metadata by address and identifier from the btkn registry', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            'https://flashnet.xyz/api/tokenlist': { name: 'Flashnet Token List' },
            'https://sparksat.app/sparksat.json': { name: 'Sparksat Token List' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tokens: [
              {
                address: 'btkn1usdb',
                identifier: '001122',
                name: 'USD Bitcoin',
                symbol: 'USDB',
                decimals: 6,
                logoURI: 'https://flashnet.xyz/usdb.png',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tokens: [
              {
                address: 'btkn1sat',
                identifier: 'AABBCC',
                name: 'Sparksat',
                symbol: 'SAT',
                decimals: 8,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )

    const index = await getBtknTokenMetadataIndex(fetchMock)
    expect(index.byAddress.get('btkn1usdb')?.symbol).toBe('USDB')
    expect(index.byIdentifier.get('aabbcc')?.name).toBe('Sparksat')

    await expect(getBtknTokenMetadata('btkn1usdb', fetchMock)).resolves.toMatchObject({
      name: 'USD Bitcoin',
      symbol: 'USDB',
      decimals: 6,
      logoURI: 'https://flashnet.xyz/usdb.png',
    })

    await expect(getBtknTokenMetadata('001122', fetchMock)).resolves.toMatchObject({
      address: 'btkn1usdb',
      symbol: 'USDB',
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('falls back to the built-in registry when the btkn registry fetch fails', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('registry unavailable'))
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            tokens: [
              {
                address: 'btkn1fallback',
                name: 'Fallback Token',
                symbol: 'FBK',
                decimals: 8,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )

    await expect(getBtknTokenMetadata('btkn1fallback', fetchMock)).resolves.toMatchObject({
      symbol: 'FBK',
      name: 'Fallback Token',
    })

    expect(fetchMock).toHaveBeenCalled()
  })
})
