import { expect, it } from 'vitest'
import type { ContextHealth } from '@/store/ui.types'
import { usageLabel } from './connection'

const health = (status: ContextHealth['status']): ContextHealth => ({
  status,
  latencyMs: 1,
  error: null,
  version: null,
  lastPingAt: 0,
  failures: 0,
})

it('calls only a cluster in use connected', () => {
  expect(usageLabel(true)).toMatchObject({ text: 'Connected' })
  expect(usageLabel(true).textClass).toContain('emerald')
  expect(usageLabel(true, health('slow')).text).toBe('Connected')
  expect(usageLabel(false)).toMatchObject({ text: 'Disconnected', textClass: 'text-destructive' })
  expect(usageLabel(false, health('ok')).text).toBe('Disconnected')
})

it('calls a cluster in use disconnected once its server stops answering', () => {
  expect(usageLabel(true, health('error')).text).toBe('Disconnected')
})
