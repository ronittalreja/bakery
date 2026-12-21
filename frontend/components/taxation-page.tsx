"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download, Landmark, TrendingDown, TrendingUp, Receipt, Package } from "lucide-react";
import { istMonth } from "@/lib/businessDates";

interface Bucket {
  rate: number | string;
  taxable: number;
  gst: number;
  gross: number;
  items: number;
}

interface TaxationData {
  success: boolean;
  period: string;
  store_id: number;
  purchase: {
    buckets: Bucket[];
    creditNotes: { buckets: Bucket[]; count: number };
    net: { taxable: number; gst: number; gross: number };
    totals: { taxable: number; gst: number; gross: number; items: number };
  };
  sales: { buckets: Bucket[]; totals: { taxable: number; gst: number; gross: number; items: number } };
  expenses: { total: number; byCategory: { category: string; total: number; count: number }[] };
}

const fmt = (n: number) => `₹${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const rateLabel = (rate: number | string) => (rate === "pending" ? "Pending" : `${rate}%`);

function BucketTable({ title, buckets, sign = 1, note, onDownload }: { title: string; buckets: Bucket[]; sign?: number; note?: string; onDownload?: () => void }) {
  const totals = buckets.reduce(
    (t, b) => ({ taxable: t.taxable + b.taxable * sign, gst: t.gst + b.gst * sign, gross: t.gross + b.gross * sign, items: t.items + b.items }),
    { taxable: 0, gst: 0, gross: 0, items: 0 }
  );
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{title}</CardTitle>
          {onDownload && (
            <Button variant="outline" size="sm" onClick={onDownload}>
              <Download className="h-4 w-4 mr-1.5" /> Download
            </Button>
          )}
        </div>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-2 pr-3">GST Rate</th>
              <th className="py-2 pr-3 text-right">Taxable</th>
              <th className="py-2 pr-3 text-right">GST</th>
              <th className="py-2 pr-3 text-right">Gross</th>
              <th className="py-2 text-right">Items</th>
            </tr>
          </thead>
          <tbody>
            {buckets.length === 0 && (
              <tr><td colSpan={5} className="py-4 text-center text-muted-foreground">No data for this period</td></tr>
            )}
            {buckets.map((b) => (
              <tr key={String(b.rate)} className="border-b last:border-0">
                <td className="py-2 pr-3 font-medium whitespace-nowrap">{rateLabel(b.rate)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(b.taxable * sign)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(b.gst * sign)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(b.gross * sign)}</td>
                <td className="py-2 text-right text-muted-foreground whitespace-nowrap">{b.items}</td>
              </tr>
            ))}
            {buckets.length > 0 && (
              <tr className="font-semibold bg-slate-50">
                <td className="py-2 pr-3 whitespace-nowrap">Total</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(totals.taxable)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(totals.gst)}</td>
                <td className="py-2 pr-3 text-right whitespace-nowrap">{fmt(totals.gross)}</td>
                <td className="py-2 text-right whitespace-nowrap">{totals.items}</td>
              </tr>
            )}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export function TaxationPage() {
  const nowMonth = istMonth(); // 'YYYY-MM'
  const [year, setYear] = useState(parseInt(nowMonth.slice(0, 4), 10));
  const [month, setMonth] = useState<string>(nowMonth.slice(5)); // 'MM' or 'all'
  const [data, setData] = useState<TaxationData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const years = Array.from({ length: 5 }, (_, i) => year - i);
  const months = [
    { value: "01", label: "January" }, { value: "02", label: "February" }, { value: "03", label: "March" },
    { value: "04", label: "April" }, { value: "05", label: "May" }, { value: "06", label: "June" },
    { value: "07", label: "July" }, { value: "08", label: "August" }, { value: "09", label: "September" },
    { value: "10", label: "October" }, { value: "11", label: "November" }, { value: "12", label: "December" },
    { value: "all", label: "Full Year" },
  ];

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      setError("");
      try {
        const token = localStorage.getItem("token");
        const monthParam = month === "all" ? `${year}-all` : `${year}-${month}`;
        const url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/taxation/summary?month=${monthParam}&year=${year}`;
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json.error || "Failed to load taxation data");
        setData(json);
      } catch (e: any) {
        setError(e.message || "Failed to load");
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [year, month]);

  const downloadCsv = async (register: "all" | "purchase" | "sales" | "purchase-returns" = "all") => {
    const token = localStorage.getItem("token");
    const monthParam = month === "all" ? `${year}-all` : `${year}-${month}`;
    const url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/taxation/export?month=${monthParam}&year=${year}&register=${register}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { setError("Export failed"); return; }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `taxation-${register}-${data?.store_id ?? "store"}-${data?.period ?? monthParam}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {months.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={String(year)} onValueChange={(v) => setYear(parseInt(v, 10))}>
          <SelectTrigger className="w-[100px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={() => downloadCsv("all")} disabled={!data}>
          <Download className="h-4 w-4 mr-2" /> Download All CSV
        </Button>
      </div>

      {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && <div className="text-sm text-muted-foreground py-8 text-center">Loading taxation data…</div>}

      {data && !loading && (
        <>
          {/* Net position cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Card>
              <CardContent className="pt-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><TrendingDown className="h-4 w-4" /> Input GST (net)</div>
                <div className="text-xl font-bold text-slate-900 overflow-x-auto whitespace-nowrap">{fmt(data.purchase.net.gst)}</div>
                <div className="text-xs text-muted-foreground">after credit-note reversals</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><TrendingUp className="h-4 w-4" /> Output GST (est.)</div>
                <div className="text-xl font-bold text-slate-900 overflow-x-auto whitespace-nowrap">{fmt(data.sales.totals.gst)}</div>
                <div className="text-xs text-muted-foreground">backed out of MRP-inclusive sales</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><Receipt className="h-4 w-4" /> Expenses</div>
                <div className="text-xl font-bold text-slate-900 overflow-x-auto whitespace-nowrap">{fmt(data.expenses.total)}</div>
                <div className="text-xs text-muted-foreground">non-GST, informational</div>
              </CardContent>
            </Card>
          </div>

          <BucketTable
            title="Purchase Register — GST-wise"
            buckets={data.purchase.buckets}
            note="Input tax credit side."
            onDownload={() => downloadCsv("purchase")}
          />
          {data.purchase.creditNotes.buckets.length > 0 && (
            <BucketTable
              title={`Purchase Returns / Credit Notes (${data.purchase.creditNotes.count})`}
              buckets={data.purchase.creditNotes.buckets}
              sign={-1}
              note="Reverses input GST — shown negative."
              onDownload={() => downloadCsv("purchase-returns")}
            />
          )}
          <BucketTable
            title="Sales Register — GST-wise"
            buckets={data.sales.buckets}
            note="Output tax estimated by backing GST out of MRP using each product's GST rate (same source as Sales Timeline). 'Pending' = no rate mapped yet."
            onDownload={() => downloadCsv("sales")}
          />

          {data.expenses.byCategory.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2"><Package className="h-4 w-4" /> Expenses by Category</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {data.expenses.byCategory.map((c) => (
                    <div key={c.category} className="rounded-md border p-3">
                      <div className="text-xs text-muted-foreground truncate">{c.category}</div>
                      <div className="text-sm font-semibold">{fmt(c.total)}</div>
                      <div className="text-xs text-muted-foreground">{c.count} entries</div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Landmark className="h-3 w-3" />
            CGST/SGST split is assumed 50/50 intra-state in the CSV export; IGST is not yet captured per-invoice.
          </p>
        </>
      )}
    </div>
  );
}
