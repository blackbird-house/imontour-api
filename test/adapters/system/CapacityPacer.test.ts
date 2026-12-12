import { describe, expect, it } from 'vitest'
import { CapacityPacer } from '../../../src/adapters/system/CapacityPacer.js'
import { sha256ReminderIds } from '../../../src/adapters/system/sha256ReminderIds.js'
import { FixedClock } from '../../helpers/fakePorts.js'

function pacer(deadlineMs = 45_000) {
  const clock = new FixedClock(new Date('2027-03-01T12:00:00Z'))
  const slept: number[] = []
  const p = new CapacityPacer({
    clock,
    readPerSecond: 2.5,
    writePerSecond: 2.5,
    deadline: new Date(clock.now().getTime() + deadlineMs),
    sleep: async (ms) => {
      slept.push(ms)
      clock.advance(ms)
    },
  })
  return { p, clock, slept }
}

describe('CapacityPacer', () => {
  it('goes on at once while under the rate', async () => {
    const { p, slept } = pacer()
    expect(await p.next()).toBe(true)
    p.record({ read: 0, write: 0 })
    expect(await p.next()).toBe(true)
    expect(slept).toEqual([])
  })

  it('waits until the average is back at the allowed rate', async () => {
    const { p, slept } = pacer()
    p.record({ read: 1, write: 5 }) // 5 writes at 2.5/s: allowed after 2 s
    expect(await p.next()).toBe(true)
    expect(slept).toEqual([2000])
  })

  it('refuses once the wait would reach the deadline, so the next tick carries on', async () => {
    const { p } = pacer(10_000)
    p.record({ read: 0, write: 25 }) // allowed after 10 s, the deadline
    expect(await p.next()).toBe(false)
  })
})

describe('sha256ReminderIds', () => {
  it('gives a stable 32-character id usable as apns-collapse-id', () => {
    const id = sha256ReminderIds.reminderId('install-1|trip-1|d-1|tripStart|2027-03-29')
    expect(id).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(sha256ReminderIds.reminderId('install-1|trip-1|d-1|tripStart|2027-03-29')).toBe(id)
    expect(sha256ReminderIds.reminderId('install-1|trip-1|d-1|tripStart|2027-03-30')).not.toBe(id)
  })
})
