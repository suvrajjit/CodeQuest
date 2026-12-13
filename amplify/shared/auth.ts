import type { APIGatewayProxyEventV2, APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { HttpError } from './http';

export type UserRole = 'teacher' | 'student';

export interface AuthContext {
  userId: string;
  email: string;
  name: string;
  groups: string[];
  role: UserRole;
}

type JwtClaims = Record<string, unknown>;

interface EventWithAuthorizer {
  requestContext?: {
    authorizer?: {
      jwt?: {
        claims?: JwtClaims;
      };
    };
  };
}

/**
 * Parses Cognito groups from API Gateway HTTP API v2 JWT claims.
 * API Gateway v2 may pass `cognito:groups` as an array, a JSON string,
 * or a bracketed space/comma-delimited string like "[students]".
 */
export function parseCognitoGroups(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') {
    return [];
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      // Fall back to stripping brackets from space/comma-separated Cognito string format.
    }
    return trimmed
      .slice(1, -1)
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmed
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Extracts and validates the authenticated user and Cognito group role from JWT claims.
 * Never trusts client-supplied headers or body fields for identity or role.
 */
export function extractAuthContext(
  event: APIGatewayProxyEventV2 | APIGatewayProxyEventV2WithJWTAuthorizer | EventWithAuthorizer
): AuthContext {
  const reqCtx = event.requestContext as EventWithAuthorizer['requestContext'];
  const claims = reqCtx?.authorizer?.jwt?.claims;
  if (!claims) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Missing verified authentication claims.');
  }

  const userId = typeof claims.sub === 'string' ? claims.sub : '';
  if (!userId) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Token is missing subject (sub) claim.');
  }

  const email = typeof claims.email === 'string' ? claims.email : '';
  const name =
    typeof claims.name === 'string' && claims.name.trim()
      ? claims.name.trim()
      : email || userId;
  const groups = parseCognitoGroups(claims['cognito:groups']);

  if (groups.includes('teachers')) {
    return { userId, email, name, groups, role: 'teacher' };
  }
  if (groups.includes('students')) {
    return { userId, email, name, groups, role: 'student' };
  }

  throw new HttpError(
    403,
    'FORBIDDEN_NO_GROUP',
    'Your account is not assigned to the teachers or students group.'
  );
}

export function requireRole(auth: AuthContext, requiredRole: UserRole): void {
  if (requiredRole === 'teacher' && !auth.groups.includes('teachers')) {
    throw new HttpError(403, 'FORBIDDEN_ROLE', 'Teacher group membership is required for this action.');
  }
  if (requiredRole === 'student' && !auth.groups.includes('students')) {
    throw new HttpError(403, 'FORBIDDEN_ROLE', 'Student group membership is required for this action.');
  }
}
