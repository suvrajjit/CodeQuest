import { randomInt, randomUUID } from 'node:crypto';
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
import { HttpError, jsonResponse, parseJsonBody } from '../../shared/http';
import {
  createRekognitionService,
  decodeBase64Image,
  getChallengePrompt,
  type RekognitionService,
} from '../../shared/rekognition';
import type {
  EnrollmentApprovalStatus,
  LivenessChallengeType,
  LivenessSessionRecord,
  UserProfileRecord,
} from '../../shared/types';

export const CONSENT_VERSION = 'v1';
export const DEFAULT_ENROL_LIVENESS_THRESHOLD = 80;
export const LIVENESS_TTL_SECONDS = 600;
export const REENROL_COOLDOWN_MS = 20 * 60 * 1000;

export interface FaceStore {
  getUser(userId: string): Promise<UserProfileRecord | null>;
  saveConsent(params: {
    userId: string;
    email: string;
    name: string;
    consentGivenAt: string;
    consentVersion: string;
  }): Promise<UserProfileRecord>;
  requestEnrollmentApproval(params: {
    userId: string;
    email: string;
    name: string;
    requestedAt: string;
  }): Promise<UserProfileRecord>;
  listPendingApprovals(): Promise<UserProfileRecord[]>;
  setEnrollmentApproval(params: {
    studentId: string;
    decision: 'APPROVED' | 'REJECTED';
    teacherId: string;
    decidedAt: string;
  }): Promise<UserProfileRecord | null>;
  saveFaceEnrollment(params: {
    userId: string;
    faceId: string;
    collectionId: string;
    enrolledAt: string;
    firstEnrolledAt: string;
    reEnrolledAt: string | null;
    qrCooldownUntil: string | null;
  }): Promise<UserProfileRecord>;
  clearFaceEnrollment(userId: string, updatedAt: string, firstEnrolledAt?: string): Promise<void>;
  createLivenessRecord(record: LivenessSessionRecord): Promise<void>;
  claimLivenessRecord(params: {
    livenessSessionId: string;
    userId: string;
    purpose: 'ENROL' | 'CHECKIN';
    usedAt: string;
  }): Promise<LivenessSessionRecord | null>;
  sessionExists(sessionId: string): Promise<boolean>;
}

export interface FaceHandlerDeps {
  store: FaceStore;
  rekognition: Pick<
    RekognitionService,
    'ensureCollection' | 'verifyDetectFacesChallenge' | 'indexFace' | 'deleteFace'
  >;
  collectionId: string;
  enrolLivenessThreshold?: number;
  now?: () => number;
  newSessionId?: () => string;
  pickChallenge?: (purpose: 'ENROL' | 'CHECKIN') => LivenessChallengeType;
}

function defaultPickChallenge(purpose: 'ENROL' | 'CHECKIN'): LivenessChallengeType {
  if (purpose === 'ENROL') {
    return 'LOOK_STRAIGHT';
  }
  return randomInt(0, 2) === 0 ? 'LOOK_STRAIGHT' : 'SMILE';
}

function isFirstTimeEnrollment(user: UserProfileRecord | null): boolean {
  return !user?.firstEnrolledAt && !user?.faceId;
}

export function createFaceHandler(deps: FaceHandlerDeps): APIGatewayProxyHandlerV2 {
  const now = deps.now ?? (() => Date.now());
  const newSessionId = deps.newSessionId ?? (() => randomUUID());
  const pickChallenge = deps.pickChallenge ?? defaultPickChallenge;
  const enrolThreshold = deps.enrolLivenessThreshold ?? DEFAULT_ENROL_LIVENESS_THRESHOLD;

  return async (event: APIGatewayProxyEventV2) => {
    try {
      const auth = extractAuthContext(event);
      const method = event.requestContext.http.method.toUpperCase();
      const rawPath = event.rawPath;

      // Teacher-only enrollment approval endpoints
      if (method === 'GET' && rawPath === '/students/pending-enrolments') {
        requireRole(auth, 'teacher');
        const pending = await deps.store.listPendingApprovals();
        return jsonResponse(200, {
          students: pending.map((u) => ({
            userId: u.userId,
            email: u.email,
            name: u.name,
            consentGivenAt: u.consentGivenAt ?? null,
            enrollmentRequestedAt: u.enrollmentRequestedAt ?? u.updatedAt,
            enrollmentApprovalStatus: u.enrollmentApprovalStatus ?? 'PENDING',
          })),
        });
      }

      const studentId = event.pathParameters?.studentId;
      if (method === 'POST' && studentId && rawPath.endsWith('/approval')) {
        requireRole(auth, 'teacher');
        const parsed = parseJsonBody<{ decision?: 'APPROVED' | 'REJECTED' }>(event.body);
        if (
          !parsed.ok ||
          (parsed.data.decision !== 'APPROVED' && parsed.data.decision !== 'REJECTED')
        ) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'decision must be APPROVED or REJECTED.'
          );
        }

        const updated = await deps.store.setEnrollmentApproval({
          studentId,
          decision: parsed.data.decision,
          teacherId: auth.userId,
          decidedAt: new Date(now()).toISOString(),
        });

        if (!updated) {
          throw new HttpError(404, 'STUDENT_NOT_FOUND', 'Student profile not found.');
        }

        return jsonResponse(200, {
          userId: updated.userId,
          enrollmentApprovalStatus: updated.enrollmentApprovalStatus,
          enrollmentApprovedAt: updated.enrollmentApprovedAt ?? null,
        });
      }

      // Student-only endpoints below
      requireRole(auth, 'student');

      // POST /students/me/consent
      if (method === 'POST' && rawPath === '/students/me/consent') {
        const parsed = parseJsonBody<{ accepted?: boolean }>(event.body);
        if (!parsed.ok || parsed.data.accepted !== true) {
          throw new HttpError(400, 'CONSENT_REQUIRED', 'Explicit consent (accepted: true) is required.');
        }

        const profile = await deps.store.saveConsent({
          userId: auth.userId,
          email: auth.email,
          name: auth.name,
          consentGivenAt: new Date(now()).toISOString(),
          consentVersion: CONSENT_VERSION,
        });

        return jsonResponse(200, {
          consentGivenAt: profile.consentGivenAt,
          consentVersion: profile.consentVersion,
          enrollmentApprovalStatus: profile.enrollmentApprovalStatus ?? 'NOT_REQUESTED',
          faceEnrolled: Boolean(profile.faceId),
        });
      }

      // POST /students/me/request-approval
      if (method === 'POST' && rawPath === '/students/me/request-approval') {
        const user = await deps.store.getUser(auth.userId);
        if (!user?.consentGivenAt) {
          throw new HttpError(
            403,
            'CONSENT_REQUIRED',
            'Please accept biometric privacy consent before requesting teacher approval.'
          );
        }
        if (user.enrollmentApprovalStatus === 'APPROVED') {
          return jsonResponse(200, {
            enrollmentApprovalStatus: 'APPROVED',
            enrollmentRequestedAt: user.enrollmentRequestedAt ?? null,
          });
        }

        const updated = await deps.store.requestEnrollmentApproval({
          userId: auth.userId,
          email: auth.email,
          name: auth.name,
          requestedAt: new Date(now()).toISOString(),
        });

        return jsonResponse(200, {
          enrollmentApprovalStatus: updated.enrollmentApprovalStatus,
          enrollmentRequestedAt: updated.enrollmentRequestedAt ?? null,
        });
      }

      // POST /students/me/liveness -> create single-use server challenge session bound to this student
      if (method === 'POST' && rawPath === '/students/me/liveness') {
        const parsed = parseJsonBody<{ purpose?: 'ENROL' | 'CHECKIN'; sessionId?: string }>(event.body);
        if (!parsed.ok) {
          throw new HttpError(400, 'INVALID_JSON', parsed.error);
        }

        const { purpose, sessionId } = parsed.data;
        if (purpose !== 'ENROL' && purpose !== 'CHECKIN') {
          throw new HttpError(400, 'VALIDATION_ERROR', 'purpose must be ENROL or CHECKIN.');
        }

        const user = await deps.store.getUser(auth.userId);
        if (!user?.consentGivenAt) {
          throw new HttpError(
            403,
            'CONSENT_REQUIRED',
            'You must accept the biometric privacy consent before starting a verification check.'
          );
        }

        if (purpose === 'ENROL') {
          if (isFirstTimeEnrollment(user) && user.enrollmentApprovalStatus !== 'APPROVED') {
            throw new HttpError(
              403,
              'APPROVAL_REQUIRED',
              'First-time face enrolment requires teacher approval.'
            );
          }
        }

        if (purpose === 'CHECKIN') {
          if (!sessionId || typeof sessionId !== 'string') {
            throw new HttpError(400, 'VALIDATION_ERROR', 'sessionId is required for CHECKIN.');
          }
          const exists = await deps.store.sessionExists(sessionId);
          if (!exists) {
            throw new HttpError(404, 'SESSION_NOT_FOUND', 'Attendance session not found.');
          }
          if (!user.faceId) {
            throw new HttpError(
              400,
              'NOT_ENROLLED',
              'Please enrol your face once before checking in.'
            );
          }
          if (user.qrCooldownUntil && now() < Date.parse(user.qrCooldownUntil)) {
            const remainingSec = Math.ceil((Date.parse(user.qrCooldownUntil) - now()) / 1000);
            const mins = Math.floor(remainingSec / 60);
            const secs = remainingSec % 60;
            throw new HttpError(
              403,
              'REENROL_COOLDOWN_ACTIVE',
              `QR check-in is blocked for 20 minutes after face re-enrolment (${mins}m ${secs}s remaining).`
            );
          }
        }

        const livenessSessionId = newSessionId();
        const challenge = pickChallenge(purpose);
        const nowMs = now();
        await deps.store.createLivenessRecord({
          livenessSessionId,
          userId: auth.userId,
          purpose,
          sessionId: purpose === 'CHECKIN' ? (sessionId as string) : null,
          challenge,
          used: false,
          createdAt: new Date(nowMs).toISOString(),
          ttl: Math.floor(nowMs / 1000) + LIVENESS_TTL_SECONDS,
        });

        return jsonResponse(201, {
          livenessSessionId,
          challenge,
          challengePrompt: getChallengePrompt(challenge),
          purpose,
          sessionId: purpose === 'CHECKIN' ? sessionId : null,
        });
      }

      // POST /students/me/enrol -> verify challenge via DetectFaces, IndexFaces, store only faceId
      if (method === 'POST' && rawPath === '/students/me/enrol') {
        const parsed = parseJsonBody<{ livenessSessionId?: string; imageBase64?: string }>(event.body);
        if (!parsed.ok || !parsed.data.livenessSessionId || !parsed.data.imageBase64) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'livenessSessionId and imageBase64 are required.'
          );
        }

        const user = await deps.store.getUser(auth.userId);
        if (!user?.consentGivenAt) {
          throw new HttpError(
            403,
            'CONSENT_REQUIRED',
            'Biometric privacy consent is required before enrolment.'
          );
        }

        const firstTime = isFirstTimeEnrollment(user);
        if (firstTime && user.enrollmentApprovalStatus !== 'APPROVED') {
          throw new HttpError(
            403,
            'APPROVAL_REQUIRED',
            'First-time face enrolment requires teacher approval.'
          );
        }

        let imageBytes: Uint8Array;
        try {
          imageBytes = decodeBase64Image(parsed.data.imageBase64);
        } catch (err) {
          throw new HttpError(
            400,
            'INVALID_IMAGE',
            err instanceof Error ? err.message : 'Invalid camera image.'
          );
        }

        const claimed = await deps.store.claimLivenessRecord({
          livenessSessionId: parsed.data.livenessSessionId,
          userId: auth.userId,
          purpose: 'ENROL',
          usedAt: new Date(now()).toISOString(),
        });

        if (!claimed) {
          throw new HttpError(
            403,
            'LIVENESS_SESSION_INVALID',
            'Verification session is invalid, expired, already used, or does not belong to you.'
          );
        }

        const liveness = await deps.rekognition.verifyDetectFacesChallenge(
          claimed.challenge,
          imageBytes,
          enrolThreshold
        );

        if (!liveness.passed || !liveness.referenceImageBytes) {
          throw new HttpError(400, 'LIVENESS_FAILED', liveness.reason, {
            confidence: liveness.confidence,
          });
        }

        await deps.rekognition.ensureCollection(deps.collectionId);

        if (user.faceId) {
          await deps.rekognition.deleteFace(user.collectionId || deps.collectionId, user.faceId);
        }

        let faceId: string;
        try {
          faceId = await deps.rekognition.indexFace(
            deps.collectionId,
            auth.userId,
            liveness.referenceImageBytes
          );
        } catch (err) {
          throw new HttpError(
            400,
            'FACE_INDEX_FAILED',
            err instanceof Error ? err.message : 'Could not index face from camera frame.'
          );
        }

        const nowMs = now();
        const enrolledAt = new Date(nowMs).toISOString();
        const isReEnrollment = !firstTime;
        const firstEnrolledAt = user.firstEnrolledAt || user.enrolledAt || enrolledAt;
        const reEnrolledAt = isReEnrollment ? enrolledAt : null;
        const qrCooldownUntil = isReEnrollment
          ? new Date(nowMs + REENROL_COOLDOWN_MS).toISOString()
          : null;

        await deps.store.saveFaceEnrollment({
          userId: auth.userId,
          faceId,
          collectionId: deps.collectionId,
          enrolledAt,
          firstEnrolledAt,
          reEnrolledAt,
          qrCooldownUntil,
        });

        return jsonResponse(200, {
          faceEnrolled: true,
          enrolledAt,
          isReEnrollment,
          qrCooldownUntil,
          livenessConfidence: liveness.confidence,
        });
      }

      // DELETE /students/me/face -> remove FaceId from Rekognition collection & clear profile
      if (method === 'DELETE' && rawPath === '/students/me/face') {
        const user = await deps.store.getUser(auth.userId);
        if (user?.faceId) {
          await deps.rekognition.deleteFace(user.collectionId || deps.collectionId, user.faceId);
        }
        // Preserve firstEnrolledAt if they had already enrolled so Delete + Enrol still triggers 20m cooldown.
        const preservedFirst = user?.firstEnrolledAt || user?.enrolledAt || undefined;
        await deps.store.clearFaceEnrollment(auth.userId, new Date(now()).toISOString(), preservedFirst);
        return jsonResponse(200, {
          faceEnrolled: false,
          deleted: true,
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
      console.error('Unexpected error in face handler:', error);
      return jsonResponse(500, {
        code: 'INTERNAL_ERROR',
        message: 'Face verification operation failed.',
      });
    }
  };
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const USERS_TABLE = process.env.USERS_TABLE_NAME ?? '';
const LIVENESS_TABLE = process.env.LIVENESS_TABLE_NAME ?? '';
const SESSIONS_TABLE = process.env.SESSIONS_TABLE_NAME ?? '';
const COLLECTION_ID = process.env.REKOGNITION_COLLECTION_ID || 'gatepass-faces';

export const handler = createFaceHandler({
  collectionId: COLLECTION_ID,
  rekognition: createRekognitionService(),
  store: {
    async getUser(userId) {
      const res = await ddb.send(new GetCommand({ TableName: USERS_TABLE, Key: { userId } }));
      return (res.Item as UserProfileRecord | undefined) ?? null;
    },
    async saveConsent({ userId, email, name, consentGivenAt, consentVersion }) {
      const res = await ddb.send(
        new UpdateCommand({
          TableName: USERS_TABLE,
          Key: { userId },
          UpdateExpression:
            'SET email = :email, #name = :name, consentGivenAt = :cga, consentVersion = :cv, updatedAt = :ua',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: {
            ':email': email.toLowerCase(),
            ':name': name,
            ':cga': consentGivenAt,
            ':cv': consentVersion,
            ':ua': consentGivenAt,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as UserProfileRecord;
    },
    async requestEnrollmentApproval({ userId, email, name, requestedAt }) {
      const status: EnrollmentApprovalStatus = 'PENDING';
      const res = await ddb.send(
        new UpdateCommand({
          TableName: USERS_TABLE,
          Key: { userId },
          UpdateExpression:
            'SET email = :email, #name = :name, enrollmentApprovalStatus = :st, enrollmentRequestedAt = :ra, updatedAt = :ra',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: {
            ':email': email.toLowerCase(),
            ':name': name,
            ':st': status,
            ':ra': requestedAt,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as UserProfileRecord;
    },
    async listPendingApprovals() {
      const res = await ddb.send(
        new QueryCommand({
          TableName: USERS_TABLE,
          IndexName: 'ByEnrollmentApproval',
          KeyConditionExpression: 'enrollmentApprovalStatus = :st',
          ExpressionAttributeValues: { ':st': 'PENDING' },
          ScanIndexForward: false,
          Limit: 50,
        })
      );
      return (res.Items as UserProfileRecord[] | undefined) ?? [];
    },
    async setEnrollmentApproval({ studentId, decision, teacherId, decidedAt }) {
      try {
        const res = await ddb.send(
          new UpdateCommand({
            TableName: USERS_TABLE,
            Key: { userId: studentId },
            UpdateExpression:
              'SET enrollmentApprovalStatus = :dec, enrollmentApprovedBy = :tid, enrollmentApprovedAt = :da, updatedAt = :da',
            ConditionExpression: 'attribute_exists(userId)',
            ExpressionAttributeValues: {
              ':dec': decision,
              ':tid': teacherId,
              ':da': decidedAt,
            },
            ReturnValues: 'ALL_NEW',
          })
        );
        return (res.Attributes as UserProfileRecord | undefined) ?? null;
      } catch (error) {
        if ((error as { name?: string }).name === 'ConditionalCheckFailedException') {
          return null;
        }
        throw error;
      }
    },
    async saveFaceEnrollment({
      userId,
      faceId,
      collectionId,
      enrolledAt,
      firstEnrolledAt,
      reEnrolledAt,
      qrCooldownUntil,
    }) {
      const res = await ddb.send(
        new UpdateCommand({
          TableName: USERS_TABLE,
          Key: { userId },
          UpdateExpression:
            'SET faceId = :fid, collectionId = :cid, enrolledAt = :ea, firstEnrolledAt = :fea, reEnrolledAt = :rea, qrCooldownUntil = :qcu, updatedAt = :ea',
          ExpressionAttributeValues: {
            ':fid': faceId,
            ':cid': collectionId,
            ':ea': enrolledAt,
            ':fea': firstEnrolledAt,
            ':rea': reEnrolledAt,
            ':qcu': qrCooldownUntil,
          },
          ReturnValues: 'ALL_NEW',
        })
      );
      return res.Attributes as UserProfileRecord;
    },
    async clearFaceEnrollment(userId, updatedAt, firstEnrolledAt) {
      if (firstEnrolledAt) {
        await ddb.send(
          new UpdateCommand({
            TableName: USERS_TABLE,
            Key: { userId },
            UpdateExpression:
              'REMOVE faceId, collectionId, enrolledAt SET firstEnrolledAt = :fea, updatedAt = :ua',
            ExpressionAttributeValues: {
              ':fea': firstEnrolledAt,
              ':ua': updatedAt,
            },
          })
        );
        return;
      }
      await ddb.send(
        new UpdateCommand({
          TableName: USERS_TABLE,
          Key: { userId },
          UpdateExpression: 'REMOVE faceId, collectionId, enrolledAt SET updatedAt = :ua',
          ExpressionAttributeValues: { ':ua': updatedAt },
        })
      );
    },
    async createLivenessRecord(record) {
      await ddb.send(
        new PutCommand({
          TableName: LIVENESS_TABLE,
          Item: record,
          ConditionExpression: 'attribute_not_exists(livenessSessionId)',
        })
      );
    },
    async claimLivenessRecord({ livenessSessionId, userId, purpose, usedAt }) {
      try {
        const res = await ddb.send(
          new UpdateCommand({
            TableName: LIVENESS_TABLE,
            Key: { livenessSessionId },
            UpdateExpression: 'SET #used = :true, usedAt = :usedAt',
            ConditionExpression:
              'attribute_exists(livenessSessionId) AND userId = :uid AND purpose = :purpose AND #used = :false',
            ExpressionAttributeNames: { '#used': 'used' },
            ExpressionAttributeValues: {
              ':true': true,
              ':false': false,
              ':uid': userId,
              ':purpose': purpose,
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
    async sessionExists(sessionId) {
      const res = await ddb.send(
        new GetCommand({
          TableName: SESSIONS_TABLE,
          Key: { sessionId },
          ProjectionExpression: 'sessionId',
        })
      );
      return Boolean(res.Item);
    },
  },
});
