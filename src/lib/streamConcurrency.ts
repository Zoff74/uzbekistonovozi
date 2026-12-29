export interface StreamSlotRelease {
  release: () => void;
  touch: () => void;
}

export type StreamAcquireResult =
  | { allowed: true; slot: StreamSlotRelease }
  | { allowed: false; retryAfterSec: number };

interface ActiveSlotEntry {
  count: number;
  updatedAt: number;
}

const g = globalThis as any;
if (!g.__uzovStreamConcurrencyMap) {
  g.__uzovStreamConcurrencyMap = new Map<string, ActiveSlotEntry>();
}

const MAX_CONCURRENT_STREAMS = 2;
// Таймаут простоя (если чанки перестали идти), а не жёсткий лимит длительности просмотра
const IDLE_SLOT_TIMEOUT_MS = 3 * 60_000;

function getClientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || "anon";
}

export function isProbeRangeHeader(rangeHeader: string | null): boolean {
  if (!rangeHeader) return false;
  const normalized = rangeHeader.replace(/\s+/g, "").toLowerCase();
  return normalized === "bytes=0-0" || normalized === "bytes=0-1";
}

function cleanupIdleEntries(map: Map<string, ActiveSlotEntry>, now: number): void {
  for (const [key, entry] of map.entries()) {
    if (now - entry.updatedAt > IDLE_SLOT_TIMEOUT_MS) {
      map.delete(key);
    }
  }
}

export function acquireStreamSlot(
  headers: Headers,
  kind: "track" | "video",
  fileId: string,
  rangeHeader: string | null
): StreamAcquireResult {
  if (isProbeRangeHeader(rangeHeader)) {
    return {
      allowed: true,
      slot: { release: () => {}, touch: () => {} },
    };
  }

  const map: Map<string, ActiveSlotEntry> = g.__uzovStreamConcurrencyMap;
  const now = Date.now();
  if (map.size >= 50) {
    cleanupIdleEntries(map, now);
  }

  const ip = getClientIp(headers);
  const key = `${kind}:${fileId}:${ip}`;
  const existing = map.get(key);

  if (existing && now - existing.updatedAt > IDLE_SLOT_TIMEOUT_MS) {
    map.delete(key);
  }

  const current = map.get(key);
  const activeCount = current ? current.count : 0;

  if (activeCount >= MAX_CONCURRENT_STREAMS) {
    return { allowed: false, retryAfterSec: 3 };
  }

  map.set(key, {
    count: activeCount + 1,
    updatedAt: now,
  });

  let released = false;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  const release = () => {
    if (released) return;
    released = true;
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    const latest = map.get(key);
    if (!latest) return;
    if (latest.count <= 1) {
      map.delete(key);
    } else {
      map.set(key, {
        count: latest.count - 1,
        updatedAt: Date.now(),
      });
    }
  };

  const armSafetyTimer = () => {
    if (released) return;
    if (safetyTimer) clearTimeout(safetyTimer);
    safetyTimer = setTimeout(release, IDLE_SLOT_TIMEOUT_MS);
    if (typeof (safetyTimer as any).unref === "function") {
      (safetyTimer as any).unref();
    }
  };

  const touch = () => {
    if (released) return;
    const latest = map.get(key);
    if (latest) {
      latest.updatedAt = Date.now();
    }
    armSafetyTimer();
  };

  armSafetyTimer();

  return { allowed: true, slot: { release, touch } };
}