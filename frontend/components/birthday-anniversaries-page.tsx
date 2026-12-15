
"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Cake,
  Heart,
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  Send,
  X,
} from "lucide-react";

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
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedMonth, setSelectedMonth] = useState(getCurrentISTMonth);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // WhatsApp send state
  const [selectedRecord, setSelectedRecord] = useState<Registration | null>(null);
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

  // Campaign modal state
  const [campaignOpen, setCampaignOpen] = useState(false);
  const [campaignSending, setCampaignSending] = useState(false);
  const [campaignResult, setCampaignResult] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const [campaignForm, setCampaignForm] = useState({
    eventType: "all" as "all" | "birthday" | "anniversary",
    message: "Hi {{name}}! 🎉 It's {{occasion}} time! Celebrate with fresh cakes from {{store}}. Order now: call {{store_phone}} or visit {{store_address}}. 🍰",
  });

  const fetchRecords = async () => {
    try {
      setLoading(true);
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
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong"
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, []);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
  const authHeaders = () => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${localStorage.getItem("token")}`,
  });

  const openMessageModal = async (record: Registration) => {
    setSelectedRecord(record);
    setMessageText("");
    setSendFeedback(null);
    try {
      const res = await fetch(`${apiUrl}/api/birthdays/${record.id}/message-preview`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      const data = await res.json();
      if (data.success && data.message) setMessageText(data.message);
    } catch {
      // preview is best-effort; staff can still type a message
    }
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

  // Use created_at as the month reference.
  const monthRecords = useMemo(() => {
    return records.filter(
      (record) => getISTMonthKey(record.created_at) === selectedMonth
    );
  }, [records, selectedMonth]);

  const filteredRecords = useMemo(() => {
    const searchText = search.trim().toLowerCase();

    return monthRecords.filter((record) => {
      const matchesType =
        filter === "all" || record.event_type === filter;

      const matchesSearch =
        record.loved_one_name?.toLowerCase().includes(searchText) ||
        record.partner_name?.toLowerCase().includes(searchText) ||
        record.whatsapp_number?.toLowerCase().includes(searchText);

      return matchesType && matchesSearch;
    });
  }, [monthRecords, filter, search]);

  const birthdayCount = monthRecords.filter(
    (record) => record.event_type === "birthday"
  ).length;

  const anniversaryCount = monthRecords.filter(
    (record) => record.event_type === "anniversary"
  ).length;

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

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-7xl space-y-6">

        {/* HEADER */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={onBack}
              className="rounded-lg border border-slate-200 bg-white p-2 hover:bg-slate-100"
              aria-label="Go back"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            <div>
              <h1 className="text-2xl font-bold text-slate-900">
                Birthdays & Anniversaries
              </h1>

              <p className="text-sm text-slate-500">
                Manage customer event registrations
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {filteredRecords.length > 0 && (
              <button
                onClick={handleBulkSend}
                disabled={bulkSending}
                className="flex items-center justify-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {bulkSending
                  ? "Sending..."
                  : `Send wishes (${filteredRecords.length})`}
              </button>
            )}
            <button
              onClick={fetchRecords}
              disabled={loading}
              className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </div>

        {bulkResult && (
          <div className={`rounded-lg px-4 py-3 text-sm font-medium ${
            bulkResult.failed === 0
              ? "bg-green-50 text-green-700 border border-green-200"
              : "bg-amber-50 text-amber-700 border border-amber-200"
          }`}>
            {bulkResult.sent} sent{bulkResult.failed > 0 ? `, ${bulkResult.failed} failed` : ""}
            {bulkResult.failed > 0 && " — check server logs for details"}
            <button onClick={() => setBulkResult(null)} className="ml-3 underline">dismiss</button>
          </div>
        )}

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

        {/* SUMMARY CARDS */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">

          <div className="rounded-xl border border-pink-100 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-slate-500">
                Total Registrations
              </p>

              <div className="rounded-lg bg-pink-100 p-2 text-pink-600">
                <Heart className="h-5 w-5" />
              </div>
            </div>

            <p className="mt-3 text-3xl font-bold text-slate-900">
              {monthRecords.length}
            </p>
          </div>

          <div className="rounded-xl border border-orange-100 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-slate-500">
                Birthdays
              </p>

              <div className="rounded-lg bg-orange-100 p-2 text-orange-600">
                <Cake className="h-5 w-5" />
              </div>
            </div>

            <p className="mt-3 text-3xl font-bold text-slate-900">
              {birthdayCount}
            </p>
          </div>

          <div className="rounded-xl border border-rose-100 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-slate-500">
                Anniversaries
              </p>

              <div className="rounded-lg bg-rose-100 p-2 text-rose-600">
                <Heart className="h-5 w-5" />
              </div>
            </div>

            <p className="mt-3 text-3xl font-bold text-slate-900">
              {anniversaryCount}
            </p>
          </div>

        </div>

        {/* SEARCH AND FILTER */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">

            <div className="relative w-full sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />

              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name or WhatsApp number..."
                className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-pink-400"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {[
                { value: "all", label: "All" },
                { value: "birthday", label: "Birthdays" },
                { value: "anniversary", label: "Anniversaries" },
              ].map((option) => (
                <button
                  key={option.value}
                  onClick={() => setFilter(option.value)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
                    filter === option.value
                      ? "bg-pink-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {option.label}
                </button>
              ))}

              <button
                onClick={() => { setManualError(""); setManualOpen(true); }}
                className="rounded-lg bg-pink-600 px-3 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-pink-700"
              >
                + Manual Entry
              </button>

              <button
                onClick={() => setCampaignOpen(true)}
                className="rounded-lg border border-purple-300 bg-purple-50 px-3 py-2 text-sm font-semibold text-purple-700 transition hover:bg-purple-100"
              >
                Campaign
              </button>
            </div>

          </div>
        </div>

        {/* RECORDS TABLE */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">

          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold text-slate-900">
              Registration Records
            </h2>

            <p className="text-xs text-slate-500">
              {filteredRecords.length} records found for{" "}
              {formatMonth(selectedMonth)}
            </p>
          </div>

          {loading ? (
            <div className="p-10 text-center text-slate-500">
              Loading registrations...
            </div>
          ) : error ? (
            <div className="p-10 text-center text-red-600">
              {error}

              <button
                onClick={fetchRecords}
                className="ml-2 underline"
              >
                Try again
              </button>
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="p-10 text-center text-slate-500">
              No registrations found for {formatMonth(selectedMonth)}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">ID</th>
                    <th className="px-5 py-3">Event</th>
                    <th className="px-5 py-3">Name</th>
                    <th className="px-5 py-3">WhatsApp Number</th>
                    <th className="px-5 py-3">Celebration Date</th>
                    <th className="px-5 py-3">Registered At (IST)</th>
                    <th className="px-5 py-3 text-right">Send</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {filteredRecords.map((record) => (
                    <tr
                      key={record.id}
                      className="hover:bg-slate-50"
                    >
                      <td className="px-5 py-4 font-medium text-slate-500">
                        #{record.id}
                      </td>

                      <td className="px-5 py-4">
                        <span
                          className={`rounded-full px-3 py-1 text-xs font-semibold ${
                            record.event_type === "birthday"
                              ? "bg-orange-100 text-orange-700"
                              : "bg-pink-100 text-pink-700"
                          }`}
                        >
                          {record.event_type === "birthday"
                            ? "Birthday"
                            : "Anniversary"}
                        </span>
                      </td>

                      <td className="px-5 py-4 font-medium text-slate-900">
                        {record.event_type === "anniversary"
                          ? `${record.loved_one_name} & ${
                              record.partner_name || ""
                            }`
                          : record.loved_one_name}
                      </td>

                      <td className="px-5 py-4 text-slate-600">
                        {record.whatsapp_number}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-600">
                        {record.event_date
                          ? new Date(`${record.event_date}T00:00:00`).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })
                          : "—"}
                        {record.reminder_sent_at && (
                          <span
                            className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-700"
                            title={`Reminder sent ${formatIST(record.reminder_sent_at)}`}
                          >
                            🔔 sent
                          </span>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-600">
                        {formatIST(record.created_at)}
                      </td>

                      <td className="px-5 py-4 text-right">
                        <button
                          onClick={() => openMessageModal(record)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-pink-50 px-3 py-1.5 text-xs font-semibold text-pink-700 hover:bg-pink-100"
                          title="Send WhatsApp wish"
                        >
                          <MessageCircle className="h-4 w-4" />
                          Message
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

        </div>
      </div>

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

            <textarea
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              rows={9}
              className="w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-800 outline-none focus:border-pink-400"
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
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-pink-400"
              />

              {manualForm.eventType === "anniversary" && (
                <input
                  type="text"
                  placeholder="Second person's name"
                  value={manualForm.partnerName}
                  onChange={(e) => setManualForm({ ...manualForm, partnerName: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-pink-400"
                />
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Celebration date</label>
                <input
                  type="date"
                  value={manualForm.eventDate}
                  onChange={(e) => setManualForm({ ...manualForm, eventDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-pink-400"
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
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-pink-400"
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
                className="w-full rounded-xl border border-slate-200 p-3 text-sm text-slate-800 outline-none focus:border-purple-400"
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
