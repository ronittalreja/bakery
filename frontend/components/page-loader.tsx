"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BrandLoader } from "@/components/brand-loader";

// ---- In-flight fetch tracking, bucketed by navigation epoch ----
// Each page navigation bumps the epoch; the loader only waits for fetches
// fired during the CURRENT epoch, so orphaned requests from a previous
// page can't hold the loader hostage.
let fetchEpoch = 0;
const epochCounts = new Map<number, number>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

const bumpEpochCount = (e: number, d: number) => {
  const n = (epochCounts.get(e) ?? 0) + d;
  if (n <= 0) epochCounts.delete(e);
  else epochCounts.set(e, n);
};

export const bumpFetchEpoch = () => {
  fetchEpoch++;
};

export const pendingForEpoch = (e: number) => epochCounts.get(e) ?? 0;

if (typeof window !== "undefined") {
  const orig = window.fetch;
  if (!(orig as any).__pageLoaderCounted) {
    const wrapped = ((...args: Parameters<typeof fetch>) => {
      const e = fetchEpoch;
      bumpEpochCount(e, 1);
      emit();
      let result: Promise<Response>;
      try {
        result = orig(...args);
      } catch (err) {
        bumpEpochCount(e, -1);
        emit();
        throw err;
      }
      return result.finally(() => {
        bumpEpochCount(e, -1);
        emit();
      });
    }) as typeof fetch;
    (wrapped as any).__pageLoaderCounted = true;
    window.fetch = wrapped;
  }
}

interface PageLoaderContextValue {
  show: () => void;
}

const PageLoaderContext = createContext<PageLoaderContextValue>({ show: () => {} });

export const usePageLoader = () => useContext(PageLoaderContext);

const MIN_VISIBLE_MS = 600;
// Hard cap — never let the loader stick forever even if a request hangs
const MAX_VISIBLE_MS = 20000;

interface PageLoaderProviderProps {
  children: ReactNode;
  /** Current page key — loader shows whenever this changes */
  activePage?: string;
  /** Page key that counts as "home" (no loader on first mount for it) */
  homePage?: string;
}

export function PageLoaderProvider({ children, activePage, homePage = "dashboard" }: PageLoaderProviderProps) {
  const [visible, setVisible] = useState(false);
  const visibleRef = useRef(false);
  const genRef = useRef(0);
  const epochRef = useRef(0);
  const startRef = useRef(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevPageRef = useRef<string | undefined>(activePage);

  const evaluate = () => {
    if (!visibleRef.current || pendingForEpoch(epochRef.current) > 0) return;
    const gen = genRef.current;
    const epoch = epochRef.current;
    const elapsed = Date.now() - startRef.current;
    const wait = Math.max(0, MIN_VISIBLE_MS - elapsed);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!visibleRef.current || genRef.current !== gen) return;
      if (pendingForEpoch(epoch) === 0) {
        visibleRef.current = false;
        setVisible(false);
      } else {
        evaluate();
      }
    }, wait);
  };

  useEffect(() => {
    subs.add(evaluate);
    return () => {
      subs.delete(evaluate);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hideNow = (gen: number) => {
    if (genRef.current !== gen || !visibleRef.current) return;
    visibleRef.current = false;
    setVisible(false);
  };

  const show = () => {
    genRef.current++;
    const gen = genRef.current;
    // Epoch is bumped synchronously by navigate()/goBack() BEFORE re-render,
    // so the new page's fetches are stamped with this epoch. Orphaned fetches
    // from the previous page keep their older epoch and are ignored.
    epochRef.current = fetchEpoch;
    startRef.current = Date.now();
    visibleRef.current = true;
    setVisible(true);
    // Hard cap: hide no matter what after MAX_VISIBLE_MS
    setTimeout(() => hideNow(gen), MAX_VISIBLE_MS);
    // Page fetches fire in child effects right after mount — check shortly after
    setTimeout(evaluate, 80);
    setTimeout(evaluate, 400);
  };

  // Show loader whenever the active page changes (and on mount for non-home pages)
  useEffect(() => {
    if (prevPageRef.current === undefined) {
      prevPageRef.current = activePage;
      if (activePage && activePage !== homePage) {
        epochRef.current = fetchEpoch;
        startRef.current = Date.now();
        visibleRef.current = true;
        setVisible(true);
        setTimeout(evaluate, 80);
        setTimeout(evaluate, 400);
      }
      return;
    }
    if (activePage !== prevPageRef.current) {
      prevPageRef.current = activePage;
      show();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage]);

  return (
    <PageLoaderContext.Provider value={{ show }}>
      {children}
      {visible && (
        <div className="fixed inset-0 z-50 bg-[#fff8f9]">
          <BrandLoader label="Loading..." />
        </div>
      )}
    </PageLoaderContext.Provider>
  );
}
