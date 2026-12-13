import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

const DEFAULT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function jsonResponse(
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      ...DEFAULT_HEADERS,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

export function textResponse(
  statusCode: number,
  body: string,
  contentType: string,
  extraHeaders?: Record<string, string>
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
    body,
  };
}

export function parseJsonBody<T>(rawBody: string | undefined): { ok: true; data: T } | { ok: false; error: string } {
  if (!rawBody) {
    return { ok: false, error: 'Request body is required.' };
  }
  try {
    return { ok: true, data: JSON.parse(rawBody) as T };
  } catch {
    return { ok: false, error: 'Request body must be valid JSON.' };
  }
}

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
