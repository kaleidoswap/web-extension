import { describe, expect, it, vi } from 'vitest'

vi.mock('@/protocols/spark/client-manager', () => ({
  sparkClientManager: {},
}))

import {
  normalizeFlashnetRewardsPayoutsResponse,
  normalizeFlashnetRewardsResponse,
} from '@/background/flashnet'

describe('flashnet rewards helpers', () => {
  it('normalizes rewards summary responses from the Flashnet API', () => {
    const summary = normalizeFlashnetRewardsResponse({
      pubkey: '02403372d6fe20c38ce9a43c30a2a0dae7a640702d2d408e638be66826d3661465',
      usdbBalance: { raw: '126805000000', display: '126805' },
      volumeUtcToday: { swapSats: 0, swapCount: 0 },
      rewardsBracket: 0,
      rewardsPercent: 3.5,
      estimatedSatsToday: 18334,
    }, 'fallback-pubkey')

    expect(summary).toEqual({
      pubkey: '02403372d6fe20c38ce9a43c30a2a0dae7a640702d2d408e638be66826d3661465',
      usdbBalanceRaw: '126805000000',
      usdbBalanceDisplay: '126805',
      volumeUtcTodaySwapSats: '0',
      volumeUtcTodaySwapCount: 0,
      rewardsBracket: 0,
      rewardsPercent: 3.5,
      estimatedSatsToday: '18334',
    })
  })

  it('normalizes payout history responses from the Flashnet API', () => {
    const payouts = normalizeFlashnetRewardsPayoutsResponse({
      pubkey: '02403372d6fe20c38ce9a43c30a2a0dae7a640702d2d408e638be66826d3661465',
      payouts: [
        {
          day: '2026-03-29T00:00:00.000Z',
          usdbBalance: { raw: 126805000000, display: 126805 },
          volume: { swapSats: 0 },
          rewardsBracket: 0,
          annualRewardsBps: 350,
          rewardsPayoutSats: 9167,
          endorsementsPayoutSats: 0,
          payoutSats: 9167,
          status: 'paid',
          txId: '019d3c41-a0cc-7a41-8c83-59c6d718d2a7',
          createdAt: '2026-03-30T01:00:00.075Z',
          paidAt: '2026-03-30T01:00:27.242Z',
        },
      ],
      pagination: { total: 75, limit: 5, offset: 0 },
    }, 'fallback-pubkey')

    expect(payouts).toEqual({
      pubkey: '02403372d6fe20c38ce9a43c30a2a0dae7a640702d2d408e638be66826d3661465',
      payouts: [
        {
          day: '2026-03-29T00:00:00.000Z',
          usdbBalanceRaw: '126805000000',
          usdbBalanceDisplay: '126805',
          volumeSwapSats: '0',
          rewardsBracket: 0,
          annualRewardsBps: 350,
          rewardsPayoutSats: '9167',
          endorsementsPayoutSats: '0',
          payoutSats: '9167',
          status: 'paid',
          txId: '019d3c41-a0cc-7a41-8c83-59c6d718d2a7',
          createdAt: '2026-03-30T01:00:00.075Z',
          paidAt: '2026-03-30T01:00:27.242Z',
        },
      ],
      pagination: {
        total: 75,
        limit: 5,
        offset: 0,
      },
    })
  })
})
