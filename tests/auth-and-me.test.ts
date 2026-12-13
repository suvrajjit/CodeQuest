import { describe, expect, it } from 'vitest';
import { createMeHandler } from '../amplify/functions/me/handler';
import { extractAuthContext, parseCognitoGroups, requireRole } from '../amplify/shared/auth';

function makeEvent(claims?: Record<string, unknown>) {
  return {
    rawPath: '/me',
    requestContext: {
      http: { method: 'GET' },
      authorizer: claims ? { jwt: { claims } } : undefined,
    },
  } as any;
}

describe('Step 1: Login and Cognito group roles', () => {
  it('parses cognito:groups from arrays, JSON strings, and bracketed strings', () => {
    expect(parseCognitoGroups(['students'])).toEqual(['students']);
    expect(parseCognitoGroups('["teachers","students"]')).toEqual(['teachers', 'students']);
    expect(parseCognitoGroups('[students]')).toEqual(['students']);
    expect(parseCognitoGroups('[teachers students]')).toEqual(['teachers', 'students']);
    expect(parseCognitoGroups('teachers')).toEqual(['teachers']);
    expect(parseCognitoGroups(undefined)).toEqual([]);
  });

  it('rejects requests without verified JWT claims or group membership', () => {
    expect(() => extractAuthContext(makeEvent())).toThrow(/Missing verified/);
    expect(() =>
      extractAuthContext(makeEvent({ sub: 'u-1', email: 'a@test.com', 'cognito:groups': [] }))
    ).toThrow(/not assigned/);
  });

  it('assigns teacher vs student role from Cognito groups and enforces requireRole', () => {
    const teacher = extractAuthContext(
      makeEvent({ sub: 't-1', email: 'prof@uni.edu', 'cognito:groups': '[teachers]' })
    );
    expect(teacher.role).toBe('teacher');
    expect(() => requireRole(teacher, 'teacher')).not.toThrow();
    expect(() => requireRole(teacher, 'student')).toThrow(/Student group membership/);

    const student = extractAuthContext(
      makeEvent({ sub: 's-1', email: 'stu@uni.edu', 'cognito:groups': ['students'] })
    );
    expect(student.role).toBe('student');
    expect(() => requireRole(student, 'student')).not.toThrow();
    expect(() => requireRole(student, 'teacher')).toThrow(/Teacher group membership/);
  });

  it('/me returns verified role and enrollment state from profile store', async () => {
    const handler = createMeHandler({
      async upsertAndGetProfile({ userId, email, name }) {
        return {
          userId,
          email,
          name,
          consentGivenAt: '2026-12-13T07:00:00.000Z',
          consentVersion: 'v1',
          faceId: 'face-123',
          enrolledAt: '2026-12-13T07:01:00.000Z',
          updatedAt: '2026-12-13T07:01:00.000Z',
        };
      },
    });

    const res = (await handler(
      makeEvent({
        sub: 's-1',
        email: 'stu@uni.edu',
        name: 'Asha Rao',
        'cognito:groups': ['students'],
      }),
      {} as any,
      () => {}
    )) as any;

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.role).toBe('student');
    expect(body.faceEnrolled).toBe(true);
    expect(body.faceId).toBeUndefined();
  });
});
