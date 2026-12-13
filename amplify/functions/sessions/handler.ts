import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { extractAuthContext, requireRole } from '../../shared/auth';
import {
  DEFAULT_MAX_GPS_ACCURACY_METERS,
  DEFAULT_RADIUS_METERS,
  isValidCoordinates,
} from '../../shared/geo';
import { HttpError, jsonResponse, parseJsonBody } from '../../shared/http';
import { generateQrSecret, issueQrToken, QR_ROTATION_SECONDS } from '../../shared/qr';
import type { PublicSessionView, SessionRecord } from '../../shared/types';

export const DEFAULT_LIVENESS_THRESHOLD = 80;
export const DEFAULT_FACE_MATCH_THRESHOLD = 90;

export function toPublicSessionView(session: SessionRecord): PublicSessionView {
  return {
    sessionId: session.sessionId,
    teacherId: session.teacherId,
    teacherName: session.teacherName,
    title: session.title,
    status: session.status,
    centerLat: session.centerLat,
    centerLng: session.centerLng,
    radiusMeters: session.radiusMeters,
    maxGpsAccuracyMeters: session.maxGpsAccuracyMeters,
    livenessThreshold: session.livenessThreshold,
    faceMatchThreshold: session.faceMatchThreshold,
    headcountLimit: session.headcountLimit ?? null,
    attendanceCount: session.attendanceCount ?? 0,
    demoMode: session.demoMode,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
  };
}

export interface SessionsStore {
  createSession(session: SessionRecord): Promise<void>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  listSessionsByTeacher(teacherId: string): Promise<SessionRecord[]>;
  listActiveSessions(): Promise<SessionRecord[]>;
  endSession(sessionId: string, teacherId: string, endedAt: string): Promise<SessionRecord>;
  setDemoMode(sessionId: string, teacherId: string, demoMode: boolean): Promise<SessionRecord>;
  setHeadcountLimit(
    sessionId: string,
    teacherId: string,
    headcountLimit: number | null
  ): Promise<SessionRecord>;
}

export interface SessionsHandlerDeps {
  store: SessionsStore;
  now?: () => number;
  newId?: () => string;
  newQrSecret?: () => string;
}

interface StartSessionBody {
  title?: string;
  centerLat?: number;
  centerLng?: number;
  radiusMeters?: number;
  maxGpsAccuracyMeters?: number;
  livenessThreshold?: number;
  faceMatchThreshold?: number;
  headcountLimit?: number | null;
  demoMode?: boolean;
}

function parseOptionalHeadcount(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5000) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'headcountLimit must be a whole number between 1 and 5000, or null.'
    );
  }
  return value;
}

function parseBoundedNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string
): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be a number between ${min} and ${max}.`
    );
  }
  return value;
}

export function createSessionsHandler(deps: SessionsHandlerDeps): APIGatewayProxyHandlerV2 {
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => randomUUID());
  const newQrSecret = deps.newQrSecret ?? (() => generateQrSecret());

  return async (event: APIGatewayProxyEventV2) => {
    try {
      const auth = extractAuthContext(event);
      const method = event.requestContext.http.method.toUpperCase();
      const rawPath = event.rawPath;
      const sessionId = event.pathParameters?.sessionId;

      // GET /sessions/active (any authenticated teacher or student)
      if (method === 'GET' && rawPath === '/sessions/active') {
        const active = await deps.store.listActiveSessions();
        return jsonResponse(200, {
          sessions: active.map(toPublicSessionView),
        });
      }

      // Teacher-only routes below
      requireRole(auth, 'teacher');

      // POST /sessions -> start a new attendance session
      if (method === 'POST' && rawPath === '/sessions') {
        const parsed = parseJsonBody<StartSessionBody>(event.body);
        if (!parsed.ok) {
          throw new HttpError(400, 'INVALID_JSON', parsed.error);
        }

        const { title, centerLat, centerLng, demoMode } = parsed.data;
        if (!title || typeof title !== 'string' || title.trim().length < 2 || title.trim().length > 100) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'Session title must be between 2 and 100 characters.'
          );
        }

        const isDemoMode = Boolean(demoMode);
        if (!isDemoMode && !isValidCoordinates(centerLat, centerLng)) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'Valid teacher location (centerLat, centerLng) is required to start a session.'
          );
        }

        const resolvedLat = isValidCoordinates(centerLat, centerLng) ? (centerLat as number) : 0;
        const resolvedLng = isValidCoordinates(centerLat, centerLng) ? (centerLng as number) : 0;

        const radiusMeters = parseBoundedNumber(
          parsed.data.radiusMeters,
          DEFAULT_RADIUS_METERS,
          10,
          5000,
          'radiusMeters'
        );
        const maxGpsAccuracyMeters = parseBoundedNumber(
          parsed.data.maxGpsAccuracyMeters,
          DEFAULT_MAX_GPS_ACCURACY_METERS,
          5,
          1000,
          'maxGpsAccuracyMeters'
        );
        const livenessThreshold = parseBoundedNumber(
          parsed.data.livenessThreshold,
          DEFAULT_LIVENESS_THRESHOLD,
          1,
          100,
          'livenessThreshold'
        );
        const faceMatchThreshold = parseBoundedNumber(
          parsed.data.faceMatchThreshold,
          DEFAULT_FACE_MATCH_THRESHOLD,
          50,
          100,
          'faceMatchThreshold'
        );
        const headcountLimit = parseOptionalHeadcount(parsed.data.headcountLimit);

        const createdAtMs = now();
        const session: SessionRecord = {
          sessionId: newId(),
          teacherId: auth.userId,
          teacherEmail: auth.email,
          teacherName: auth.name,
          title: title.trim(),
          status: 'ACTIVE',
          centerLat: resolvedLat,
          centerLng: resolvedLng,
          radiusMeters,
          maxGpsAccuracyMeters,
          livenessThreshold,
          faceMatchThreshold,
          headcountLimit,
          attendanceCount: 0,
          demoMode: isDemoMode,
          qrSecret: newQrSecret(),
          startedAt: new Date(createdAtMs).toISOString(),
          endedAt: null,
        };

        await deps.store.createSession(session);
        const qr = issueQrToken(session.sessionId, session.qrSecret, createdAtMs, QR_ROTATION_SECONDS);

        return jsonResponse(201, {
          session: toPublicSessionView(session),
          qr,
        });
      }

      // GET /sessions -> list teacher's sessions
      if (method === 'GET' && rawPath === '/sessions') {
        const sessions = await deps.store.listSessionsByTeacher(auth.userId);
        return jsonResponse(200, {
          sessions: sessions.map(toPublicSessionView),
        });
      }

      // GET /sessions/{sessionId}/qr -> issue current 15s rotating QR token
      if (method === 'GET' && sessionId && rawPath.endsWith('/qr')) {
        const session = await deps.store.getSession(sessionId);
        if (!session) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Session not found.');
        }
        if (session.teacherId !== auth.userId) {
          throw new HttpError(403, 'FORBIDDEN_SESSION_OWNER', 'Only the session teacher can display its QR.');
        }
        if (session.status !== 'ACTIVE') {
          throw new HttpError(400, 'SESSION_ENDED', 'Cannot issue QR code for an ended session.');
        }
        const qr = issueQrToken(session.sessionId, session.qrSecret, now(), QR_ROTATION_SECONDS);
        return jsonResponse(200, {
          session: toPublicSessionView(session),
          qr,
        });
      }

      // POST /sessions/{sessionId}/end -> end active session
      if (method === 'POST' && sessionId && rawPath.endsWith('/end')) {
        const session = await deps.store.getSession(sessionId);
        if (!session) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Session not found.');
        }
        if (session.teacherId !== auth.userId) {
          throw new HttpError(403, 'FORBIDDEN_SESSION_OWNER', 'Only the session teacher can end this session.');
        }
        if (session.status === 'ENDED') {
          return jsonResponse(200, { session: toPublicSessionView(session) });
        }
        const updated = await deps.store.endSession(
          sessionId,
          auth.userId,
          new Date(now()).toISOString()
        );
        return jsonResponse(200, { session: toPublicSessionView(updated) });
      }

      // PATCH /sessions/{sessionId}/demo-mode -> teacher toggles demo mode (skips location check)
      if (method === 'PATCH' && sessionId && rawPath.endsWith('/demo-mode')) {
        const parsed = parseJsonBody<{ demoMode?: boolean }>(event.body);
        if (!parsed.ok || typeof parsed.data.demoMode !== 'boolean') {
          throw new HttpError(400, 'VALIDATION_ERROR', 'demoMode (boolean) is required.');
        }
        const session = await deps.store.getSession(sessionId);
        if (!session) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Session not found.');
        }
        if (session.teacherId !== auth.userId) {
          throw new HttpError(403, 'FORBIDDEN_SESSION_OWNER', 'Only the session teacher can toggle demo mode.');
        }
        if (session.status !== 'ACTIVE') {
          throw new HttpError(400, 'SESSION_ENDED', 'Cannot change demo mode on an ended session.');
        }
        const updated = await deps.store.setDemoMode(sessionId, auth.userId, parsed.data.demoMode);
        return jsonResponse(200, { session: toPublicSessionView(updated) });
      }

      // PATCH /sessions/{sessionId}/headcount -> teacher sets or clears session headcount cap
      if (method === 'PATCH' && sessionId && rawPath.endsWith('/headcount')) {
        const parsed = parseJsonBody<{ headcountLimit?: number | null }>(event.body);
        if (!parsed.ok) {
          throw new HttpError(400, 'INVALID_JSON', parsed.error);
        }
        const headcountLimit = parseOptionalHeadcount(parsed.data.headcountLimit);
        const session = await deps.store.getSession(sessionId);
        if (!session) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Session not found.');
        }
        if (session.teacherId !== auth.userId) {
          throw new HttpError(403, 'FORBIDDEN_SESSION_OWNER', 'Only the session teacher can update headcount.');
        }
        if (session.status !== 'ACTIVE') {
          throw new HttpError(400, 'SESSION_ENDED', 'Cannot change headcount on an ended session.');
        }
        const currentCount = session.attendanceCount ?? 0;
        if (headcountLimit !== null && headcountLimit < currentCount) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            `Headcount limit (${headcountLimit}) cannot be lower than current attendance (${currentCount}).`
          );
        }
        const updated = await deps.store.setHeadcountLimit(sessionId, auth.userId, headcountLimit);
        return jsonResponse(200, { session: toPublicSessionView(updated) });
      }

      throw new HttpError(404, 'ROUTE_NOT_FOUND', `Unsupported route: ${method} ${rawPath}`);
    } catch (error) {
      if (error instanceof HttpError) {
        return jsonResponse(error.statusCode, {
          code: error.code,
          message: error.message,
          details: error.details,
        });
      }
      console.error('Unexpected error in sessions handler:', error);
      return jsonResponse(500, {
        code: 'INTERNAL_ERROR',
        message: 'Session request failed.',
      });
    }
  };
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const SESSIONS_TABLE = process.env.SESSIONS_TABLE_NAME ?? '';

export const handler = createSessionsHandler({
  store: {
    async createSession(session) {
      await ddb.send(
        new PutCommand({
          TableName: SESSIONS_TABLE,
          Item: session,
          ConditionExpression: 'attribute_not_exists(sessionId)',
        })
      );
    },
    async getSession(sessionId) {
      const res = await ddb.send(
        new GetCommand({
          TableName: SESSIONS_TABLE,
          Key: { sessionId },
        })
      );
      return (res.Item as SessionRecord | undefined) ?? null;
    },
    async listSessionsByTeacher(teacherId) {
      const res = await ddb.send(
        new QueryCommand({
          TableName: SESSIONS_TABLE,
          IndexName: 'ByTeacherStartedAt',
          KeyConditionExpression: 'teacherId = :tid',
          ExpressionAttributeValues: { ':tid': teacherId },
          ScanIndexForward: false,
          Limit: 50,
        })
      );
      return (res.Items as SessionRecord[] | undefined) ?? [];
    },
    async listActiveSessions() {
      const res = await ddb.send(
        new QueryCommand({
          TableName: SESSIONS_TABLE,
          IndexName: 'ByStatusStartedAt',
          KeyConditionExpression: '#st = :active',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: { ':active': 'ACTIVE' },
          ScanIndexForward: false,
          Limit: 25,
        })
      );
      return (res.Items as SessionRecord[] | undefined) ?? [];
    },
    async endSession(sessionId, teacherId, endedAt) {
      const res = await ddb.send(
        new UpdateCommand({
          TableName: SESSIONS_TABLE,
          Key: { sessionId },
          UpdateExpression: 'SET #st = :ended, endedAt = :endedAt',
          ConditionExpression: 'teacherId = :tid',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':ended': 'ENDED',
            ':endedAt': endedAt,
            ':tid': teacherId,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as SessionRecord;
    },
    async setDemoMode(sessionId, teacherId, demoMode) {
      const res = await ddb.send(
        new UpdateCommand({
          TableName: SESSIONS_TABLE,
          Key: { sessionId },
          UpdateExpression: 'SET demoMode = :dm',
          ConditionExpression: 'teacherId = :tid',
          ExpressionAttributeValues: {
            ':dm': demoMode,
            ':tid': teacherId,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as SessionRecord;
    },
    async setHeadcountLimit(sessionId, teacherId, headcountLimit) {
      const res = await ddb.send(
        new UpdateCommand({
          TableName: SESSIONS_TABLE,
          Key: { sessionId },
          UpdateExpression: 'SET headcountLimit = :hl',
          ConditionExpression: 'teacherId = :tid',
          ExpressionAttributeValues: {
            ':hl': headcountLimit,
            ':tid': teacherId,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as SessionRecord;
    },
  },
});
