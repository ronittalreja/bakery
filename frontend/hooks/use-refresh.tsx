"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

interface RefreshContextValue {
  /** Incremented every time a pull-to-refresh completes. Include in fetch useEffect deps. */
  refreshKey: number;
  triggerRefresh: () => void;
  isRefreshing: boolean;
  setIsRefreshing: (v: boolean) => void;
}

const RefreshContext = createContext<RefreshContextValue | null>(null);

export function RefreshProvider({ children }: { children: ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setIsRefreshing(true);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    // Safety: never leave the spinner stuck if a page doesn't consume refreshKey
    timeoutRef.current = setTimeout(() => setIsRefreshing(false), 4000);
  }, []);

  return (
    <RefreshContext.Provider value={{ refreshKey, triggerRefresh, isRefreshing, setIsRefreshing }}>
      {children}
    </RefreshContext.Provider>
  );
}

const FALLBACK: RefreshContextValue = {
  refreshKey: 0,
  triggerRefresh: () => {},
  isRefreshing: false,
  setIsRefreshing: () => {},
};

export function useRefresh() {
  return useContext(RefreshContext) ?? FALLBACK;
}
