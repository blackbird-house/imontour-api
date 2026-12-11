/**
 * Zod with `.openapi()` metadata (@asteasolutions/zod-to-openapi, the library the Phase 1 app used underneath).
 * Every contract schema imports `z` from here, so the extension is in place before any schema is built.
 */

import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'

extendZodWithOpenApi(z)

export { z }
