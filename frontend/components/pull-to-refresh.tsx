"use client";

import { useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";

const THRESHOLD = 70; // px of pull needed to trigger
const MAX_PULL = 110;

interface PullToRefreshProps {
  onRefresh: () => void;
  children: ReactNode;
}

/**
 * Wraps page content and enables pull-down-to-refresh on touch devices.
 * Only activates when the scroll container is at the top.
 */
export function PullToRefresh({ onRefresh, children }: PullToRefreshProps) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const startY = useRef<number | null>(null);
  const pulling = useRef(false);
  const pullRaf = useRef<number | null>(null);
  const pendingPull = useRef(0);

  // Throttle touchmove state updates to one per frame — unthrottled
  // setPull on every touchmove makes scrolling feel stuck/laggy on phones
  const applyPull = (value: number) => {
    pendingPull.current = value;
    if (pullRaf.current !== null) return;
    pullRaf.current = requestAnimationFrame(() => {
      pullRaf.current = null;
      setPull(pendingPull.current);
    });
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (refreshing) return;
    const scrollTop = (e.currentTarget as HTMLElement).scrollTop;
    if (scrollTop <= 0) {
      startY.current = e.touches[0].clientY;
      pulling.current = true;
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (!pulling.current || startY.current === null || refreshing) return;
    const dy = e.touches[0].clientY - startY.current;
    if (dy <= 0) {
      applyPull(0);
      return;
    }
    // Resistance curve so it doesn't feel rubber-bandy
    applyPull(Math.min(MAX_PULL, dy * 0.5));
  };

  const onTouchEnd = () => {
    if (!pulling.current) return;
    pulling.current = false;
    startY.current = null;
    if (pullRaf.current !== null) {
      cancelAnimationFrame(pullRaf.current);
      pullRaf.current = null;
    }
    if (pendingPull.current >= THRESHOLD) {
      setRefreshing(true);
      pendingPull.current = 0;
      setPull(0);
      onRefresh();
      // Parent clears isRefreshing via refresh context; we self-clear after animation
      setTimeout(() => setRefreshing(false), 600);
    } else {
      pendingPull.current = 0;
      setPull(0);
    }
  };

  return (
    <div
      className="relative flex-1 overflow-y-auto"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      {/* Pull indicator */}
      <div
        className="absolute left-0 right-0 top-0 z-10 flex items-center justify-center overflow-hidden transition-[height] duration-150"
        style={{ height: refreshing ? 48 : pull }}
      >
        <RefreshCw
          className={`h-5 w-5 text-primary ${refreshing || pull >= THRESHOLD ? "animate-spin" : ""}`}
          style={{ opacity: refreshing || pull > 10 ? 1 : 0 }}
        />
      </div>
      <div
        className="flex min-h-full flex-col"
        // Only apply transform while actually pulling — a transform (even
        // translateY(0)) makes this div the containing block for position:fixed
        // descendants, which breaks floating buttons on every page
        style={{
          transform: (refreshing || pull > 0) ? `translateY(${refreshing ? 48 : pull}px)` : 'none',
          transition: pulling.current ? 'none' : 'transform 200ms ease-out',
        }}
      >
        {children}
      </div>
    </div>
  );
}
