import { describe, expect, it } from 'vitest'

import {
    getAccountIdForProtocol,
    isRgbAsset,
    isRgbAssetView,
    mapUnifiedToAssetView,
    mapUnifiedToWalletAsset,
} from '@/lib/assets/utils'
import type { UnifiedAsset } from '@/protocols/types/base'

describe('asset-utils', () => {
    it('does not classify Arkade assets as RGB assets', () => {
        const arkadeAsset: UnifiedAsset = {
            id: 'BTC',
            name: 'Bitcoin (Arkade)',
            ticker: 'BTC',
            precision: 8,
            protocol: 'ARKADE',
            layer: 'BTC_ARKADE',
            balance: {
                total: 8500,
                available: 8500,
                pending: 0,
                totalDisplay: '0.00008500',
                availableDisplay: '0.00008500',
            },
            capabilities: {
                canSend: true,
                canReceive: true,
                canSwap: false,
                supportsLightning: false,
                supportsOnchain: true,
            },
        }

        expect(isRgbAsset(arkadeAsset)).toBe(false)
    })

    it('preserves protocol metadata when mapping a unified asset into UI state', () => {
        const rgbAsset: UnifiedAsset = {
            id: 'rgb:asset-1',
            name: 'USDT',
            ticker: 'USDT',
            precision: 8,
            protocol: 'RGB_LN',
            layer: 'RGB_LN',
            balance: {
                total: 1200,
                available: 1000,
                pending: 200,
                locked: 50,
                totalDisplay: '12.00',
                availableDisplay: '10.00',
            },
            capabilities: {
                canSend: true,
                canReceive: true,
                canSwap: true,
                supportsLightning: true,
                supportsOnchain: true,
            },
        }

        expect(mapUnifiedToWalletAsset(rgbAsset)).toMatchObject({
            asset_id: 'rgb:asset-1',
            protocol: 'RGB_LN',
            layer: 'RGB_LN',
        })
    })

    it('preserves RGB-L1 detailed balance fields from wallet-engine assets', () => {
        const rgbL1Asset: UnifiedAsset = {
            id: 'rgb:asset-1',
            name: 'USDT',
            ticker: 'USDT',
            precision: 2,
            protocol: 'RGB_L1',
            layer: 'RGB_L1',
            balance: {
                total: 2500,
                available: 0,
                pending: 2500,
                settled: 0,
                future: 2500,
                spendable: 0,
                offchain_outbound: 0,
                offchain_inbound: 0,
                totalDisplay: '2500',
                availableDisplay: '0',
            } as UnifiedAsset['balance'],
            capabilities: {
                canSend: true,
                canReceive: true,
                canSwap: false,
                supportsLightning: false,
                supportsOnchain: true,
            },
        }

        const assetView = mapUnifiedToAssetView(rgbL1Asset)

        expect(getAccountIdForProtocol('RGB_L1')).toBe('RGB_L1')
        expect(assetView.accountId).toBe('RGB_L1')
        expect(isRgbAssetView(assetView)).toBe(true)
        expect(assetView.balance).toMatchObject({
            total: 2500,
            available: 0,
            pending: 2500,
            settled: 0,
            future: 2500,
            spendable: 0,
        })
    })

    it('uses a CFA name as its unit when the engine fell back to the contract ID', () => {
        const base = {
            id: 'rgb:_q8SR2vI-QjIU1CM',
            name: 'Trading Cards S1',
            ticker: 'rgb:_q',
            precision: 0,
            protocol: 'RGB_L1',
            layer: 'RGB_L1',
            balance: { total: 100, available: 100, pending: 0, totalDisplay: '100', availableDisplay: '100' },
            capabilities: { canSend: true, canReceive: true, canSwap: false, supportsLightning: false, supportsOnchain: true },
        } as unknown as UnifiedAsset
        expect(mapUnifiedToAssetView({ ...base, metadata: { schema: 'Cfa', collectible: true } }).ticker).toBe('Trading Cards S1')
        expect(mapUnifiedToAssetView(base).ticker).toBe('rgb:_q')
        expect(
            mapUnifiedToAssetView({ ...base, ticker: 'KALEI', metadata: { schema: 'Uda', collectible: true } }).ticker,
        ).toBe('KALEI')
    })

    it('labels Liquid Testnet USDt instead of showing an id prefix', () => {
        const id = 'b612eb46313a2cd6ebabd8b7a8eed5696e29898b87a43bff41c94f51acef9d73'
        const view = mapUnifiedToAssetView({
            id,
            name: 'Liquid asset',
            ticker: 'b612eb',
            precision: 8,
            protocol: 'LIQUID',
            layer: 'LIQUID_ASSET',
            balance: { total: 1, available: 1, pending: 0, totalDisplay: '0', availableDisplay: '0' },
            capabilities: {
                canSend: true,
                canReceive: true,
                canSwap: false,
                supportsLightning: false,
                supportsOnchain: true,
            },
        } as UnifiedAsset, 'testnet')
        expect(view.ticker).toBe('USDt')
        expect(view.name).toBe('Tether USD')
    })
})
