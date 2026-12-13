import { fetchAuthSession } from 'aws-amplify/auth';
import { getApiUrl } from '../amplifyConfig';
import type {
  AttendanceRecord,
  CheckInResponse,
  EnrollmentApprovalStatus,
  IssuedQrToken,
  MeResponse,
  PendingEnrollmentStudent,
  PublicSessionView,
} from '../types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: unknown;

  constructor(status: number, code: string, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function getIdToken(): Promise<string> {
  const session = await fetchAuthSession();
  const token = session.tokens?.idToken?.toString();
  if (!token) {
    throw new ApiError(401, 'NO_SESSION', 'Please sign in again.');
  }
  return token;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getIdToken();
  const res = await fetch(`${getApiUrl()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.code === 'string' ? data.code : 'API_ERROR',
      typeof data.message === 'string' ? data.message : `Request failed (${res.status})`,
      data
    );
  }
  return data as T;
}

export const apiClient = {
  getMe(): Promise<MeResponse> {
    return requestJson<MeResponse>('/me');
  },

  listActiveSessions(): Promise<{ sessions: PublicSessionView[] }> {
    return requestJson<{ sessions: PublicSessionView[] }>('/sessions/active');
  },

  listTeacherSessions(): Promise<{ sessions: PublicSessionView[] }> {
    return requestJson<{ sessions: PublicSessionView[] }>('/sessions');
  },

  startSession(payload: {
    title: string;
    centerLat?: number;
    centerLng?: number;
    radiusMeters?: number;
    maxGpsAccuracyMeters?: number;
    livenessThreshold?: number;
    faceMatchThreshold?: number;
    headcountLimit?: number | null;
    demoMode?: boolean;
  }): Promise<{ session: PublicSessionView; qr: IssuedQrToken }> {
    return requestJson('/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  endSession(sessionId: string): Promise<{ session: PublicSessionView }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/end`, {
      method: 'POST',
    });
  },

  setDemoMode(sessionId: string, demoMode: boolean): Promise<{ session: PublicSessionView }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/demo-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ demoMode }),
    });
  },

  setHeadcountLimit(
    sessionId: string,
    headcountLimit: number | null
  ): Promise<{ session: PublicSessionView }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/headcount`, {
      method: 'PATCH',
      body: JSON.stringify({ headcountLimit }),
    });
  },

  getSessionQr(sessionId: string): Promise<{ session: PublicSessionView; qr: IssuedQrToken }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/qr`);
  },

  submitConsent(): Promise<{
    consentGivenAt: string;
    consentVersion: string;
    enrollmentApprovalStatus: EnrollmentApprovalStatus;
    faceEnrolled: boolean;
  }> {
    return requestJson('/students/me/consent', {
      method: 'POST',
      body: JSON.stringify({ accepted: true }),
    });
  },

  requestEnrollmentApproval(): Promise<{
    enrollmentApprovalStatus: EnrollmentApprovalStatus;
    enrollmentRequestedAt: string | null;
  }> {
    return requestJson('/students/me/request-approval', {
      method: 'POST',
    });
  },

  listPendingEnrollments(): Promise<{ students: PendingEnrollmentStudent[] }> {
    return requestJson('/students/pending-enrolments');
  },

  decideEnrollmentApproval(
    studentId: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<{ userId: string; enrollmentApprovalStatus: EnrollmentApprovalStatus }> {
    return requestJson(`/students/${encodeURIComponent(studentId)}/approval`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
  },

  createLivenessSession(
    purpose: 'ENROL' | 'CHECKIN',
    sessionId?: string
  ): Promise<{
    livenessSessionId: string;
    challenge: 'LOOK_STRAIGHT' | 'SMILE';
    challengePrompt: string;
    purpose: 'ENROL' | 'CHECKIN';
    sessionId: string | null;
  }> {
    return requestJson('/students/me/liveness', {
      method: 'POST',
      body: JSON.stringify({ purpose, sessionId }),
    });
  },

  enrolFace(
    livenessSessionId: string,
    imageBase64: string
  ): Promise<{
    faceEnrolled: boolean;
    enrolledAt: string;
    isReEnrollment: boolean;
    qrCooldownUntil: string | null;
    livenessConfidence: number;
  }> {
    return requestJson('/students/me/enrol', {
      method: 'POST',
      body: JSON.stringify({ livenessSessionId, imageBase64 }),
    });
  },

  deleteFaceData(): Promise<{ faceEnrolled: boolean; deleted: boolean }> {
    return requestJson('/students/me/face', {
      method: 'DELETE',
    });
  },

  async submitCheckIn(
    sessionId: string,
    payload: {
      qrToken: string;
      lat?: number;
      lng?: number;
      accuracyMeters?: number;
      livenessSessionId: string;
      imageBase64: string;
    }
  ): Promise<CheckInResponse> {
    const token = await getIdToken();
    const res = await fetch(`${getApiUrl()}/sessions/${encodeURIComponent(sessionId)}/checkin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as CheckInResponse;
    return data;
  },

  getStudentAttendance(): Promise<{ records: AttendanceRecord[] }> {
    return requestJson('/students/me/attendance');
  },

  getSessionAttendance(sessionId: string): Promise<{ records: AttendanceRecord[] }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/attendance`);
  },

  markManualAttendance(
    sessionId: string,
    payload: { studentEmail: string; studentName?: string; reason: string }
  ): Promise<{ record: AttendanceRecord }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/manual`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revokeAttendance(
    sessionId: string,
    studentId: string
  ): Promise<{ revoked: boolean; sessionId: string; studentId: string }> {
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify({ studentId }),
    });
  },

  async exportSessionCsv(sessionId: string): Promise<void> {
    const token = await getIdToken();
    const res = await fetch(`${getApiUrl()}/sessions/${encodeURIComponent(sessionId)}/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new ApiError(res.status, 'EXPORT_FAILED', `Failed to export CSV (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `gatepass-${sessionId}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },
};
