export interface StreamSlotRelease {
  release: () => void;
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
const SLOT_TTL_MS = 60_000;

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

function cleanupStaleEntries(map: Map<string, ActiveSlotEntry>, now: number): void {
  if (map.size < 200) return;
  for (const [key, entry] of map.entries()) {
    if (now - entry.updatedAt > SLOT_TTL_MS) {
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
      slot: { release: () => {} },
    };
  }

  const map: Map<string, ActiveSlotEntry> = g.__uzovStreamConcurrencyMap;
  const now = Date.now();
  cleanupStaleEntries(map, now);

  const ip = getClientIp(headers);
  const key = `${kind}:${fileId}:${ip}`;
  const existing = map.get(key);

  if (existing && now - existing.updatedAt > SLOT_TTL_MS) {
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
  const release = () => {
    if (released) return;
    released = true;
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

  return { allowed: true, slot: { release } };
}