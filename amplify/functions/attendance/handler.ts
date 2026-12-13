import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { extractAuthContext, requireRole } from '../../shared/auth';
import { validateCheckInLocation } from '../../shared/geo';
import { HttpError, jsonResponse, parseJsonBody, textResponse } from '../../shared/http';
import { verifyQrToken } from '../../shared/qr';
import {
  createRekognitionService,
  decodeBase64Image,
  type RekognitionService,
} from '../../shared/rekognition';
import type {
  AttendanceRecord,
  CheckInRuleOutcome,
  LivenessSessionRecord,
  SessionRecord,
  UserProfileRecord,
} from '../../shared/types';

export interface AttendanceStore {
  getSession(sessionId: string): Promise<SessionRecord | null>;
  getUser(userId: string): Promise<UserProfileRecord | null>;
  findUserByEmail(email: string): Promise<UserProfileRecord | null>;
  getAttendance(sessionId: string, studentId: string): Promise<AttendanceRecord | null>;
  recordAttendanceAtomic(
    record: AttendanceRecord
  ): Promise<'OK' | 'DUPLICATE' | 'HEADCOUNT_REACHED'>;
  revokeAttendanceAtomic(sessionId: string, studentId: string): Promise<boolean>;
  listAttendanceForSession(sessionId: string): Promise<AttendanceRecord[]>;
  listAttendanceForStudent(studentId: string): Promise<AttendanceRecord[]>;
  claimCheckInLiveness(params: {
    livenessSessionId: string;
    userId: string;
    sessionId: string;
    usedAt: string;
  }): Promise<LivenessSessionRecord | null>;
}

export interface AttendanceHandlerDeps {
  store: AttendanceStore;
  rekognition: Pick<RekognitionService, 'verifyDetectFacesChallenge' | 'searchMatchingFace'>;
  collectionId: string;
  now?: () => number;
}

interface CheckInBody {
  qrToken?: string;
  lat?: number;
  lng?: number;
  accuracyMeters?: number;
  livenessSessionId?: string;
  imageBase64?: string;
}

interface ManualMarkBody {
  studentEmail?: string;
  studentName?: string;
  reason?: string;
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Prevent CSV formula injection in spreadsheet tools.
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function formatAttendanceCsv(records: AttendanceRecord[]): string {
  const headers = [
    'sessionId',
    'sessionTitle',
    'studentId',
    'studentName',
    'studentEmail',
    'checkInType',
    'checkedInAt',
    'distanceMeters',
    'gpsAccuracyMeters',
    'demoModeUsed',
    'livenessConfidence',
    'faceSimilarity',
    'manualReason',
    'markedByTeacherId',
  ];
  const rows = records.map((r) =>
    [
      r.sessionId,
      r.sessionTitle,
      r.studentId,
      r.studentName,
      r.studentEmail,
      r.checkInType,
      r.checkedInAt,
      r.distanceMeters,
      r.gpsAccuracyMeters,
      r.demoModeUsed,
      r.livenessConfidence,
      r.faceSimilarity,
      r.manualReason,
      r.markedByTeacherId,
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [headers.join(','), ...rows].join('\r\n');
}

export function createAttendanceHandler(deps: AttendanceHandlerDeps): APIGatewayProxyHandlerV2 {
  const now = deps.now ?? (() => Date.now());

  return async (event: APIGatewayProxyEventV2) => {
    try {
      const auth = extractAuthContext(event);
      const method = event.requestContext.http.method.toUpperCase();
      const rawPath = event.rawPath;
      const sessionId = event.pathParameters?.sessionId;

      // GET /students/me/attendance
      if (method === 'GET' && rawPath === '/students/me/attendance') {
        requireRole(auth, 'student');
        const records = await deps.store.listAttendanceForStudent(auth.userId);
        return jsonResponse(200, { records });
      }

      // POST /sessions/{sessionId}/checkin (Student check-in evaluating Rules 1-6)
      if (method === 'POST' && sessionId && rawPath.endsWith('/checkin')) {
        requireRole(auth, 'student');
        const parsed = parseJsonBody<CheckInBody>(event.body);
        if (!parsed.ok) {
          throw new HttpError(400, 'INVALID_JSON', parsed.error);
        }

        const session = await deps.store.getSession(sessionId);
        if (!session) {
          throw new HttpError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
        }

        const nowMs = now();
        const rules: CheckInRuleOutcome[] = [];

        // Rule 1: Session is active
        const sessionActive = session.status === 'ACTIVE';
        rules.push({
          rule: 'SESSION_ACTIVE',
          passed: sessionActive,
          reason: sessionActive
            ? 'Session is active.'
            : 'This attendance session has already ended.',
        });

        // Rule 2: QR token is current and unexpired
        const qrResult = verifyQrToken({
          token: parsed.data.qrToken ?? '',
          sessionId: session.sessionId,
          secret: session.qrSecret,
          nowMs,
        });
        rules.push({
          rule: 'QR_VALID',
          passed: qrResult.valid,
          reason: qrResult.reason,
        });

        // Rule 3: Location within radius (or skipped when teacher enabled Demo Mode)
        const locResult = validateCheckInLocation({
          demoMode: session.demoMode,
          centerLat: session.centerLat,
          centerLng: session.centerLng,
          radiusMeters: session.radiusMeters,
          maxGpsAccuracyMeters: session.maxGpsAccuracyMeters,
          studentLat: parsed.data.lat,
          studentLng: parsed.data.lng,
          accuracyMeters: parsed.data.accuracyMeters,
        });
        rules.push({
          rule: 'LOCATION_WITHIN_RADIUS',
          passed: locResult.passed,
          skipped: locResult.skippedDemoMode,
          reason: locResult.reason,
        });

        // Rule 6 (pre-check): Only one check-in per student per session
        const existing = await deps.store.getAttendance(session.sessionId, auth.userId);
        const isUnique = !existing;
        rules.push({
          rule: 'UNIQUE_CHECKIN',
          passed: isUnique,
          reason: isUnique
            ? 'No prior check-in found for this session.'
            : `Already checked in at ${existing.checkedInAt}.`,
        });

        // Rule 7 (pre-check): Session headcount limit (anti-buddy attendance cap)
        const currentCount = session.attendanceCount ?? 0;
        const hasHeadcountRoom =
          session.headcountLimit === null ||
          session.headcountLimit === undefined ||
          currentCount < session.headcountLimit;
        rules.push({
          rule: 'HEADCOUNT_AVAILABLE',
          passed: hasHeadcountRoom,
          skipped: session.headcountLimit === null || session.headcountLimit === undefined,
          reason:
            session.headcountLimit === null || session.headcountLimit === undefined
              ? 'No headcount limit set for this session.'
              : hasHeadcountRoom
                ? `Headcount available (${currentCount}/${session.headcountLimit}).`
                : `Session headcount limit (${session.headcountLimit}) has been reached.`,
        });

        // Stop before consuming single-use liveness or calling Rekognition if pre-checks failed.
        if (!sessionActive || !qrResult.valid || !locResult.passed || !isUnique || !hasHeadcountRoom) {
          rules.push(
            {
              rule: 'LIVENESS_PASSED',
              passed: false,
              skipped: true,
              reason: 'Liveness check not evaluated because an earlier check failed.',
            },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              skipped: true,
              reason: 'Face match not evaluated because an earlier check failed.',
            }
          );

          const failedReasons = rules.filter((r) => !r.passed && !r.skipped).map((r) => r.reason);
          const failureCode = !isUnique
            ? 'DUPLICATE_CHECKIN'
            : !hasHeadcountRoom
              ? 'HEADCOUNT_REACHED'
              : 'CHECKIN_RULES_FAILED';
          return jsonResponse(!isUnique || !hasHeadcountRoom ? 409 : 400, {
            checkedIn: false,
            code: failureCode,
            message: failedReasons[0] ?? 'Check-in failed.',
            rules,
          });
        }

        // Verify student has enrolled their face before claiming liveness session
        const user = await deps.store.getUser(auth.userId);
        if (!user?.consentGivenAt || !user?.faceId) {
          rules.push(
            {
              rule: 'NO_REENROL_COOLDOWN',
              passed: false,
              skipped: true,
              reason: 'Skipped because face enrolment is incomplete.',
            },
            {
              rule: 'LIVENESS_PASSED',
              passed: false,
              skipped: true,
              reason: 'Skipped because face enrolment is incomplete.',
            },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              reason: 'You have not enrolled your face yet. Give consent and enrol first.',
            }
          );
          return jsonResponse(400, {
            checkedIn: false,
            code: 'NOT_ENROLLED',
            message: 'You have not enrolled your face yet. Give consent and enrol first.',
            rules,
          });
        }

        // Cooldown rule: block QR check-in for 20 minutes after re-enrolment
        const cooldownMs = user.qrCooldownUntil ? Date.parse(user.qrCooldownUntil) : 0;
        if (cooldownMs && nowMs < cooldownMs) {
          const remainingSec = Math.ceil((cooldownMs - nowMs) / 1000);
          const mins = Math.floor(remainingSec / 60);
          const secs = remainingSec % 60;
          const reason = `QR scan is blocked for 20 minutes after re-enrolling your face (${mins}m ${secs}s remaining).`;
          rules.push(
            {
              rule: 'NO_REENROL_COOLDOWN',
              passed: false,
              reason,
            },
            {
              rule: 'LIVENESS_PASSED',
              passed: false,
              skipped: true,
              reason: 'Skipped during 20-minute post-re-enrolment cooldown.',
            },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              skipped: true,
              reason: 'Skipped during 20-minute post-re-enrolment cooldown.',
            }
          );
          return jsonResponse(403, {
            checkedIn: false,
            code: 'REENROL_COOLDOWN_ACTIVE',
            message: reason,
            rules,
          });
        }

        rules.push({
          rule: 'NO_REENROL_COOLDOWN',
          passed: true,
          reason: 'No post-re-enrolment cooldown active.',
        });

        // Rule 4: Single-use challenge session owned by this user & session, verified server-side
        const livenessSessionId = parsed.data.livenessSessionId ?? '';
        const imageBase64 = parsed.data.imageBase64 ?? '';
        if (!livenessSessionId || !imageBase64) {
          rules.push(
            {
              rule: 'LIVENESS_PASSED',
              passed: false,
              reason: 'livenessSessionId and live camera image are required.',
            },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              skipped: true,
              reason: 'Skipped because live face check did not run.',
            }
          );
          return jsonResponse(400, {
            checkedIn: false,
            code: 'LIVENESS_MISSING',
            message: 'livenessSessionId and live camera image are required.',
            rules,
          });
        }

        let imageBytes: Uint8Array;
        try {
          imageBytes = decodeBase64Image(imageBase64);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Invalid camera image.';
          rules.push(
            { rule: 'LIVENESS_PASSED', passed: false, reason: msg },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              skipped: true,
              reason: 'Skipped because camera image was invalid.',
            }
          );
          return jsonResponse(400, {
            checkedIn: false,
            code: 'INVALID_IMAGE',
            message: msg,
            rules,
          });
        }

        const claimed = await deps.store.claimCheckInLiveness({
          livenessSessionId,
          userId: auth.userId,
          sessionId: session.sessionId,
          usedAt: new Date(nowMs).toISOString(),
        });

        if (!claimed) {
          rules.push(
            {
              rule: 'LIVENESS_PASSED',
              passed: false,
              reason:
                'Verification session is invalid, already used, belongs to another user, or belongs to a different session.',
            },
            {
              rule: 'FACE_MATCHED',
              passed: false,
              skipped: true,
              reason: 'Skipped because verification session claim failed.',
            }
          );
          return jsonResponse(403, {
            checkedIn: false,
            code: 'LIVENESS_SESSION_INVALID',
            message:
              'Verification session is invalid, already used, belongs to another user, or belongs to a different session.',
            rules,
          });
        }

        const liveness = await deps.rekognition.verifyDetectFacesChallenge(
          claimed.challenge,
          imageBytes,
          session.livenessThreshold
        );
        rules.push({
          rule: 'LIVENESS_PASSED',
          passed: liveness.passed,
          reason: liveness.reason,
        });

        if (!liveness.passed || !liveness.referenceImageBytes) {
          rules.push({
            rule: 'FACE_MATCHED',
            passed: false,
            skipped: true,
            reason: 'Skipped because liveness verification failed.',
          });
          return jsonResponse(400, {
            checkedIn: false,
            code: 'LIVENESS_FAILED',
            message: liveness.reason,
            rules,
          });
        }

        // Rule 5: SearchFacesByImage matches the logged-in student's enrolled faceId
        const collectionId = user.collectionId || deps.collectionId;
        const faceMatch = await deps.rekognition.searchMatchingFace(
          collectionId,
          user.faceId,
          liveness.referenceImageBytes,
          session.faceMatchThreshold
        );
        rules.push({
          rule: 'FACE_MATCHED',
          passed: faceMatch.matched,
          reason: faceMatch.reason,
        });

        if (!faceMatch.matched) {
          return jsonResponse(403, {
            checkedIn: false,
            code: 'FACE_MISMATCH',
            message: faceMatch.reason,
            rules,
          });
        }

        // Atomic write with ConditionExpression enforcing Rule 6 under concurrency
        const record: AttendanceRecord = {
          sessionId: session.sessionId,
          studentId: auth.userId,
          studentEmail: auth.email,
          studentName: user.name || auth.name,
          sessionTitle: session.title,
          checkInType: 'BIOMETRIC',
          checkedInAt: new Date(nowMs).toISOString(),
          distanceMeters: locResult.distanceMeters,
          gpsAccuracyMeters: locResult.accuracyMeters,
          demoModeUsed: session.demoMode,
          livenessConfidence: liveness.confidence,
          faceSimilarity: faceMatch.similarity,
          manualReason: null,
          markedByTeacherId: null,
        };

        const outcome = await deps.store.recordAttendanceAtomic(record);
        if (outcome === 'DUPLICATE') {
          const uniqueRuleIdx = rules.findIndex((r) => r.rule === 'UNIQUE_CHECKIN');
          if (uniqueRuleIdx >= 0) {
            rules[uniqueRuleIdx] = {
              rule: 'UNIQUE_CHECKIN',
              passed: false,
              reason: 'Already checked in for this session.',
            };
          }
          return jsonResponse(409, {
            checkedIn: false,
            code: 'DUPLICATE_CHECKIN',
            message: 'You have already checked in for this session.',
            rules,
          });
        }
        if (outcome === 'HEADCOUNT_REACHED') {
          const hcIdx = rules.findIndex((r) => r.rule === 'HEADCOUNT_AVAILABLE');
          if (hcIdx >= 0) {
            rules[hcIdx] = {
              rule: 'HEADCOUNT_AVAILABLE',
              passed: false,
              reason: `Session headcount limit (${session.headcountLimit}) has been reached.`,
            };
          }
          return jsonResponse(409, {
            checkedIn: false,
            code: 'HEADCOUNT_REACHED',
            message: `Session headcount limit (${session.headcountLimit}) has been reached.`,
            rules,
          });
        }

        return jsonResponse(201, {
          checkedIn: true,
          record,
          rules,
        });
      }

      // Teacher-only routes below
      requireRole(auth, 'teacher');

      if (!sessionId) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'sessionId is required.');
      }

      const session = await deps.store.getSession(sessionId);
      if (!session) {
        throw new HttpError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
      }
      if (session.teacherId !== auth.userId) {
        throw new HttpError(
          403,
          'FORBIDDEN_SESSION_OWNER',
          'Only the teacher who created this session can access its attendance.'
        );
      }

      // GET /sessions/{sessionId}/attendance
      if (method === 'GET' && rawPath.endsWith('/attendance')) {
        const records = await deps.store.listAttendanceForSession(sessionId);
        return jsonResponse(200, { records });
      }

      // POST /sessions/{sessionId}/manual
      if (method === 'POST' && rawPath.endsWith('/manual')) {
        const parsed = parseJsonBody<ManualMarkBody>(event.body);
        if (!parsed.ok) {
          throw new HttpError(400, 'INVALID_JSON', parsed.error);
        }

        const email = parsed.data.studentEmail?.trim().toLowerCase() ?? '';
        const reason = parsed.data.reason?.trim() ?? '';
        if (!email || !email.includes('@')) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'A valid studentEmail is required.');
        }
        if (reason.length < 3 || reason.length > 300) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'A manual attendance reason (3–300 characters) is required.'
          );
        }

        const studentProfile = await deps.store.findUserByEmail(email);
        const studentId = studentProfile?.userId ?? `manual:${email}`;
        const studentName =
          parsed.data.studentName?.trim() || studentProfile?.name || email;

        const record: AttendanceRecord = {
          sessionId: session.sessionId,
          studentId,
          studentEmail: email,
          studentName,
          sessionTitle: session.title,
          checkInType: 'MANUAL',
          checkedInAt: new Date(now()).toISOString(),
          distanceMeters: null,
          gpsAccuracyMeters: null,
          demoModeUsed: session.demoMode,
          livenessConfidence: null,
          faceSimilarity: null,
          manualReason: reason,
          markedByTeacherId: auth.userId,
        };

        const outcome = await deps.store.recordAttendanceAtomic(record);
        if (outcome === 'DUPLICATE') {
          throw new HttpError(
            409,
            'DUPLICATE_CHECKIN',
            `${email} is already marked present in this session.`
          );
        }
        if (outcome === 'HEADCOUNT_REACHED') {
          throw new HttpError(
            409,
            'HEADCOUNT_REACHED',
            `Session headcount limit (${session.headcountLimit}) has been reached. Increase the headcount limit first.`
          );
        }

        return jsonResponse(201, { record });
      }

      // POST /sessions/{sessionId}/revoke -> teacher revokes a student's attendance & frees headcount slot
      if (method === 'POST' && rawPath.endsWith('/revoke')) {
        const parsed = parseJsonBody<{ studentId?: string }>(event.body);
        if (!parsed.ok || !parsed.data.studentId) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'studentId is required.');
        }

        const revoked = await deps.store.revokeAttendanceAtomic(sessionId, parsed.data.studentId);
        if (!revoked) {
          throw new HttpError(
            404,
            'ATTENDANCE_NOT_FOUND',
            'No attendance record found for this student in this session.'
          );
        }

        return jsonResponse(200, {
          revoked: true,
          sessionId,
          studentId: parsed.data.studentId,
        });
      }

      // GET /sessions/{sessionId}/export -> CSV download
      if (method === 'GET' && rawPath.endsWith('/export')) {
        const records = await deps.store.listAttendanceForSession(sessionId);
        const csv = formatAttendanceCsv(records);
        return textResponse(200, csv, 'text/csv; charset=utf-8', {
          'Content-Disposition': `attachment; filename="gatepass-${sessionId}.csv"`,
        });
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
      console.error('Unexpected error in attendance handler:', error);
      return jsonResponse(500, {
        code: 'INTERNAL_ERROR',
        message: 'Attendance request failed.',
      });
    }
  };
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const SESSIONS_TABLE = process.env.SESSIONS_TABLE_NAME ?? '';
const USERS_TABLE = process.env.USERS_TABLE_NAME ?? '';
const ATTENDANCE_TABLE = process.env.ATTENDANCE_TABLE_NAME ?? '';
const LIVENESS_TABLE = process.env.LIVENESS_TABLE_NAME ?? '';
const COLLECTION_ID = process.env.REKOGNITION_COLLECTION_ID || 'gatepass-faces';

export const handler = createAttendanceHandler({
  collectionId: COLLECTION_ID,
  rekognition: createRekognitionService(),
  store: {
    async getSession(sessionId) {
      const res = await ddb.send(new GetCommand({ TableName: SESSIONS_TABLE, Key: { sessionId } }));
      return (res.Item as SessionRecord | undefined) ?? null;
    },
    async getUser(userId) {
      const res = await ddb.send(new GetCommand({ TableName: USERS_TABLE, Key: { userId } }));
      return (res.Item as UserProfileRecord | undefined) ?? null;
    },
    async findUserByEmail(email) {
      const res = await ddb.send(
        new QueryCommand({
          TableName: USERS_TABLE,
          IndexName: 'ByEmail',
          KeyConditionExpression: 'email = :email',
          ExpressionAttributeValues: { ':email': email.toLowerCase() },
          Limit: 1,
        })
      );
      return (res.Items?.[0] as UserProfileRecord | undefined) ?? null;
    },
    async getAttendance(sessionId, studentId) {
      const res = await ddb.send(
        new GetCommand({ TableName: ATTENDANCE_TABLE, Key: { sessionId, studentId } })
      );
      return (res.Item as AttendanceRecord | undefined) ?? null;
    },
    async recordAttendanceAtomic(record) {
      try {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: ATTENDANCE_TABLE,
                  Item: record,
                  ConditionExpression: 'attribute_not_exists(studentId)',
                },
              },
              {
                Update: {
                  TableName: SESSIONS_TABLE,
                  Key: { sessionId: record.sessionId },
                  UpdateExpression: 'ADD attendanceCount :one',
                  ConditionExpression:
                    '(attribute_not_exists(headcountLimit) OR headcountLimit = :nullVal) OR (attribute_not_exists(attendanceCount) OR attendanceCount < headcountLimit)',
                  ExpressionAttributeValues: {
                    ':one': 1,
                    ':nullVal': null,
                  },
                },
              },
            ],
          })
        );
        return 'OK';
      } catch (error) {
        const err = error as {
          name?: string;
          CancellationReasons?: Array<{ Code?: string }>;
        };
        if (err.name === 'TransactionCanceledException') {
          const reasons = err.CancellationReasons ?? [];
          if (reasons[0]?.Code === 'ConditionalCheckFailed') {
            return 'DUPLICATE';
          }
          if (reasons[1]?.Code === 'ConditionalCheckFailed') {
            return 'HEADCOUNT_REACHED';
          }
        }
        throw error;
      }
    },
    async revokeAttendanceAtomic(sessionId, studentId) {
      try {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: ATTENDANCE_TABLE,
                  Key: { sessionId, studentId },
                  ConditionExpression: 'attribute_exists(studentId)',
                },
              },
              {
                Update: {
                  TableName: SESSIONS_TABLE,
                  Key: { sessionId },
                  UpdateExpression: 'ADD attendanceCount :negOne',
                  ConditionExpression: 'attendanceCount >= :one',
                  ExpressionAttributeValues: {
                    ':negOne': -1,
                    ':one': 1,
                  },
                },
              },
            ],
          })
        );
        return true;
      } catch (error) {
        if ((error as { name?: string }).name === 'TransactionCanceledException') {
          return false;
        }
        throw error;
      }
    },
    async listAttendanceForSession(sessionId) {
      const res = await ddb.send(
        new QueryCommand({
          TableName: ATTENDANCE_TABLE,
          KeyConditionExpression: 'sessionId = :sid',
          ExpressionAttributeValues: { ':sid': sessionId },
        })
      );
      const items = (res.Items as AttendanceRecord[] | undefined) ?? [];
      return items.sort((a, b) => b.checkedInAt.localeCompare(a.checkedInAt));
    },
    async listAttendanceForStudent(studentId) {
      const res = await ddb.send(
        new QueryCommand({
          TableName: ATTENDANCE_TABLE,
          IndexName: 'ByStudentCheckedInAt',
          KeyConditionExpression: 'studentId = :sid',
          ExpressionAttributeValues: { ':sid': studentId },
          ScanIndexForward: false,
          Limit: 50,
        })
      );
      return (res.Items as AttendanceRecord[] | undefined) ?? [];
    },
    async claimCheckInLiveness({ livenessSessionId, userId, sessionId, usedAt }) {
      try {
        const res = await ddb.send(
          new UpdateCommand({
            TableName: LIVENESS_TABLE,
            Key: { livenessSessionId },
            UpdateExpression: 'SET #used = :true, usedAt = :usedAt',
            ConditionExpression:
              'attribute_exists(livenessSessionId) AND userId = :uid AND purpose = :purpose AND sessionId = :sid AND #used = :false',
            ExpressionAttributeNames: { '#used': 'used' },
            ExpressionAttributeValues: {
              ':true': true,
              ':false': false,
              ':uid': userId,
              ':purpose': 'CHECKIN',
              ':sid': sessionId,
              ':usedAt': usedAt,
            },
            ReturnValues: 'ALL_NEW',
          })
        );
        return res.Attributes as LivenessSessionRecord;
      } catch (error) {
        if ((error as { name?: string }).name === 'ConditionalCheckFailedException') {
          return null;
        }
        throw error;
      }
    },
  },
});
