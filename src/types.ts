export type UserRole = 'teacher' | 'student';

export type EnrollmentApprovalStatus = 'NOT_REQUESTED' | 'PENDING' | 'APPROVED' | 'REJECTED';

export interface MeResponse {
  userId: string;
  email: string;
  name: string;
  groups: string[];
  role: UserRole;
  consentGivenAt: string | null;
  consentVersion: string | null;
  enrollmentApprovalStatus: EnrollmentApprovalStatus;
  enrollmentRequestedAt: string | null;
  enrollmentApprovedAt: string | null;
  hasCompletedInitialEnrollment: boolean;
  qrCooldownUntil: string | null;
  faceEnrolled: boolean;
  enrolledAt: string | null;
}

export interface PendingEnrollmentStudent {
  userId: string;
  email: string;
  name: string;
  consentGivenAt: string | null;
  enrollmentRequestedAt: string;
  enrollmentApprovalStatus: EnrollmentApprovalStatus;
}

export interface PublicSessionView {
  sessionId: string;
  teacherId: string;
  teacherName: string;
  title: string;
  status: 'ACTIVE' | 'ENDED';
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  maxGpsAccuracyMeters: number;
  livenessThreshold: number;
  faceMatchThreshold: number;
  headcountLimit: number | null;
  attendanceCount: number;
  demoMode: boolean;
  startedAt: string;
  endedAt: string | null;
}

export interface IssuedQrToken {
  sessionId: string;
  token: string;
  step: number;
  rotationSeconds: number;
  issuedAt: string;
  expiresAt: string;
  secondsRemaining: number;
  qrPayload: string;
}

export interface AttendanceRecord {
  sessionId: string;
  studentId: string;
  studentEmail: string;
  studentName: string;
  sessionTitle: string;
  checkInType: 'BIOMETRIC' | 'MANUAL';
  checkedInAt: string;
  distanceMeters: number | null;
  gpsAccuracyMeters: number | null;
  demoModeUsed: boolean;
  livenessConfidence: number | null;
  faceSimilarity: number | null;
  manualReason: string | null;
  markedByTeacherId: string | null;
}

export type CheckInRuleName =
  | 'SESSION_ACTIVE'
  | 'QR_VALID'
  | 'LOCATION_WITHIN_RADIUS'
  | 'HEADCOUNT_AVAILABLE'
  | 'NO_REENROL_COOLDOWN'
  | 'LIVENESS_PASSED'
  | 'FACE_MATCHED'
  | 'UNIQUE_CHECKIN';

export interface CheckInRuleOutcome {
  rule: CheckInRuleName;
  passed: boolean;
  reason: string;
  skipped?: boolean;
}

export interface CheckInResponse {
  checkedIn: boolean;
  code?: string;
  message?: string;
  record?: AttendanceRecord;
  rules: CheckInRuleOutcome[];
}
