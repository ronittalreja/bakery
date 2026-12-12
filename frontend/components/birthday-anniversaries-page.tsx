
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
} from "lucide-react";

interface Registration {
  id: number;
  event_type: "birthday" | "anniversary";
  whatsapp_number: string;
  loved_one_name: string;
  partner_name: string | null;
  event_date: string | null;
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

            <div className="flex gap-2">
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
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 text-slate-600">
                        {formatIST(record.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
