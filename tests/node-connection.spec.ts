/**
 * Playwright tests for Node Connection
 *
 * These tests verify the RGB Lightning node is accessible and working
 * using the kaleido-sdk directly (not through the extension).
 */

import { test, expect } from '@playwright/test'
import { KaleidoClient } from 'kaleido-sdk'

const MAKER_URL = process.env.MAKER_URL ?? 'http://localhost:8000'
const NODE_URL = process.env.RLN_NODE_URL ?? 'http://localhost:3001'

test.describe('Node Connection - Direct SDK Tests', () => {
  test('should connect to maker API and list assets', async () => {
    const client = KaleidoClient.create({ baseUrl: MAKER_URL })

    try {
      const assets = await client.maker.listAssets()
      console.log('Assets:', assets)

      expect(assets).toBeDefined()
    } catch (error: any) {
      console.error('Failed to list assets:', error.message)
      throw error
    }
  })

  test('should connect to RGB node and get node info (if unlocked)', async () => {
    const client = KaleidoClient.create({
      baseUrl: MAKER_URL,
      nodeUrl: NODE_URL,
    })

    try {
      const nodeInfo = await client.rln.getNodeInfo()
      console.log('Node Info:', nodeInfo)

      expect(nodeInfo).toBeDefined()

      if (typeof nodeInfo === 'object') {
        console.log('✅ Node is unlocked and accessible')
        console.log('   Pubkey:', (nodeInfo as any).node_pubkey || 'N/A')
      }
    } catch (error: any) {
      console.error('Failed to get node info:', error.message)

      if (error.message?.includes('401') || error.message?.includes('403')) {
        console.log('⚠️  Node is running but locked. Unlock it first.')
      } else if (error.message?.includes('ECONNREFUSED') || error.message?.includes('Failed to fetch')) {
        console.log('❌ Node is not accessible. Is it running?')
      }

      throw error
    }
  })

  test('should check if node is accessible (basic health check)', async () => {
    const client = KaleidoClient.create({
      baseUrl: MAKER_URL,
      nodeUrl: NODE_URL,
    })

    try {
      const balance = await client.rln.getBtcBalance()
      console.log('BTC Balance:', balance)

      expect(balance).toBeDefined()
      console.log('✅ Node is accessible and unlocked')
    } catch (error: any) {
      console.error('Node health check failed:', error.message)

      if (error.message?.includes('401') || error.message?.includes('Unauthorized')) {
        console.log('⚠️  Node requires authentication or is locked')
      } else if (error.message?.includes('ECONNREFUSED')) {
        console.log('❌ Node is not running on', NODE_URL)
      } else if (error.message?.includes('Failed to fetch')) {
        console.log('❌ Cannot reach node. Check URL and CORS settings.')
      }

      throw error
    }
  })

  test('should verify maker API endpoints', async () => {
    const client = KaleidoClient.create({ baseUrl: MAKER_URL })

    try {
      const [assets, pairs] = await Promise.all([
        client.maker.listAssets(),
        client.maker.listPairs(),
      ])

      console.log('Assets:', assets)
      console.log('Pairs:', pairs)

      expect(assets).toBeDefined()
      expect(pairs).toBeDefined()

      console.log('✅ Maker API is accessible and working')
    } catch (error: any) {
      console.error('Maker API check failed:', error.message)

      if (error.message?.includes('404')) {
        console.log('❌ Maker API endpoints not found. Check baseUrl:', MAKER_URL)
      } else if (error.message?.includes('Failed to fetch')) {
        console.log('❌ Cannot reach maker API. Is it running?')
      }

      throw error
    }
  })

  test('should test node with JWT authentication (if provided)', async () => {
    const jwt = process.env.RGB_NODE_JWT

    if (!jwt) {
      console.log('⏭️  Skipping JWT test - no JWT provided in RGB_NODE_JWT env var')
      test.skip()
      return
    }

    const client = KaleidoClient.create({
      baseUrl: MAKER_URL,
      nodeUrl: NODE_URL,
      apiKey: jwt,
    })

    try {
      const nodeInfo = await client.rln.getNodeInfo()
      console.log('Node Info (with JWT):', nodeInfo)

      expect(nodeInfo).toBeDefined()
      console.log('✅ JWT authentication successful')
    } catch (error: any) {
      console.error('JWT authentication failed:', error.message)
      console.log('❌ JWT might be invalid or expired')
      throw error
    }
  })
})

test.describe('Node Connection - Troubleshooting', () => {
  test('should provide connection diagnostics', async () => {
    console.log('\n📊 Connection Diagnostics')
    console.log('========================')
    console.log('Maker URL:', MAKER_URL)
    console.log('Node URL:', NODE_URL)
    console.log('JWT Token:', process.env.RGB_NODE_JWT ? '✓ Provided' : '✗ Not provided')
    console.log('========================\n')

    const diagnostics = {
      maker: false,
      node: false,
      nodeUnlocked: false,
    }

    // Test Maker
    try {
      const client = KaleidoClient.create({ baseUrl: MAKER_URL })
      await client.maker.listAssets()
      diagnostics.maker = true
      console.log('✅ Maker API: Accessible')
    } catch (error: any) {
      console.log('❌ Maker API: NOT accessible')
      console.log('   Error:', error.message)
    }

    // Test Node
    try {
      const client = KaleidoClient.create({
        baseUrl: MAKER_URL,
        nodeUrl: NODE_URL,
      })

      await client.rln.getNodeInfo()
      diagnostics.node = true
      diagnostics.nodeUnlocked = true
      console.log('✅ RGB Node: Accessible and unlocked')
    } catch (error: any) {
      if (error.message?.includes('401') || error.message?.includes('403')) {
        diagnostics.node = true
        diagnostics.nodeUnlocked = false
        console.log('⚠️  RGB Node: Accessible but LOCKED')
        console.log('   💡 Solution: Unlock the node with the password')
      } else {
        console.log('❌ RGB Node: NOT accessible')
        console.log('   Error:', error.message)
        console.log('   💡 Solution: Start the node on', NODE_URL)
      }
    }

    console.log('\n📋 Summary')
    console.log('========================')
    console.log('Maker API:', diagnostics.maker ? '✅' : '❌')
    console.log('RGB Node:', diagnostics.node ? '✅' : '❌')
    console.log('Node Unlocked:', diagnostics.nodeUnlocked ? '✅' : '❌')
    console.log('========================\n')

    // Diagnostics test always passes — it's informational only
    expect(true).toBe(true)
  })
})
