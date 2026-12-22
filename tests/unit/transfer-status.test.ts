import { describe, expect, it } from 'vitest'

import {
  getInvoiceFailureLabel,
  getInvoiceStatusToneClass,
  isInvoiceTerminalStatus,
  normalizeInvoiceLifecycleStatus,
  normalizePaymentLifecycleStatus,
  normalizePaymentSummaryStatus,
  normalizeTransferSummaryStatus,
  normalizeUnifiedTransactionSummaryStatus,
} from '@/lib/transfers/status'

describe('transfer-status', () => {
  it('normalizes invoice lifecycle states case-insensitively', () => {
    expect(normalizeInvoiceLifecycleStatus('Succeeded')).toBe('succeeded')
    expect(normalizeInvoiceLifecycleStatus('expired')).toBe('expired')
    expect(normalizeInvoiceLifecycleStatus('Pending')).toBe('pending')
    expect(normalizeInvoiceLifecycleStatus(null)).toBeNull()
  })

  it('detects terminal invoice states and derives failure labels', () => {
    expect(isInvoiceTerminalStatus('Failed')).toBe(true)
    expect(isInvoiceTerminalStatus('Expired')).toBe(true)
    expect(isInvoiceTerminalStatus('Pending')).toBe(false)
    expect(getInvoiceFailureLabel('Expired')).toBe('expired')
    expect(getInvoiceFailureLabel('Failed')).toBe('failed')
  })

  it('maps invoice states to the expected tone classes', () => {
    expect(getInvoiceStatusToneClass('pending')).toBe('text-warning')
    expect(getInvoiceStatusToneClass('Succeeded')).toBe('text-primary')
    expect(getInvoiceStatusToneClass('Failed')).toBe('text-danger')
    expect(getInvoiceStatusToneClass('Expired')).toBe('text-danger')
  })

  it('normalizes payment lifecycle and summary statuses', () => {
    expect(normalizePaymentLifecycleStatus('Completed')).toBe('confirmed')
    expect(normalizePaymentLifecycleStatus('failed')).toBe('failed')
    expect(normalizePaymentLifecycleStatus('pending')).toBe('pending')
    expect(normalizePaymentLifecycleStatus('unknown')).toBe('unknown')
    expect(normalizePaymentSummaryStatus('unknown')).toBe('pending')
    expect(normalizePaymentSummaryStatus('Succeeded')).toBe('confirmed')
    expect(normalizePaymentSummaryStatus('cancelled')).toBe('failed')
  })

  it('normalizes transfer and unified transaction summary statuses', () => {
    expect(normalizeTransferSummaryStatus('Settled')).toBe('confirmed')
    expect(normalizeTransferSummaryStatus('WaitingCounterparty')).toBe('pending')
    expect(normalizeTransferSummaryStatus('Failed')).toBe('failed')
    expect(normalizeUnifiedTransactionSummaryStatus('confirmed')).toBe('confirmed')
    expect(normalizeUnifiedTransactionSummaryStatus('cancelled')).toBe('failed')
  })
})
