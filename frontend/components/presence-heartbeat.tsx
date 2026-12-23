"use client"

import { useEffect } from "react"
import { getAuthToken } from "@/hooks/use-auth"

const HEARTBEAT_MS = 30 * 1000
const DEVICE_KEY_STORAGE = "mg_presence_device"

const getDeviceKey = (): string => {
  try {
    let key = localStorage.getItem(DEVICE_KEY_STORAGE)
    if (!key) {
      key =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`
      localStorage.setItem(DEVICE_KEY_STORAGE, key)
    }
    return key
  } catch {
    return "unknown"
  }
}

const getDeviceLabel = (): string => {
  if (typeof navigator === "undefined") return "Unknown device"
  const ua = navigator.userAgent
  const os = /Android/i.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(ua)
    ? "iOS"
    : /Windows/i.test(ua)
    ? "Windows"
    : /Mac OS/i.test(ua)
    ? "macOS"
    : /Linux/i.test(ua)
    ? "Linux"
    : "Device"
  const type = /Mobi|Android|iPhone|iPad/i.test(ua) ? "Mobile" : "Desktop"
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Chrome\//i.test(ua)
    ? "Chrome"
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
    ? "Safari"
    : /Firefox\//i.test(ua)
    ? "Firefox"
    : "Browser"
  return `${type} · ${browser} · ${os}`
}

const beat = (deviceKey: string, label: string) => {
  const token = getAuthToken()
  if (!token) return
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"
  fetch(`${apiUrl}/api/presence/heartbeat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ deviceKey, label }),
    keepalive: true,
  }).catch(() => {})
}

// Mounted once for every authenticated session — pings the backend so the
// developer "Live Now" card can show who is currently using the app.
// Renders nothing.
export function PresenceHeartbeat() {
  useEffect(() => {
    if (!getAuthToken()) return
    const deviceKey = getDeviceKey()
    const label = getDeviceLabel()

    beat(deviceKey, label)
    const interval = setInterval(() => beat(deviceKey, label), HEARTBEAT_MS)

    const onVisible = () => {
      if (document.visibilityState === "visible") beat(deviceKey, label)
    }
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)

    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("focus", onVisible)
    }
  }, [])

  return null
}
