import { useCallback, useMemo, useSyncExternalStore } from "react";
import { messageOf } from "./bridge.ts";

type Entry<T> = { data?: T; at: number; pending?: "load" | "background"; error?: string };
type Request<T> = (previous?: T) => Promise<T>;
const maxAge = 5 * 60 * 1000;

/** Keep a bounded set of renderer data, never the DOM or its WebGL views. */
export function createPageCache<T>(limit: number) {
  const entries = new Map<string, Entry<T>>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(listener => listener());
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const reset = () => {
    entries.clear();
    changed();
  };
  async function load(key: string, request: Request<T>, force = false) {
    if (!key) return;
    const old = entries.get(key);
    if (old) {
      // Promote on access (including a pending revisit), never on completion.
      // A late response for a tab left behind mustn't evict a newer page.
      entries.delete(key);
      entries.set(key, old);
      if (old.pending && !(force && old.pending === "background")) return;
      const age = Date.now() - old.at;
      if (!force && old.data !== undefined && age >= 0 && age < maxAge) return;
    }
    const pending: Entry<T> = {
      data: old?.data, at: old?.at ?? 0,
      pending: !force && old?.data !== undefined ? "background" : "load",
    };
    entries.set(key, pending);
    if (entries.size > Math.max(1, limit)) entries.delete(entries.keys().next().value!);
    changed();
    let entry: Entry<T>;
    try {
      const data = await request(old?.data);
      entry = { data, at: Date.now() };
    } catch (cause) {
      entry = { data: old?.data, at: old?.at ?? 0, error: messageOf(cause) };
    }
    // Logout, eviction or a newer request may have retired this entry.
    if (entries.get(key) !== pending) return;
    entries.set(key, entry);
    changed();
    return entry.error === undefined ? { data: entry.data } : { error: entry.error };
  }
  return { read: (key: string) => entries.get(key), load, reset, subscribe };
}

export function usePageCache<T>(key: string, limit: number) {
  const cache = useMemo(() => createPageCache<T>(limit), [limit]);
  // Only a new snapshot for the selected key should re-render the page.
  const entry = useSyncExternalStore(cache.subscribe, () => cache.read(key));
  const load = useCallback((request: Request<T>, force = false) => cache.load(key, request, force), [cache, key]);
  return {
    data: entry?.data, error: entry?.error,
    loading: !!key && (!entry || entry.pending === "load"), load, reset: cache.reset,
  };
}
