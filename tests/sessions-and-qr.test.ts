import { describe, expect, it } from 'vitest';
import { createSessionsHandler, type SessionsStore } from '../amplify/functions/sessions/handler';
import { issueQrToken, QR_ROTATION_SECONDS, verifyQrToken } from '../amplify/shared/qr';
import type { SessionRecord } from '../amplify/shared/types';
import { parseQrPayload } from '../src/utils/qrParse';

function makeStore(initial: SessionRecord[] = []): SessionsStore {
  const map = new Map<string, SessionRecord>(initial.map((s) => [s.sessionId, s]));
  return {
    async createSession(session) {
      map.set(session.sessionId, session);
    },
    async getSession(sessionId) {
      return map.get(sessionId) ?? null;
    },
    async listSessionsByTeacher(teacherId) {
      return [...map.values()].filter((s) => s.teacherId === teacherId);
    },
    async listActiveSessions() {
      return [...map.values()].filter((s) => s.status === 'ACTIVE');
    },
    async endSession(sessionId, teacherId, endedAt) {
      const s = map.get(sessionId)!;
      if (s.teacherId !== teacherId) throw new Error('Forbidden');
      const updated: SessionRecord = { ...s, status: 'ENDED', endedAt };
      map.set(sessionId, updated);
      return updated;
    },
    async setDemoMode(sessionId, teacherId, demoMode) {
      const s = map.get(sessionId)!;
      if (s.teacherId !== teacherId) throw new Error('Forbidden');
      const updated: SessionRecord = { ...s, demoMode };
      map.set(sessionId, updated);
      return updated;
    },
    async setHeadcountLimit(sessionId, teacherId, headcountLimit) {
      const s = map.get(sessionId)!;
      if (s.teacherId !== teacherId) throw new Error('Forbidden');
      const updated: SessionRecord = { ...s, headcountLimit };
      map.set(sessionId, updated);
      return updated;
    },
  };
}

function makeHttpEvent(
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

describe('Step 2: Sessions and 15s rotating QR tokens', () => {
  it('validates 15s rotating QR tokens, 5s grace window, and expiry', () => {
    const secret = 'test-secret-0123456789abcdef0123456789abcdef';
    const baseMs = 15_000 * 1000; // exact start of step 1000
    const issued = issueQrToken('sess-1', secret, baseMs + 2_000, QR_ROTATION_SECONDS);
    expect(issued.rotationSeconds).toBe(15);

    // Valid within same 15s window
    expect(
      verifyQrToken({ token: issued.token, sessionId: 'sess-1', secret, nowMs: baseMs + 14_500 }).valid
    ).toBe(true);

    // Valid within 5s grace window right after 15s boundary
    expect(
      verifyQrToken({ token: issued.token, sessionId: 'sess-1', secret, nowMs: baseMs + 18_000 }).valid
    ).toBe(true);

    // Expired after 5s grace window passes
    const expired = verifyQrToken({
      token: issued.token,
      sessionId: 'sess-1',
      secret,
      nowMs: baseMs + 21_000,
    });
    expect(expired.valid).toBe(false);
    expect(expired.code).toBe('QR_EXPIRED');

    // Wrong session ID fails signature check
    const wrongSession = verifyQrToken({
      token: issued.token,
      sessionId: 'sess-other',
      secret,
      nowMs: baseMs + 3_000,
    });
    expect(wrongSession.valid).toBe(false);
    expect(wrongSession.code).toBe('QR_INVALID_SIGNATURE');

    // Frontend QR payload parser supports JSON and compact pipe format
    expect(parseQrPayload(issued.qrPayload)).toEqual({
      sessionId: 'sess-1',
      token: issued.token,
    });
    expect(parseQrPayload(`sess-1|${issued.token}`)).toEqual({
      sessionId: 'sess-1',
      token: issued.token,
    });
    expect(parseQrPayload('invalid')).toBeNull();
  });

  it('allows only teachers to start, toggle demo mode, issue QR, and end sessions', async () => {
    let nowMs = 15_000 * 100;
    const handler = createSessionsHandler({
      store: makeStore(),
      now: () => nowMs,
      newId: () => 'sess-abc',
      newQrSecret: () => 'secret-xyz',
    });

    // Student cannot start a session
    const studentStart = (await handler(
      makeHttpEvent('POST', '/sessions', 'students', 'stu-1', {
        title: 'CS101',
        centerLat: -33.8688,
        centerLng: 151.2093,
      }),
      {} as any,
      () => {}
    )) as any;
    expect(studentStart.statusCode).toBe(403);

    // Teacher starts a session (defaults to 50m radius)
    const startRes = (await handler(
      makeHttpEvent('POST', '/sessions', 'teachers', 'teach-1', {
        title: 'CS101 Lecture',
        centerLat: -33.8688,
        centerLng: 151.2093,
      }),
      {} as any,
      () => {}
    )) as any;
    expect(startRes.statusCode).toBe(201);
    const started = JSON.parse(startRes.body);
    expect(started.session.radiusMeters).toBe(50);
    expect(started.session.demoMode).toBe(false);
    expect(started.qr.rotationSeconds).toBe(15);

    // Student cannot toggle demo mode
    const studentDemo = (await handler(
      makeHttpEvent('PATCH', '/sessions/sess-abc/demo-mode', 'students', 'stu-1', { demoMode: true }, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(studentDemo.statusCode).toBe(403);

    // Teacher enables demo mode and sets headcount limit
    const teacherDemo = (await handler(
      makeHttpEvent('PATCH', '/sessions/sess-abc/demo-mode', 'teachers', 'teach-1', { demoMode: true }, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(teacherDemo.statusCode).toBe(200);
    expect(JSON.parse(teacherDemo.body).session.demoMode).toBe(true);

    const teacherHc = (await handler(
      makeHttpEvent('PATCH', '/sessions/sess-abc/headcount', 'teachers', 'teach-1', { headcountLimit: 25 }, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(teacherHc.statusCode).toBe(200);
    expect(JSON.parse(teacherHc.body).session.headcountLimit).toBe(25);

    // Student cannot set headcount limit
    const studentHc = (await handler(
      makeHttpEvent('PATCH', '/sessions/sess-abc/headcount', 'students', 'stu-1', { headcountLimit: 99 }, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(studentHc.statusCode).toBe(403);

    // Teacher ends session; QR can no longer be issued
    nowMs += 30_000;
    const endRes = (await handler(
      makeHttpEvent('POST', '/sessions/sess-abc/end', 'teachers', 'teach-1', undefined, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(endRes.statusCode).toBe(200);
    expect(JSON.parse(endRes.body).session.status).toBe('ENDED');

    const qrAfterEnd = (await handler(
      makeHttpEvent('GET', '/sessions/sess-abc/qr', 'teachers', 'teach-1', undefined, 'sess-abc'),
      {} as any,
      () => {}
    )) as any;
    expect(qrAfterEnd.statusCode).toBe(400);
  });
});
