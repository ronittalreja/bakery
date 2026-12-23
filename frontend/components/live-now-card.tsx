"use client"

import { useCallback, useEffect, useState } from "react"
import { Activity, MonitorSmartphone, RefreshCw } from "lucide-react"
import { apiClient } from "@/lib/apiClient"
import { getAuthToken } from "@/hooks/use-auth"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"

interface LiveDevice {
  username: string
  role: string
  device: string
  lastSeen: number
}

interface LiveStore {
  store_id: number | null
  store_code: string | null
  store_name: string
  device_count: number
  devices: LiveDevice[]
}

interface LiveResponse {
  success: boolean
  total_devices: number
  total_users: number
  total_stores: number
  window_seconds: number
  stores: LiveStore[]
}

const POLL_MS = 30 * 1000

export function LiveNowCard() {
  const [data, setData] = useState<LiveResponse | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)

  const fetchLive = useCallback(async () => {
    const token = getAuthToken()
    if (!token) return
    try {
      const res = await apiClient<LiveResponse>(
        "/api/presence/live",
        {},
        token
      )
      if (res?.success) setData(res)
    } catch {
      // keep last known state on transient failures
    }
  }, [])

  useEffect(() => {
    fetchLive()
    const t = setInterval(fetchLive, POLL_MS)
    return () => clearInterval(t)
  }, [fetchLive])

  const refresh = async () => {
    setLoading(true)
    await fetchLive()
    setLoading(false)
  }

  const online = data?.total_devices ?? 0

  return (
    <>
      <Card
        className="cursor-pointer transition-all hover:shadow-md hover:border-emerald-300 max-w-6xl mx-auto"
        onClick={() => {
          setOpen(true)
          refresh()
        }}
      >
        <CardContent className="p-6 flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-emerald-500 to-emerald-600 flex items-center justify-center shrink-0">
            <Activity className="h-6 w-6 text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-slate-900">Live Now</p>
            <p className="text-xs text-slate-500 truncate">
              {data
                ? `${online} device${online === 1 ? "" : "s"} online · ${data.total_stores} store${data.total_stores === 1 ? "" : "s"} active · ${data.total_users} user${data.total_users === 1 ? "" : "s"}`
                : "Checking…"}
            </p>
          </div>
          <Badge variant={online > 0 ? "default" : "secondary"} className={online > 0 ? "bg-emerald-500" : ""}>
            {online > 0 ? "Live" : "Idle"}
          </Badge>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MonitorSmartphone className="h-5 w-5" />
              Live Sessions
            </DialogTitle>
            <DialogDescription>
              Devices currently using the app (seen in the last {data?.window_seconds ?? 90}s).
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {data ? `${data.total_devices} devices · ${data.total_users} users · ${data.total_stores} stores` : "Loading…"}
            </p>
            <Button variant="ghost" size="sm" onClick={refresh} disabled={loading}>
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>

          <div className="space-y-4">
            {(data?.stores ?? []).map((store) => (
              <div key={store.store_id ?? "none"} className="rounded-lg border p-3">
                <div className="flex items-center justify-between mb-2">
                  <p className="font-medium text-sm">
                    {store.store_name}
                    {store.store_code ? (
                      <span className="text-muted-foreground font-normal"> · {store.store_code}</span>
                    ) : null}
                  </p>
                  <Badge variant="secondary">{store.device_count}</Badge>
                </div>
                <ul className="space-y-1.5">
                  {store.devices.map((d, i) => (
                    <li key={i} className="flex items-center justify-between text-xs text-muted-foreground">
                      <span className="truncate">
                        <span className="font-medium text-foreground">{d.username}</span>
                        {" · "}
                        {d.device}
                      </span>
                      <span className="shrink-0 ml-2">
                        {new Date(d.lastSeen).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {data && data.stores.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-6">No one is online right now.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
