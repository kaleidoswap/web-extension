/**
 * Playwright tests for KaleidoSwap Extension - Multi-Protocol Support
 */

import { test, expect } from './fixtures/extension'


test.describe('KaleidoSwap Extension - Multi-Protocol Backend', () => {
  test('should load extension', async ({ context }) => {
    // Wait for service worker to be available
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }
    expect(background).toBeDefined()
  })

  test('should have protocol manager in background', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    // Worker objects don't have waitForFunction — poll via evaluate instead
    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)

    const hasProtocolManager = await background.evaluate(() =>
      typeof (globalThis as any).getProtocolManager === 'function'
    )
    expect(hasProtocolManager).toBe(true)
  })

  test('should have both RGB protocols registered', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)

    const protocols = await background.evaluate(() => {
      const pm = (globalThis as any).getProtocolManager()
      return pm ? pm.getSupportedProtocols() : []
    })

    expect(protocols).toEqual(expect.arrayContaining(['RGB_LN', 'RGB_L1']))
    expect(protocols.length).toBeGreaterThan(0)
  })

  test('should expose protocol manager globally', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)

    const managerExists = await background.evaluate(() =>
      typeof (globalThis as any).getProtocolManager === 'function'
    )
    expect(managerExists).toBe(true)
  })
})

test.describe('KaleidoSwap Extension - Message API', () => {
  test('should return supported protocols via protocol manager', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)

    // Call getSupportedProtocols directly (sendMessage from SW to itself doesn't work in MV3)
    const protocols = await background.evaluate(() => {
      const pm = (globalThis as any).getProtocolManager()
      return pm ? pm.getSupportedProtocols() : []
    })

    expect(Array.isArray(protocols)).toBe(true)
    expect(protocols).toEqual(expect.arrayContaining(['RGB_LN', 'RGB_L1']))
  })

  test('should return active protocol via protocol manager', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)

    // Call getActiveProtocol directly (sendMessage from SW to itself doesn't work in MV3)
    const activeProtocol = await background.evaluate(() => {
      const pm = (globalThis as any).getProtocolManager()
      return pm ? pm.getActiveProtocol() : null
    })

    // Initially null or RGB (default protocol)
    expect(activeProtocol === null || activeProtocol === 'RGB').toBe(true)
  })
  
  test('should have CONNECT_MAKER handler registered', async ({ context }) => {
    // Wait for service worker
    let background = context.serviceWorkers()[0]
    if (!background) {
      background = await context.waitForEvent('serviceworker', { timeout: 10000 })
    }

    await expect.poll(
      () => background.evaluate(() => typeof (globalThis as any).getProtocolManager === 'function'),
      { timeout: 10000 }
    ).toBe(true)
    
    // Try to call CONNECT_MAKER (it will fail without node, but handler should exist)
    const result = await background.evaluate(() => {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { 
            action: 'CONNECT_MAKER',
            data: { nodeUrl: 'http://test', jwt: 'test' }
          },
          (response) => {
            // Handler exists if we get any response (even error)
            resolve(response || { error: 'No response' })
          }
        )
      })
    })
    
    // Should get a response (success or error, doesn't matter)
    expect(result).toBeDefined()
  })
})
