"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Progress } from "@/components/ui/progress"
import { Badge } from "@/components/ui/badge"
import { ArrowLeft, Mail, Store, CheckCircle, XCircle, Loader2, Play, Ban, RefreshCw, Trash2, Zap, Inbox, Settings, Archive } from "lucide-react"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiClient } from "@/lib/apiClient"

interface SetupTask {
  id: number
  doc_type: "invoice" | "crdr" | "ros"
  year: number
  status: string
  total_count: number
  processed_count: number
  uploaded_count: number
  failed_count: number
  skipped_count: number
  retry_total?: number
  retry_done?: number
  retry_ok?: number
  retry_bad?: number
  retry_skip?: number
  last_error?: string
}

interface Setup {
  id: number
  store_id: number
  store_code?: string
  store_name?: string
  gmail_address?: string
  sender_email?: string
  extra_senders?: string | null
  gmail_connected: boolean
  has_app_password: boolean
  years?: number[]
  run_kind?: string
  status: string
  last_error?: string
  task_total?: number
  docs_total?: number
  docs_processed?: number
  docs_uploaded?: number
  docs_failed?: number
  docs_pending?: number
  inv_uploaded?: number
  crdr_uploaded?: number
  ros_uploaded?: number
  inv_total?: number
  crdr_total?: number
  ros_total?: number
  inv_pending?: number
  crdr_pending?: number
  ros_pending?: number
}

type Step = "list" | "store" | "email" | "counts" | "progress"
type Tab = "import" | "sync" | "config" | "backfill"

interface SyncStore {
  store_id: number
  setup_id?: number
  store_code?: string
  store_name?: string
  gmail_address?: string
  sender_email?: string
  extra_senders?: string | null
  setup_status?: string
  status?: string | null
  last_sync_at?: string | null
  emails_processed?: number
  files_uploaded?: number
  inv_uploaded?: number
  crdr_uploaded?: number
  ros_uploaded?: number
  daily?: { day: string; emails: number; uploaded: number; inv: number; crdr: number; ros: number }[]
  last_error?: string | null
}

interface UploadEntry {
  id: number
  store_id: number
  store_code?: string
  store_name?: string
  source_store_code?: string | null
  doc_type: "invoice" | "crdr" | "ros"
  filename?: string | null
  status: "uploaded" | "duplicate" | "failed" | string
  detail?: string | null
  uploaded_at?: string | null
}

const DOC_LABELS: Record<string, string> = { invoice: "Invoices", crdr: "Credit Notes", ros: "ROS Receipts" }
const DOC_SHORT: Record<string, string> = { invoice: "INV", crdr: "CRDR", ros: "ROS" }
const UPLOAD_STATUS_STYLE: Record<string, string> = {
  uploaded: "bg-green-100 text-green-700",
  duplicate: "bg-slate-100 text-slate-500",
  failed: "bg-red-100 text-red-600",
}
const YEARS = [2023, 2024, 2025, 2026]

export function StoreSetupPage({ onBack }: { onBack: () => void }) {
  const [step, setStep] = useState<Step>("list")
  const [tab, setTab] = useState<Tab>("import")
  const [syncStores, setSyncStores] = useState<SyncStore[]>([])
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncReportBusy, setSyncReportBusy] = useState(false)
  const [uploads, setUploads] = useState<UploadEntry[]>([])
  const [uploadSummary, setUploadSummary] = useState({ total: 0, uploaded: 0, duplicate: 0, failed: 0 })
  const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
  const [uploadDate, setUploadDate] = useState(todayIST)
  const [senderDraft, setSenderDraft] = useState("")
  const [senderTarget, setSenderTarget] = useState<number | null>(null)
  const [senderBusy, setSenderBusy] = useState(false)
  const [storeSyncBusy, setStoreSyncBusy] = useState<number | null>(null)
  // Non-inbox backfill dialog state
  const [nonInboxStore, setNonInboxStore] = useState<SyncStore | null>(null)
  const [nonInboxYears, setNonInboxYears] = useState<number[]>([2025, 2026])
  const [nonInboxBusy, setNonInboxBusy] = useState(false)
  // Force re-pass dialog state (re-scan already-synced mail; heals files
  // skipped before fixes — e.g. ROS-stub replacement — duplicates still skip)
  const [forceStore, setForceStore] = useState<SyncStore | null>(null)
  const [forceDays, setForceDays] = useState("30")
  const [forceBusy, setForceBusy] = useState(false)

  // Edit-config tab state
  const [cfgSetupId, setCfgSetupId] = useState<number | null>(null)
  const [cfgGmail, setCfgGmail] = useState("")
  const [cfgAppPw, setCfgAppPw] = useState("")
  const [cfgExtras, setCfgExtras] = useState<string[]>([])
  const [cfgExtraDraft, setCfgExtraDraft] = useState("")
  const [setups, setSetups] = useState<Setup[]>([])
  const [setup, setSetup] = useState<Setup | null>(null)
  const [tasks, setTasks] = useState<SetupTask[]>([])
  const [logTask, setLogTask] = useState<SetupTask | null>(null)
  const [itemLogs, setItemLogs] = useState<any[]>([])
  const [logFilter, setLogFilter] = useState<"all" | "uploaded" | "failed" | "skipped">("all")
  const [logsLoading, setLogsLoading] = useState(false)
  const logTaskIdRef = useRef<number | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // step 1 fields
  const [storeId, setStoreId] = useState("")
  const [storeName, setStoreName] = useState("")
  const [location, setLocation] = useState("")
  const [password, setPassword] = useState("")

  // step 2 fields
  const [gmailAddress, setGmailAddress] = useState("")
  const [senderEmail, setSenderEmail] = useState("")
  const [appPassword, setAppPassword] = useState("")
  const [years, setYears] = useState<number[]>([2024, 2025, 2026])
  const [deleteTarget, setDeleteTarget] = useState<Setup | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [resetDialogOpen, setResetDialogOpen] = useState(false)
  const [resetBusy, setResetBusy] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [liveMap, setLiveMap] = useState<Record<number, { setup: Setup; tasks: SetupTask[] }>>({})

  const token = () => localStorage.getItem("token") || ""

  const stopPolling = () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null } }
  useEffect(() => stopPolling, [])

  const fetchSetups = useCallback(async () => {
    try {
      const data = await apiClient<{ success: boolean; setups: Setup[] }>("/api/store-setup", {
        headers: { Authorization: `Bearer ${token()}` },
      })
      setSetups(data.setups || [])
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => { fetchSetups() }, [fetchSetups])

  const fetchSyncStatus = useCallback(async () => {
    try {
      const data = await apiClient<{ success: boolean; stores: SyncStore[] }>("/api/store-setup/sync-status", {
        headers: { Authorization: `Bearer ${token()}` },
      })
      setSyncStores(data.stores || [])
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  const fetchUploads = useCallback(async () => {
    try {
      const data = await apiClient<{ success: boolean; uploads: UploadEntry[]; summary: typeof uploadSummary }>(
        `/api/store-setup/uploads-today?date=${uploadDate}`,
        { headers: { Authorization: `Bearer ${token()}` } }
      )
      setUploads(data.uploads || [])
      setUploadSummary(data.summary || { total: 0, uploaded: 0, duplicate: 0, failed: 0 })
    } catch {
      // feed is best-effort — don't surface transient errors over the sync UI
    }
  }, [uploadDate])

  const parseExtras = (raw?: string | null): string[] => {
    try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : [] } catch { return [] }
  }

  const saveSenders = async (s: SyncStore, extras: string[]) => {
    if (!s.setup_id) return
    setSenderBusy(true)
    try {
      await apiClient(`/api/store-setup/${s.setup_id}/senders`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ extra_senders: extras }),
      })
      setSenderDraft("")
      setSenderTarget(null)
      fetchSyncStatus()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setSenderBusy(false)
    }
  }

  const addSender = (s: SyncStore) => {
    const v = senderDraft.trim().toLowerCase()
    if (!v.includes("@")) { setError("Enter a valid email address"); return }
    const extras = parseExtras(s.extra_senders)
    if (!extras.includes(v)) extras.push(v)
    saveSenders(s, extras)
  }

  const removeSender = (s: SyncStore, email: string) => {
    saveSenders(s, parseExtras(s.extra_senders).filter((e) => e !== email))
  }

  useEffect(() => {
    if (tab === "sync") { fetchSyncStatus(); fetchUploads() }
    if (tab === "backfill") { fetchSetups(); fetchSyncStatus() }
  }, [tab, fetchSyncStatus, fetchUploads, fetchSetups])

  // Auto-refresh: sync tab polls every 15s (5s while a sync is running);
  // import list polls every 20s so resumed setups update live.
  const anySyncing = syncStores.some((s) => s.status === "syncing")
  useEffect(() => {
    if (tab === "sync") {
      const iv = setInterval(() => { fetchSyncStatus(); fetchUploads() }, anySyncing ? 5000 : 15000)
      return () => clearInterval(iv)
    }
    if (tab === "import" && step === "list") {
      const iv = setInterval(fetchSetups, 20000)
      return () => clearInterval(iv)
    }
    if (tab === "backfill") {
      const iv = setInterval(fetchSetups, 20000)
      return () => clearInterval(iv)
    }
  }, [tab, step, anySyncing, fetchSyncStatus, fetchSetups])

  // Live per-task progress for active setups inside the history sheet
  useEffect(() => {
    if (!historyOpen) { setLiveMap({}); return }
    let cancelled = false
    const tick = async () => {
      const active = setups.filter((s) => ["counting", "running"].includes(s.status))
      const map: Record<number, { setup: Setup; tasks: SetupTask[] }> = {}
      for (const s of active) {
        try {
          const d = await apiClient<{ success: boolean; setup: Setup; tasks: SetupTask[] }>(`/api/store-setup/${s.id}`, {
            headers: { Authorization: `Bearer ${token()}` },
          })
          map[s.id] = { setup: d.setup, tasks: d.tasks || [] }
        } catch { /* keep old */ }
      }
      if (!cancelled) setLiveMap(map)
    }
    tick()
    const iv = setInterval(tick, 3000)
    return () => { cancelled = true; clearInterval(iv) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyOpen, setups])

  // Per-store sync trigger (Email Sync card button)
  const handleStoreSync = async (s: SyncStore) => {
    setStoreSyncBusy(s.store_id)
    setError("")
    try {
      await apiClient("/api/store-setup/sync-store", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: s.store_id }),
      })
      setTimeout(fetchSyncStatus, 3000)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setStoreSyncBusy(null)
    }
  }

  // Force re-pass: re-scan the last N days ignoring seen_ids. Doc-level
  // dedupe at the upload endpoints still skips true duplicates — this gives
  // previously-skipped/failed files another pass (e.g. after the ROS-stub fix).
  const handleForceSync = async () => {
    if (!forceStore) return
    const days = Number(forceDays)
    if (!Number.isFinite(days) || days <= 0) { setError("Enter a valid number of days"); return }
    setForceBusy(true)
    setError("")
    try {
      await apiClient("/api/store-setup/sync-store", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: forceStore.store_id, days, force: true }),
      })
      setForceStore(null)
      setTimeout(fetchSyncStatus, 3000)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setForceBusy(false)
    }
  }

  // Edit-config tab: load a setup's current values into the form
  const openConfig = (id: number) => {
    const s = setups.find((x) => x.id === id)
    setCfgSetupId(id)
    setCfgGmail(s?.gmail_address || "")
    setCfgAppPw("")
    setCfgExtras(parseExtras(s?.extra_senders))
    setCfgExtraDraft("")
    setError("")
  }

  const addCfgExtra = () => {
    const v = cfgExtraDraft.trim().toLowerCase()
    if (!v.includes("@")) { setError("Enter a valid email address"); return }
    if (!cfgExtras.includes(v)) setCfgExtras([...cfgExtras, v])
    setCfgExtraDraft("")
  }

  const removeCfgExtra = (email: string) => {
    setCfgExtras(cfgExtras.filter((e) => e !== email))
  }

  // Save config → verify app password → sync the last 2 days for THIS store
  const handleSaveConfig = async () => {
    const s = setups.find((x) => x.id === cfgSetupId)
    if (!s) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${s.id}/email-config`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          gmail_address: cfgGmail.trim(),
          gmail_app_password: cfgAppPw || undefined,
          extra_senders: cfgExtras,
        }),
      })
      setCfgAppPw("")
      // Re-scan the last 2 days of mail for just this store
      await apiClient("/api/store-setup/sync-store", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: s.store_id, days: 2 }),
      }).catch(() => {})
      fetchSetups()
      fetchSyncStatus()
    } catch (e: any) {
      setError(e.message || "Failed to save config")
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async () => {
    setSyncBusy(true)
    setError("")
    try {
      await apiClient("/api/store-setup/sync-now", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      setTimeout(fetchSyncStatus, 3000)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setSyncBusy(false)
    }
  }

  // Non-inbox backfill: count archived/labeled mail (All Mail minus INBOX)
  // for the chosen years, then auto-upload — same machinery as import.
  const handleStartNonInbox = async () => {
    if (!nonInboxStore || nonInboxYears.length === 0) return
    setNonInboxBusy(true)
    setError("")
    try {
      const data = await apiClient<{ success: boolean; setup_id: number }>("/api/store-setup/noninbox", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: nonInboxStore.store_id, years: nonInboxYears }),
      })
      setNonInboxStore(null)
      setTab("import")
      // Drop straight into the run's counts/progress UI — same as import.
      await resumeSetup({ id: data.setup_id } as Setup)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setNonInboxBusy(false)
    }
  }

  // Runs the full hourly job manually: sync + per-store summary email
  const handleRunSync = async () => {
    setSyncReportBusy(true)
    setError("")
    try {
      await apiClient("/api/store-setup/run-sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      setTimeout(() => { fetchSyncStatus(); fetchUploads() }, 3000)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setSyncReportBusy(false)
    }
  }

  const fetchDetail = useCallback(async (id: number) => {
    const data = await apiClient<{ success: boolean; setup: Setup; tasks: SetupTask[] }>(`/api/store-setup/${id}`, {
      headers: { Authorization: `Bearer ${token()}` },
    })
    setSetup(data.setup)
    setTasks(data.tasks || [])
    return data
  }, [])

  // ---------- step handlers ----------

  const handleCreateStore = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    setBusy(true)
    try {
      const data = await apiClient<{ success: boolean; setup_id: number }>("/api/store-setup", {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          store_code: storeId.trim(),
          store_name: storeName.trim() || undefined,
          location: location.trim() || undefined,
          password,
        }),
      })
      setSetup({ id: data.setup_id, store_id: 0, status: "draft", gmail_connected: false, has_app_password: false } as Setup)
      setStep("email")
    } catch (err: any) {
      setError(err.message || "Failed to create store")
    } finally {
      setBusy(false)
    }
  }

  const handleSaveEmailConfig = async () => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      const data = await apiClient<{ success: boolean; ready?: boolean }>(`/api/store-setup/${setup.id}/email-config`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ gmail_address: gmailAddress.trim(), sender_email: senderEmail.trim() || undefined, gmail_app_password: appPassword || undefined, years }),
      })
      // App-password login verified — mailbox is ready
      setStep("counts")
      kickCounts(setup.id)
    } catch (err: any) {
      setError(err.message || "Failed to save email config")
    } finally {
      setBusy(false)
    }
  }

  const kickCounts = async (id: number) => {
    try {
      const d = await fetchDetail(id)
      const hasCounted = (d.tasks || []).some((t) => t.status === "counted" || ["processing", "completed", "skipped"].includes(t.status))
      if (!hasCounted && d.setup.status === "ready") {
        await apiClient(`/api/store-setup/${id}/counts`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token()}` },
        })
      }
      startStatusPolling(id, "counts")
    } catch (e: any) {
      setError(e.message)
    }
  }

  const startStatusPolling = (id: number, untilStep: Step) => {
    stopPolling()
    pollRef.current = setInterval(async () => {
      try {
        const d = await fetchDetail(id)
        if (untilStep === "counts" && d.setup.status !== "counting") {
          stopPolling()
          if (d.setup.status === "failed") setError(d.setup.last_error || "Counting failed")
          setStep("counts")
        }
      } catch { /* keep polling */ }
    }, 3000)
  }

  const handleStartImport = async () => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/start`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      setStep("progress")
      startProgressPolling(setup.id)
    } catch (err: any) {
      setError(err.message || "Failed to start import")
    } finally {
      setBusy(false)
    }
  }

  const handleRetryFailed = async () => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/retry-failed`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      setStep("progress")
      startProgressPolling(setup.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleSkip = async () => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/skip`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      stopPolling()
      await fetchSetups()
      resetToList()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async () => {
    if (!setup) return
    try {
      await apiClient(`/api/store-setup/${setup.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      stopPolling()
      await fetchDetail(setup.id)
      setStep("counts")
    } catch (e: any) {
      setError(e.message)
    }
  }

  const fetchItemLogs = async (taskId: number, silent = false) => {
    if (!setup) return
    if (!silent) setLogsLoading(true)
    try {
      const d = await apiClient<{ success: boolean; logs: any[] }>(
        `/api/store-setup/${setup.id}/item-logs?task_id=${taskId}`,
        { headers: { Authorization: `Bearer ${token()}` } }
      )
      // Functional update: a silent refresh that returns empty while we
      // already have rows is treated as transient (server busy mid-import)
      // and keeps the last-good list instead of blanking the dialog.
      setItemLogs((prev) => (silent && d.logs && d.logs.length === 0 && prev.length > 0 ? prev : d.logs || []))
    } catch { /* non-fatal */ } finally {
      if (!silent) setLogsLoading(false)
    }
  }

  const openTaskLogs = (t: SetupTask) => {
    setLogTask(t)
    setLogFilter("all")
    setItemLogs([])
    logTaskIdRef.current = t.id
    fetchItemLogs(t.id)
  }
  const closeTaskLogs = () => { setLogTask(null); logTaskIdRef.current = null }

  const handleRetryTask = async (scope: "failed" | "skipped") => {
    if (!setup || !logTask) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/retry-task`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ task_id: logTask.id, scope }),
      })
      await fetchItemLogs(logTask.id)
      await fetchDetail(setup.id)
      startProgressPolling(setup.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  // Re-pass EVERY skipped file across ALL tasks of this setup — each is
  // re-checked by the upload endpoints; ROS-stub replacements and healed
  // docs upload, already-imported duplicates skip again at the endpoint.
  const handleRepassSkipped = async () => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/repass-skipped`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
      })
      await fetchDetail(setup.id)
      startProgressPolling(setup.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  // Re-pass ALL skipped files in ONE task (doc_type × year card).
  const handleRepassTask = async (t: SetupTask) => {
    if (!setup) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/retry-task`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ task_id: t.id, scope: "skipped" }),
      })
      await fetchDetail(setup.id)
      startProgressPolling(setup.id)
      if (logTask?.id === t.id) fetchItemLogs(t.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  // Re-pass specific messages — the per-file button in the log dialog.
  // Re-delivers the whole email; every attachment is re-checked.
  const handleRepassMessages = async (messageIds: (string | number)[]) => {
    if (!setup || !logTask || !messageIds.length) return
    setError("")
    setBusy(true)
    try {
      await apiClient(`/api/store-setup/${setup.id}/retry-task`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ task_id: logTask.id, message_ids: messageIds.map(String) }),
      })
      await fetchItemLogs(logTask.id)
      await fetchDetail(setup.id)
      startProgressPolling(setup.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const startProgressPolling = (id: number) => {
    stopPolling()
    let tick = 0
    pollRef.current = setInterval(async () => {
      try {
        tick++
        const d = await fetchDetail(id)
        // File logs refresh every other tick (~5s) — each fetch is heavy
        // and the server is busiest exactly while uploads are running.
        if (logTaskIdRef.current && tick % 2 === 0) fetchItemLogs(logTaskIdRef.current, true)
        const active = d.tasks.some((t) => ["pending", "counted", "processing"].includes(t.status))
        if (!active || ["completed", "failed", "cancelled"].includes(d.setup.status)) {
          stopPolling()
        }
      } catch { /* keep polling */ }
    }, 2500)
  }

  // Resume an existing setup into the right step
  const resumeSetup = async (s: Setup) => {
    setError("")
    try {
      const d = await fetchDetail(s.id)
      setGmailAddress(d.setup.gmail_address || "")
      setSenderEmail(d.setup.sender_email || "")
      setYears(d.setup.years?.length ? d.setup.years : [2024, 2025, 2026])
      switch (d.setup.status) {
        case "pending_oauth":
        case "draft": setStep("email"); break
        case "ready": setStep("counts"); kickCounts(s.id); break
        case "counting":
          // re-kick counting in case the worker died mid-pass, then poll
          apiClient(`/api/store-setup/${s.id}/counts`, { method: "POST", headers: { Authorization: `Bearer ${token()}` } }).catch(() => {})
          setStep("counts"); startStatusPolling(s.id, "counts"); break
        case "running":
          // re-kick processing — no-op if the worker is genuinely alive
          apiClient(`/api/store-setup/${s.id}/start`, { method: "POST", headers: { Authorization: `Bearer ${token()}` } }).catch(() => {})
          setStep("progress"); startProgressPolling(s.id); break
        default: setStep("progress"); startProgressPolling(s.id); break
      }
    } catch (e: any) {
      setError(e.message)
    }
  }

  const handleDeleteSetup = async () => {
    if (!deleteTarget) return
    try {
      const data = await apiClient<{ success: boolean; store_deleted: boolean; note?: string }>(
        `/api/store-setup/${deleteTarget.id}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token()}` } }
      )
      if (data.note) setError(data.note)
      setDeleteDialogOpen(false)
      setDeleteTarget(null)
      if (setup?.id === deleteTarget?.id) resetToList()
      else fetchSetups()
    } catch (e: any) {
      setError(e.message)
      setDeleteDialogOpen(false)
    }
  }

  const handleReset = async () => {
    if (!setup) return
    setResetBusy(true)
    setError("")
    try {
      await apiClient(`/api/store-setup/${setup.id}/reset`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
      })
      setResetDialogOpen(false)
      stopPolling()
      closeTaskLogs()
      // Back to counts — status is 'ready', kickCounts recounts the mailbox
      await fetchDetail(setup.id)
      setStep("counts")
      kickCounts(setup.id)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setResetBusy(false)
    }
  }

  const resetToList = async () => {
    stopPolling()
    setSetup(null); setTasks([]); setError("")
    setStoreId(""); setStoreName(""); setLocation(""); setPassword("")
    setGmailAddress(""); setSenderEmail(""); setAppPassword("")
    setStep("list")
    fetchSetups()
  }

  // ---------- render ----------

  const header = (title: string, subtitle: string) => (
    <div className="mb-6">
      <h1 className="text-xl sm:text-2xl font-bold text-slate-900">{title}</h1>
      <p className="text-sm text-slate-600">{subtitle}</p>
    </div>
  )

  const totals = tasks.reduce(
    (acc, t) => ({
      total: acc.total + (t.total_count || 0),
      uploaded: acc.uploaded + (t.uploaded_count || 0),
      failed: acc.failed + (t.failed_count || 0),
      skipped: acc.skipped + (t.skipped_count || 0),
      processed: acc.processed + (t.processed_count || 0),
    }),
    { total: 0, uploaded: 0, failed: 0, skipped: 0, processed: 0 }
  )

  // Bulk Import list shows only real imports — non-inbox backfill runs
  // live on the Backfill tab instead.
  const importSetups = setups.filter((s) => s.run_kind !== "noninbox")
  const nonInboxSetups = setups.filter((s) => s.run_kind === "noninbox")
  const nonInboxFor = (storeId: number) =>
    nonInboxSetups.filter((s) => s.store_id === storeId).sort((a, b) => b.id - a.id)
  const isActiveRun = (s?: Setup) => !!s && ["counting", "ready", "running"].includes(s.status)

  return (
    <div className="h-full bg-white p-3 sm:p-6 overflow-y-auto">
      <div className="max-w-3xl mx-auto">
        {step !== "list" && (
          <Button variant="ghost" size="sm" onClick={resetToList} className="mb-4 flex items-center gap-2">
            <ArrowLeft className="h-4 w-4" /> All Setups
          </Button>
        )}
        {error && <Alert variant="destructive" className="mb-4"><AlertDescription>{error}</AlertDescription></Alert>}

        {/* Tab switcher: bulk import vs ongoing email sync */}
        <div className="flex flex-wrap gap-2 mb-4">
          <Button
            variant={tab === "import" ? "default" : "outline"}
            size="sm"
            onClick={() => { setTab("import"); resetToList() }}
            className="flex items-center gap-2"
          >
            <Store className="h-4 w-4" /> Bulk Import
          </Button>
          <Button
            variant={tab === "sync" ? "default" : "outline"}
            size="sm"
            onClick={() => setTab("sync")}
            className="flex items-center gap-2"
          >
            <Inbox className="h-4 w-4" /> Email Sync
          </Button>
          <Button
            variant={tab === "config" ? "default" : "outline"}
            size="sm"
            onClick={() => setTab("config")}
            className="flex items-center gap-2"
          >
            <Settings className="h-4 w-4" /> Edit Config
          </Button>
          <Button
            variant={tab === "backfill" ? "default" : "outline"}
            size="sm"
            onClick={() => setTab("backfill")}
            className="flex items-center gap-2"
          >
            <Archive className="h-4 w-4" /> Backfill
          </Button>
        </div>

        {/* TAB: ongoing email sync status (GitHub Action driven) */}
        {tab === "sync" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Inbox className="h-5 w-5" /> Ongoing Email Sync</CardTitle>
              <CardDescription>
                New receipt emails are picked up automatically every 30 min (GitHub Action) and uploaded to each store.
                Uses the Gmail app password saved during setup — no Google sign-in needed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex justify-end gap-2">
                <Button onClick={handleSyncNow} disabled={syncBusy || syncReportBusy} size="sm" variant="outline" className="flex items-center gap-2">
                  {syncBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                  Sync All Now
                </Button>
                <Button onClick={handleRunSync} disabled={syncBusy || syncReportBusy} size="sm" className="flex items-center gap-2">
                  {syncReportBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                  Sync + Email Report
                </Button>
              </div>
              {syncStores.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-6">No stores with Gmail connected yet.</p>
              ) : (
                <div className="space-y-2">
                  {syncStores.map((s) => (
                    <div key={s.store_id} className="border rounded-lg p-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-medium break-words">
                          {s.store_name || s.store_code} <span className="text-slate-400 font-normal">({s.store_code})</span>
                        </p>
                        <p className="text-xs text-slate-500 break-all">
                          {s.gmail_address}
                          <span className="text-slate-400"> · watching all receipt*@mongini.in{parseExtras(s.extra_senders).length > 0 && ` +${parseExtras(s.extra_senders).length} custom`}</span>
                        </p>
                        {parseExtras(s.extra_senders).length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {parseExtras(s.extra_senders).map((em) => (
                              <Badge key={em} variant="secondary" className="text-[10px] font-normal">
                                {em}
                                <button className="ml-1 text-slate-400 hover:text-red-500" onClick={() => removeSender(s, em)}>×</button>
                              </Badge>
                            ))}
                          </div>
                        )}
                        {s.setup_id && (
                          <div className="flex items-center gap-1 mt-1">
                            <Input
                              value={senderTarget === s.store_id ? senderDraft : ""}
                              onChange={(e) => { setSenderTarget(s.store_id); setSenderDraft(e.target.value) }}
                              onKeyDown={(e) => { if (e.key === "Enter") addSender(s) }}
                              placeholder="+ add sender email"
                              className="h-6 text-[11px] min-w-0 flex-1 sm:w-44 sm:flex-none px-2"
                            />
                            <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" disabled={senderBusy}
                              onClick={() => senderTarget === s.store_id && senderDraft.trim() ? addSender(s) : setSenderTarget(s.store_id)}>
                              +
                            </Button>
                          </div>
                        )}
                        {s.last_error && <p className="text-xs text-red-500 truncate max-w-xs">{s.last_error}</p>}
                      </div>
                      <div className="sm:text-right space-y-1 shrink-0">
                        <div className="flex items-center gap-2 sm:justify-end">
                          <Badge variant={s.status === "syncing" ? "default" : s.status === "auth_error" || s.status === "error" ? "destructive" : "secondary"}>
                            {s.status || "never synced"}
                          </Badge>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            disabled={storeSyncBusy === s.store_id || s.status === "syncing"}
                            onClick={() => handleStoreSync(s)}
                          >
                            {storeSyncBusy === s.store_id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Sync"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            title="Re-scan recent mail ignoring seen_ids — heals files skipped before fixes; true duplicates still skip"
                            onClick={() => { setForceStore(s); setForceDays("30") }}
                          >
                            Re-pass
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            title="Backfill archived/labeled mail — counts All Mail minus INBOX, then imports"
                            onClick={() => { setNonInboxStore(s); setNonInboxYears([2025, 2026]) }}
                          >
                            <Archive className="h-3 w-3 mr-1" />Non-Inbox
                          </Button>
                        </div>
                        <p className="text-xs text-slate-500">
                          {s.last_sync_at ? `Last: ${new Date(s.last_sync_at).toLocaleString()}` : "Never"}
                        </p>
                        {(s.daily || []).map((d, i) => (
                          <p key={d.day} className="text-[11px] text-slate-500">
                            {i === 0 ? "Today" : "Yesterday"} ({d.day}): {d.emails} emails · ↑{d.uploaded} uploaded
                            {d.uploaded > 0 && (
                              <span className="text-slate-400"> — {DOC_LABELS.invoice} {d.inv} · {DOC_LABELS.crdr} {d.crdr} · {DOC_LABELS.ros} {d.ros}</span>
                            )}
                          </p>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Live uploads feed — every file the sync uploaded today */}
              <div className="border-t pt-4">
                <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                  <p className="text-sm font-medium flex items-center gap-2">
                    Uploads
                    <Input
                      type="date"
                      value={uploadDate}
                      max={todayIST()}
                      onChange={(e) => e.target.value && setUploadDate(e.target.value)}
                      className="h-7 w-36 text-xs"
                    />
                    {uploadDate === todayIST() && <span className="text-xs text-slate-400 font-normal">(live)</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {uploadSummary.total} files ·{" "}
                    <span className="text-green-600">{uploadSummary.uploaded} new</span>
                    {uploadSummary.duplicate > 0 && <span className="text-slate-400"> · {uploadSummary.duplicate} dup</span>}
                    {uploadSummary.failed > 0 && <span className="text-red-500"> · {uploadSummary.failed} failed</span>}
                  </p>
                </div>
                {uploads.length === 0 ? (
                  <p className="text-xs text-slate-400 py-2">
                    {uploadDate === todayIST()
                      ? "No uploads yet today — new receipt emails appear here after each sync run."
                      : `No uploads recorded on ${uploadDate}.`}
                  </p>
                ) : (
                  <div className="max-h-80 overflow-y-auto rounded border divide-y">
                    {uploads.map((u) => (
                      <div key={u.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                        <span className="text-slate-400 tabular-nums shrink-0 w-14">
                          {u.uploaded_at ? new Date(u.uploaded_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "--:--"}
                        </span>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 shrink-0">
                          {DOC_SHORT[u.doc_type] || u.doc_type}
                        </Badge>
                        <span className="font-medium shrink-0">
                          {u.store_name || u.store_code || `Store ${u.store_id}`}
                          {u.source_store_code && u.source_store_code !== u.store_code && (
                            <span className="text-slate-400 font-normal"> via {u.source_store_code}</span>
                          )}
                        </span>
                        <span className="text-slate-500 truncate flex-1" title={u.filename || ""}>
                          {u.filename || "—"}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${UPLOAD_STATUS_STYLE[u.status] || "bg-slate-100 text-slate-500"}`}>
                          {u.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* TAB: edit store email config — save re-verifies the app password
            and auto-triggers an email sync for that store only */}
        {tab === "config" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Settings className="h-5 w-5" /> Edit Store Config</CardTitle>
              <CardDescription>
                Update a store's Gmail app password and extra sender addresses. Saving verifies the login and syncs the last 2 days of mail for that store only. All receipt*@mongini.in senders are always watched.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>Store</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={cfgSetupId ?? ""}
                  onChange={(e) => e.target.value && openConfig(Number(e.target.value))}
                >
                  <option value="">Select a store…</option>
                  {setups.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.store_code} — {s.store_name || ""} ({s.status})
                    </option>
                  ))}
                </select>
              </div>
              {cfgSetupId && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="cfgGmail">Gmail Address</Label>
                    <Input id="cfgGmail" type="email" value={cfgGmail} onChange={(e) => setCfgGmail(e.target.value)} placeholder="store@gmail.com" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cfgExtra">Other Sender Emails <span className="text-slate-400 font-normal">(extra addresses checked for documents)</span></Label>
                    <div className="flex gap-2">
                      <Input
                        id="cfgExtra"
                        type="email"
                        value={cfgExtraDraft}
                        onChange={(e) => setCfgExtraDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCfgExtra() } }}
                        placeholder="e.g., billing@franchisor.com"
                      />
                      <Button type="button" variant="outline" onClick={addCfgExtra} disabled={!cfgExtraDraft.trim()}>
                        Add
                      </Button>
                    </div>
                    {cfgExtras.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {cfgExtras.map((em) => (
                          <Badge key={em} variant="secondary" className="flex items-center gap-1">
                            {em}
                            <button type="button" onClick={() => removeCfgExtra(em)} className="text-slate-400 hover:text-slate-700" aria-label={`Remove ${em}`}>×</button>
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cfgAppPw">Gmail App Password</Label>
                    <Input id="cfgAppPw" type="password" value={cfgAppPw} onChange={(e) => setCfgAppPw(e.target.value)} placeholder="Leave blank to keep the saved password" />
                    <p className="text-xs text-slate-400">Blank keeps the existing password — it is re-verified on save either way.</p>
                  </div>
                  <div className="flex gap-2">
                    <Button onClick={handleSaveConfig} disabled={busy || !cfgGmail} className="flex-1">
                      {busy ? "Saving & syncing…" : "Save & Sync Last 2 Days"}
                    </Button>
                    <Button variant="outline" onClick={() => setCfgSetupId(null)}>Clear</Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* TAB: archived-mail backfill — non-inbox runs per store */}
        {tab === "backfill" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Archive className="h-5 w-5" /> Archived Mail Backfill</CardTitle>
              <CardDescription>
                Re-scan each store's Gmail <strong>All Mail</strong> for receipt emails that never landed in INBOX
                (archived, or filed under labels / other folders). Pulls in credit notes, invoices and ROS receipts
                the regular sync never saw. INBOX mail is skipped — the hourly sync covers that.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {syncStores.length === 0 && (
                <p className="text-sm text-slate-500 text-center py-6">No stores with Gmail connected yet.</p>
              )}
              {syncStores.map((s) => {
                const runs = nonInboxFor(s.store_id)
                const latest = runs[0]
                const active = runs.find(isActiveRun)
                return (
                  <div key={s.store_id} className="border rounded-lg p-3 space-y-2">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-medium break-words">
                          {s.store_name || s.store_code} <span className="text-slate-400 font-normal">({s.store_code})</span>
                        </p>
                        <p className="text-xs text-slate-500 break-all">{s.gmail_address}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {latest && (
                          <Badge
                            variant={latest.status === "completed" ? "default" : latest.status === "failed" ? "destructive" : "secondary"}
                            className={latest.status === "completed" ? "bg-green-600 text-white hover:bg-green-600" : undefined}
                          >
                            {latest.status}
                          </Badge>
                        )}
                        {latest?.years?.length ? (
                          <span className="text-xs text-slate-400">{latest.years.join(", ")}</span>
                        ) : null}
                        {latest && (
                          <span className="text-xs text-slate-500">
                            {latest.docs_processed ?? 0}/{latest.docs_total ?? 0} · ↑{latest.docs_uploaded ?? 0}
                          </span>
                        )}
                        {latest && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setTab("import"); resumeSetup(latest) }}
                          >
                            {latest.status === "completed" ? "View" : "Open"}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={active ? "outline" : "default"}
                          disabled={!!active}
                          onClick={() => setNonInboxStore(s)}
                        >
                          {active ? "Running…" : "Start"}
                        </Button>
                      </div>
                    </div>
                    {runs.length > 1 && (
                      <p className="text-xs text-slate-400">{runs.length - 1} earlier backfill run{runs.length > 2 ? "s" : ""} — see History</p>
                    )}
                  </div>
                )
              })}
            </CardContent>
          </Card>
        )}

        {/* STEP: list existing setups */}
        {tab === "import" && step === "list" && (
          <>
            {header("Store Setup", "Create a store and import its historical invoices, credit notes and ROS receipts from Gmail")}
            <div className="flex justify-end gap-2 mb-4">
              <Button variant="outline" onClick={() => setHistoryOpen(true)} className="flex items-center gap-2">
                <RefreshCw className="h-4 w-4" /> History
              </Button>
              <Button onClick={() => { setStep("store"); setSetup(null) }} className="flex items-center gap-2">
                <Store className="h-4 w-4" /> New Store Setup
              </Button>
            </div>
            <div className="space-y-3">
              {importSetups.length === 0 && (
                <Card><CardContent className="py-10 text-center text-slate-500">No setups yet. Create your first one.</CardContent></Card>
              )}
              {importSetups.map((s) => (
                <Card key={s.id}>
                  <CardContent className="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-semibold break-words">{s.store_name || s.store_code} <span className="text-slate-500 font-normal">({s.store_code})</span></p>
                      <p className="text-sm text-slate-500 break-all">{s.gmail_address || "No Gmail configured"}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
                      <Badge variant={s.status === "completed" ? "default" : s.status === "failed" ? "destructive" : "secondary"} className={s.status === "completed" ? "bg-green-600 text-white hover:bg-green-600" : undefined}>
                        {s.status}
                      </Badge>
                      {s.run_kind === "noninbox" && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-400 text-amber-600">
                          non-inbox
                        </Badge>
                      )}
                      <Button size="sm" variant="outline" onClick={() => resumeSetup(s)}>
                        {s.status === "completed" ? "View" : "Resume"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => { setDeleteTarget(s); setDeleteDialogOpen(true) }}
                        className="text-red-600 hover:text-red-700 hover:border-red-300"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}

        {/* STEP 1: store details */}
        {tab === "import" && step === "store" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Store className="h-5 w-5" /> Step 1 — Store Details</CardTitle>
              <CardDescription>Creates the store and its login. Store name & location are for reference only.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateStore} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="storeId">Store ID</Label>
                    <Input id="storeId" value={storeId} onChange={(e) => setStoreId(e.target.value)} placeholder="e.g., R3310" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="storeName">Store Name</Label>
                    <Input id="storeName" value={storeName} onChange={(e) => setStoreName(e.target.value)} placeholder="e.g., Main Branch" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="location">Store Location</Label>
                  <Input id="location" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Address / area" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Store Login Password</Label>
                  <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Store dashboard password" required />
                </div>
                <div className="flex gap-2">
                  <Button type="submit" disabled={busy} className="flex-1">{busy ? "Creating..." : "Create"}</Button>
                  <Button type="button" variant="outline" onClick={resetToList}>Cancel</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        {/* STEP 2: gmail credentials */}
        {tab === "import" && step === "email" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Mail className="h-5 w-5" /> Step 2 — Gmail & Data Range</CardTitle>
              <CardDescription>Paste the store's Gmail app password — it powers both the historical import and the daily email sync. Generate one at myaccount.google.com/apppasswords (requires 2-Step Verification on the Google account).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="gmail">Gmail Address</Label>
                <Input id="gmail" type="email" value={gmailAddress} onChange={(e) => setGmailAddress(e.target.value)} placeholder="store@gmail.com" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sender">Sender Address <span className="text-slate-400 font-normal">(pick the store's receipt address — or type any other sender)</span></Label>
                <Input
                  id="sender"
                  type="email"
                  list="sender-options"
                  value={senderEmail}
                  onChange={(e) => setSenderEmail(e.target.value)}
                  placeholder="e.g., receipt5@mongini.in"
                />
                <datalist id="sender-options">
                  {["receipt@mongini.in", "receipt1@mongini.in", "receipt2@mongini.in", "receipt3@mongini.in", "receipt4@mongini.in", "receipt5@mongini.in"].map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
              <div className="space-y-2">
                <Label htmlFor="appPw">Gmail App Password</Label>
                <Input id="appPw" type="password" value={appPassword} onChange={(e) => setAppPassword(e.target.value)} placeholder="16-character app password" required />
              </div>
              <div className="space-y-2">
                <Label>Years of data in mail</Label>
                <div className="flex flex-wrap gap-3">
                  {YEARS.map((y) => (
                    <label key={y} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={years.includes(y)}
                        onChange={(e) => setYears(e.target.checked ? [...years, y] : years.filter((v) => v !== y))}
                        className="rounded"
                      />
                      {y}
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <Button onClick={handleSaveEmailConfig} disabled={busy || !gmailAddress || years.length === 0} className="flex-1">
                  {busy ? "Saving..." : "Submit"}
                </Button>
                <Button variant="outline" onClick={resetToList}>Cancel</Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 4: counts */}
        {tab === "import" && step === "counts" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><CheckCircle className="h-5 w-5" /> Step 3 — Found Emails</CardTitle>
              <CardDescription>
                {setup?.status === "counting"
                  ? "Scanning Gmail for matching documents…"
                  : "Review the counts, then start the import. You can leave — it keeps running and resumes if the server restarts."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {tasks.length === 0 ? (
                <div className="flex items-center gap-2 text-slate-500 py-6 justify-center">
                  <Loader2 className="h-5 w-5 animate-spin" /> Waiting for scan to start…
                </div>
              ) : (
                <div className="space-y-2">
                  {tasks.map((t) => (
                    <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 border rounded-lg px-4 py-2">
                      <span className="text-sm font-medium">{DOC_LABELS[t.doc_type] || t.doc_type} — {t.year}</span>
                      <span className="text-sm">
                        {t.status === "counted" || t.total_count > 0 ? (
                          <b>{t.total_count}</b>
                        ) : t.status === "pending" ? "…" : t.status}
                      </span>
                    </div>
                  ))}
                  <div className="pt-2 border-t flex justify-between text-sm">
                    <span className="text-slate-500">Total documents</span>
                    <b>{totals.total}</b>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button onClick={handleStartImport} disabled={busy || totals.total === 0 || setup?.status === "counting"} className="flex-1 min-w-[140px] flex items-center gap-2">
                  <Play className="h-4 w-4" /> {busy ? "Starting..." : "Start Setup"}
                </Button>
                <Button variant="outline" onClick={handleCancel} className="flex items-center gap-2 text-red-600">
                  <Ban className="h-4 w-4" /> Cancel
                </Button>
                <Button variant="outline" onClick={handleSkip} disabled={busy} className="flex items-center gap-2 text-slate-600">
                  Skip Remaining
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setResetDialogOpen(true)}
                  disabled={busy || resetBusy}
                  className="flex items-center gap-2 text-red-600 border-red-300 hover:bg-red-50"
                >
                  <Trash2 className="h-4 w-4" /> Reset
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* STEP 5: live progress */}
        {tab === "import" && step === "progress" && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {setup?.status === "completed" ? <CheckCircle className="h-5 w-5 text-green-600" /> :
                 setup?.status === "failed" ? <XCircle className="h-5 w-5 text-red-600" /> :
                 <Loader2 className="h-5 w-5 animate-spin" />}
                Import Progress
              </CardTitle>
              <CardDescription>
                {setup?.status === "completed" && "Setup complete — all documents imported."}
                {setup?.status === "failed" && (setup.last_error || "Import failed")}
                {setup?.status === "cancelled" && "Import cancelled. You can resume — completed items won't re-upload."}
                {["running", "counting"].includes(setup?.status || "") && "Running in the background — safe to close this page."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <div className="flex justify-between text-sm">
                  <span>Overall</span>
                  <span>{totals.total ? Math.round((totals.processed / totals.total) * 100) : 0}%</span>
                </div>
                <Progress value={totals.total ? (totals.processed / totals.total) * 100 : 0} />
              </div>
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {tasks.map((t) => {
                  const pct = t.total_count ? Math.round((t.processed_count / t.total_count) * 100) : 0
                  const taskRunning = ["pending", "counted", "processing"].includes(t.status)
                  return (
                    <div
                      key={t.id}
                      className="w-full border rounded-lg p-3 space-y-1 hover:border-primary/50 hover:bg-slate-50 transition-colors flex items-start gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => openTaskLogs(t)}
                        className="flex-1 min-w-0 text-left space-y-1 cursor-pointer"
                      >
                        <div className="flex flex-wrap justify-between gap-2 text-sm">
                          <span className="font-medium">{DOC_LABELS[t.doc_type]} {t.year}</span>
                          <span className="text-slate-500 text-right">
                            {t.status} · {t.processed_count}/{t.total_count} · ↑{t.uploaded_count}
                            {t.failed_count > 0 && <span className="text-red-600"> · ✗{t.failed_count}</span>}
                            {t.skipped_count > 0 && <span className="text-slate-400"> · skip {t.skipped_count}</span>}
                            {(t.retry_total || 0) > 0 && (
                              <span className="text-amber-600 font-medium">
                                {" · retry "}{t.retry_done || 0}/{t.retry_total}
                                {(t.retry_done || 0) >= (t.retry_total || 0) && (t.retry_total || 0) > 0 && (
                                  <span className="text-slate-500 font-normal">
                                    {" "}(✓{t.retry_ok || 0} ✗{t.retry_bad || 0}{(t.retry_skip || 0) > 0 ? ` skip ${t.retry_skip}` : ""})
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                        </div>
                        <Progress value={pct} className="h-1.5" />
                        {t.last_error && <p className="text-xs text-red-500 truncate">{t.last_error}</p>}
                      </button>
                      {t.skipped_count > 0 && !taskRunning && !["running", "counting"].includes(setup?.status || "") && (
                        <button
                          type="button"
                          onClick={() => handleRepassTask(t)}
                          disabled={busy}
                          title="Re-pass every skipped file in this task — each is re-checked by the upload endpoints"
                          className="shrink-0 self-center text-xs px-2 py-1 rounded border border-sky-300 text-sky-700 hover:bg-sky-50 flex items-center gap-1 disabled:opacity-50"
                        >
                          <RefreshCw className="h-3 w-3" /> Re-pass {t.skipped_count}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="flex flex-wrap gap-2">
                {["running", "counting"].includes(setup?.status || "") && (
                  <Button variant="outline" onClick={handleCancel} className="flex items-center gap-2 text-red-600">
                    <Ban className="h-4 w-4" /> Cancel Import
                  </Button>
                )}
                {setup?.status === "completed" && (
                  <div className="flex items-center gap-2 text-green-700 text-sm">
                    <CheckCircle className="h-4 w-4" /> Done — {totals.uploaded} uploaded, {totals.failed} failed, {totals.skipped} skipped
                  </div>
                )}
                {["running", "counting"].includes(setup?.status || "") && (
                  <Button variant="outline" onClick={handleSkip} disabled={busy} className="flex items-center gap-2 text-slate-600">
                    Skip Remaining
                  </Button>
                )}
                {totals.failed > 0 && !["running", "counting"].includes(setup?.status || "") && (
                  <Button variant="outline" onClick={handleRetryFailed} disabled={busy} className="flex items-center gap-2 text-amber-700 border-amber-300">
                    <RefreshCw className="h-4 w-4" /> {busy ? "Retrying..." : `Retry ${totals.failed} Failed`}
                  </Button>
                )}
                {totals.skipped > 0 && !["running", "counting"].includes(setup?.status || "") && (
                  <Button variant="outline" onClick={handleRepassSkipped} disabled={busy} className="flex items-center gap-2 text-sky-700 border-sky-300"
                    title="Re-pass every skipped file across all tasks — each is re-checked by the upload endpoints; already-imported docs skip again">
                    <RefreshCw className="h-4 w-4" /> {busy ? "Re-passing..." : `Re-pass ${totals.skipped} Skipped`}
                  </Button>
                )}
                {["failed", "cancelled", "completed"].includes(setup?.status || "") && (
                  <Button variant="outline" onClick={() => { setStep("counts"); fetchDetail(setup!.id) }} className="flex items-center gap-2">
                    <RefreshCw className="h-4 w-4" /> Back to Summary
                  </Button>
                )}
                <div className="flex-1" />
                <Button
                  variant="outline"
                  onClick={() => setResetDialogOpen(true)}
                  disabled={busy || resetBusy}
                  className="flex items-center gap-2 text-red-600 border-red-300 hover:bg-red-50"
                >
                  <Trash2 className="h-4 w-4" /> Reset Import
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Task file-log drill-down */}
        <Dialog open={!!logTask} onOpenChange={(o) => { if (!o) closeTaskLogs() }}>
          <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
            <DialogHeader>
              <DialogTitle>
                {logTask ? `${DOC_LABELS[logTask.doc_type]} ${logTask.year}` : ""} — File Log
              </DialogTitle>
            </DialogHeader>
            {(() => {
              // Latest outcome per file — API returns id DESC, first seen wins.
              // (Pre-dedupe runs may contain duplicate rows for the same file.)
              const seenFiles = new Set<string>()
              const latestLogs = itemLogs.filter((l) => {
                const k = `${l.message_id}|${l.filename || ""}`
                if (seenFiles.has(k)) return false
                seenFiles.add(k)
                return true
              })
              const counts = { uploaded: 0, failed: 0, skipped: 0 }
              for (const l of latestLogs) if (l.status in counts) counts[l.status as keyof typeof counts]++
              const filtered = logFilter === "all" ? latestLogs : latestLogs.filter((l) => l.status === logFilter)
              const retryTotal = logTask?.retry_total || 0
              const retryDone = logTask?.retry_done || 0
              const retryRunning = retryTotal > 0 && retryDone < retryTotal
              const retryFinished = retryTotal > 0 && retryDone >= retryTotal
              const statusBadge = (s: string) =>
                s === "uploaded" ? "bg-green-100 text-green-800" :
                s === "failed" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-600"
              const statusLabel = (s: string) => s === "uploaded" ? "Succeeded" : s === "failed" ? "Failed" : "Skipped"
              return (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => setLogFilter("all")} className={`px-3 py-1 rounded-full text-xs font-medium ${logFilter === "all" ? "bg-slate-900 text-white" : "bg-slate-100"}`}>
                      All {latestLogs.length}
                    </button>
                    <button type="button" onClick={() => setLogFilter("uploaded")} className={`px-3 py-1 rounded-full text-xs font-medium ${logFilter === "uploaded" ? "bg-green-600 text-white" : "bg-green-100 text-green-800"}`}>
                      Succeeded {counts.uploaded}
                    </button>
                    <button type="button" onClick={() => setLogFilter("failed")} className={`px-3 py-1 rounded-full text-xs font-medium ${logFilter === "failed" ? "bg-red-600 text-white" : "bg-red-100 text-red-800"}`}>
                      Failed {counts.failed}
                    </button>
                    <button type="button" onClick={() => setLogFilter("skipped")} className={`px-3 py-1 rounded-full text-xs font-medium ${logFilter === "skipped" ? "bg-slate-700 text-white" : "bg-slate-100 text-slate-600"}`}>
                      Skipped {counts.skipped}
                    </button>
                    {retryRunning && (
                      <span className="px-3 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                        Retrying {retryDone}/{retryTotal}
                        {(logTask?.retry_ok || logTask?.retry_bad || logTask?.retry_skip) ? ` · ✓${logTask?.retry_ok || 0} ✗${logTask?.retry_bad || 0}${(logTask?.retry_skip || 0) > 0 ? ` skip ${logTask?.retry_skip}` : ""}` : ""}
                      </span>
                    )}
                    {retryFinished && (
                      <span className="px-3 py-1 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">
                        Retry {retryDone}/{retryTotal} · ✓{logTask?.retry_ok || 0} ✗{logTask?.retry_bad || 0}{(logTask?.retry_skip || 0) > 0 ? ` skip ${logTask?.retry_skip}` : ""}
                      </span>
                    )}
                    <div className="flex-1" />
                    {!retryRunning && (() => {
                      // Pre-log runs have no item rows — fall back to task counts
                      const failedN = latestLogs.length ? counts.failed : (logTask?.failed_count || 0)
                      const skippedN = latestLogs.length ? counts.skipped : (logTask?.skipped_count || 0)
                      return (
                        <div className="flex items-center gap-2">
                          {failedN > 0 && (
                            <Button size="sm" variant="outline" onClick={() => handleRetryTask("failed")} disabled={busy} className="text-red-700 border-red-300">
                              <RefreshCw className="h-3.5 w-3.5 mr-1" /> Retry Failed ({failedN})
                            </Button>
                          )}
                          {skippedN > 0 && (
                            <Button size="sm" variant="outline" onClick={() => handleRetryTask("skipped")} disabled={busy} className="text-slate-600 border-slate-300">
                              <RefreshCw className="h-3.5 w-3.5 mr-1" /> Re-pass Skipped ({skippedN})
                            </Button>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                  <div className="flex-1 overflow-y-auto border rounded-lg divide-y min-h-[200px]">
                    {logsLoading && itemLogs.length === 0 ? (
                      <div className="p-6 text-center text-sm text-slate-400">Loading…</div>
                    ) : filtered.length === 0 ? (
                      <div className="p-6 text-center text-sm text-slate-400">
                        {latestLogs.length === 0 ? "No per-file records for this task yet — logs start with new imports." : "Nothing in this filter."}
                      </div>
                    ) : filtered.map((l) => (
                      <div key={l.id} className="px-3 py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{l.filename || "(email message)"}</div>
                          {l.detail && <div className="text-xs text-slate-500 break-words">{l.detail}</div>}
                        </div>
                        <div className="text-right shrink-0">
                          <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${statusBadge(l.status)}`}>{statusLabel(l.status)}</span>
                          <div className="text-[10px] text-slate-400 mt-0.5">{l.created_at ? new Date(l.created_at).toLocaleString() : ""}</div>
                          {!retryRunning && (l.status === "skipped" || l.status === "failed") && l.message_id && (
                            <button
                              type="button"
                              onClick={() => handleRepassMessages([l.message_id])}
                              disabled={busy}
                              title="Re-pass this file — re-delivers its email and re-checks every attachment"
                              className="mt-1 inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border border-sky-300 text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                            >
                              <RefreshCw className="h-2.5 w-2.5" /> Re-pass
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )
            })()}
          </DialogContent>
        </Dialog>

        {/* Setup history slider — all past setups with pending/failed counts */}
        <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
          <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
            <SheetHeader>
              <SheetTitle>Setup History</SheetTitle>
            </SheetHeader>
            <div className="mt-4 space-y-3">
              {setups.length === 0 && <p className="text-sm text-slate-500 text-center py-8">No setups yet.</p>}
              {setups.map((s) => {
                const live = liveMap[s.id]
                const shownTasks = live?.tasks || []
                const pending = s.docs_pending || 0
                const failed = s.docs_failed || 0
                const resumable = !["draft", "pending_oauth"].includes(s.status)
                return (
                  <Card key={s.id}>
                    <CardContent className="p-4 space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-sm break-words">{s.store_name || s.store_code} <span className="text-slate-400 font-normal">({s.store_code})</span></p>
                          <p className="text-xs text-slate-500 break-all">{s.gmail_address || "No Gmail"}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Badge variant={s.status === "completed" ? "default" : s.status === "failed" ? "destructive" : "secondary"} className={s.status === "completed" ? "bg-green-600 text-white hover:bg-green-600" : undefined}>
                            {s.status}
                          </Badge>
                          {resumable && (
                            <Button
                              size="sm" variant="outline"
                              onClick={() => { setHistoryOpen(false); resumeSetup(s) }}
                            >
                              {pending > 0 || failed > 0 ? "Continue" : s.status === "completed" ? "View" : "Resume"}
                            </Button>
                          )}
                        </div>
                      </div>
                      <p className="text-xs text-slate-500">
                        ↑{s.docs_uploaded || 0} uploaded{pending > 0 && <> · <span className="text-amber-600 font-medium">{pending} pending</span></>}
                        {failed > 0 && <> · <span className="text-red-600 font-medium">{failed} failed</span></>}
                        {(s.docs_total || 0) > 0 && <> · {s.docs_processed || 0}/{s.docs_total} processed</>}
                      </p>
                      {(s.docs_uploaded || 0) > 0 && (
                        <p className="text-[11px]">
                          {([
                            [DOC_LABELS.invoice, s.inv_uploaded, s.inv_total],
                            [DOC_LABELS.crdr, s.crdr_uploaded, s.crdr_total],
                            [DOC_LABELS.ros, s.ros_uploaded, s.ros_total],
                          ] as const).map(([label, up, tot], i) => (
                            <span key={label}>
                              {i > 0 && <span className="text-slate-300"> · </span>}
                              {label} <span className="text-green-600 font-medium">{up || 0}</span><span className="text-orange-500">/{tot || 0}</span>
                            </span>
                          ))}
                        </p>
                      )}
                      {pending > 0 && (
                        <p className="text-[11px] text-red-600">
                          Pending — {DOC_LABELS.invoice}: {s.inv_pending || 0} · {DOC_LABELS.crdr}: {s.crdr_pending || 0} · {DOC_LABELS.ros}: {s.ros_pending || 0}
                        </p>
                      )}
                      {/* live per-task tracker for running setups */}
                      {live && shownTasks.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          {shownTasks.map((t) => {
                            const pct = t.total_count ? Math.round((t.processed_count / t.total_count) * 100) : 0
                            return (
                              <div key={t.id} className="border rounded p-2 space-y-1">
                                <div className="flex flex-wrap justify-between gap-2 text-xs">
                                  <span className="font-medium">{DOC_LABELS[t.doc_type]} {t.year}</span>
                                  <span className="text-slate-500 text-right">
                                    {t.status} · {t.processed_count}/{t.total_count} · ↑{t.uploaded_count}
                                    {t.failed_count > 0 && <span className="text-red-600"> · ✗{t.failed_count}</span>}
                                  </span>
                                </div>
                                <Progress value={pct} className="h-1" />
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </SheetContent>
        </Sheet>

        {/* Reset import confirmation — wipes all imported data, keeps login + Gmail */}
        <AlertDialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-red-600">Reset this import?</AlertDialogTitle>
              <AlertDialogDescription className="space-y-2">
                <p>This <strong>permanently deletes ALL imported data</strong> for {setup?.store_name || setup?.store_code || "this store"} — invoices, credit notes, ROS receipts, sales and stock.</p>
                <p>The store, its login and Gmail settings are kept. Afterwards you can start the import again from scratch.</p>
                <p className="text-red-600 font-medium">This action cannot be undone.</p>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleReset} disabled={resetBusy} className="bg-red-600 hover:bg-red-700">
                {resetBusy ? "Resetting..." : "Delete Everything & Restart"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Delete setup confirmation */}
        <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="text-red-600">Delete this setup?</AlertDialogTitle>
              <AlertDialogDescription className="space-y-2">
                {deleteTarget?.run_kind === "noninbox" ? (
                  <p>This removes only the non-inbox backfill run and its progress. The store and all its data are untouched.</p>
                ) : (
                  <>
                    <p>This permanently removes the setup, the store, its login and <strong>ALL of its data</strong> (invoices, credit notes, ROS, sales, stock). The Store ID is freed for reuse.</p>
                    <p className="text-red-600 font-medium">This action cannot be undone.</p>
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleDeleteSetup} className="bg-red-600 hover:bg-red-700">
                Delete Setup
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Non-inbox backfill — pick years, then count+import archived/labeled mail */}
        <Dialog open={!!nonInboxStore} onOpenChange={(o) => { if (!o) setNonInboxStore(null) }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Archive className="h-5 w-5" /> Non-Inbox Import</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Backfill <strong>{nonInboxStore?.store_name || nonInboxStore?.store_code}</strong> ({nonInboxStore?.store_code}) —
                scans Gmail <strong>All Mail</strong> and imports only emails that are <strong>not in INBOX</strong>
                (archived, or filed under labels / other folders). Anything already in INBOX is skipped —
                the regular sync covers that.
              </p>
              <div className="space-y-2">
                <Label>Years to scan</Label>
                <div className="flex flex-wrap gap-3">
                  {YEARS.map((y) => (
                    <label key={y} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={nonInboxYears.includes(y)}
                        onChange={(e) => setNonInboxYears(e.target.checked ? [...nonInboxYears, y] : nonInboxYears.filter((v) => v !== y))}
                        className="rounded"
                      />
                      {y}
                    </label>
                  ))}
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Counting runs first, then uploads start automatically. Progress appears in the Import tab like a normal import.
              </p>
              <div className="flex gap-2">
                <Button onClick={handleStartNonInbox} disabled={nonInboxBusy || nonInboxYears.length === 0} className="flex-1">
                  {nonInboxBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Start"}
                </Button>
                <Button variant="outline" onClick={() => setNonInboxStore(null)}>Cancel</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Force re-pass dialog */}
        <Dialog open={!!forceStore} onOpenChange={(o) => !o && setForceStore(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><RefreshCw className="h-5 w-5" /> Force Re-pass</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Re-scan <strong>{forceStore?.store_name || forceStore?.store_code}</strong> ({forceStore?.store_code}) mail from the
                last <strong>{forceDays || "?"} days</strong>, ignoring what was already synced.
                Files that were skipped before (e.g. replaced by ROS stubs) get another pass —
                anything already fully imported still skips as a duplicate.
              </p>
              <div className="space-y-2">
                <Label>Days to re-scan</Label>
                <Input
                  type="number"
                  min={1}
                  value={forceDays}
                  onChange={(e) => setForceDays(e.target.value)}
                  className="w-32"
                />
              </div>
              <div className="flex gap-2">
                <Button onClick={handleForceSync} disabled={forceBusy} className="flex-1">
                  {forceBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Start Re-pass"}
                </Button>
                <Button variant="outline" onClick={() => setForceStore(null)}>Cancel</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
