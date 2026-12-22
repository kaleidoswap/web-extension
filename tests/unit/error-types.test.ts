import { describe, expect, it } from 'vitest'
import {
  ProtocolError,
  ConnectionError,
  InsufficientBalanceError,
  CapabilityError,
  ConfigurationError,
  ValidationError,
  ErrorCode,
} from '@/protocols/types/base'
import { getErrorCode, getErrorMessage, isConnectionError } from '@/lib/error'

describe('error types', () => {
  describe('ProtocolError', () => {
    it('extends Error', () => {
      const err = new ProtocolError('test', 'RGB_LN')
      expect(err).toBeInstanceOf(Error)
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err.message).toBe('test')
      expect(err.protocol).toBe('RGB_LN')
      expect(err.name).toBe('ProtocolError')
    })
  })

  describe('ConnectionError', () => {
    it('extends ProtocolError with CONNECTION_ERROR code', () => {
      const err = new ConnectionError('Not connected', 'SPARK')
      expect(err).toBeInstanceOf(Error)
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err).toBeInstanceOf(ConnectionError)
      expect(err.code).toBe(ErrorCode.CONNECTION_ERROR)
      expect(err.protocol).toBe('SPARK')
      expect(err.name).toBe('ConnectionError')
    })
  })

  describe('InsufficientBalanceError', () => {
    it('extends ProtocolError with INSUFFICIENT_BALANCE code and details', () => {
      const err = new InsufficientBalanceError('Not enough BTC', 'RGB_LN', 100, 50)
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err.code).toBe(ErrorCode.INSUFFICIENT_BALANCE)
      expect(err.details).toEqual({ required: 100, available: 50 })
      expect(err.name).toBe('InsufficientBalanceError')
    })
  })

  describe('CapabilityError', () => {
    it('extends ProtocolError with NOT_SUPPORTED code', () => {
      const err = new CapabilityError('Swaps not supported', 'ARKADE')
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err.code).toBe(ErrorCode.NOT_SUPPORTED)
      expect(err.protocol).toBe('ARKADE')
      expect(err.name).toBe('CapabilityError')
    })
  })

  describe('ConfigurationError', () => {
    it('extends ProtocolError with NOT_CONFIGURED code', () => {
      const err = new ConfigurationError('Node not configured', 'RGB_LN')
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err.code).toBe(ErrorCode.NOT_CONFIGURED)
      expect(err.protocol).toBe('RGB_LN')
      expect(err.name).toBe('ConfigurationError')
    })
  })

  describe('ValidationError', () => {
    it('extends ProtocolError with VALIDATION_ERROR code', () => {
      const err = new ValidationError('backupPath is required', 'RGB_LN')
      expect(err).toBeInstanceOf(ProtocolError)
      expect(err.code).toBe(ErrorCode.VALIDATION_ERROR)
      expect(err.protocol).toBe('RGB_LN')
      expect(err.name).toBe('ValidationError')
    })
  })
})

describe('error utilities', () => {
  describe('getErrorMessage', () => {
    it('extracts message from Error instances', () => {
      expect(getErrorMessage(new Error('test'))).toBe('test')
    })

    it('returns string errors as-is', () => {
      expect(getErrorMessage('something went wrong')).toBe('something went wrong')
    })

    it('returns fallback for non-Error values', () => {
      expect(getErrorMessage(42)).toBe('An unexpected error occurred')
      expect(getErrorMessage(null)).toBe('An unexpected error occurred')
      expect(getErrorMessage(undefined)).toBe('An unexpected error occurred')
    })

    it('returns custom fallback when provided', () => {
      expect(getErrorMessage(null, 'custom fallback')).toBe('custom fallback')
    })
  })

  describe('getErrorCode', () => {
    it('returns code for ProtocolError subclasses', () => {
      expect(getErrorCode(new ConnectionError('test', 'SPARK'))).toBe('CONNECTION_ERROR')
      expect(getErrorCode(new CapabilityError('test', 'RGB_LN'))).toBe('NOT_SUPPORTED')
      expect(getErrorCode(new ConfigurationError('test', 'RGB_LN'))).toBe('NOT_CONFIGURED')
      expect(getErrorCode(new ValidationError('test', 'RGB_LN'))).toBe('VALIDATION_ERROR')
    })

    it('returns code from structured background errors', () => {
      expect(getErrorCode({ code: 'NOT_CONFIGURED' })).toBe('NOT_CONFIGURED')
    })

    it('returns undefined for plain Error', () => {
      expect(getErrorCode(new Error('test'))).toBeUndefined()
    })

    it('returns undefined for non-Error values', () => {
      expect(getErrorCode('string error')).toBeUndefined()
      expect(getErrorCode(null)).toBeUndefined()
    })
  })

  describe('isConnectionError', () => {
    it('returns true for ConnectionError', () => {
      expect(isConnectionError(new ConnectionError('Not connected', 'SPARK'))).toBe(true)
    })

    it('returns false for other ProtocolError subclasses', () => {
      expect(isConnectionError(new CapabilityError('test', 'RGB_LN'))).toBe(false)
      expect(isConnectionError(new ConfigurationError('test', 'RGB_LN'))).toBe(false)
      expect(isConnectionError(new ValidationError('test', 'RGB_LN'))).toBe(false)
    })

    it('returns false for plain Error', () => {
      expect(isConnectionError(new Error('test'))).toBe(false)
    })

    it('returns false for non-Error values', () => {
      expect(isConnectionError('Not connected')).toBe(false)
    })
  })
})
