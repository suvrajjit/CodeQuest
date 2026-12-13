import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  History,
  MapPin,
  ShieldCheck,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiClient } from '../api/client';
import type {
  AttendanceRecord,
  CheckInResponse,
  CheckInRuleName,
  MeResponse,
  PublicSessionView,
} from '../types';
import { LivenessCheckPanel } from './LivenessCheckPanel';
import { QrScannerPanel } from './QrScannerPanel';

interface StudentViewProps {
  me: MeResponse;
  onRefreshMe: () => Promise<void>;
}

const RULE_LABELS: Record<CheckInRuleName, string> = {
  SESSION_ACTIVE: '1. Session is active',
  QR_VALID: '2. QR token is current & unexpired (15s rotation)',
  LOCATION_WITHIN_RADIUS: '3. Location within radius & GPS accuracy OK',
  UNIQUE_CHECKIN: '4. One check-in per student per session',
  HEADCOUNT_AVAILABLE: '5. Class headcount limit not exceeded',
  NO_REENROL_COOLDOWN: '6. No 20-minute post-re-enrolment QR cooldown',
  LIVENESS_PASSED: '7. Server-verified Face Liveness threshold',
  FACE_MATCHED: '8. Face matches enrolled student profile',
};

interface GeoState {
  lat: number;
  lng: number;
  accuracyMeters: number;
}

export function StudentView({ me, onRefreshMe }: StudentViewProps) {
  const [consentChecked, setConsentChecked] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [activeSessions, setActiveSessions] = useState<PublicSessionView[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [qrToken, setQrToken] = useState('');
  const [geo, setGeo] = useState<GeoState | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);

  const [activeLiveness, setActiveLiveness] = useState<{
    livenessSessionId: string;
    challengePrompt: string;
    purpose: 'ENROL' | 'CHECKIN';
  } | null>(null);

  const [checkInResult, setCheckInResult] = useState<CheckInResponse | null>(null);
  const [history, setHistory] = useState<AttendanceRecord[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const loadStudentData = useCallback(async () => {
    try {
      const [sessionsRes, historyRes] = await Promise.all([
        apiClient.listActiveSessions(),
        apiClient.getStudentAttendance(),
      ]);
      setActiveSessions(sessionsRes.sessions);
      setHistory(historyRes.records);
    } catch (err) {
      console.error(err);
    }
  }, []);

  const handleLivenessError = useCallback((msg: string) => {
    setActiveLiveness(null);
    setErrorMsg(msg);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([apiClient.listActiveSessions(), apiClient.getStudentAttendance()])
      .then(([sessionsRes, historyRes]) => {
        if (!active) return;
        setActiveSessions(sessionsRes.sessions);
        setHistory(historyRes.records);
      })
      .catch((err) => console.error(err));
    return () => {
      active = false;
    };
  }, []);

  // Poll approval status while waiting for first-time teacher approval.
  useEffect(() => {
    if (me.hasCompletedInitialEnrollment || me.enrollmentApprovalStatus !== 'PENDING') {
      return;
    }
    const timer = window.setInterval(() => {
      void onRefreshMe();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [me.hasCompletedInitialEnrollment, me.enrollmentApprovalStatus, onRefreshMe]);

  // Tick once per second while post-re-enrolment 20-minute QR cooldown is active.
  useEffect(() => {
    if (!me.qrCooldownUntil) return;
    const targetMs = Date.parse(me.qrCooldownUntil);
    if (Number.isNaN(targetMs) || Date.now() >= targetMs) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [me.qrCooldownUntil]);

  const cooldownMsRemaining = me.qrCooldownUntil
    ? Math.max(0, Date.parse(me.qrCooldownUntil) - nowMs)
    : 0;
  const cooldownActive = cooldownMsRemaining > 0;
  const cooldownMinutes = Math.floor(cooldownMsRemaining / 60000);
  const cooldownSeconds = Math.floor((cooldownMsRemaining % 60000) / 1000);
  const needsTeacherApproval =
    !me.hasCompletedInitialEnrollment && me.enrollmentApprovalStatus !== 'APPROVED';

  const selectedSession = activeSessions.find((s) => s.sessionId === selectedSessionId) ?? null;

  async function handleGiveConsent() {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyMessage('Recording biometric privacy consent...');
    try {
      await apiClient.submitConsent();
      await onRefreshMe();
      setSuccessMsg('Consent recorded. Request teacher approval for your first-time enrolment.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save consent.');
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleRequestApproval() {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyMessage('Sending first-time enrolment approval request to teachers...');
    try {
      await apiClient.requestEnrollmentApproval();
      await onRefreshMe();
      setSuccessMsg('Approval request sent. Waiting for a teacher to approve.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to request approval.');
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleStartEnrol() {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyMessage('Starting Face Liveness session for enrolment...');
    try {
      const res = await apiClient.createLivenessSession('ENROL');
      setActiveLiveness({
        livenessSessionId: res.livenessSessionId,
        challengePrompt: res.challengePrompt,
        purpose: 'ENROL',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start liveness session.');
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleDeleteFace() {
    if (!window.confirm('Delete your enrolled Face ID from GatePass and Amazon Rekognition?')) {
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyMessage('Deleting face data...');
    try {
      await apiClient.deleteFaceData();
      await onRefreshMe();
      setSuccessMsg('Your face ID has been permanently deleted from Amazon Rekognition.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete face data.');
    } finally {
      setBusyMessage(null);
    }
  }

  function handleCaptureGps() {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('Geolocation is not supported by this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeo({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters: Math.round(pos.coords.accuracy),
        });
      },
      (err) => {
        setGeoError(`Location error: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  async function handleStartCheckInLiveness() {
    setErrorMsg(null);
    setSuccessMsg(null);
    setCheckInResult(null);

    if (!selectedSessionId || !qrToken) {
      setErrorMsg('Scan the session QR code (or paste its payload) first.');
      return;
    }
    if (!selectedSession?.demoMode && !geo) {
      setErrorMsg('Share your GPS location first.');
      return;
    }

    setBusyMessage('Creating single-use Face Liveness session for check-in...');
    try {
      const res = await apiClient.createLivenessSession('CHECKIN', selectedSessionId);
      setActiveLiveness({
        livenessSessionId: res.livenessSessionId,
        challengePrompt: res.challengePrompt,
        purpose: 'CHECKIN',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not start check-in liveness.');
    } finally {
      setBusyMessage(null);
    }
  }

  async function handleLivenessComplete(livenessSessionId: string, imageBase64: string) {
    const purpose = activeLiveness?.purpose;
    setActiveLiveness(null);

    if (purpose === 'ENROL') {
      setBusyMessage('Verifying challenge & indexing face on server...');
      try {
        const res = await apiClient.enrolFace(livenessSessionId, imageBase64);
        setNowMs(Date.now());
        await onRefreshMe();
        setSuccessMsg(
          res.isReEnrollment
            ? `Face re-enrolled (confidence ${res.livenessConfidence}%). QR check-in is locked for 20 minutes to prevent proxy enrolment.`
            : `First-time face enrolment complete! Server confidence: ${res.livenessConfidence}%.`
        );
      } catch (err) {
        if (err instanceof ApiError) {
          setErrorMsg(err.message);
        } else {
          setErrorMsg('Enrolment failed.');
        }
      } finally {
        setBusyMessage(null);
      }
      return;
    }

    if (purpose === 'CHECKIN') {
      setBusyMessage('Verifying all 6 check-in rules on server...');
      try {
        const res = await apiClient.submitCheckIn(selectedSessionId, {
          qrToken,
          lat: geo?.lat,
          lng: geo?.lng,
          accuracyMeters: geo?.accuracyMeters,
          livenessSessionId,
          imageBase64,
        });
        setCheckInResult(res);
        if (res.checkedIn) {
          setSuccessMsg('Attendance checked in and verified!');
          await loadStudentData();
        } else {
          setErrorMsg(res.message || 'Check-in rejected. See rule breakdown below.');
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Check-in request failed.');
      } finally {
        setBusyMessage(null);
      }
    }
  }

  return (
    <div className="stack-lg">
      {busyMessage && <div className="banner banner-info">{busyMessage}</div>}
      {errorMsg && <div className="banner banner-error">{errorMsg}</div>}
      {successMsg && <div className="banner banner-success">{successMsg}</div>}

      {activeLiveness && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="card modal-card">
            <LivenessCheckPanel
              livenessSessionId={activeLiveness.livenessSessionId}
              challengePrompt={activeLiveness.challengePrompt}
              label={
                activeLiveness.purpose === 'ENROL'
                  ? 'Biometric Enrolment — Live Face Check'
                  : 'Session Check-In — Live Face Check'
              }
              onComplete={handleLivenessComplete}
              onCancel={() => setActiveLiveness(null)}
              onError={handleLivenessError}
            />
          </div>
        </div>
      )}

      {/* 1. Consent & Face Enrolment */}
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <ShieldCheck size={20} />
            <h2>Face Privacy & One-Time Enrolment</h2>
          </div>
          <span className={`pill ${me.faceEnrolled ? 'pill-green' : 'pill-amber'}`}>
            {me.faceEnrolled ? 'Face Enrolled' : 'Not Enrolled'}
          </span>
        </div>

        <p className="muted">
          GatePass verifies live presence via Amazon Rekognition Face Liveness and stores{' '}
          <strong>only your mathematical Face ID</strong> (no face photos are kept).
        </p>

        {!me.consentGivenAt ? (
          <div className="stack-sm">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              <span>
                I consent to biometric face liveness and indexing for attendance verification, and I
                understand I can delete my Face ID at any time.
              </span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!consentChecked || Boolean(busyMessage)}
              onClick={handleGiveConsent}
            >
              Accept Privacy Consent
            </button>
          </div>
        ) : needsTeacherApproval ? (
          <div className="stack-sm">
            {me.enrollmentApprovalStatus === 'PENDING' ? (
              <div className="banner banner-info">
                <Clock size={18} />
                <span>
                  <strong>Pending Teacher Approval:</strong> A teacher must approve your first-time
                  face enrolment before you can scan your face.
                </span>
              </div>
            ) : me.enrollmentApprovalStatus === 'REJECTED' ? (
              <div className="banner banner-error">
                Your previous enrolment request was rejected by a teacher. You can re-request
                approval below.
              </div>
            ) : (
              <p className="inline-warn">
                First-time face enrolment requires teacher approval before proceeding.
              </p>
            )}
            <div className="row-wrap">
              {me.enrollmentApprovalStatus !== 'PENDING' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(busyMessage)}
                  onClick={handleRequestApproval}
                >
                  Request Teacher Approval
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={Boolean(busyMessage)}
                onClick={() => void onRefreshMe()}
              >
                Check Approval Status
              </button>
            </div>
          </div>
        ) : (
          <div className="stack-sm">
            {!me.hasCompletedInitialEnrollment && (
              <div className="banner banner-success">
                Teacher approved your first-time enrolment. You can enrol your face below.
              </div>
            )}
            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busyMessage) || Boolean(activeLiveness)}
                onClick={handleStartEnrol}
              >
                <UserCheck size={18} />
                {me.hasCompletedInitialEnrollment ? 'Re-enrol Face' : 'Enrol Face Now'}
              </button>
              {me.faceEnrolled && (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={Boolean(busyMessage)}
                  onClick={handleDeleteFace}
                >
                  <Trash2 size={18} />
                  Delete Face Data
                </button>
              )}
            </div>
            {me.hasCompletedInitialEnrollment && (
              <p className="muted small">
                Note: Re-enrolling your face blocks QR code check-ins for 20 minutes as a barrier
                against proxy enrolment.
              </p>
            )}
          </div>
        )}
      </section>

      {/* 2. Check In */}
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <ClipboardCheck size={20} />
            <h2>Check In to Session</h2>
          </div>
          {selectedSession?.demoMode && (
            <span className="pill pill-demo">DEMO MODE: Location Skipped</span>
          )}
        </div>

        {!me.faceEnrolled && (
          <p className="inline-warn">
            Complete consent and one-time face enrolment above before checking in.
          </p>
        )}

        {cooldownActive && (
          <div className="banner banner-demo" style={{ marginBottom: '0.75rem' }}>
            <Clock size={18} />
            <span>
              <strong>20-Minute Re-Enrolment Cooldown Active:</strong> QR scanning and check-in are
              locked for <strong>{cooldownMinutes}m {cooldownSeconds}s</strong> to prevent proxy
              enrolment.
            </span>
          </div>
        )}

        <div className="stack-md">
          <div>
            <h3 className="step-heading">Step 1: Scan Session QR</h3>
            <QrScannerPanel
              disabled={Boolean(activeLiveness) || cooldownActive}
              onScanned={(sid, tok) => {
                setSelectedSessionId(sid);
                setQrToken(tok);
                setErrorMsg(null);
                if (!activeSessions.some((s) => s.sessionId === sid)) {
                  void loadStudentData();
                }
              }}
            />
            {selectedSessionId && (
              <div className="meta-box">
                <div>
                  <strong>Session:</strong>{' '}
                  {selectedSession ? selectedSession.title : selectedSessionId}
                </div>
                {selectedSession?.headcountLimit != null && (
                  <div>
                    <strong>Class Headcount:</strong> {selectedSession.attendanceCount} /{' '}
                    {selectedSession.headcountLimit} checked in
                  </div>
                )}
                <div>
                  <strong>QR Token:</strong> <code>{qrToken.slice(0, 22)}...</code>
                </div>
              </div>
            )}
          </div>

          <div>
            <h3 className="step-heading">Step 2: Share GPS Location</h3>
            {selectedSession?.demoMode ? (
              <div className="banner banner-demo">
                <strong>Teacher Demo Mode Active:</strong> Location & radius checks are skipped for
                this session.
              </div>
            ) : (
              <div className="stack-sm">
                <button type="button" className="btn btn-secondary" onClick={handleCaptureGps}>
                  <MapPin size={18} />
                  {geo ? 'Refresh GPS Location' : 'Share My Location'}
                </button>
                {geo && (
                  <p className="muted small">
                    Captured: {geo.lat.toFixed(5)}, {geo.lng.toFixed(5)} (accuracy ±
                    {geo.accuracyMeters} m
                    {selectedSession
                      ? `, radius limit ${selectedSession.radiusMeters} m, max GPS accuracy ${selectedSession.maxGpsAccuracyMeters} m`
                      : ''}
                    )
                  </p>
                )}
                {geo &&
                  selectedSession &&
                  geo.accuracyMeters > selectedSession.maxGpsAccuracyMeters && (
                    <p className="inline-error">
                      GPS accuracy (±{geo.accuracyMeters} m) exceeds this session's max GPS accuracy
                      ({selectedSession.maxGpsAccuracyMeters} m). Use Teacher Demo Mode or start a
                      session with Max GPS Accuracy ≥ {geo.accuracyMeters} m.
                    </p>
                  )}
                {geoError && <p className="inline-error">{geoError}</p>}
              </div>
            )}
          </div>

          <div>
            <h3 className="step-heading">Step 3: Face Liveness & Submit</h3>
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={
                cooldownActive ||
                !me.faceEnrolled ||
                !selectedSessionId ||
                !qrToken ||
                Boolean(busyMessage)
              }
              onClick={handleStartCheckInLiveness}
            >
              Verify Face Liveness & Check In
            </button>
            {errorMsg && <div className="banner banner-error" style={{ marginTop: '0.6rem' }}>{errorMsg}</div>}
            {successMsg && <div className="banner banner-success" style={{ marginTop: '0.6rem' }}>{successMsg}</div>}
          </div>
        </div>

        {checkInResult && (
          <div className="rules-panel">
            <h3>Verification Breakdown</h3>
            <ul className="rules-list">
              {checkInResult.rules.map((r) => (
                <li
                  key={r.rule}
                  className={`rule-item ${
                    r.skipped ? 'rule-skipped' : r.passed ? 'rule-passed' : 'rule-failed'
                  }`}
                >
                  {r.passed ? (
                    <CheckCircle2 size={18} className="icon-pass" />
                  ) : (
                    <XCircle size={18} className={r.skipped ? 'icon-skip' : 'icon-fail'} />
                  )}
                  <div>
                    <strong>{RULE_LABELS[r.rule] ?? r.rule}</strong>
                    <div className="muted small">{r.reason}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* 3. Attendance History */}
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <History size={20} />
            <h2>My Attendance History</h2>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={loadStudentData}>
            Refresh
          </button>
        </div>

        {history.length === 0 ? (
          <p className="muted">No attendance records yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Method</th>
                  <th>Checked In</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {history.map((rec) => (
                  <tr key={`${rec.sessionId}-${rec.studentId}`}>
                    <td>{rec.sessionTitle}</td>
                    <td>
                      <span className={`pill ${rec.checkInType === 'BIOMETRIC' ? 'pill-green' : 'pill-amber'}`}>
                        {rec.checkInType}
                      </span>
                    </td>
                    <td>{new Date(rec.checkedInAt).toLocaleString()}</td>
                    <td className="small muted">
                      {rec.checkInType === 'MANUAL'
                        ? `Manual: ${rec.manualReason}`
                        : rec.demoModeUsed
                          ? 'Demo Mode (location skipped)'
                          : `${rec.distanceMeters ?? '-'} m away`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
