/**
 * PushTickFunction entry point (template.yaml `Handler: src/handlers/pushTick.handler`), invoked by an EventBridge
 * Scheduler schedule every 15 minutes (docs/push/decisions.md, decision 1). It has no HTTP route. Wiring:
 * ./container.ts (`createPushTick`). A failed tick throws, so the account-wide Lambda errors alarm counts it; it is
 * not retried (template.yaml), since the next tick carries on where it stopped.
 */

import type { TickReport } from '../application/push/RunPushTick.js'
import { createPushTick } from './container.js'

let ready: Promise<() => Promise<TickReport>> | undefined

export async function handler(): Promise<TickReport> {
  ready ??= createPushTick(process.env).catch((err: unknown) => {
    ready = undefined
    throw err
  })
  const report = await (await ready)()
  // One line per tick, counts only: what was rescheduled and sent, for the logs and the errors alarm.
  console.log(JSON.stringify({ tick: report }))
  // A user or reminder that failed did not stop the others; fail the run afterwards so the errors alarm sees it.
  const errors = report.reschedule.errors + (report.send?.errors ?? 0) + (report.announcements?.errors ?? 0)
  if (errors > 0) throw new Error(`push tick: ${errors} item(s) failed; see the log lines above`)
  return report
}
