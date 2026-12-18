
"use client";

import { useEffect, useMemo, useState } from "react";
import { useRefresh } from "@/hooks/use-refresh";
import {
  ArrowLeft,
  Cake,
  Heart,
  Search,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  Send,
  X,
  History,
  QrCode,
  Copy,
  ExternalLink,
  Download,
} from "lucide-react";
import QRCode from "qrcode";

interface Registration {
  id: number;
  event_type: "birthday" | "anniversary";
  whatsapp_number: string;
  loved_one_name: string;
  partner_name: string | null;
  event_date: string | null;
  celebration_month: number | null;
  celebration_day: number | null;
  reminder_sent_at: string | null;
  last_message_sent_at: string | null;
  created_at: string;
  opted_in_at: string;
}

interface Props {
  onBack: () => void;
}

const getCurrentISTMonth = () => {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;

  return `${year}-${month}`;
};

const getISTMonthKey = (date: string) => {
  if (!date) return "";

  const parsedDate = new Date(date);

  if (Number.isNaN(parsedDate.getTime())) return "";

  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(parsedDate);

  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;

  return year && month ? `${year}-${month}` : "";
};

const shiftMonth = (monthKey: string, amount: number) => {
  const [year, month] = monthKey.split("-").map(Number);

  const date = new Date(Date.UTC(year, month - 1 + amount, 1));

  return `${date.getUTCFullYear()}-${String(
    date.getUTCMonth() + 1
  ).padStart(2, "0")}`;
};

// WhatsApp message templates. Tokens are personalized server-side:
// {{name}} {{first_name}} {{partner}} {{occasion}} {{store}} {{store_phone}}
// {{store_address}} {{zomato}} {{swiggy}} {{gmaps}}
const MESSAGE_TEMPLATES: Record<"birthday" | "anniversary" | "event", string[]> = {
  birthday: [
    "🎂 Hi! Just a reminder — your loved one's birthday is coming up soon! 🎈\nLast time you celebrated with a cake from us, and this year deserves something even sweeter.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "🎉 Don't forget — {{name}}'s birthday is almost here! 🥳 You celebrated with our cake last time; let's make this one unforgettable.\nPre-order now before slots fill up!\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "🎈 A little reminder for you — {{name}}'s birthday is coming! 🥂 Last year's celebration was lovely; this year let's go bigger.\nFresh cakes & custom bakes await!\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
  ],
  anniversary: [
    "💐 Reminder — your loved one's anniversary is coming up! 🥂 Celebrate your love with something sweet, just like last time.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "🥂 Don't miss it — the anniversary of {{name}} is here! Last year's cake was a hit; let's do round two.\nOrder early and celebrate longer!\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "💍 A gentle reminder — {{name}}'s anniversary is near! 💕 You celebrated with us before; let's make this one extra special.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
  ],
  event: [
    "🎉 Big news — something special is here!\nVisit us and celebrate with fresh bakes and custom cakes.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "🍰 Limited-time offer!\nFresh cakes, pastries and bakes available now.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
    "🎈 Don't miss out — exciting event coming up!\nOrder ahead and be part of it.\n\n📍 Location: {{gmaps}}\n🍕 Zomato: {{zomato}}\n🛵 Swiggy: {{swiggy}}\n📞 Or call: {{store_phone}}",
  ],
};

type TemplateKind = keyof typeof MESSAGE_TEMPLATES;

const TEMPLATE_LABELS: Record<TemplateKind, string> = {
  birthday: "Birthday",
  anniversary: "Anniversary",
  event: "Event",
};

const TEMPLATE_STORAGE_KEY = "ba_template_selection";

const loadTemplateChoice = (): Record<TemplateKind, number> => {
  const fallback: Record<TemplateKind, number> = { birthday: 0, anniversary: 0, event: 0 };
  try {
    const raw = localStorage.getItem(TEMPLATE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      birthday: typeof parsed.birthday === "number" ? parsed.birthday : 0,
      anniversary: typeof parsed.anniversary === "number" ? parsed.anniversary : 0,
      event: typeof parsed.event === "number" ? parsed.event : 0,
    };
  } catch {
    return fallback;
  }
};

const formatMonth = (monthKey: string) => {
  const [year, month] = monthKey.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(
    "en-IN",
    {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }
  );
};

export function BirthdayAnniversariesPage({ onBack }: Props) {
  const [records, setRecords] = useState<Registration[]>([]);
  const [view, setView] = useState<"ba" | "events">("ba");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedMonth, setSelectedMonth] = useState(getCurrentISTMonth);
  const [loading, setLoading] = useState(true);
  const { refreshKey, setIsRefreshing } = useRefresh();
  const [error, setError] = useState("");

  // WhatsApp send state
  const [selectedRecord, setSelectedRecord] = useState<Registration | null>(null);
  const [templateIndex, setTemplateIndex] = useState(0);
  const [messageText, setMessageText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ ok: boolean; text: string; waMeLink?: string } | null>(null);
  const [bulkSending, setBulkSending] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ sent: number; failed: number } | null>(null);

  // Manual entry modal state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState("");
  const tomorrowIST = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
  };
  const [manualForm, setManualForm] = useState({
    eventType: "birthday" as "birthday" | "anniversary",
    lovedOneName: "",
    partnerName: "",
    whatsappNumber: "",
    eventDate: tomorrowIST(),
  });

  // Multi-select send state
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [sendingSelected, setSendingSelected] = useState(false);

  // Template picker state
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateTab, setTemplateTab] = useState<TemplateKind>("birthday");
  const [templateSlide, setTemplateSlide] = useState(0);
  const [templateChoice, setTemplateChoice] = useState<Record<TemplateKind, number>>(loadTemplateChoice);
  const [draftChoice, setDraftChoice] = useState<Record<TemplateKind, number>>(loadTemplateChoice);

  // WhatsApp credits state
  const [credits, setCredits] = useState<{
    balance: number;
    allocated: number;
    total_added: number;
    used: number;
  } | null>(null);

  // Message history state
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Store QR (public birthday form link) state
  const [qrOpen, setQrOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrStores, setQrStores] = useState<{ id: number; store_code: string; store_name?: string; token: string }[]>([]);
  const [qrStoreIdx, setQrStoreIdx] = useState(0);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [qrCopied, setQrCopied] = useState(false);

  // Campaign modal state
  const [campaignOpen, setCampaignOpen] = useState(false);
  const [campaignSending, setCampaignSending] = useState(false);
  const [campaignResult, setCampaignResult] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const [campaignForm, setCampaignForm] = useState({
    eventType: "all" as "all" | "birthday" | "anniversary",
    message: "Hi {{name}}! 🎉 It's {{occasion}} time! Celebrate with fresh cakes from {{store}}. Order now: call {{store_phone}} or visit {{store_address}}. 🍰",
  });

  const fetchRecords = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError("");

      const apiUrl =
        process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

      const token = localStorage.getItem("token");
      const response = await fetch(`${apiUrl}/api/birthdays`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        throw new Error("Could not fetch registrations");
      }

      const result = await response.json();

      if (!result.success) {
        throw new Error(result.message || "Failed to load records");
      }

      setRecords(result.data || []);
      fetchCredits();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong"
      );
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, [refreshKey]);

  // Auto-refresh every 60s without flashing the loading state
  useEffect(() => {
    const timer = setInterval(() => fetchRecords(true), 60000);
    return () => clearInterval(timer);
  }, []);

  // Send-result banner auto-dismisses after 15s
  useEffect(() => {
    if (!bulkResult) return;
    const timer = setTimeout(() => setBulkResult(null), 15000);
    return () => clearTimeout(timer);
  }, [bulkResult]);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
  const authHeaders = () => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${localStorage.getItem("token")}`,
  });

  const fetchCredits = async () => {
    try {
      const res = await fetch(`${apiUrl}/api/birthdays/credits`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      const data = await res.json();
      if (data.success && data.data) setCredits(data.data);
    } catch {
      // credits display is best-effort
    }
  };

  // Public form URL for a store token
  const formUrlFor = (token: string) =>
    `${process.env.NEXT_PUBLIC_APP_URL || (typeof window !== "undefined" ? window.location.origin : "")}/birthday?store=${encodeURIComponent(token)}`;

  const openQr = async () => {
    setQrOpen(true);
    setQrLoading(true);
    setQrStores([]);
    setQrStoreIdx(0);
    try {
      const storeId = localStorage.getItem("selectedStoreId");
      const qs = storeId && storeId !== "null" ? `?store_id=${storeId}` : "";
      const res = await fetch(`${apiUrl}/api/birthdays/form-url${qs}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      const data = await res.json();
      if (data.success) {
        if (Array.isArray(data.stores)) {
          setQrStores(data.stores);
        } else if (data.token) {
          setQrStores([{ id: 0, store_code: data.store_code || "", token: data.token }]);
        }
      }
    } catch {
      // QR is best-effort
    } finally {
      setQrLoading(false);
    }
  };

  const activeQrStore = qrStores[qrStoreIdx] || null;
  const activeFormUrl = activeQrStore ? formUrlFor(activeQrStore.token) : "";

  useEffect(() => {
    if (!activeFormUrl) {
      setQrDataUrl("");
      return;
    }
    QRCode.toDataURL(activeFormUrl, { width: 320, margin: 1 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(""));
  }, [activeFormUrl]);

  const copyFormUrl = async () => {
    try {
      await navigator.clipboard.writeText(activeFormUrl);
      setQrCopied(true);
      setTimeout(() => setQrCopied(false), 2000);
    } catch {
      // clipboard unavailable
    }
  };

  const downloadQr = async () => {
    if (!activeFormUrl) return;
    try {
      const dataUrl = await QRCode.toDataURL(activeFormUrl, { width: 1024, margin: 2 });
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `birthday-form-qr-${activeQrStore?.store_code || "store"}.png`;
      a.click();
    } catch {
      // generation failed
    }
  };

  // Templates only apply in Birthdays & Anniversaries mode; Events uses the default message for now
  const activeTemplates =
    view === "ba" && selectedRecord
      ? MESSAGE_TEMPLATES[selectedRecord.event_type]
      : null;

  const loadPreview = async (record: Registration, template?: string) => {
    try {
      const params = template ? `?template=${encodeURIComponent(template)}` : "";
      const res = await fetch(`${apiUrl}/api/birthdays/${record.id}/message-preview${params}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      const data = await res.json();
      if (data.success && data.message) setMessageText(data.message);
    } catch {
      // preview is best-effort; staff can still type a message
    }
  };

  const openMessageModal = async (record: Registration) => {
    setSelectedRecord(record);
    setTemplateIndex(0);
    setMessageText("");
    setSendFeedback(null);
    const templates =
      view === "ba" ? MESSAGE_TEMPLATES[record.event_type] : null;
    await loadPreview(record, templates?.[0]);
  };

  const selectTemplate = (index: number) => {
    if (!selectedRecord || !activeTemplates) return;
    setTemplateIndex(index);
    setMessageText("");
    loadPreview(selectedRecord, activeTemplates[index]);
  };

  const handleManualSubmit = async () => {
    setManualError("");
    const { eventType, lovedOneName, partnerName, whatsappNumber, eventDate } = manualForm;
    if (!lovedOneName.trim()) return setManualError("Name is required");
    if (eventType === "anniversary" && !partnerName.trim())
      return setManualError("Both names are required for an anniversary");
    if (!/^\+91[6-9]\d{9}$/.test(whatsappNumber))
      return setManualError("Enter a valid WhatsApp number with country code (+91…)");
    if (!eventDate) return setManualError("Pick a date");

    setManualSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/birthdays/manual`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          eventType,
          whatsappNumber,
          lovedOneName: lovedOneName.trim(),
          partnerName: eventType === "anniversary" ? partnerName.trim() : null,
          eventDate,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setManualError(data.message || "Failed to save entry");
        return;
      }
      setManualOpen(false);
      setManualForm({
        eventType: "birthday",
        lovedOneName: "",
        partnerName: "",
        whatsappNumber: "",
        eventDate: tomorrowIST(),
      });
      fetchRecords();
    } catch {
      setManualError("Network error — could not reach the server");
    } finally {
      setManualSaving(false);
    }
  };

  const handleCampaignSend = async () => {
    if (!campaignForm.message.trim()) return;
    if (!window.confirm("Send this campaign message to ALL registered customers?")) return;

    setCampaignSending(true);
    setCampaignResult(null);
    try {
      const res = await fetch(`${apiUrl}/api/birthdays/whatsapp/bulk`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          all: true,
          eventType: campaignForm.eventType === "all" ? undefined : campaignForm.eventType,
          message: campaignForm.message.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.summary) {
        setCampaignResult({
          sent: data.summary.sent,
          failed: data.summary.failed,
          total: data.summary.total,
        });
      } else {
        setCampaignResult({ sent: 0, failed: 1, total: 1 });
      }
    } catch {
      setCampaignResult({ sent: 0, failed: 1, total: 1 });
    } finally {
      setCampaignSending(false);
    }
  };

  const handleSendSingle = async () => {
    if (!selectedRecord || !messageText.trim()) return;
    setSending(true);
    setSendFeedback(null);
    try {
      const response = await fetch(`${apiUrl}/api/birthdays/${selectedRecord.id}/whatsapp`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ message: messageText.trim() }),
      });
      const data = await response.json();

      if (response.status === 503 || data.configured === false) {
        setSendFeedback({
          ok: false,
          text: "WhatsApp API not configured yet — open WhatsApp to send manually.",
          waMeLink: data.waMeLink,
        });
      } else if (!response.ok || !data.success) {
        setSendFeedback({ ok: false, text: data.message || data.error || "Failed to send message" });
      } else {
        setSendFeedback({ ok: true, text: "Message sent successfully!" });
        fetchCredits();
        setTimeout(() => setSelectedRecord(null), 1200);
      }
    } catch {
      setSendFeedback({ ok: false, text: "Network error — could not reach the server" });
    } finally {
      setSending(false);
    }
  };

  const handleBulkSend = async () => {
    const ids = filteredRecords.map((r) => r.id);
    if (!ids.length) return;
    if (!window.confirm(`Send birthday/anniversary wishes to ${ids.length} recipient(s)?`)) return;

    setBulkSending(true);
    setBulkResult(null);
    try {
      const response = await fetch(`${apiUrl}/api/birthdays/whatsapp/bulk`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ ids }),
      });
      const data = await response.json();
      if (response.ok && data.summary) {
        setBulkResult({ sent: data.summary.sent, failed: data.summary.failed });
      } else {
        setBulkResult({ sent: 0, failed: ids.length });
      }
    } catch {
      setBulkResult({ sent: 0, failed: ids.length });
    } finally {
      setBulkSending(false);
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSendSelected = async () => {
    const selected = filteredRecords.filter((r) => selectedIds.has(r.id));
    if (!selected.length) return;
    if (!window.confirm(`Send messages to ${selected.length} selected recipient(s)?`)) return;

    setSendingSelected(true);
    setBulkResult(null);

    // Group by template kind: Events view uses "event" templates, B&A uses each record's type
    const groups: Partial<Record<TemplateKind, number[]>> = {};
    for (const r of selected) {
      const kind: TemplateKind =
        view === "events" ? "event" : (r.event_type as TemplateKind);
      (groups[kind] ||= []).push(r.id);
    }

    let sent = 0;
    let failed = 0;
    try {
      for (const [kind, ids] of Object.entries(groups)) {
        const k = kind as TemplateKind;
        const tpl =
          MESSAGE_TEMPLATES[k][templateChoice[k] % MESSAGE_TEMPLATES[k].length];
        const response = await fetch(`${apiUrl}/api/birthdays/whatsapp/bulk`, {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ ids, message: tpl }),
        });
        const data = await response.json();
        if (response.ok && data.summary) {
          sent += data.summary.sent;
          failed += data.summary.failed;
        } else {
          failed += ids.length;
        }
      }
      setBulkResult({ sent, failed });
      if (failed === 0) setSelectedIds(new Set());
      fetchCredits();
    } catch {
      setBulkResult({ sent, failed: selected.length - sent });
      fetchCredits();
    } finally {
      setSendingSelected(false);
    }
  };

  const openTemplates = () => {
    setDraftChoice(templateChoice);
    setTemplatesOpen(true);
  };

  const openHistory = async () => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const res = await fetch(`${apiUrl}/api/birthdays/history`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      const data = await res.json();
      if (data.success) setHistory(data.data || []);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const saveTemplateChoice = () => {
    setTemplateChoice(draftChoice);
    try {
      localStorage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(draftChoice));
    } catch {
      // storage unavailable — selection still applies for this session
    }
    setTemplatesOpen(false);
  };

  // Month selector applies only to B&A view — matched on the celebration
  // month (recurring yearly), not the record's created_at. Events view shows all.
  const monthRecords = useMemo(() => {
    if (view === "events") return records;
    const targetMonth = Number(selectedMonth.split("-")[1]);
    return records.filter((record) => {
      let m = record.celebration_month;
      if (!m && record.event_date) {
        m = Number(String(record.event_date).slice(0, 10).split("-")[1]);
      }
      return m === targetMonth;
    });
  }, [records, selectedMonth, view]);

  const viewRecords = monthRecords;

  const filteredRecords = useMemo(() => {
    const searchText = search.trim().toLowerCase();

    return viewRecords.filter((record) => {
      const matchesType =
        view === "events" ||
        filter === "all" ||
        record.event_type === filter;

      const matchesSearch =
        record.loved_one_name?.toLowerCase().includes(searchText) ||
        record.partner_name?.toLowerCase().includes(searchText) ||
        record.whatsapp_number?.toLowerCase().includes(searchText);

      return matchesType && matchesSearch;
    });
  }, [viewRecords, view, filter, search]);

  const birthdayCount = monthRecords.filter(
    (record) => record.event_type === "birthday"
  ).length;

  const anniversaryCount = monthRecords.filter(
    (record) => record.event_type === "anniversary"
  ).length;

  // ---- Celebration status helpers (IST, recurring yearly) ----
  const pad2 = (n: number) => String(n).padStart(2, "0");

  const istTodayKey = () =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  const addDaysKey = (dateKey: string, days: number) => {
    const [y, m, d] = dateKey.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  };

  const istKeyOf = (iso?: string | null) => {
    if (!iso) return "";
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return "";
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(t));
  };

  // Next occurrence of the celebration as YYYY-MM-DD (this year, or next if passed)
  const celebrationKey = (record: Registration): string | null => {
    let month = record.celebration_month;
    let day = record.celebration_day;
    if ((!month || !day) && record.event_date) {
      const part = String(record.event_date).slice(0, 10);
      const [, m, d] = part.split("-").map(Number);
      month = m;
      day = d;
    }
    if (!month || !day) return null;
    const today = istTodayKey();
    const year = Number(today.slice(0, 4));
    let key = `${year}-${pad2(month)}-${pad2(day)}`;
    if (key < today) key = `${year + 1}-${pad2(month)}-${pad2(day)}`;
    return key;
  };

  type RecStatus = "pending" | "sent" | "not_needed";

  const statusOf = (record: Registration): RecStatus => {
    const sentKeys = [
      istKeyOf(record.last_message_sent_at),
      istKeyOf(record.reminder_sent_at),
    ].filter(Boolean);

    if (view === "events") {
      return sentKeys.length ? "sent" : "pending";
    }

    const celeb = celebrationKey(record);
    if (!celeb) return "not_needed";
    const today = istTodayKey();
    const windowStart = addDaysKey(celeb, -1);
    if (today < windowStart || today > celeb) return "not_needed";
    return sentKeys.some((k) => k >= windowStart) ? "sent" : "pending";
  };

  const formatEventDate = (value?: string | null) => {
    if (!value) return "—";
    const part = String(value).slice(0, 10);
    const [y, m, d] = part.split("-").map(Number);
    if (!y || !m || !d) return "—";
    return new Date(y, m - 1, d).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  };

  const formatIST = (date: string) => {
    if (!date) return "-";

    return new Date(date).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  };

  const statusMap = useMemo(() => {
    const map = new Map<number, RecStatus>();
    filteredRecords.forEach((r) => map.set(r.id, statusOf(r)));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredRecords, view]);

  // Pending records surface first under a highlighted divider; the rest
  // follow under their own divider. Each group numbers from 1.
  const { pendingRecords, otherRecords } = useMemo(() => {
    const pending: Registration[] = [];
    const other: Registration[] = [];
    filteredRecords.forEach((r) =>
      (statusMap.get(r.id) === "pending" ? pending : other).push(r)
    );
    return { pendingRecords: pending, otherRecords: other };
  }, [filteredRecords, statusMap]);

  const renderRecordRow = (record: Registration, rowNum: number) => {
    const isSelected = selectedIds.has(record.id);
    const status = statusMap.get(record.id) || "not_needed";
    return (
      <tr
        key={record.id}
        className={
          isSelected
            ? "bg-pink-50/60"
            : status === "pending"
            ? "bg-amber-50/70 hover:bg-amber-100/70"
            : "hover:bg-slate-50"
        }
      >
        <td className="px-5 py-4">
          <button
            type="button"
            onClick={() => toggleSelect(record.id)}
            className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold transition ${
              isSelected
                ? "border-pink-500 bg-pink-500 text-white"
                : "border-slate-300 text-slate-500 hover:border-pink-400 hover:text-pink-600"
            }`}
            title={isSelected ? "Deselect" : "Select"}
          >
            {isSelected ? "✓" : rowNum}
          </button>
        </td>

        <td className="px-5 py-4">
          <span
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              record.event_type === "birthday"
                ? "bg-orange-100 text-orange-700"
                : "bg-pink-100 text-pink-700"
            }`}
          >
            {record.event_type === "birthday" ? "Birthday" : record.event_type === "anniversary" ? "Anniversary" : "Event"}
          </span>
        </td>

        <td className="px-5 py-4 font-medium text-slate-900">
          {record.event_type === "anniversary"
            ? `${record.loved_one_name} & ${record.partner_name || ""}`
            : record.loved_one_name}
        </td>

        <td className="px-5 py-4 text-slate-600">{record.whatsapp_number}</td>

        <td className="whitespace-nowrap px-5 py-4 text-slate-600">
          {formatEventDate(record.event_date)}
          {record.reminder_sent_at && (
            <span
              className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-700"
              title={`Reminder sent ${formatIST(record.reminder_sent_at)}`}
            >
              sent
            </span>
          )}
        </td>

        <td className="px-5 py-4">
          <span
            className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              status === "pending"
                ? "bg-amber-100 text-amber-700"
                : status === "sent"
                ? "bg-green-100 text-green-700"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            {status === "pending" ? "Pending" : status === "sent" ? "Sent" : "Not needed"}
          </span>
        </td>
      </tr>
    );
  };

  return (
    <div className="h-full p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-6">

        {/* HEADER */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div>
              <h1 className="text-2xl font-bold text-slate-900">
                Birthdays & Anniversaries
              </h1>

              <p className="text-sm text-slate-500">
                Manage customer event registrations
              </p>
            </div>
          </div>

        </div>


        {/* MONTH SELECTOR */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-slate-500">
              Viewing registrations for
            </p>

            <h2 className="text-xl font-semibold text-slate-900">
              {formatMonth(selectedMonth)}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setSelectedMonth((current) => shiftMonth(current, -1))
              }
              className="rounded-lg border border-slate-200 p-2 hover:bg-slate-100"
              aria-label="Previous month"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <input
              type="month"
              value={selectedMonth}
              onChange={(event) => {
                if (event.target.value) {
                  setSelectedMonth(event.target.value);
                }
              }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 outline-none focus:border-pink-400"
              aria-label="Choose month"
            />

            <button
              type="button"
              onClick={() =>
                setSelectedMonth((current) => shiftMonth(current, 1))
              }
              className="rounded-lg border border-slate-200 p-2 hover:bg-slate-100"
              aria-label="Next month"
            >
              <ChevronRight className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={() => setSelectedMonth(getCurrentISTMonth())}
              className="rounded-lg bg-pink-50 px-3 py-2 text-sm font-medium text-pink-700 hover:bg-pink-100"
            >
              This month
            </button>
          </div>
        </div>


        {/* VIEW SWITCHER */}
        <div className="flex w-fit gap-1 rounded-xl bg-slate-100 p-1">
          {([
            { key: "ba", label: "Birthdays & Anniversaries" },
            { key: "events", label: "Events" },
          ] as const).map((tab) => (
            <button
              key={tab.key}
              onClick={() => setView(tab.key)}
              className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
                view === tab.key
                  ? "bg-white text-pink-700 shadow-sm"
                  : "text-slate-500 hover:text-slate-700"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* COMPACT STATS + MANUAL ENTRY */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-pink-100 bg-white px-4 py-2.5 text-xs font-medium text-slate-600 shadow-sm">
            {view === "ba" ? (
              <>
                <span>
                  Total Regi <b className="text-slate-900">{monthRecords.length}</b>
                </span>
                <span className="text-orange-600">
                  🎂 Birthdays <b>{birthdayCount}</b>
                </span>
                <span className="text-pink-600">
                  ❤️ Anniversaries <b>{anniversaryCount}</b>
                </span>
              </>
            ) : (
              <span>
                Total Records <b className="text-slate-900">{monthRecords.length}</b>
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            <button
              onClick={openHistory}
              className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600 shadow-sm transition hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5" />
              History
            </button>
            <button
              onClick={openTemplates}
              className="rounded-xl border border-purple-300 bg-purple-50 px-4 py-2.5 text-xs font-bold text-purple-700 shadow-sm transition hover:bg-purple-100"
            >
              Templates
            </button>
            <button
              onClick={() => { setManualError(""); setManualOpen(true); }}
              className="rounded-xl bg-pink-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-pink-700"
            >
              + Manual Entry
            </button>
            <button
              onClick={openQr}
              title="Store form QR"
              className="flex items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-slate-600 shadow-sm transition hover:bg-slate-50"
            >
              <QrCode className="h-4 w-4" />
            </button>
            {credits && (
              <span
                className={`flex max-w-full items-center whitespace-normal rounded-xl px-3 py-2.5 text-xs font-bold leading-tight ${
                  credits.balance === 0
                    ? "bg-red-100 text-red-700"
                    : credits.balance >= 40
                    ? "bg-blue-100 text-blue-700"
                    : credits.balance >= 10
                    ? "bg-amber-100 text-amber-700"
                    : "bg-red-100 text-red-700"
                }`}
                title={`${credits.used} used · ${credits.total_added} added as top-ups`}
              >
                {credits.balance === 0
                  ? "No Messages Left — Contact Ronit for More Credits"
                  : `⚡ ${credits.balance}/${credits.allocated}`}
              </span>
            )}
          </div>
        </div>

        {/* RECORDS TABLE */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">

          <div className="border-b border-slate-100 px-5 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-semibold text-slate-900">
                  Registration Records
                </h2>

                <p className="text-xs text-slate-500">
                  {filteredRecords.length} records for{" "}
                  {formatMonth(selectedMonth)}
                </p>
              </div>

              <div className="relative w-full sm:max-w-xs">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />

                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name or WhatsApp number..."
                  className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-pink-400"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {selectedIds.size > 0 && (
                <button
                  onClick={handleSendSelected}
                  disabled={sendingSelected}
                  className="flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-green-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingSelected ? "Sending..." : `Send (${selectedIds.size})`}
                </button>
              )}
              {view === "ba" &&
                [
                  { value: "all", label: "All" },
                  { value: "birthday", label: "Birthdays" },
                  { value: "anniversary", label: "Anniversaries" },
                ].map((option) => (
                  <button
                    key={option.value}
                    onClick={() => setFilter(option.value)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      filter === option.value
                        ? "bg-pink-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}

            </div>
          </div>

        {bulkResult && (
          <div className={`rounded-lg px-4 py-3 text-sm font-medium ${
            bulkResult.failed === 0
              ? "bg-green-50 text-green-700 border border-green-200"
              : "bg-amber-50 text-amber-700 border border-amber-200"
          }`}>
            {bulkResult.sent} sent{bulkResult.failed > 0 ? `, ${bulkResult.failed} failed` : ""}
            <button onClick={() => setBulkResult(null)} className="ml-3 underline">dismiss</button>
          </div>
        )}

          {loading ? (
            <div className="p-10 text-center text-slate-500">
              Loading registrations...
            </div>
          ) : error ? (
            <div className="p-10 text-center text-red-600">
              {error}

              <button
                onClick={() => fetchRecords()}
                className="ml-2 underline"
              >
                Try again
              </button>
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="p-10 text-center text-slate-500">
              No registrations found
              {view === "ba" ? ` for ${formatMonth(selectedMonth)}` : ""}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="w-12 px-5 py-3">#</th>
                    <th className="px-5 py-3">Event</th>
                    <th className="px-5 py-3">Name</th>
                    <th className="px-5 py-3">WhatsApp Number</th>
                    <th className="px-5 py-3">Celebration Date</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {pendingRecords.length > 0 && (
                    <tr className="bg-amber-100/80">
                      <td
                        colSpan={6}
                        className="px-5 py-2 text-xs font-bold uppercase tracking-wide text-amber-800"
                      >
                        Pending — action needed ({pendingRecords.length})
                      </td>
                    </tr>
                  )}
                  {pendingRecords.map((record, index) =>
                    renderRecordRow(record, index + 1)
                  )}
                  {pendingRecords.length > 0 && otherRecords.length > 0 && (
                    <tr className="bg-slate-100/80">
                      <td
                        colSpan={6}
                        className="px-5 py-2 text-xs font-bold uppercase tracking-wide text-slate-600"
                      >
                        Other records
                      </td>
                    </tr>
                  )}
                  {otherRecords.map((record, index) =>
                    renderRecordRow(record, index + 1)
                  )}
                </tbody>
              </table>
            </div>
          )}

        </div>
      </div>

      {/* STORE FORM QR MODAL */}
      {qrOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Store Form QR</h3>
                <p className="text-sm text-slate-500">
                  Customers scan this to register birthdays & anniversaries
                </p>
              </div>
              <button onClick={() => setQrOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>

            {qrLoading ? (
              <p className="py-10 text-center text-sm text-slate-400">Loading...</p>
            ) : qrStores.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-400">No store link available</p>
            ) : (
              <>
                {qrStores.length > 1 && (
                  <select
                    value={qrStoreIdx}
                    onChange={(e) => setQrStoreIdx(Number(e.target.value))}
                    className="mb-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-base outline-none focus:border-pink-400"
                  >
                    {qrStores.map((s, i) => (
                      <option key={s.id || i} value={i}>
                        {s.store_name || s.store_code || `Store ${i + 1}`}
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex flex-col items-center gap-3">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="Store birthday form QR"
                      className="h-56 w-56 rounded-xl border border-slate-200 bg-white p-2"
                    />
                  ) : (
                    <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-400">
                      Generating...
                    </div>
                  )}

                  <p className="break-all text-center font-mono text-[10px] text-slate-400">
                    {activeFormUrl}
                  </p>

                  <div className="flex w-full gap-2">
                    <button
                      onClick={copyFormUrl}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {qrCopied ? "Copied!" : "Copy"}
                    </button>
                    <button
                      onClick={downloadQr}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </button>
                    <button
                      onClick={() => window.open(activeFormUrl, "_blank")}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-pink-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-pink-700"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* MESSAGE HISTORY MODAL */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Message History</h3>
                <p className="text-sm text-slate-500">
                  All WhatsApp messages sent from this page
                </p>
              </div>
              <button
                onClick={() => setHistoryOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto">
              {historyLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  Loading history...
                </div>
              ) : history.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No messages sent yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {history.map((msg) => {
                    const name =
                      msg.event_type === "anniversary"
                        ? `${msg.loved_one_name || ""} & ${msg.partner_name || ""}`.trim()
                        : msg.loved_one_name || msg.recipient;
                    const ok = msg.status === "sent";
                    return (
                      <div
                        key={msg.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-semibold text-slate-900">
                              {name}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                msg.event_type === "anniversary"
                                  ? "bg-pink-100 text-pink-700"
                                  : "bg-orange-100 text-orange-700"
                              }`}
                            >
                              {msg.event_type || "message"}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                ok
                                  ? "bg-green-100 text-green-700"
                                  : "bg-red-100 text-red-600"
                              }`}
                            >
                              {ok ? "Delivered" : "Failed"}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {msg.recipient}
                            {msg.message_type ? ` · ${msg.message_type}` : ""}
                          </p>
                          {msg.error && (
                            <p className="mt-0.5 truncate text-xs text-red-500" title={msg.error}>
                              {msg.error}
                            </p>
                          )}
                        </div>
                        <span className="shrink-0 text-xs text-slate-400">
                          {formatIST(msg.sent_at_ist || msg.created_at)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TEMPLATES MODAL */}
      {templatesOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Message Templates</h3>
                <p className="text-sm text-slate-500">
                  Pick the template used for bulk sends per occasion
                </p>
              </div>
              <button
                onClick={() => setTemplatesOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Occasion tabs */}
            <div className="mb-4 flex gap-1 rounded-xl bg-slate-100 p-1">
              {(Object.keys(MESSAGE_TEMPLATES) as TemplateKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => {
                    setTemplateTab(kind);
                    setTemplateSlide(0);
                  }}
                  className={`flex-1 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
                    templateTab === kind
                      ? "bg-white text-pink-700 shadow-sm"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                >
                  {TEMPLATE_LABELS[kind]}
                </button>
              ))}
            </div>

            {/* Template slider — one message at a time */}
            {(() => {
              const slides = MESSAGE_TEMPLATES[templateTab];
              const slide = Math.min(templateSlide, slides.length - 1);
              const tpl = slides[slide];
              const selected = draftChoice[templateTab] === slide;
              return (
                <div className="flex flex-1 flex-col">
                  <div
                    className={`flex-1 rounded-xl border p-4 transition ${
                      selected
                        ? "border-pink-500 bg-pink-50 ring-1 ring-pink-300"
                        : "border-slate-200"
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wide text-slate-400">
                        Template {slide + 1} of {slides.length}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftChoice({
                            ...draftChoice,
                            [templateTab]: slide,
                          })
                        }
                        className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                          selected
                            ? "bg-pink-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-pink-100 hover:text-pink-700"
                        }`}
                      >
                        {selected ? "✓ Selected" : "Select"}
                      </button>
                    </div>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
                      {tpl}
                    </p>
                  </div>

                  {/* Slider controls */}
                  <div className="mt-3 flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setTemplateSlide((s) => (s - 1 + slides.length) % slides.length)
                      }
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100"
                      aria-label="Previous template"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <div className="flex gap-1.5">
                      {slides.map((_, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setTemplateSlide(i)}
                          className={`h-2 w-2 rounded-full transition ${
                            i === slide ? "bg-pink-500" : "bg-slate-300 hover:bg-slate-400"
                          }`}
                          aria-label={`Template ${i + 1}`}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setTemplateSlide((s) => (s + 1) % slides.length)
                      }
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100"
                      aria-label="Next template"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })()}

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setTemplatesOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={saveTemplateChoice}
                className="rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold text-white hover:bg-pink-700"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WHATSAPP MESSAGE MODAL */}
      {selectedRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Send WhatsApp Wish
                </h3>
                <p className="text-sm text-slate-500">
                  {selectedRecord.event_type === "anniversary"
                    ? `${selectedRecord.loved_one_name} & ${selectedRecord.partner_name || ""}`
                    : selectedRecord.loved_one_name}{" "}
                  · {selectedRecord.whatsapp_number}
                </p>
              </div>
              <button
                onClick={() => setSelectedRecord(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {activeTemplates && (
              <div className="mb-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Choose a template
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {activeTemplates.map((tpl, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => selectTemplate(i)}
                      className={`rounded-lg border px-2 py-2 text-xs font-medium transition ${
                        templateIndex === i
                          ? "border-pink-500 bg-pink-50 text-pink-700"
                          : "border-slate-200 text-slate-500 hover:border-pink-300 hover:text-pink-600"
                      }`}
                    >
                      Template {i + 1}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <textarea
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              rows={9}
              className="w-full rounded-xl border border-slate-200 p-3 text-base text-slate-800 outline-none focus:border-pink-400"
            />

            {sendFeedback && (
              <div className={`mt-3 rounded-lg px-3 py-2 text-sm ${
                sendFeedback.ok
                  ? "bg-green-50 text-green-700"
                  : "bg-red-50 text-red-600"
              }`}>
                {sendFeedback.text}
                {sendFeedback.waMeLink && (
                  <a
                    href={sendFeedback.waMeLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-2 font-semibold underline"
                  >
                    Open WhatsApp
                  </a>
                )}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setSelectedRecord(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSendSingle}
                disabled={sending || !messageText.trim()}
                className="flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {sending ? "Sending..." : "Send via WhatsApp"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MANUAL ENTRY MODAL */}
      {manualOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Manual Entry</h3>
                <p className="text-sm text-slate-500">
                  Add an existing customer — pick their celebration date
                </p>
              </div>
              <button
                onClick={() => setManualOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(["birthday", "anniversary"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setManualForm({ ...manualForm, eventType: t })}
                    className={`rounded-lg border-2 p-2 text-sm font-semibold capitalize transition ${
                      manualForm.eventType === t
                        ? "border-pink-500 bg-pink-50 text-pink-700"
                        : "border-slate-200 text-slate-500"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <input
                type="text"
                placeholder={manualForm.eventType === "anniversary" ? "First person's name" : "Loved one's name"}
                value={manualForm.lovedOneName}
                onChange={(e) => setManualForm({ ...manualForm, lovedOneName: e.target.value })}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base outline-none focus:border-pink-400"
              />

              {manualForm.eventType === "anniversary" && (
                <input
                  type="text"
                  placeholder="Second person's name"
                  value={manualForm.partnerName}
                  onChange={(e) => setManualForm({ ...manualForm, partnerName: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base outline-none focus:border-pink-400"
                />
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Celebration date</label>
                <input
                  type="date"
                  value={manualForm.eventDate}
                  onChange={(e) => setManualForm({ ...manualForm, eventDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base outline-none focus:border-pink-400"
                />
              </div>

              <input
                type="text"
                placeholder="WhatsApp number (+91XXXXXXXXXX)"
                value={manualForm.whatsappNumber}
                onChange={(e) =>
                  setManualForm({
                    ...manualForm,
                    whatsappNumber: e.target.value.startsWith("+91")
                      ? e.target.value
                      : `+91${e.target.value.replace(/\D/g, "").slice(0, 10)}`,
                  })
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base outline-none focus:border-pink-400"
              />

              {manualError && (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{manualError}</p>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setManualOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleManualSubmit}
                disabled={manualSaving}
                className="rounded-lg bg-pink-600 px-4 py-2 text-sm font-semibold text-white hover:bg-pink-700 disabled:opacity-50"
              >
                {manualSaving ? "Saving..." : "Save Entry"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CAMPAIGN MODAL */}
      {campaignOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Send Campaign</h3>
                <p className="text-sm text-slate-500">
                  Message every registered customer (e.g. Father's Day, sale)
                </p>
              </div>
              <button
                onClick={() => setCampaignOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="flex gap-2">
                {(["all", "birthday", "anniversary"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setCampaignForm({ ...campaignForm, eventType: t })}
                    className={`flex-1 rounded-lg border-2 p-2 text-sm font-semibold capitalize transition ${
                      campaignForm.eventType === t
                        ? "border-purple-500 bg-purple-50 text-purple-700"
                        : "border-slate-200 text-slate-500"
                    }`}
                  >
                    {t === "all" ? "Everyone" : t + "s"}
                  </button>
                ))}
              </div>

              <textarea
                value={campaignForm.message}
                onChange={(e) => setCampaignForm({ ...campaignForm, message: e.target.value })}
                rows={7}
                className="w-full rounded-xl border border-slate-200 p-3 text-base text-slate-800 outline-none focus:border-purple-400"
              />
              <p className="text-xs text-slate-400">
                Tokens: {"{{name}}"} {"{{occasion}}"} {"{{store}}"} {"{{store_phone}}"} {"{{store_address}}"} {"{{partner}}"}
              </p>

              {campaignResult && (
                <div className={`rounded-lg px-3 py-2 text-sm font-medium ${
                  campaignResult.failed === 0
                    ? "bg-green-50 text-green-700"
                    : "bg-amber-50 text-amber-700"
                }`}>
                  {campaignResult.sent}/{campaignResult.total} sent
                  {campaignResult.failed > 0 ? `, ${campaignResult.failed} failed` : ""}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setCampaignOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Close
              </button>
              <button
                onClick={handleCampaignSend}
                disabled={campaignSending || !campaignForm.message.trim()}
                className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-50"
              >
                {campaignSending ? "Sending..." : "Send to All"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
