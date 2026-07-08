/** Unit tests for pure helpers in session.ts (effort -> thinking-token mapping). */
import { test, expect, describe } from 'bun:test'
import { effortToTokens, EFFORT_TOKENS } from '../src/session'

describe('effortToTokens', () => {
  test('maps each known tier to its documented budget', () => {
    expect(effortToTokens('low')).toBe(4000)
    expect(effortToTokens('medium')).toBe(12000)
    expect(effortToTokens('high')).toBe(32000)
    expect(effortToTokens('xhigh')).toBe(60000)
  })

  test('falls back to medium for an unknown level', () => {
    expect(effortToTokens('bogus')).toBe(EFFORT_TOKENS.medium)
  })
})
