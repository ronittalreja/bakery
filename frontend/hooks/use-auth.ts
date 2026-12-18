// File: src/hooks/use-auth.ts
"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import type { User } from "@/types";

// Global fetch guard: any API call that comes back 401 while carrying the
// stored session token means the session died (e.g. midnight-IST reset) —
// clear it and notify auth listeners so the app returns to the login page.
if (typeof window !== "undefined" && !(window as any).__mgFetchGuard) {
  (window as any).__mgFetchGuard = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await originalFetch(...args);
    if (response.status === 401) {
      try {
        const token = localStorage.getItem("token");
        const headers = JSON.stringify(
          args[1]?.headers ?? (args[0] instanceof Request ? args[0].headers : {})
        );
        const url =
          typeof args[0] === "string"
            ? args[0]
            : args[0] instanceof URL
            ? args[0].toString()
            : (args[0] as Request | undefined)?.url || "";
        if (
          token &&
          headers.includes(token) &&
          !url.includes("/api/auth/login")
        ) {
          localStorage.removeItem("token");
          localStorage.removeItem("bakery_user");
          window.dispatchEvent(
            new CustomEvent("authStateChanged", {
              detail: { user: null, action: "session_expired" },
            })
          );
        }
      } catch {
        // ignore — session cleanup is best-effort
      }
    }
    return response;
  };
}

interface TokenPayload {
  id: string;
  username: string;
  role: "store_manager" | "area_manager" | "regional_manager" | "super_admin";
  store_id?: number;
  isDemo?: boolean;
  iat: number;
  exp: number;
}

export const getAuthToken = (): string | null => {
  try {
    return localStorage.getItem("token");
  } catch (error) {
    return null;
  }
};

// Sessions reset at midnight IST — a token issued on a previous IST
// calendar day counts as expired even if its JWT exp is still valid.
const istDayKey = (timeMs: number): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(timeMs));

export const isTokenValid = (token: string): boolean => {
  try {
    const tokenParts = token.split(".");
    if (tokenParts.length !== 3) return false;

    const decodedPayload = JSON.parse(atob(tokenParts[1]));
    const currentTime = Math.floor(Date.now() / 1000);

    if (!decodedPayload.exp || decodedPayload.exp <= currentTime) return false;
    if (!decodedPayload.iat) return true;
    return istDayKey(decodedPayload.iat * 1000) === istDayKey(Date.now());
  } catch (error) {
    return false;
  }
};

export const getStoredUser = (): User | null => {
  try {
    const storedUser = localStorage.getItem("bakery_user");
    return storedUser ? JSON.parse(storedUser) : null;
  } catch (error) {
    return null;
  }
};

export const useAuth = () => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [forceUpdate, setForceUpdate] = useState(0);
  const router = useRouter();

  useEffect(() => {
    const validateUser = async () => {
      setLoading(true);
      try {
        const token = getAuthToken();
        const storedUser = localStorage.getItem("bakery_user");

        if (!token || !storedUser) {
          setUser(null);
          setLoading(false);
          return;
        }

        // First, check if token is valid locally
        if (!isTokenValid(token)) {
          localStorage.removeItem("token");
          localStorage.removeItem("bakery_user");
          setUser(null);
          setLoading(false);
          return;
        }

        // Validate token with backend
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const response = await fetch(`${apiUrl}/api/auth/validate`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        });

        if (!response.ok) {
          throw new Error("Token validation failed");
        }

        const userData = await response.json();
        
        // Check if the response has success field and handle accordingly
        if (userData.success === false) {
          throw new Error(userData.error || "Token validation failed");
        }
        
        const user: User = {
          id: userData.id,
          username: userData.username,
          role: userData.role,
          store_id: userData.store_id,
          isDemo: userData.isDemo || false,
        };
        setUser(user);
        localStorage.setItem("bakery_user", JSON.stringify(user));
      } catch (err) {
        localStorage.removeItem("token");
        localStorage.removeItem("bakery_user");
        setUser(null);
      } finally {
        setLoading(false);
      }
    };

    validateUser();
  }, [forceUpdate]); // Add forceUpdate dependency to re-run when auth state changes

  // Add event listener for storage changes (for cross-tab sync)
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'token' || e.key === 'bakery_user') {
        setForceUpdate(prev => prev + 1);
      }
    };

    const handleAuthStateChange = (e: CustomEvent) => {
      setForceUpdate(prev => prev + 1);
    };

    // Check for existing valid session on mount
    const checkExistingSession = () => {
      const token = getAuthToken();
      const storedUser = getStoredUser();
      
      if (token && storedUser && isTokenValid(token)) {
        setUser(storedUser);
        setLoading(false);
      }
    };

    // Run session check immediately
    checkExistingSession();

    // Re-check on tab focus so a session that crossed midnight IST
    // logs out as soon as the user comes back to the app.
    const handleFocus = () => {
      const token = getAuthToken();
      if (token && !isTokenValid(token)) {
        localStorage.removeItem("token");
        localStorage.removeItem("bakery_user");
        setUser(null);
        setForceUpdate((prev) => prev + 1);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('authStateChanged', handleAuthStateChange as EventListener);
    window.addEventListener('focus', handleFocus);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('authStateChanged', handleAuthStateChange as EventListener);
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  const login = async (
    username: string,
    password: string,
    extra?: { pin?: string; deviceToken?: string }
  ): Promise<boolean> => {
    setLoading(true);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(`${apiUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username,
          password: password || undefined,
          pin: extra?.pin,
          deviceToken: extra?.deviceToken,
        }),
      });

      const data = await response.json();

      if (response.ok && data.success && data.token && data.role) {
        // First password login returns a device token — remember this device
        // for the store so future logins only need the PIN.
        if (data.deviceToken) {
          try {
            localStorage.setItem(
              "mg_device",
              JSON.stringify({
                username,
                deviceToken: data.deviceToken,
                savedAt: Date.now(),
              })
            );
          } catch {
            // storage unavailable — PIN login just won't be offered
          }
        }
        try {
          const tokenParts = data.token.split(".");
          if (tokenParts.length !== 3) {
            return false;
          }
          const decodedPayload: TokenPayload = JSON.parse(atob(tokenParts[1]));
          const user: User = {
            id: decodedPayload.id,
            username: decodedPayload.username,
            role: decodedPayload.role,
            store_id: decodedPayload.store_id,
            isDemo: decodedPayload.isDemo || false,
          };

          localStorage.setItem("token", data.token);
          localStorage.setItem("bakery_user", JSON.stringify(user));
          // Fresh login always lands on the home/dashboard page — clear any
          // persisted in-app page and store selection from the last session.
          localStorage.removeItem("staff_current_page");
          localStorage.removeItem("dashboard_currentPage");
          localStorage.removeItem("selectedStoreId");
          setUser(user);
          setForceUpdate(prev => prev + 1); // Force re-render
          
          // Dispatch custom event for immediate UI update
          window.dispatchEvent(new CustomEvent('authStateChanged', { detail: { user, action: 'login' } }));
          
          return true;
        } catch (decodeError) {
          return false;
        }
      } else {
        return false;
      }
    } catch (error) {
      return false;
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("bakery_user");
    setUser(null);
    setForceUpdate(prev => prev + 1); // Force re-render
    // Force immediate re-render by updating loading state
    setLoading(false);
    
    // Dispatch custom event for immediate UI update
    window.dispatchEvent(new CustomEvent('authStateChanged', { detail: { user: null, action: 'logout' } }));
  };

  return { user, login, logout, loading };
};