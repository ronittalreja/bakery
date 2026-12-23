// File: components/sales-summary-page.tsx
"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarChart3, Clock, DollarSign, TrendingUp, Package, TrendingDown, Calendar, Star } from "lucide-react";
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip } from 'recharts';
import { useDateContext } from "@/hooks/use-date-context";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { useRefresh } from "@/hooks/use-refresh";
import { formatDisplayDate, formatTime } from "@/lib/dateUtils";
import { Alert, AlertDescription } from "./ui/alert";
import { DateRangePicker } from "./date-range-picker";
import { DateRange } from "react-day-picker";
import { istToday, localDateStr, shiftPeriod, canShiftPeriodNext } from "@/lib/businessDates";
import { PeriodArrows } from "@/components/ui/period-arrows";

interface SaleItem {
  id: string;
  time: string;
  productName: string;
  quantity: number;
  price: number;
  total: number;
  paymentMethod: string;
}

interface SalesAnalytics {
  current: {
    month: string;
    totalTransactions: number;
    totalSales: number;
    totalItems: number;
  };
  previous: {
    month: string;
    totalTransactions: number;
    totalSales: number;
    totalItems: number;
  };
  lastMonth: {
    month: string;
    totalTransactions: number;
    totalSales: number;
    totalItems: number;
  };
  growth: {
    revenue: number;
    transactions: number;
    items: number;
  };
  lastMonthGrowth: {
    revenue: number;
    transactions: number;
    items: number;
  };
  lastMonthMtd?: {
    month: string;      // "YYYY-MM" of previous month
    endDate: string;    // "YYYY-MM-DD" last day of the compared period
    periodDays: number; // number of days in the compared period
    totalSales: number; // net sales for that same-period window
  };
  mostSoldItems: {
    productName: string;
    itemCode: string;
    totalQuantity: number;
    totalRevenue: number;
    transactionCount: number;
    category?: string | null;
  }[];
}

interface YTDMTDData {
  currentYear: number;
  periodEnd: string; // "MM-DD" — same-period end date applied to every year
  years: {
    year: number;
    ytd: number; // net sales, Jan 1 -> period end
    mtd: number; // net sales, month start -> period end
  }[];
}

interface SalesSummaryPageProps {
  onBack: () => void;
}

const formatINR = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function YearComparisonGrid({ data, valueKey }: { data: YTDMTDData; valueKey: 'ytd' | 'mtd' }) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {data.years.map((y, i) => {
        const prev = data.years[i + 1];
        const cur = y[valueKey];
        const prevVal = prev ? prev[valueKey] : null;
        const growth = prevVal && prevVal !== 0 ? ((cur - prevVal) / Math.abs(prevVal)) * 100 : null;
        const isCurrent = i === 0;
        return (
          <div
            key={y.year}
            className={`rounded-lg border p-4 text-center transition-shadow ${
              isCurrent
                ? 'border-blue-300 bg-gradient-to-b from-blue-50 to-white shadow-sm'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {y.year}
              {isCurrent && <span className="ml-1.5 text-blue-600 normal-case font-bold">(Current)</span>}
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900">{formatINR(cur)}</div>
            <div className="mt-1.5 text-xs min-h-[16px]">
              {growth === null ? (
                <span className="text-slate-300">—</span>
              ) : (
                <span className={`inline-flex items-center gap-0.5 font-semibold ${
                  growth > 0 ? 'text-green-600' : growth < 0 ? 'text-red-600' : 'text-slate-500'
                }`}>
                  {growth > 0 ? <TrendingUp className="h-3 w-3" /> : growth < 0 ? <TrendingDown className="h-3 w-3" /> : null}
                  {growth > 0 ? '+' : ''}{growth.toFixed(1)}%
                  <span className="text-slate-400 font-normal"> vs {prev!.year}</span>
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SalesSummaryPage({ onBack }: SalesSummaryPageProps) {
  const { selectedDate, setSelectedDate, setAdminMainDate } = useDateContext();
  const [sales, setSales] = useState<SaleItem[]>([]);
  const [analytics, setAnalytics] = useState<SalesAnalytics | null>(null);
  const [ytdMtdData, setYtdMtdData] = useState<YTDMTDData | null>(null);
  const [error, setError] = useState("");
  // IST "now" — month/year selection must never offer future periods
  const istNow = istToday(); // 'YYYY-MM-DD'
  const istYear = parseInt(istNow.slice(0, 4), 10);
  const istMonthNum = parseInt(istNow.slice(5, 7), 10);
  const istDayNum = parseInt(istNow.slice(8, 10), 10);
  const [selectedYear, setSelectedYear] = usePersistedState('admin_sales_year', istYear);
  const [selectedMonthOnly, setSelectedMonthOnly] = usePersistedState('admin_sales_month', istMonthNum);
  const [comparisonYear, setComparisonYear] = useState(istYear - 1); // Previous year
  const [summaryAccurate, setSummaryAccurate] = useState<{ totalTransactions: number, totalSales: number } | null>(null);
  const [rangeMostSold, setRangeMostSold] = useState<any[]>([]);
  
  // Date range state
  const [useDateRange, setUseDateRange] = useState(false);
  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined);
  const { refreshKey } = useRefresh();

  useEffect(() => {
    const fetchSales = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          throw new Error('No authentication token found');
        }
        
        let url;
        if (useDateRange) {
          if (!dateRange?.from || !dateRange?.to) {
            setSales([]);
            setRangeMostSold([]);
            return;
          }
          // Use date range
          const startDateStr = localDateStr(dateRange.from);
          const endDateStr = localDateStr(dateRange.to);
          url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/range/${startDateStr}/${endDateStr}`;
        } else {
          // Use month/year selection
          const monthParam = selectedMonthOnly === 0 ? 'all' : selectedMonthOnly.toString().padStart(2, '0');
          const monthStr = selectedMonthOnly === 0 ? `${selectedYear}-all` : `${selectedYear}-${monthParam}`;
          url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/monthly/${monthStr}`;
        }
        
        // Use month-wise sales endpoint
        const response = await fetch(url, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'Failed to fetch sales');
        }
        setRangeMostSold(useDateRange && Array.isArray(data.mostSoldItems) ? data.mostSoldItems : []);
        // data.data is array of sales with items[] each; flatten to item rows
        const rows: any[] = Array.isArray(data.data) ? data.data : [];
        const flattened: SaleItem[] = rows.flatMap((sale: any) => {
          const saleId = sale.id || sale.sale_id;
          const saleDate = sale.sale_date;
          const timeStr = saleDate ? formatTime(saleDate) : '';
          const payment = sale.payment_type || sale.paymentType || '';
          const items = Array.isArray(sale.items) ? sale.items : [];
          return items.map((it: any, idx: number) => ({
            id: `${saleId}-${idx}`,
            time: timeStr,
            productName: it.name || '',
            quantity: Number(it.quantity || 0),
            price: Number(it.unit_price ?? it.unitPrice ?? 0),
            total: Number(it.total_price ?? it.totalPrice ?? 0),
            paymentMethod: payment,
          } as SaleItem));
        });
        setSales(flattened);
      } catch (err: any) {
        setError(err.message);
        setTimeout(() => setError(""), 3000);
      }
    };

    const fetchAnalytics = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          throw new Error('No authentication token found');
        }
        
        // Skip analytics for date range mode for now
        if (useDateRange) return;
        
        // Construct month string from selectedMonthOnly and selectedYear
        const monthParam = selectedMonthOnly === 0 ? 'all' : selectedMonthOnly.toString().padStart(2, '0');
        const monthStr = selectedMonthOnly === 0 ? `${selectedYear}-all` : `${selectedYear}-${monthParam}`;
        
        const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/analytics/monthly/${monthStr}/${comparisonYear}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'Failed to fetch analytics');
        }
        setAnalytics(data.data);
      } catch (err: any) {
        // Don't show error for analytics as it's not critical
      }
    };

    const fetchYTDMTD = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          throw new Error('No authentication token found');
        }
        
        // Skip YTD/MTD for date range mode
        if (useDateRange) return;
        
        const currentYear = istYear;
        const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/year-comparison/${currentYear}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'Failed to fetch YTD MTD data');
        }
        setYtdMtdData(data.data);
      } catch (err: any) {
        // Don't show error for YTD MTD as it's not critical
      }
    };

    const fetchSummaryAccurate = async () => {
      try {
        const token = localStorage.getItem('token');
        if (!token) throw new Error('No authentication token found');
        
        let url;
        if (useDateRange) {
          if (!dateRange?.from || !dateRange?.to) {
            setSummaryAccurate(null);
            return;
          }
          // Use date range
          const startDateStr = localDateStr(dateRange.from);
          const endDateStr = localDateStr(dateRange.to);
          url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/summary-accurate-range/${startDateStr}/${endDateStr}`;
        } else {
          // Use month/year selection
          const monthParam = selectedMonthOnly === 0 ? 'all' : selectedMonthOnly.toString().padStart(2, '0');
          const monthStr = selectedMonthOnly === 0 ? `${selectedYear}-all` : `${selectedYear}-${monthParam}`;
          url = `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/summary-accurate/${monthStr}`;
        }
        
        const resp = await fetch(url, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await resp.json();
        if (resp.ok && data.success) {
          setSummaryAccurate({
            totalTransactions: data.data.current.totalTransactions,
            totalSales: Number(data.data.current.totalSales || 0)
          });
        } else {
          setSummaryAccurate(null);
        }
      } catch (e) {
        setSummaryAccurate(null);
      }
    };

    fetchSales();
    fetchAnalytics();
    fetchYTDMTD();
    fetchSummaryAccurate();
  }, [selectedMonthOnly, selectedYear, comparisonYear, useDateRange, dateRange, refreshKey]);

  // Reset admin date back to today when leaving Admin Sales page
  useEffect(() => {
    const today = istToday();
    return () => {
      setSelectedDate(today);
      setAdminMainDate(today);
    };
  }, [setSelectedDate, setAdminMainDate]);

  const getPaymentMethodColor = (method: string) => {
    switch (method.toLowerCase()) {
      case "cash":
        return "bg-green-100 text-green-800";
      case "hdfc":
        return "bg-blue-100 text-blue-800";
      case "gpay":
        return "bg-purple-100 text-purple-800";
      case "swiggy":
        return "bg-orange-100 text-orange-800";
      case "zomato":
        return "bg-red-100 text-red-800";
      default:
        return "bg-gray-100 text-gray-800";
    }
  };

  const getAvailableYears = () => {
    const years = [];
    for (let year = istYear; year >= 2023; year--) {
      years.push({ value: year, label: year.toString() });
    }
    return years;
  };

  const getAvailableMonths = (year: number) => {
    
    const months = [
      { value: 0, label: 'Full Year' },
      { value: 1, label: 'January' },
      { value: 2, label: 'February' },
      { value: 3, label: 'March' },
      { value: 4, label: 'April' },
      { value: 5, label: 'May' },
      { value: 6, label: 'June' },
      { value: 7, label: 'July' },
      { value: 8, label: 'August' },
      { value: 9, label: 'September' },
      { value: 10, label: 'October' },
      { value: 11, label: 'November' },
      { value: 12, label: 'December' }
    ];
    
    // Current or future year → only months up to the IST current month
    if (year >= istYear) {
      return months.filter(m => m.value === 0 || m.value <= istMonthNum);
    }
    
    // For past years, show all months
    return months;
  };

  // Replace front-end calculated revenue by summaryAccurate if available
  const totalRevenue = summaryAccurate ? summaryAccurate.totalSales : sales.reduce((sum, sale) => sum + sale.total, 0);
  
  // Construct month string for calculations
  const monthParam = selectedMonthOnly === 0 ? 'all' : selectedMonthOnly.toString().padStart(2, '0');
  const monthStr = selectedMonthOnly === 0 ? `${selectedYear}-all` : `${selectedYear}-${monthParam}`;
  
  // Calculate average daily revenue
  const calculateAvgDailyRevenue = (revenue: number, monthStr: string) => {
    // Full year view — days till date (IST) for current year, full length for past years
    if (monthStr.endsWith('-all')) {
      const year = parseInt(monthStr.split('-')[0], 10);
      let days: number;
      if (year === istYear) {
        days = Math.floor((Date.UTC(istYear, istMonthNum - 1, istDayNum) - Date.UTC(istYear, 0, 1)) / 86400000) + 1;
      } else {
        days = (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 366 : 365;
      }
      return days > 0 ? revenue / days : 0;
    }

    const [year, month] = monthStr.split('-').map(Number);
    const daysInMonth = (year === istYear && month === istMonthNum)
      ? istDayNum // ongoing month — days till date (IST)
      : new Date(year, month, 0).getDate(); // completed month — total days

    return daysInMonth > 0 ? revenue / daysInMonth : 0;
  };
  
  const rangeDays = useDateRange && dateRange?.from && dateRange?.to
    ? Math.max(1, Math.round(
        (new Date(localDateStr(dateRange.to)).getTime() - new Date(localDateStr(dateRange.from)).getTime()) / 86400000
      ) + 1)
    : 0;
  const avgDailyRevenue = rangeDays > 0
    ? totalRevenue / rangeDays
    : calculateAvgDailyRevenue(totalRevenue, monthStr);

  // Same-period last month comparison (MTD vs previous month's MTD)
  const prevMonthMtd = analytics?.lastMonthMtd ?? null;
  const revenueGrowthVsPrevMtd = prevMonthMtd && prevMonthMtd.totalSales !== 0
    ? ((totalRevenue - prevMonthMtd.totalSales) / prevMonthMtd.totalSales) * 100
    : null;
  const periodDays = prevMonthMtd?.periodDays || 0;
  const prevMtdAvgDaily = prevMonthMtd && periodDays > 0 ? prevMonthMtd.totalSales / periodDays : 0;
  const avgDailyGrowthVsPrevMtd = prevMtdAvgDaily > 0
    ? ((avgDailyRevenue - prevMtdAvgDaily) / prevMtdAvgDaily) * 100
    : null;
  const prevMtdRangeLabel = prevMonthMtd
    ? (() => {
        const monthName = new Date(`${prevMonthMtd.month}-01T00:00:00`).toLocaleString('en-US', { month: 'short' });
        const endDay = parseInt(prevMonthMtd.endDate.split('-')[2], 10);
        return `${monthName} 1–${endDay}`;
      })()
    : '';

  const paymentMethodTotals = sales.reduce(
    (acc, sale) => {
      acc[sale.paymentMethod] = (acc[sale.paymentMethod] || 0) + sale.total;
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <main className="container mx-auto px-3 sm:px-4 py-4 sm:py-8">
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-6">
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="flex flex-col gap-3">
            <div className="flex items-start sm:items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <BarChart3 className="h-6 w-6" />
                  Sales Summary
                </h1>
                <p className="text-slate-600 mt-1">
                  {useDateRange
                    ? dateRange?.from && dateRange?.to
                      ? `Sales overview for ${formatDisplayDate(dateRange.from)} – ${formatDisplayDate(dateRange.to)}`
                      : 'Sales overview — select a date range'
                    : `Complete sales overview with financial totals and analytics for ${selectedMonthOnly === 0 ? 'Full Year' : getAvailableMonths(selectedYear).find(m => m.value === selectedMonthOnly)?.label} ${selectedYear}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <Button
                  variant={useDateRange ? "default" : "outline"}
                  size="sm"
                  onClick={() => setUseDateRange(!useDateRange)}
                >
                  <Calendar className="h-4 w-4 mr-2" />
                  {useDateRange ? "Use Month" : "Use Range"}
                </Button>
                {useDateRange && (
                  <DateRangePicker
                    dateRange={dateRange}
                    onApply={(range) => setDateRange(range)}
                  />
                )}
                {!useDateRange && (
                  <>
                    <PeriodArrows
                      onPrev={() => { const p = shiftPeriod(selectedMonthOnly, selectedYear, -1); setSelectedMonthOnly(p.month); setSelectedYear(p.year); }}
                      onNext={() => { const p = shiftPeriod(selectedMonthOnly, selectedYear, 1); setSelectedMonthOnly(p.month); setSelectedYear(p.year); }}
                      canNext={canShiftPeriodNext(selectedMonthOnly, selectedYear)}
                    />
                    <Select value={selectedMonthOnly.toString()} onValueChange={(value) => setSelectedMonthOnly(parseInt(value))}>
                      <SelectTrigger className="h-9 w-[130px] sm:w-[140px] bg-white border-slate-300 focus:border-slate-500">
                        <SelectValue placeholder="Month" />
                      </SelectTrigger>
                      <SelectContent>
                        {getAvailableMonths(selectedYear).map((month) => (
                          <SelectItem key={month.value} value={month.value.toString()}>
                            {month.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={selectedYear.toString()} onValueChange={(value) => setSelectedYear(parseInt(value))}>
                      <SelectTrigger className="h-9 w-[90px] sm:w-[100px] bg-white border-slate-300 focus:border-slate-500">
                        <SelectValue placeholder="Year" />
                      </SelectTrigger>
                      <SelectContent>
                        {getAvailableYears().map((year) => (
                          <SelectItem key={year.value} value={year.value.toString()}>
                            {year.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-blue-600" />
              <div className="text-sm font-medium text-slate-600">Total Revenue</div>
            </div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">₹{totalRevenue.toLocaleString()}</div>
            {!useDateRange && prevMonthMtd && revenueGrowthVsPrevMtd !== null && (
              <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-xs text-slate-500">vs {prevMtdRangeLabel} (same period last month)</div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-800">₹{Math.round(prevMonthMtd.totalSales).toLocaleString()}</span>
                  <span className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-bold ${
                    revenueGrowthVsPrevMtd >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                  }`}>
                    {revenueGrowthVsPrevMtd >= 0 ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : (
                      <TrendingDown className="h-3 w-3" />
                    )}
                    {revenueGrowthVsPrevMtd >= 0 ? '+' : ''}{revenueGrowthVsPrevMtd.toFixed(1)}%
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-orange-600" />
              <div className="text-sm font-medium text-slate-600">Avg Daily Revenue</div>
            </div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">
              ₹{Math.round(avgDailyRevenue).toLocaleString()}
            </div>
            {!useDateRange && prevMonthMtd && avgDailyGrowthVsPrevMtd !== null && (
              <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-xs text-slate-500">vs {prevMtdRangeLabel} (same period last month)</div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-800">₹{Math.round(prevMtdAvgDaily).toLocaleString()}</span>
                  <span className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-bold ${
                    avgDailyGrowthVsPrevMtd >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                  }`}>
                    {avgDailyGrowthVsPrevMtd >= 0 ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : (
                      <TrendingDown className="h-3 w-3" />
                    )}
                    {avgDailyGrowthVsPrevMtd >= 0 ? '+' : ''}{avgDailyGrowthVsPrevMtd.toFixed(1)}%
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Most Sold Items */}
        {(() => {
          const displayedMostSold = useDateRange ? rangeMostSold : (analytics?.mostSoldItems ?? []);
          return displayedMostSold.length > 0 && (
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
            <div className="p-6 border-b border-slate-200">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Star className="h-5 w-5" />
                Most Sold Items
              </h2>
              <p className="text-slate-600 mt-1">
                {useDateRange && dateRange?.from && dateRange?.to
                  ? `Top performing products for ${formatDisplayDate(dateRange.from)} – ${formatDisplayDate(dateRange.to)}`
                  : `Top performing products for ${selectedMonthOnly === 0 ? 'Full Year' : getAvailableMonths(selectedYear).find(m => m.value === selectedMonthOnly)?.label} ${selectedYear}`}
              </p>
            </div>
            <div className="p-6">
              <div className="space-y-3">
                {displayedMostSold.map((item, index) => (
                  <div
                    key={item.itemCode}
                    className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-white rounded-lg border border-slate-200 hover:shadow-md transition-all duration-200 gap-3"
                  >
                    <div className="flex items-center gap-4">
                      <div className="text-lg font-bold text-blue-600 min-w-[30px]">
                        #{index + 1}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-slate-900 truncate flex items-center gap-2">
                          {item.productName}
                          {item.category && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">
                              {item.category.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())}
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-slate-600">
                          {item.itemCode} • {item.transactionCount} transactions
                        </div>
                      </div>
                    </div>
                    <div className="text-left sm:text-right">
                      <div className="font-bold text-slate-900">
                        {item.totalQuantity} units
                      </div>
                      <div className="text-sm text-slate-600">
                        ₹{item.totalRevenue.toLocaleString()}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          );
        })()}

        {/* YTD and MTD Sales Comparison */}
        {ytdMtdData && (
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
            <div className="p-6 border-b border-slate-200">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Calendar className="h-5 w-5" />
                Sales Comparison
              </h2>
              <p className="text-slate-600 mt-1">
                Net sales compared across the last 4 years — same period every year
              </p>
            </div>
            <div className="p-6 space-y-6">
              {/* MTD Comparison */}
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center gap-2 mb-1">
                  <Clock className="h-4 w-4 text-purple-600" />
                  <h3 className="font-semibold text-slate-800">Month-to-Date (MTD)</h3>
                </div>
                <p className="text-sm text-slate-500 mb-4">
                  {new Date(`2026-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long' })} 1 –{' '}
                  {new Date(`2026-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long', day: 'numeric' })} · same period each year
                </p>
                <YearComparisonGrid data={ytdMtdData} valueKey="mtd" />
              </div>

              {/* YTD Comparison */}
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="flex items-center gap-2 mb-1">
                  <TrendingUp className="h-4 w-4 text-blue-600" />
                  <h3 className="font-semibold text-slate-800">Year-to-Date (YTD)</h3>
                </div>
                <p className="text-sm text-slate-500 mb-4">
                  Jan 1 – {new Date(`2026-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long', day: 'numeric' })} · same period each year
                </p>
                <YearComparisonGrid data={ytdMtdData} valueKey="ytd" />
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}