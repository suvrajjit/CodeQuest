export function parseQrPayload(raw: string): { sessionId: string; token: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { sessionId?: unknown; token?: unknown };
    if (typeof parsed.sessionId === 'string' && typeof parsed.token === 'string') {
      return { sessionId: parsed.sessionId.trim(), token: parsed.token.trim() };
    }
  } catch {
    if (trimmed.includes('|')) {
      const [sessionId, token] = trimmed.split('|');
      if (sessionId && token) {
        return { sessionId: sessionId.trim(), token: token.trim() };
      }
    }
  }
  return null;
}
