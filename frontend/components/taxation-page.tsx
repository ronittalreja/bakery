"use client";

import { useState, useEffect, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Download, Landmark, Package } from "lucide-react";
import { useDateContext } from "@/hooks/use-date-context";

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
          <CardTitle className="text-base font-bold">{title}</CardTitle>
          {onDownload && (
            <Button variant="outline" size="sm" onClick={onDownload}>
              <Download className="h-4 w-4 mr-1.5" /> CSV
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
              <th className="py-2 pr-3 text-right">Total</th>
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

interface TaxationPageProps {
  month?: number; // 1-12, 0/undefined = derive from global date
  year?: number;
}

export function TaxationPage({ month, year }: TaxationPageProps = {}) {
  const { adminMainDate } = useDateContext();
  // Prefer the payments-page selector when embedded there; else the global date
  const monthParam = useMemo(() => {
    if (month && year) {
      return month === 0 ? `${year}-all` : `${year}-${String(month).padStart(2, "0")}`;
    }
    return (adminMainDate || "").slice(0, 7);
  }, [month, year, adminMainDate]);
  const [data, setData] = useState<TaxationData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!/^\d{4}-(\d{2}|all)$/.test(monthParam)) return;
    const fetchData = async () => {
      setLoading(true);
      setError("");
      try {
        const token = sessionStorage.getItem("token");
        const url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/taxation/summary?month=${monthParam}`;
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
  }, [monthParam]);

  const downloadCsv = async (register: "all" | "purchase" | "sales" | "purchase-returns" = "all") => {
    const token = sessionStorage.getItem("token");
    const url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/taxation/export?month=${monthParam}&register=${register}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { setError("Export failed"); return; }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `taxation-${register}-${data?.store_id ?? "store"}-${data?.period ?? monthParam}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // Tax position:
  //  TDS paid in invoice      = purchase totals GST
  //  TDS back via credit note = purchase CN GST reversal
  //  Net TDS paid             = purchase net GST (paid − back)
  //  TCS collected            = sales totals GST
  //  Net payable to govt      = TCS − net TDS
  const tdsPaid = data?.purchase.totals.gst ?? 0;
  const tdsBack = tdsPaid - (data?.purchase.net.gst ?? 0);
  const netTds = data?.purchase.net.gst ?? 0;
  const tcs = data?.sales.totals.gst ?? 0;
  const netPayable = tcs - netTds;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => downloadCsv("all")} disabled={!data}>
          <Download className="h-4 w-4 mr-2" /> Download All CSV
        </Button>
      </div>

      {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && <div className="text-sm text-muted-foreground py-8 text-center">Loading taxation data…</div>}

      {data && !loading && (
        <>
          {/* Tax position — two lines */}
          <div className="grid grid-cols-2 gap-2 sm:gap-3">
            <Card>
              <CardContent className="p-3 sm:pt-4 sm:px-6">
                <div className="text-[10px] sm:text-xs font-bold uppercase tracking-wide text-slate-500">TDS</div>
                <div className="mt-1 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] sm:text-sm text-muted-foreground leading-tight">Paid in invoice</span>
                    <span className="text-sm sm:text-base font-bold text-slate-900 whitespace-nowrap">{fmt(tdsPaid)}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] sm:text-sm text-muted-foreground leading-tight">Back in credit note</span>
                    <span className="text-sm sm:text-base font-bold text-emerald-700 whitespace-nowrap">{fmt(tdsBack)}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3 sm:pt-4 sm:px-6">
                <div className="text-[10px] sm:text-xs font-bold uppercase tracking-wide text-slate-500">Net Tax Paid</div>
                <div className="text-[11px] sm:text-sm text-muted-foreground leading-tight">TDS</div>
                <div className="text-base sm:text-xl font-bold text-slate-900 overflow-x-auto whitespace-nowrap">{fmt(netTds)}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3 sm:pt-4 sm:px-6">
                <div className="text-[10px] sm:text-xs font-bold uppercase tracking-wide text-slate-500">TCS</div>
                <div className="text-[11px] sm:text-sm text-muted-foreground leading-tight">Collected from customers</div>
                <div className="text-base sm:text-xl font-bold text-slate-900 overflow-x-auto whitespace-nowrap">{fmt(tcs)}</div>
              </CardContent>
            </Card>
            <Card className={netPayable > 0 ? "border-amber-300 bg-amber-50/50" : "border-emerald-200 bg-emerald-50/40"}>
              <CardContent className="p-3 sm:pt-4 sm:px-6">
                <div className="text-[10px] sm:text-xs font-bold uppercase tracking-wide text-slate-500">Net Payable</div>
                <div className="text-[11px] sm:text-sm text-muted-foreground leading-tight">to Govt.</div>
                <div className={`text-base sm:text-xl font-bold overflow-x-auto whitespace-nowrap ${netPayable > 0 ? "text-amber-600" : "text-emerald-700"}`}>
                  {netPayable > 0 ? fmt(netPayable) : "₹0"}
                </div>
              </CardContent>
            </Card>
          </div>

          <BucketTable
            title="Purchases"
            buckets={data.purchase.buckets}
            note="Input side — GST you paid suppliers."
            onDownload={() => downloadCsv("purchase")}
          />
          {data.purchase.creditNotes.buckets.length > 0 && (
            <BucketTable
              title={`Purchase Returns (${data.purchase.creditNotes.count})`}
              buckets={data.purchase.creditNotes.buckets}
              sign={-1}
              note="Reverses input GST — shown negative."
              onDownload={() => downloadCsv("purchase-returns")}
            />
          )}
          <BucketTable
            title="Sales"
            buckets={data.sales.buckets}
            note="Output side — GST backed out of MRP per product rate. 'Pending' = no rate mapped."
            onDownload={() => downloadCsv("sales")}
          />

          {data.expenses.byCategory.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-bold flex items-center gap-2"><Package className="h-4 w-4" /> Expenses</CardTitle>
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
            CGST/SGST split assumed 50/50 intra-state in CSV; IGST not yet captured per-invoice. Period: {data.period}
          </p>
        </>
      )}
    </div>
  );
}
