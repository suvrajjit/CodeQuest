import { describe, expect, it, vi } from 'vitest';
import {
  createAttendanceHandler,
  formatAttendanceCsv,
  type AttendanceStore,
} from '../amplify/functions/attendance/handler';
import { createFaceHandler, type FaceStore } from '../amplify/functions/face/handler';
import { issueQrToken } from '../amplify/shared/qr';
import type {
  AttendanceRecord,
  LivenessSessionRecord,
  SessionRecord,
  UserProfileRecord,
} from '../amplify/shared/types';

const SAMPLE_IMAGE_BASE64 = Buffer.alloc(1024, 0xaa).toString('base64');

function makeInMemoryDb() {
  const users = new Map<string, UserProfileRecord>();
  const sessions = new Map<string, SessionRecord>();
  const attendance = new Map<string, AttendanceRecord>();
  const liveness = new Map<string, LivenessSessionRecord>();

  const faceStore: FaceStore = {
    async getUser(userId) {
      return users.get(userId) ?? null;
    },
    async saveConsent({ userId, email, name, consentGivenAt, consentVersion }) {
      const next: UserProfileRecord = {
        ...(users.get(userId) ?? { userId, email, name, updatedAt: consentGivenAt }),
        email,
        name,
        consentGivenAt,
        consentVersion,
        updatedAt: consentGivenAt,
      };
      users.set(userId, next);
      return next;
    },
    async saveFaceEnrollment({ userId, faceId, collectionId, enrolledAt }) {
      const next: UserProfileRecord = {
        ...users.get(userId)!,
        faceId,
        collectionId,
        enrolledAt,
        updatedAt: enrolledAt,
      };
      users.set(userId, next);
      return next;
    },
    async clearFaceEnrollment(userId, updatedAt) {
      const prev = users.get(userId);
      if (prev) {
        users.set(userId, { ...prev, faceId: null, collectionId: null, enrolledAt: null, updatedAt });
      }
    },
    async createLivenessRecord(record) {
      liveness.set(record.livenessSessionId, record);
    },
    async claimLivenessRecord({ livenessSessionId, userId, purpose }) {
      const rec = liveness.get(livenessSessionId);
      if (!rec || rec.used || rec.userId !== userId || rec.purpose !== purpose) return null;
      const updated = { ...rec, used: true };
      liveness.set(livenessSessionId, updated);
      return updated;
    },
    async sessionExists(sessionId) {
      return sessions.has(sessionId);
    },
  };

  const attendanceStore: AttendanceStore = {
    async getSession(sessionId) {
      return sessions.get(sessionId) ?? null;
    },
    async getUser(userId) {
      return users.get(userId) ?? null;
    },
    async findUserByEmail(email) {
      return [...users.values()].find((u) => u.email === email.toLowerCase()) ?? null;
    },
    async getAttendance(sessionId, studentId) {
      return attendance.get(`${sessionId}#${studentId}`) ?? null;
    },
    async recordAttendanceAtomic(record) {
      const key = `${record.sessionId}#${record.studentId}`;
      if (attendance.has(key)) return 'DUPLICATE';
      const sess = sessions.get(record.sessionId);
      if (sess && sess.headcountLimit !== null && sess.attendanceCount >= sess.headcountLimit) {
        return 'HEADCOUNT_REACHED';
      }
      attendance.set(key, record);
      if (sess) {
        sess.attendanceCount += 1;
      }
      return 'OK';
    },
    async listAttendanceForSession(sessionId) {
      return [...attendance.values()].filter((a) => a.sessionId === sessionId);
    },
    async listAttendanceForStudent(studentId) {
      return [...attendance.values()].filter((a) => a.studentId === studentId);
    },
    async claimCheckInLiveness({ livenessSessionId, userId, sessionId }) {
      const rec = liveness.get(livenessSessionId);
      if (!rec || rec.used || rec.userId !== userId || rec.purpose !== 'CHECKIN' || rec.sessionId !== sessionId) {
        return null;
      }
      const updated = { ...rec, used: true };
      liveness.set(livenessSessionId, updated);
      return updated;
    },
  };

  return { users, sessions, attendance, liveness, faceStore, attendanceStore };
}

function makeEvent(
  method: string,
  rawPath: string,
  role: 'teachers' | 'students',
  userId: string,
  body?: unknown,
  sessionId?: string
) {
  return {
    rawPath,
    pathParameters: sessionId ? { sessionId } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    requestContext: {
      http: { method },
      authorizer: {
        jwt: {
          claims: {
            sub: userId,
            email: `${userId}@uni.edu`,
            name: userId,
            'cognito:groups': [role],
          },
        },
      },
    },
  } as any;
}

describe('Steps 4 & 5: Face enrolment, Check-In Rules 1-6, and Dashboard/CSV', () => {
  it('enforces consent, single-use DetectFaces challenge, IndexFaces, and face deletion', async () => {
    const db = makeInMemoryDb();
    let seq = 0;
    const rek = {
      ensureCollection: vi.fn(async () => {}),
      verifyDetectFacesChallenge: vi.fn(async (_challenge, bytes) => ({
        passed: true,
        confidence: 99.4,
        referenceImageBytes: bytes,
        reason: 'Live challenge verified.',
      })),
      indexFace: vi.fn(async () => 'face-id-stu1'),
      deleteFace: vi.fn(async () => {}),
    };

    const faceHandler = createFaceHandler({
      store: db.faceStore,
      rekognition: rek,
      collectionId: 'gatepass-faces',
      newSessionId: () => `live-${++seq}`,
      pickChallenge: () => 'LOOK_STRAIGHT',
    });

    // Cannot create challenge session without consent
    const noConsent = (await faceHandler(
      makeEvent('POST', '/students/me/liveness', 'students', 'stu-1', { purpose: 'ENROL' }),
      {} as any,
      () => {}
    )) as any;
    expect(noConsent.statusCode).toBe(403);

    // Give consent
    const consentRes = (await faceHandler(
      makeEvent('POST', '/students/me/consent', 'students', 'stu-1', { accepted: true }),
      {} as any,
      () => {}
    )) as any;
    expect(consentRes.statusCode).toBe(200);

    // Create challenge & enrol
    const liveRes = (await faceHandler(
      makeEvent('POST', '/students/me/liveness', 'students', 'stu-1', { purpose: 'ENROL' }),
      {} as any,
      () => {}
    )) as any;
    const { livenessSessionId, challenge } = JSON.parse(liveRes.body);
    expect(livenessSessionId).toBe('live-1');
    expect(challenge).toBe('LOOK_STRAIGHT');

    const enrolRes = (await faceHandler(
      makeEvent('POST', '/students/me/enrol', 'students', 'stu-1', {
        livenessSessionId,
        imageBase64: SAMPLE_IMAGE_BASE64,
      }),
      {} as any,
      () => {}
    )) as any;
    expect(enrolRes.statusCode).toBe(200);
    expect(db.users.get('stu-1')?.faceId).toBe('face-id-stu1');

    // Replay same livenessSessionId fails
    const replayRes = (await faceHandler(
      makeEvent('POST', '/students/me/enrol', 'students', 'stu-1', {
        livenessSessionId,
        imageBase64: SAMPLE_IMAGE_BASE64,
      }),
      {} as any,
      () => {}
    )) as any;
    expect(replayRes.statusCode).toBe(403);

    // Delete face data clears faceId and calls Rekognition DeleteFaces
    const delRes = (await faceHandler(
      makeEvent('DELETE', '/students/me/face', 'students', 'stu-1'),
      {} as any,
      () => {}
    )) as any;
    expect(delRes.statusCode).toBe(200);
    expect(rek.deleteFace).toHaveBeenCalledWith('gatepass-faces', 'face-id-stu1');
    expect(db.users.get('stu-1')?.faceId).toBeNull();
  });

  it('enforces all 6 check-in rules, single-use challenge per user, manual mark, and safe CSV export', async () => {
    const db = makeInMemoryDb();
    const nowMs = 15_000 * 500 + 2_000;
    const qrSecret = 'secret-123';
    db.sessions.set('sess-1', {
      sessionId: 'sess-1',
      teacherId: 'teach-1',
      teacherEmail: 'teach-1@uni.edu',
      teacherName: 'Prof. Lin',
      title: 'Hackathon Demo',
      status: 'ACTIVE',
      centerLat: -33.8688,
      centerLng: 151.2093,
      radiusMeters: 50,
      maxGpsAccuracyMeters: 50,
      livenessThreshold: 80,
      faceMatchThreshold: 90,
      headcountLimit: 2,
      attendanceCount: 0,
      demoMode: false,
      qrSecret,
      startedAt: new Date(nowMs).toISOString(),
      endedAt: null,
    });
    db.users.set('stu-1', {
      userId: 'stu-1',
      email: 'stu-1@uni.edu',
      name: 'Stu One',
      consentGivenAt: new Date(nowMs).toISOString(),
      consentVersion: 'v1',
      faceId: 'face-stu-1',
      collectionId: 'gatepass-faces',
      enrolledAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    });
    db.liveness.set('live-chk-1', {
      livenessSessionId: 'live-chk-1',
      userId: 'stu-1',
      purpose: 'CHECKIN',
      sessionId: 'sess-1',
      challenge: 'SMILE',
      used: false,
      createdAt: new Date(nowMs).toISOString(),
      ttl: Math.floor(nowMs / 1000) + 600,
    });
    db.liveness.set('live-chk-other', {
      livenessSessionId: 'live-chk-other',
      userId: 'stu-2',
      purpose: 'CHECKIN',
      sessionId: 'sess-1',
      challenge: 'SMILE',
      used: false,
      createdAt: new Date(nowMs).toISOString(),
      ttl: Math.floor(nowMs / 1000) + 600,
    });

    const rek = {
      verifyDetectFacesChallenge: vi.fn(async (_challenge, bytes) => ({
        passed: true,
        confidence: 98.7,
        referenceImageBytes: bytes,
        reason: 'Live challenge (SMILE) & face quality verified (98.7% >= 80%).',
      })),
      searchMatchingFace: vi.fn(async () => ({
        matched: true,
        similarity: 99.1,
        reason: 'Face matched enrolled profile (99.1% similarity).',
      })),
    };

    const attendanceHandler = createAttendanceHandler({
      store: db.attendanceStore,
      rekognition: rek,
      collectionId: 'gatepass-faces',
      now: () => nowMs,
    });

    const validQr = issueQrToken('sess-1', qrSecret, nowMs).token;

    // 1. Another user's verification session is rejected
    const stolenLiveness = (await attendanceHandler(
      makeEvent(
        'POST',
        '/sessions/sess-1/checkin',
        'students',
        'stu-1',
        {
          qrToken: validQr,
          lat: -33.8688,
          lng: 151.2093,
          accuracyMeters: 10,
          livenessSessionId: 'live-chk-other',
          imageBase64: SAMPLE_IMAGE_BASE64,
        },
        'sess-1'
      ),
      {} as any,
      () => {}
    )) as any;
    expect(stolenLiveness.statusCode).toBe(403);
    expect(JSON.parse(stolenLiveness.body).code).toBe('LIVENESS_SESSION_INVALID');

    // 2. Valid check-in passes all 6 rules
    const okRes = (await attendanceHandler(
      makeEvent(
        'POST',
        '/sessions/sess-1/checkin',
        'students',
        'stu-1',
        {
          qrToken: validQr,
          lat: -33.8688,
          lng: 151.2093,
          accuracyMeters: 12,
          livenessSessionId: 'live-chk-1',
          imageBase64: SAMPLE_IMAGE_BASE64,
        },
        'sess-1'
      ),
      {} as any,
      () => {}
    )) as any;
    expect(okRes.statusCode).toBe(201);
    const okBody = JSON.parse(okRes.body);
    expect(okBody.checkedIn).toBe(true);
    expect(okBody.rules.every((r: any) => r.passed)).toBe(true);

    // 3. Duplicate check-in rejected by Rule 6
    const dupRes = (await attendanceHandler(
      makeEvent(
        'POST',
        '/sessions/sess-1/checkin',
        'students',
        'stu-1',
        {
          qrToken: validQr,
          lat: -33.8688,
          lng: 151.2093,
          accuracyMeters: 12,
          livenessSessionId: 'live-chk-1',
          imageBase64: SAMPLE_IMAGE_BASE64,
        },
        'sess-1'
      ),
      {} as any,
      () => {}
    )) as any;
    expect(dupRes.statusCode).toBe(409);
    expect(JSON.parse(dupRes.body).code).toBe('DUPLICATE_CHECKIN');

    // 4. Teacher manual attendance requires reason and exports CSV safely
    const manualRes = (await attendanceHandler(
      makeEvent(
        'POST',
        '/sessions/sess-1/manual',
        'teachers',
        'teach-1',
        {
          studentEmail: 'late@uni.edu',
          studentName: '=EVIL()',
          reason: 'Camera hardware issue',
        },
        'sess-1'
      ),
      {} as any,
      () => {}
    )) as any;
    expect(manualRes.statusCode).toBe(201);

    const exportRes = (await attendanceHandler(
      makeEvent('GET', '/sessions/sess-1/export', 'teachers', 'teach-1', undefined, 'sess-1'),
      {} as any,
      () => {}
    )) as any;
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['Content-Type']).toContain('text/csv');
    expect(exportRes.body).toContain("'=EVIL()");
    expect(formatAttendanceCsv([JSON.parse(manualRes.body).record])).toContain('Camera hardware issue');

    // 5. Headcount limit (2) is now reached (1 biometric + 1 manual); 3rd student is blocked
    db.users.set('stu-3', {
      userId: 'stu-3',
      email: 'stu-3@uni.edu',
      name: 'Stu Three',
      consentGivenAt: new Date(nowMs).toISOString(),
      consentVersion: 'v1',
      faceId: 'face-stu-3',
      collectionId: 'gatepass-faces',
      enrolledAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    });
    const overCapRes = (await attendanceHandler(
      makeEvent(
        'POST',
        '/sessions/sess-1/checkin',
        'students',
        'stu-3',
        {
          qrToken: validQr,
          lat: -33.8688,
          lng: 151.2093,
          accuracyMeters: 12,
          livenessSessionId: 'live-chk-other',
          imageBase64: SAMPLE_IMAGE_BASE64,
        },
        'sess-1'
      ),
      {} as any,
      () => {}
    )) as any;
    expect(overCapRes.statusCode).toBe(409);
    expect(JSON.parse(overCapRes.body).code).toBe('HEADCOUNT_REACHED');
  });
});
