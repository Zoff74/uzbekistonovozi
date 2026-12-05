"use client";
//src/utils/conversionIsolation.ts

import { useEffect, useRef } from "react";

type TimerFn = (...args: any[]) => void;

interface PausedIntervalEntry {
  fn: TimerFn;
  delay: number;
  args: any[];
  active: boolean;
}

interface PausedTimeoutEntry {
  fn: TimerFn;
  args: any[];
  timerId: number | null;
  fired: boolean;
}

interface IsolationSession {
  origFetch: typeof window.fetch;
  origSetInterval: typeof window.setInterval;
  origClearInterval: typeof window.clearInterval;
  origSetTimeout: typeof window.setTimeout;
  origClearTimeout: typeof window.clearTimeout;
  pausedIntervals: Map<number, PausedIntervalEntry>;
  pausedTimeouts: Map<number, PausedTimeoutEntry>;
  nextVirtualId: number;
}

const globalForIsolation = globalThis as typeof globalThis & {
  __uzovConversionLock?: boolean;
  __uzovConversionIsolationSession?: IsolationSession | null;
  __uzovRawSetInterval?: typeof window.setInterval;
  __uzovRawSetTimeout?: typeof window.setTimeout;
  __uzovRawClearTimeout?: typeof window.clearTimeout;
};

function isUploadOrProgressUrl(input: RequestInfo | URL): boolean {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : (input as Request)?.url || "";
  return raw.includes("/api/upload");
}

export function isConversionIsolated(): boolean {
  return Boolean(globalForIsolation.__uzovConversionLock);
}

export function enableConversionIsolation(): void {
  if (typeof window === "undefined") return;
  if (globalForIsolation.__uzovConversionIsolationSession) return;

  globalForIsolation.__uzovConversionLock = true;
  (window as any).__uzovConversionLock = true;
  document.documentElement.setAttribute("data-conversion-lock", "true");
  document.body.setAttribute("data-conversion-lock", "true");

  const origFetch = window.fetch.bind(window);
  const origSetInterval = window.setInterval.bind(window);
  const origClearInterval = window.clearInterval.bind(window);
  const origSetTimeout = window.setTimeout.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);

  globalForIsolation.__uzovRawSetInterval = origSetInterval;
  globalForIsolation.__uzovRawSetTimeout = origSetTimeout;
  globalForIsolation.__uzovRawClearTimeout = origClearTimeout;

  const pausedIntervals = new Map<number, PausedIntervalEntry>();
  const pausedTimeouts = new Map<number, PausedTimeoutEntry>();

  const session: IsolationSession = {
    origFetch,
    origSetInterval,
    origClearInterval,
    origSetTimeout,
    origClearTimeout,
    pausedIntervals,
    pausedTimeouts,
    nextVirtualId: -1,
  };

  globalForIsolation.__uzovConversionIsolationSession = session;

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (globalForIsolation.__uzovConversionLock && !isUploadOrProgressUrl(input)) {
      return new Promise<Response>(() => {});
    }
    return origFetch(input, init);
  }) as typeof window.fetch;

  window.setInterval = ((fn: TimerFn, delay?: number, ...args: any[]) => {
    if (!globalForIsolation.__uzovConversionLock) {
      return origSetInterval(fn, delay, ...args);
    }
    const id = session.nextVirtualId--;
    pausedIntervals.set(id, {
      fn,
      delay: Math.max(16, Number(delay) || 1000),
      args,
      active: true,
    });
    return id as unknown as number;
  }) as typeof window.setInterval;

  window.clearInterval = ((id?: number) => {
    if (typeof id === "number" && id < 0 && pausedIntervals.has(id)) {
      pausedIntervals.delete(id);
      return;
    }
    return origClearInterval(id);
  }) as typeof window.clearInterval;

  window.setTimeout = ((fn: TimerFn, delay?: number, ...args: any[]) => {
    if (!globalForIsolation.__uzovConversionLock) {
      return origSetTimeout(fn, delay, ...args);
    }
    const id = session.nextVirtualId--;
    const entry: PausedTimeoutEntry = {
      fn,
      args,
      timerId: null,
      fired: false,
    };
    pausedTimeouts.set(id, entry);
    const waitMs = Math.max(0, Number(delay) || 0);
    entry.timerId = origSetTimeout(() => {
      if (!pausedTimeouts.has(id)) return;
      if (!globalForIsolation.__uzovConversionLock) {
        entry.fired = true;
        pausedTimeouts.delete(id);
        fn(...args);
      }
    }, waitMs) as unknown as number;
    return id as unknown as number;
  }) as typeof window.setTimeout;

  window.clearTimeout = ((id?: number) => {
    if (typeof id === "number" && id < 0 && pausedTimeouts.has(id)) {
      const entry = pausedTimeouts.get(id);
      if (entry?.timerId !== null && entry?.timerId !== undefined) {
        origClearTimeout(entry.timerId);
      }
      pausedTimeouts.delete(id);
      return;
    }
    return origClearTimeout(id);
  }) as typeof window.clearTimeout;
}

export function disableConversionIsolation(): void {
  if (typeof window === "undefined") return;
  const session = globalForIsolation.__uzovConversionIsolationSession;

  globalForIsolation.__uzovConversionLock = false;
  (window as any).__uzovConversionLock = false;
  document.documentElement.removeAttribute("data-conversion-lock");
  document.body.removeAttribute("data-conversion-lock");

  if (!session) return;
  globalForIsolation.__uzovConversionIsolationSession = null;

  try {
    window.fetch = session.origFetch;
    window.setInterval = session.origSetInterval;
    window.clearInterval = session.origClearInterval;
    window.setTimeout = session.origSetTimeout;
    window.clearTimeout = session.origClearTimeout;
  } finally {
    session.pausedIntervals.forEach((item) => {
      if (item.active) {
        item.fn(...item.args);
        session.origSetInterval(item.fn, item.delay, ...item.args);
      }
    });
    session.pausedIntervals.clear();

    session.pausedTimeouts.forEach((item) => {
      if (item.timerId !== null) {
        session.origClearTimeout(item.timerId);
      }
      if (!item.fired) {
        item.fired = true;
        item.fn(...item.args);
      }
    });
    session.pausedTimeouts.clear();
  }
}

export function useConversionIsolation(active: boolean): void {
  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (active) {
      wasActiveRef.current = true;
      enableConversionIsolation();
      return () => {
        if (wasActiveRef.current) {
          wasActiveRef.current = false;
          disableConversionIsolation();
        }
      };
    }

    if (wasActiveRef.current) {
      wasActiveRef.current = false;
      disableConversionIsolation();
    }
  }, [active]);

  useEffect(() => {
    return () => {
      disableConversionIsolation();
    };
  }, []);
}