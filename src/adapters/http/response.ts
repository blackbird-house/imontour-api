/**
 * Response builders for API Gateway HTTP API (payload format 2.0, structured result).
 */

import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda'

export type HttpHeaders = Record<string, string>

export type HttpResponse = APIGatewayProxyStructuredResultV2 & { statusCode: number; headers?: HttpHeaders }

/** A JSON response. Header names are lowercase. */
export function json(statusCode: number, body: unknown, headers: HttpHeaders = {}): HttpResponse {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }
}

/** An empty response, 204 by default. */
export function noContent(headers: HttpHeaders = {}, statusCode = 204): HttpResponse {
  return { statusCode, headers: { ...headers } }
}

/** Returns the response with these headers added (overriding ones of the same name). */
export function withHeaders(res: HttpResponse, headers: HttpHeaders): HttpResponse {
  return { ...res, headers: { ...res.headers, ...headers } }
}
