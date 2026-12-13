import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const QR_ROTATION_SECONDS = 15;
export const QR_GRACE_SECONDS = 5;

export function generateQrSecret(): string {
  return randomBytes(32).toString('hex');
}

export function getTimeStep(nowMs: number, rotationSeconds = QR_ROTATION_SECONDS): number {
  return Math.floor(nowMs / (rotationSeconds * 1000));
}

export function signQrStep(sessionId: string, secret: string, step: number): string {
  const sig = createHmac('sha256', secret)
    .update(`${sessionId}:${step}`)
    .digest('base64url');
  return `${step}.${sig}`;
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

export function issueQrToken(
  sessionId: string,
  secret: string,
  nowMs = Date.now(),
  rotationSeconds = QR_ROTATION_SECONDS
): IssuedQrToken {
  const step = getTimeStep(nowMs, rotationSeconds);
  const token = signQrStep(sessionId, secret, step);
  const windowEndMs = (step + 1) * rotationSeconds * 1000;
  const secondsRemaining = Math.max(1, Math.ceil((windowEndMs - nowMs) / 1000));

  return {
    sessionId,
    token,
    step,
    rotationSeconds,
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(windowEndMs).toISOString(),
    secondsRemaining,
    qrPayload: JSON.stringify({ sessionId, token }),
  };
}

export interface QrVerificationResult {
  valid: boolean;
  code?: 'QR_MISSING' | 'QR_MALFORMED' | 'QR_INVALID_SIGNATURE' | 'QR_EXPIRED';
  reason: string;
  step?: number;
}

export function verifyQrToken(params: {
  token: string;
  sessionId: string;
  secret: string;
  nowMs?: number;
  rotationSeconds?: number;
  graceSeconds?: number;
}): QrVerificationResult {
  const {
    token,
    sessionId,
    secret,
    nowMs = Date.now(),
    rotationSeconds = QR_ROTATION_SECONDS,
    graceSeconds = QR_GRACE_SECONDS,
  } = params;

  if (!token || typeof token !== 'string') {
    return { valid: false, code: 'QR_MISSING', reason: 'QR token is missing.' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, code: 'QR_MALFORMED', reason: 'QR token format is invalid.' };
  }

  const step = Number(parts[0]);
  if (!Number.isInteger(step) || step < 0) {
    return { valid: false, code: 'QR_MALFORMED', reason: 'QR token time step is invalid.' };
  }

  const expected = signQrStep(sessionId, secret, step);
  const actualBuf = Buffer.from(token.trim(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return {
      valid: false,
      code: 'QR_INVALID_SIGNATURE',
      reason: 'QR token signature does not match this session.',
    };
  }

  const currentStep = getTimeStep(nowMs, rotationSeconds);
  if (step === currentStep) {
    return { valid: true, reason: 'QR token is current and valid.', step };
  }

  const elapsedIntoCurrentMs = nowMs - currentStep * rotationSeconds * 1000;
  if (step === currentStep - 1 && elapsedIntoCurrentMs <= graceSeconds * 1000) {
    return { valid: true, reason: 'QR token accepted within scan grace window.', step };
  }

  return {
    valid: false,
    code: 'QR_EXPIRED',
    reason: `QR token has expired (rotates every ${rotationSeconds}s). Scan the latest QR code.`,
    step,
  };
}
