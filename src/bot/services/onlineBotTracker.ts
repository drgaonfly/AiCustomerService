type BotMode = 'polling' | 'webhook';

interface TrackerEntry {
  mode: BotMode;
  lastSeenAt: number;
}

const entries = new Map<string, TrackerEntry>();

const ACTIVE_TTL_MS = 5 * 60 * 1000;

export function touchBot(token: string, mode?: BotMode): void {
  if (!token) return;
  const prev = entries.get(token);
  entries.set(token, {
    mode: mode || prev?.mode || 'webhook',
    lastSeenAt: Date.now(),
  });
}

export function getBotPresence(token: string): {
  mode: BotMode | null;
  lastSeenAt: number | null;
  online: boolean;
} {
  const entry = entries.get(token);
  if (!entry) return { mode: null, lastSeenAt: null, online: false };
  return {
    mode: entry.mode,
    lastSeenAt: entry.lastSeenAt,
    online: Date.now() - entry.lastSeenAt < ACTIVE_TTL_MS,
  };
}

export function pruneTracker(): void {
  const now = Date.now();
  for (const [token, entry] of entries) {
    if (now - entry.lastSeenAt > ACTIVE_TTL_MS * 6) entries.delete(token);
  }
}

export function removeBot(token: string): void {
  if (token) entries.delete(token);
}
