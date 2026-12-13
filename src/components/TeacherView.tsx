import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  MapPin,
  Play,
  QrCode,
  RefreshCw,
  ShieldCheck,
  StopCircle,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  AttendanceRecord,
  IssuedQrToken,
  MeResponse,
  PendingEnrollmentStudent,
  PublicSessionView,
} from '../types';

interface TeacherViewProps {
  me: MeResponse;
}

export function TeacherView({ me }: TeacherViewProps) {
  const [sessions, setSessions] = useState<PublicSessionView[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [qr, setQr] = useState<IssuedQrToken | null>(null);
  const [countdown, setCountdown] = useState<number>(15);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [pendingEnrolments, setPendingEnrolments] = useState<PendingEnrollmentStudent[]>([]);

  const [title, setTitle] = useState('');
  const [centerLat, setCenterLat] = useState<string>('');
  const [centerLng, setCenterLng] = useState<string>('');
  const [radiusMeters, setRadiusMeters] = useState<number>(50);
  const [maxGpsAccuracyMeters, setMaxGpsAccuracyMeters] = useState<number>(50);
  const [livenessThreshold, setLivenessThreshold] = useState<number>(80);
  const [faceMatchThreshold, setFaceMatchThreshold] = useState<number>(90);
  const [headcountLimitInput, setHeadcountLimitInput] = useState<string>('');
  const [editHeadcountInput, setEditHeadcountInput] = useState<string>('');
  const [startDemoMode, setStartDemoMode] = useState<boolean>(false);

  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualReason, setManualReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const selectedSession = sessions.find((s) => s.sessionId === selectedSessionId) ?? null;

  const loadAttendance = useCallback(async (sessionId: string) => {
    if (!sessionId) return;
    try {
      const res = await apiClient.getSessionAttendance(sessionId);
      setAttendance(res.records);
    } catch (err) {
      console.error(err);
    }
  }, []);

  const refreshQr = useCallback(async (sessionId: string) => {
    try {
      const res = await apiClient.getSessionQr(sessionId);
      setQr(res.qr);
      setCountdown(res.qr.secondsRemaining);
    } catch (err) {
      console.error(err);
    }
  }, []);

  const loadPendingEnrolments = useCallback(async () => {
    try {
      const res = await apiClient.listPendingEnrollments();
      setPendingEnrolments(res.students);
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiClient
      .listPendingEnrollments()
      .then((res) => {
        if (active) setPendingEnrolments(res.students);
      })
      .catch((err) => console.error(err));

    const timer = window.setInterval(() => {
      void loadPendingEnrolments();
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loadPendingEnrolments]);

  useEffect(() => {
    let active = true;
    apiClient
      .listTeacherSessions()
      .then((res) => {
        if (!active) return;
        setSessions(res.sessions);
        setSelectedSessionId((prev) => {
          if (prev && res.sessions.some((s) => s.sessionId === prev)) return prev;
          const activeSession = res.sessions.find((s) => s.status === 'ACTIVE');
          return activeSession?.sessionId || res.sessions[0]?.sessionId || '';
        });
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to load sessions.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedStatus = selectedSession?.status;

  // Poll attendance every 5s for active session, or load once for ended session.
  useEffect(() => {
    if (!selectedSessionId) return;
    let active = true;
    apiClient
      .getSessionAttendance(selectedSessionId)
      .then((res) => {
        if (active) setAttendance(res.records);
      })
      .catch((err) => console.error(err));

    if (selectedStatus !== 'ACTIVE') {
      return () => {
        active = false;
      };
    }

    const timer = window.setInterval(() => {
      void loadAttendance(selectedSessionId);
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedSessionId, selectedStatus, loadAttendance]);

  // Fetch & auto-rotate 15-second QR token while selected session is ACTIVE.
  useEffect(() => {
    if (!selectedSessionId || selectedStatus !== 'ACTIVE') {
      return;
    }
    let active = true;
    apiClient
      .getSessionQr(selectedSessionId)
      .then((res) => {
        if (!active) return;
        setQr(res.qr);
        setCountdown(res.qr.secondsRemaining);
      })
      .catch((err) => console.error(err));

    const tick = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void refreshQr(selectedSessionId);
          return 15;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(tick);
    };
  }, [selectedSessionId, selectedStatus, refreshQr]);

  const activeQr =
    selectedSession && selectedSession.status === 'ACTIVE' && qr?.sessionId === selectedSession.sessionId
      ? qr
      : null;

  function handleUseMyLocation() {
    setErrorMsg(null);
    if (!navigator.geolocation) {
      setErrorMsg('Geolocation is not supported by this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCenterLat(pos.coords.latitude.toFixed(6));
        setCenterLng(pos.coords.longitude.toFixed(6));
      },
      (err) => setErrorMsg(`Location error: ${err.message}`),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  async function handleStartSession(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    const latNum = centerLat ? Number(centerLat) : undefined;
    const lngNum = centerLng ? Number(centerLng) : undefined;

    if (!startDemoMode && (latNum === undefined || lngNum === undefined || Number.isNaN(latNum) || Number.isNaN(lngNum))) {
      setErrorMsg('Capture your GPS location first (or enable Demo Mode).');
      return;
    }

    const parsedHeadcount = headcountLimitInput.trim()
      ? Number(headcountLimitInput.trim())
      : null;
    if (
      parsedHeadcount !== null &&
      (!Number.isInteger(parsedHeadcount) || parsedHeadcount < 1 || parsedHeadcount > 5000)
    ) {
      setErrorMsg('Headcount limit must be a whole number between 1 and 5000.');
      return;
    }

    setBusy(true);
    try {
      const res = await apiClient.startSession({
        title,
        centerLat: latNum,
        centerLng: lngNum,
        radiusMeters,
        maxGpsAccuracyMeters,
        livenessThreshold,
        faceMatchThreshold,
        headcountLimit: parsedHeadcount,
        demoMode: startDemoMode,
      });
      setTitle('');
      setHeadcountLimitInput('');
      setEditHeadcountInput(
        res.session.headcountLimit !== null ? String(res.session.headcountLimit) : ''
      );
      setSessions((prev) => [res.session, ...prev]);
      setSelectedSessionId(res.session.sessionId);
      setQr(res.qr);
      setCountdown(res.qr.secondsRemaining);
      setStatusMsg(`Started session "${res.session.title}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start session.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateHeadcount(newLimit: number | null) {
    if (!selectedSession) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.setHeadcountLimit(selectedSession.sessionId, newLimit);
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === res.session.sessionId ? res.session : s))
      );
      setEditHeadcountInput(
        res.session.headcountLimit !== null ? String(res.session.headcountLimit) : ''
      );
      setStatusMsg(
        res.session.headcountLimit !== null
          ? `Headcount cap set to ${res.session.headcountLimit} students.`
          : 'Headcount cap cleared (unlimited).'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update headcount limit.');
    }
  }

  async function handleToggleDemoMode() {
    if (!selectedSession) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.setDemoMode(selectedSession.sessionId, !selectedSession.demoMode);
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === res.session.sessionId ? res.session : s))
      );
      setStatusMsg(
        res.session.demoMode
          ? 'Demo Mode enabled: location check will be skipped.'
          : 'Demo Mode disabled: 50m location check enforced.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not toggle Demo Mode.');
    }
  }

  async function handleEndSession() {
    if (!selectedSession) return;
    setErrorMsg(null);
    try {
      const res = await apiClient.endSession(selectedSession.sessionId);
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === res.session.sessionId ? res.session : s))
      );
      setQr(null);
      setStatusMsg(`Ended session "${res.session.title}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to end session.');
    }
  }

  async function handleManualMark(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSession) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      await apiClient.markManualAttendance(selectedSession.sessionId, {
        studentEmail: manualEmail,
        studentName: manualName || undefined,
        reason: manualReason,
      });
      setManualEmail('');
      setManualName('');
      setManualReason('');
      setStatusMsg('Manual attendance recorded.');
      await loadAttendance(selectedSession.sessionId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Manual mark failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyQrPayload() {
    if (!activeQr) return;
    await navigator.clipboard.writeText(activeQr.qrPayload);
    setStatusMsg('Copied QR payload JSON to clipboard for testing.');
  }

  async function handleApprovalDecision(studentId: string, decision: 'APPROVED' | 'REJECTED') {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.decideEnrollmentApproval(studentId, decision);
      setPendingEnrolments((prev) => prev.filter((s) => s.userId !== studentId));
      setStatusMsg(
        decision === 'APPROVED'
          ? 'Approved student for first-time face enrolment.'
          : 'Rejected student enrolment request.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update approval.');
    }
  }

  async function handleRevokeAttendance(rec: AttendanceRecord) {
    if (!selectedSession) return;
    if (!window.confirm(`Revoke attendance for ${rec.studentName} (${rec.studentEmail})?`)) {
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiClient.revokeAttendance(selectedSession.sessionId, rec.studentId);
      setAttendance((prev) => prev.filter((a) => a.studentId !== rec.studentId));
      setSessions((prev) =>
        prev.map((s) =>
          s.sessionId === selectedSession.sessionId
            ? { ...s, attendanceCount: Math.max(0, s.attendanceCount - 1) }
            : s
        )
      );
      setStatusMsg(`Revoked attendance for ${rec.studentEmail}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to revoke attendance.');
    }
  }

  return (
    <div className="stack-lg">
      {errorMsg && <div className="banner banner-error">{errorMsg}</div>}
      {statusMsg && <div className="banner banner-success">{statusMsg}</div>}

      {/* 0. Pending First-Time Enrolment Approvals */}
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <ShieldCheck size={20} />
            <h2>First-Time Enrolment Approvals ({pendingEnrolments.length})</h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void loadPendingEnrolments()}
          >
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>

        {pendingEnrolments.length === 0 ? (
          <p className="muted small">
            No pending first-time face enrolment requests. New students must be approved before
            enrolling.
          </p>
        ) : (
          <div className="stack-sm">
            {pendingEnrolments.map((stu) => (
              <div key={stu.userId} className="meta-box row-wrap" style={{ justifyContent: 'space-between' }}>
                <div>
                  <strong>{stu.name}</strong> <span className="muted small">({stu.email})</span>
                  <div className="muted small">
                    Requested {new Date(stu.enrollmentRequestedAt).toLocaleTimeString()}
                  </div>
                </div>
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleApprovalDecision(stu.userId, 'APPROVED')}
                  >
                    <Check size={14} />
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void handleApprovalDecision(stu.userId, 'REJECTED')}
                  >
                    <X size={14} />
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 1. Start Session */}
      <section className="card">
        <div className="card-header">
          <div className="card-title">
            <Play size={20} />
            <h2>Start Attendance Session</h2>
          </div>
          <span className="pill pill-blue">Teacher: {me.name}</span>
        </div>

        <form className="stack-md" onSubmit={handleStartSession}>
          <div>
            <label className="field-label" htmlFor="session-title">
              Session / Class Title
            </label>
            <input
              id="session-title"
              className="input"
              required
              minLength={2}
              maxLength={100}
              placeholder="e.g. CS401 — Hackathon Demo"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="stack-sm">
            <div className="row-wrap">
              <button type="button" className="btn btn-secondary" onClick={handleUseMyLocation}>
                <MapPin size={18} />
                Use My Location as Centre
              </button>
              {centerLat && centerLng && (
                <span className="muted small">
                  Centre: {centerLat}, {centerLng}
                </span>
              )}
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="field-label" htmlFor="radius-m">
                Radius (m)
              </label>
              <input
                id="radius-m"
                type="number"
                className="input"
                min={10}
                max={5000}
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="gps-acc">
                Max GPS Accuracy (m)
              </label>
              <input
                id="gps-acc"
                type="number"
                className="input"
                min={5}
                max={1000}
                value={maxGpsAccuracyMeters}
                onChange={(e) => setMaxGpsAccuracyMeters(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="live-thresh">
                Liveness Threshold (%)
              </label>
              <input
                id="live-thresh"
                type="number"
                className="input"
                min={1}
                max={100}
                value={livenessThreshold}
                onChange={(e) => setLivenessThreshold(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="face-thresh">
                Face Match Threshold (%)
              </label>
              <input
                id="face-thresh"
                type="number"
                className="input"
                min={50}
                max={100}
                value={faceMatchThreshold}
                onChange={(e) => setFaceMatchThreshold(Number(e.target.value))}
              />
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="headcount-limit">
              Class Headcount Limit (optional — stops buddy attendance)
            </label>
            <input
              id="headcount-limit"
              type="number"
              className="input"
              min={1}
              max={5000}
              placeholder="Leave blank for unlimited"
              value={headcountLimitInput}
              onChange={(e) => setHeadcountLimitInput(e.target.value)}
            />
          </div>

          <label className="checkbox-row demo-checkbox">
            <input
              type="checkbox"
              checked={startDemoMode}
              onChange={(e) => setStartDemoMode(e.target.checked)}
            />
            <span>
              <strong>Demo Mode (Skip Location Check)</strong> — visibly labelled for remote demos
            </span>
          </label>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            Start Session & Generate 15s QR
          </button>
        </form>
      </section>

      {/* 2. Session Selector & Rotating QR */}
      {sessions.length > 0 && (
        <section className="card">
          <div className="card-header">
            <div className="card-title">
              <QrCode size={20} />
              <h2>Session QR & Controls</h2>
            </div>
            <select
              className="select"
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
            >
              {sessions.map((s) => (
                <option key={s.sessionId} value={s.sessionId}>
                  {s.title} ({s.status})
                </option>
              ))}
            </select>
          </div>

          {selectedSession && (
            <div className="stack-md">
              {selectedSession.demoMode && (
                <div className="banner banner-demo">
                  <AlertTriangle size={18} />
                  <span>
                    <strong>DEMO MODE ENABLED (Teacher Only):</strong> GPS & {selectedSession.radiusMeters} m
                    radius checks are skipped for this session.
                  </span>
                </div>
              )}

              <div className="row-wrap">
                <span
                  className={`pill ${selectedSession.status === 'ACTIVE' ? 'pill-green' : 'pill-muted'}`}
                >
                  {selectedSession.status}
                </span>
                <span className="pill pill-blue">
                  Headcount:{' '}
                  {selectedSession.headcountLimit !== null
                    ? `${attendance.length} / ${selectedSession.headcountLimit}`
                    : `${attendance.length} (Unlimited)`}
                </span>
                <span className="muted small">
                  Radius: {selectedSession.radiusMeters}m | Max GPS: {selectedSession.maxGpsAccuracyMeters}m |
                  Liveness ≥ {selectedSession.livenessThreshold}% | Face ≥ {selectedSession.faceMatchThreshold}%
                </span>
              </div>

              {selectedSession.status === 'ACTIVE' && (
                <>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleToggleDemoMode}
                    >
                      {selectedSession.demoMode ? 'Disable Demo Mode' : 'Enable Demo Mode'}
                    </button>
                    <button type="button" className="btn btn-danger" onClick={handleEndSession}>
                      <StopCircle size={18} />
                      End Session
                    </button>
                  </div>

                  <div className="row-gap">
                    <input
                      type="number"
                      className="input"
                      min={1}
                      max={5000}
                      placeholder={
                        selectedSession.headcountLimit !== null
                          ? `Current cap: ${selectedSession.headcountLimit}`
                          : 'Set headcount cap (e.g. 30)'
                      }
                      value={editHeadcountInput}
                      onChange={(e) => setEditHeadcountInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        const n = Number(editHeadcountInput.trim());
                        if (!Number.isInteger(n) || n < 1 || n > 5000) {
                          setErrorMsg('Enter a whole number between 1 and 5000.');
                          return;
                        }
                        void handleUpdateHeadcount(n);
                      }}
                    >
                      Set Cap
                    </button>
                    {selectedSession.headcountLimit !== null && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void handleUpdateHeadcount(null)}
                      >
                        Clear Cap
                      </button>
                    )}
                  </div>

                  {activeQr && (
                    <div className="qr-stage">
                      <div className="qr-card-frame">
                        <QRCodeSVG value={activeQr.qrPayload} size={220} level="M" includeMargin />
                      </div>
                      <div className="qr-countdown">
                        Rotates in <strong>{countdown}s</strong> (15s window)
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${Math.round((countdown / 15) * 100)}%` }}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={handleCopyQrPayload}
                      >
                        <Copy size={14} />
                        Copy QR Payload for Desktop Demo
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* 3. Live Check-ins, Manual Attendance & CSV Export */}
      {selectedSession && (
        <section className="card">
          <div className="card-header">
            <div className="card-title">
              <Users size={20} />
              <h2>Check-Ins ({attendance.length})</h2>
            </div>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => loadAttendance(selectedSession.sessionId)}
              >
                <RefreshCw size={15} />
                Refresh
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => apiClient.exportSessionCsv(selectedSession.sessionId)}
              >
                <Download size={15} />
                Export CSV
              </button>
            </div>
          </div>

          {attendance.length === 0 ? (
            <p className="muted">No students checked in yet. Live check-ins refresh every 5 seconds.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Type</th>
                    <th>Time</th>
                    <th>Verification</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {attendance.map((rec) => (
                    <tr key={`${rec.sessionId}-${rec.studentId}`}>
                      <td>
                        <div>{rec.studentName}</div>
                        <div className="small muted">{rec.studentEmail}</div>
                      </td>
                      <td>
                        <span
                          className={`pill ${rec.checkInType === 'BIOMETRIC' ? 'pill-green' : 'pill-amber'}`}
                        >
                          {rec.checkInType}
                        </span>
                      </td>
                      <td className="small">{new Date(rec.checkedInAt).toLocaleTimeString()}</td>
                      <td className="small muted">
                        {rec.checkInType === 'MANUAL'
                          ? `Reason: ${rec.manualReason}`
                          : `${
                              rec.demoModeUsed
                                ? 'Demo Mode'
                                : `${rec.distanceMeters ?? '-'}m (±${rec.gpsAccuracyMeters ?? '-'}m)`
                            } • Live ${rec.livenessConfidence ?? '-'}% • Match ${rec.faceSimilarity ?? '-'}%`}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => void handleRevokeAttendance(rec)}
                        >
                          <Trash2 size={14} />
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <hr className="divider" />

          <form className="stack-sm" onSubmit={handleManualMark}>
            <h3 className="step-heading">
              <UserPlus size={16} /> Mark Attendance Manually
            </h3>
            <div className="grid-2">
              <input
                type="email"
                className="input"
                required
                placeholder="Student email"
                value={manualEmail}
                onChange={(e) => setManualEmail(e.target.value)}
              />
              <input
                type="text"
                className="input"
                placeholder="Student name (optional)"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
              />
            </div>
            <div className="row-gap">
              <input
                type="text"
                className="input"
                required
                minLength={3}
                maxLength={300}
                placeholder="Required reason (e.g. phone camera malfunction)"
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
              />
              <button type="submit" className="btn btn-secondary" disabled={busy}>
                Mark Present
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
