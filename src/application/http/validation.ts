import type { ValidationTargets } from 'hono'
import type { ZodError } from 'zod'
import { badRequest } from './errors.js'
import { NotFoundError } from '../../domain/shared/errors.js'

export type ValidationResult = { target: keyof ValidationTargets } & (
  | { success: true }
  | { success: false; error: ZodError }
)

export function validationHook(result: ValidationResult): void {
  if (result.success) return
  if (result.target === 'param') throw new NotFoundError()
  if (result.target === 'json' || result.target === 'form') throw result.error
  const issue = result.error.issues[0]
  const path = issue && issue.path.length > 0 ? issue.path.join('.') : result.target
  throw badRequest(`${path}: ${issue?.message ?? 'invalid'}`)
}
