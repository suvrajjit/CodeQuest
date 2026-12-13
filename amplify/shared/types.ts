export type UserRole = 'teacher' | 'student';

export type SessionStatus = 'ACTIVE' | 'ENDED';

export type CheckInType = 'BIOMETRIC' | 'MANUAL';

export type EnrollmentApprovalStatus = 'NOT_REQUESTED' | 'PENDING' | 'APPROVED' | 'REJECTED';

export interface UserProfileRecord {
  userId: string;
  email: string;
  name: string;
  consentGivenAt?: string;
  consentVersion?: string;
  enrollmentApprovalStatus?: EnrollmentApprovalStatus;
  enrollmentRequestedAt?: string | null;
  enrollmentApprovedBy?: string | null;
  enrollmentApprovedAt?: string | null;
  firstEnrolledAt?: string | null;
  reEnrolledAt?: string | null;
  qrCooldownUntil?: string | null;
  faceId?: string | null;
  collectionId?: string | null;
  enrolledAt?: string | null;
  updatedAt: string;
}

export interface SessionRecord {
  sessionId: string;
  teacherId: string;
  teacherEmail: string;
  teacherName: string;
  title: string;
  status: SessionStatus;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  maxGpsAccuracyMeters: number;
  livenessThreshold: number;
  faceMatchThreshold: number;
  headcountLimit: number | null;
  attendanceCount: number;
  demoMode: boolean;
  qrSecret: string;
  startedAt: string;
  endedAt: string | null;
}

export interface PublicSessionView {
  sessionId: string;
  teacherId: string;
  teacherName: string;
  title: string;
  status: SessionStatus;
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

export interface AttendanceRecord {
  sessionId: string;
  studentId: string;
  studentEmail: string;
  studentName: string;
  sessionTitle: string;
  checkInType: CheckInType;
  checkedInAt: string;
  distanceMeters: number | null;
  gpsAccuracyMeters: number | null;
  demoModeUsed: boolean;
  livenessConfidence: number | null;
  faceSimilarity: number | null;
  manualReason: string | null;
  markedByTeacherId: string | null;
}

export type LivenessChallengeType = 'LOOK_STRAIGHT' | 'SMILE';

export interface LivenessSessionRecord {
  livenessSessionId: string;
  userId: string;
  purpose: 'ENROL' | 'CHECKIN';
  sessionId: string | null;
  challenge: LivenessChallengeType;
  used: boolean;
  createdAt: string;
  ttl: number;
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
