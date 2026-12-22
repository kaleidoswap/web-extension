/**
 * RLN API tests — fetch assets and balance from the default node.
 *
 * Prerequisites:
 *  - RGB Lightning Node running at NODE_URL (default: http://localhost:3001)
 *  - Node wallet already initialised and unlocked, OR set RLN_PASSWORD to
 *    have the tests unlock it automatically before running.
 *
 * Environment variables:
 *  RLN_NODE_URL   — override the node URL  (default: http://localhost:3001)
 *  RLN_PASSWORD   — wallet password used to unlock (default: "password")
 */

import { test, expect } from '@playwright/test'
import { KaleidoClient } from 'kaleido-sdk'
import { LdkChainSyncTransactionSyncMode } from 'kaleido-sdk/rln'

const NODE_URL = process.env.RLN_NODE_URL ?? 'http://localhost:3001'
const PASSWORD = process.env.RLN_PASSWORD ?? 'password'

// ---------------------------------------------------------------------------
// Shared setup: unlock the wallet once per worker so individual tests don't
// need to handle the locked-node case themselves.
// ---------------------------------------------------------------------------

let client: KaleidoClient

test.beforeAll(async () => {
  client = KaleidoClient.create({ baseUrl: '', nodeUrl: NODE_URL })

  // Check if node is already unlocked and reachable.
  try {
    await client.rln.getNodeInfo()
    console.log('[setup] Node is already unlocked and reachable')
    return
  } catch {
    // Node not reachable or locked — fall through to unlock attempt.
  }

  // Try to unlock.
  try {
    const indexerUrl = process.env.RLN_INDEXER_URL ?? 'electrum://localhost:50001';
    await client.rln.unlockWallet({
      password: PASSWORD,
      indexer_url: indexerUrl,
      ldk_chain_sync: {
        mode: LdkChainSyncTransactionSyncMode.TransactionSync,
        config: { indexer_url: indexerUrl },
      },
      announce_addresses: [],
    })
    console.log('[setup] Wallet unlocked successfully')
  } catch (err: any) {
    const msg: string = err?.message ?? String(err)
    throw new Error(`[setup] Could not unlock wallet at ${NODE_URL}: ${msg}`)
  }
})

// ---------------------------------------------------------------------------
// listAssets
// ---------------------------------------------------------------------------

test.describe('RLN listAssets', () => {
  test('returns a valid response object', async () => {
    const response = await client.rln.listAssets()

    expect(response).toBeDefined()
    expect(typeof response).toBe('object')
  })

  test('response contains nia, uda and cfa arrays', async () => {
    const response = await client.rln.listAssets() as {
      nia?: unknown[]
      uda?: unknown[]
      cfa?: unknown[]
    }

    expect(Array.isArray(response.nia)).toBe(true)
    expect(Array.isArray(response.uda)).toBe(true)
    expect(Array.isArray(response.cfa)).toBe(true)

    const total = (response.nia?.length ?? 0) +
                  (response.uda?.length ?? 0) +
                  (response.cfa?.length ?? 0)

    console.log(`[listAssets] nia=${response.nia?.length} uda=${response.uda?.length} cfa=${response.cfa?.length} total=${total}`)
  })

  test('each NIA asset has the expected fields', async () => {
    const response = await client.rln.listAssets() as {
      nia?: Record<string, unknown>[]
    }

    if (!response.nia || response.nia.length === 0) {
      console.log('[listAssets] No NIA assets — skipping field validation')
      return
    }

    for (const asset of response.nia) {
      expect(asset).toHaveProperty('asset_id')
      expect(asset).toHaveProperty('ticker')
      expect(asset).toHaveProperty('name')
      expect(typeof asset.asset_id).toBe('string')
    }

    console.log('[listAssets] Sample NIA asset:', JSON.stringify(response.nia[0], null, 2))
  })
})

// ---------------------------------------------------------------------------
// getBtcBalance
// ---------------------------------------------------------------------------

test.describe('RLN getBtcBalance', () => {
  test('returns a valid balance object', async () => {
    const balance = await client.rln.getBtcBalance()

    expect(balance).toBeDefined()
    expect(typeof balance).toBe('object')
    console.log('[getBtcBalance] Response:', JSON.stringify(balance, null, 2))
  })

  test('vanilla balance has settled, future and spendable fields', async () => {
    const balance = await client.rln.getBtcBalance() as {
      vanilla?: { settled?: number; future?: number; spendable?: number }
      colored?: { settled?: number; future?: number; spendable?: number }
    }

    expect(balance.vanilla).toBeDefined()
    expect(typeof balance.vanilla?.settled).toBe('number')
    expect(typeof balance.vanilla?.future).toBe('number')
    expect(typeof balance.vanilla?.spendable).toBe('number')

    console.log('[getBtcBalance] vanilla:', balance.vanilla)
    console.log('[getBtcBalance] colored:', balance.colored)
  })

  test('spendable is non-negative', async () => {
    const balance = await client.rln.getBtcBalance() as {
      vanilla?: { spendable?: number }
      colored?: { spendable?: number }
    }

    const vanillaSpendable = balance.vanilla?.spendable ?? 0
    const coloredSpendable = balance.colored?.spendable ?? 0

    expect(vanillaSpendable).toBeGreaterThanOrEqual(0)
    expect(coloredSpendable).toBeGreaterThanOrEqual(0)
  })
})

// ---------------------------------------------------------------------------
// getAssetBalance (only runs if the node has at least one asset)
// ---------------------------------------------------------------------------

test.describe('RLN getAssetBalance', () => {
  test('returns balance for the first available NIA asset', async () => {
    const response = await client.rln.listAssets() as {
      nia?: Record<string, unknown>[]
    }

    if (!response.nia || response.nia.length === 0) {
      console.log('[getAssetBalance] No NIA assets on this node — test skipped')
      test.skip()
      return
    }

    const assetId = response.nia[0].asset_id as string
    console.log('[getAssetBalance] Querying balance for asset_id:', assetId)

    const assetBalance = await client.rln.getAssetBalance({ asset_id: assetId })

    expect(assetBalance).toBeDefined()
    expect(typeof assetBalance).toBe('object')
    console.log('[getAssetBalance] Response:', JSON.stringify(assetBalance, null, 2))
  })

  test('asset balance has settled, future and spendable fields', async () => {
    const response = await client.rln.listAssets() as {
      nia?: Record<string, unknown>[]
    }

    if (!response.nia || response.nia.length === 0) {
      test.skip()
      return
    }

    const assetId = response.nia[0].asset_id as string
    const assetBalance = await client.rln.getAssetBalance({ asset_id: assetId }) as {
      settled?: number
      future?: number
      spendable?: number
    }

    expect(typeof assetBalance.settled).toBe('number')
    expect(typeof assetBalance.future).toBe('number')
    expect(typeof assetBalance.spendable).toBe('number')
    expect(assetBalance.spendable).toBeGreaterThanOrEqual(0)
  })
})
