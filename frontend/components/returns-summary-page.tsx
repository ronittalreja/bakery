"use client";

// File: components/returns-summary-page.tsx
import { istMonth, istToday, localDateStr, shiftPeriod, canShiftPeriodNext } from "@/lib/businessDates";
import { PeriodArrows } from "@/components/ui/period-arrows";

  import { useState, useEffect } from "react";
  import { Button } from "@/components/ui/button";
  import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
  import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
  import { Badge } from "@/components/ui/badge";
  import { Alert, AlertDescription } from "@/components/ui/alert";
  import { Input } from "@/components/ui/input";
  import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
  import { FileText, Calendar, TrendingDown, TrendingUp, BarChart3, DollarSign, Clock } from "lucide-react";
  import { useDateContext } from "@/hooks/use-date-context";
  import { DateRangePicker } from "./date-range-picker";
  import { DateRange } from "react-day-picker";

  interface ReturnItem {
    id: string;
    date: string;
    productName: string;
    quantity: number;
    reason: string;
    loss: number;
    itemCode?: string;
    category?: string;
    imageUrl?: string;
    invoiceReference?: string;
    invoiceDate?: string;
  }

  interface ReturnsSummaryPageProps {
    onBack: () => void;
  }

  export function ReturnsSummaryPage({ onBack }: ReturnsSummaryPageProps) {
    const formatDDMMYYYY = (date: any) => {
      if (!date) return "-";
      const d = new Date(date);
      if (isNaN(d.getTime())) return "-";
      const day = d.getDate().toString().padStart(2, '0');
      const month = (d.getMonth() + 1).toString().padStart(2, '0');
      const year = d.getFullYear();
      return `${day}-${month}-${year}`;
    };

    const { selectedDate } = useDateContext();
    
    // Summary tab states (existing)
    const [returns, setReturns] = useState<ReturnItem[]>([]);
    const [summary, setSummary] = useState({
      grm: { totalReturns: 0, totalQuantity: 0, totalLoss: 0 },
      gvn: { totalDamages: 0, totalQuantity: 0 }
    });
    const [error, setError] = useState("");
    const [isLoading, setIsLoading] = useState(false);
    const istNow = istToday();
    const istYear = parseInt(istNow.slice(0, 4), 10);
    const istMonthNum = parseInt(istNow.slice(5, 7), 10);
    const [customMonth, setCustomMonth] = useState(istMonth()); // YYYY-MM format
    const [selectedYear, setSelectedYear] = useState(istYear);
    const [selectedMonthOnly, setSelectedMonthOnly] = useState(istMonthNum);
    
    // Date range state
    const [useDateRange, setUseDateRange] = useState(false);
    const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined);

    // MTD/YTD returns comparison across last 4 years
    interface ReturnsYearData {
      currentYear: number;
      periodEnd: string;
      years: { year: number; ytd: { qty: number; loss: number }; mtd: { qty: number; loss: number } }[];
    }
    const [ytdMtdData, setYtdMtdData] = useState<ReturnsYearData | null>(null);

    const getAvailableYears = () => {
      const currentYear = istYear;
      const years = [];
      for (let year = currentYear; year >= 2023; year--) {
        years.push({ value: year, label: year.toString() });
      }
      return years;
    };

    const getAvailableMonths = (year: number) => {
      const currentYear = istYear;
      const currentMonth = istMonthNum;
      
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
      
      // If current year, only show months up to current month
      if (year >= currentYear) {
        return months.filter(m => m.value === 0 || m.value <= currentMonth);
      }
      
      // For past years, show all months
      return months;
    };

    const fetchReturns = async (month: string) => {
      setIsLoading(true);
      try {
        const token = localStorage.getItem("token") || sessionStorage.getItem("authToken");
        if (!token) {
          throw new Error("No authentication token found");
        }
        
        // Fetch credit notes for the month instead of returns, plus products for category lookup
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
        const authHeaders = {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        };
        const [creditNotesResponse, productsResponse] = await Promise.all([
          fetch(`${apiUrl}/api/credit-notes?month=${month}`, { headers: authHeaders }),
          fetch(`${apiUrl}/api/products`, { headers: authHeaders }),
        ]);

        if (!creditNotesResponse.ok) {
          throw new Error("Failed to fetch credit notes");
        }

        const creditNotesData = await creditNotesResponse.json();
        const productsData = await productsResponse.json().catch(() => ({ products: [] }));
        
        if (!creditNotesData.success) {
          throw new Error(creditNotesData.error || "Failed to fetch credit notes");
        }

        const creditNotes = creditNotesData.creditNotes || [];
        const products = productsData.products || [];

        // Build product lookup by item_code and name for category resolution
        const categoryByCode = new Map<string, string>();
        const categoryByName = new Map<string, string>();
        products.forEach((p: any) => {
          if (p.category) {
            if (p.item_code) categoryByCode.set(String(p.item_code), p.category);
            if (p.name) categoryByName.set(String(p.name).toLowerCase(), p.category);
          }
        });
        const resolveCategory = (itemCode?: string, name?: string) => {
          if (itemCode && categoryByCode.has(String(itemCode))) return categoryByCode.get(String(itemCode));
          if (name && categoryByName.has(String(name).toLowerCase())) return categoryByName.get(String(name).toLowerCase());
          return '';
        };
        
        let allReturns: any[] = [];
        let monthlySummary = {
          grm: { totalReturns: 0, totalQuantity: 0, totalLoss: 0 },
          gvn: { totalDamages: 0, totalQuantity: 0 }
        };

        // Process credit notes to extract return data
        creditNotes.forEach((cn: any) => {
          const items = cn.items || [];
          const reason = cn.reason || '';
          const isExpired = reason.toLowerCase().includes('expired');
          const isDamaged = reason.toLowerCase().includes('damaged');
          
          items.forEach((item: any) => {
            const itemName = item.itemName || item.description || 'Unknown';
            const itemCategory = resolveCategory(item.itemCode || item.item_code, itemName);
            if (itemCategory === 'packing_material') return;
            const quantity = item.quantity || 0;
            const total = item.total || 0;
            const rtd = item.rtd || 0;
            const loss = total * rtd / 100;
            
            const returnItem = {
              id: `${cn.id}-${item.itemCode}`,
              date: cn.returnDate || cn.date,
              productName: itemName,
              quantity: quantity,
              reason: isExpired ? 'GRM Return' : (isDamaged ? 'GVN Damage' : 'Other'),
              loss: loss,
              itemCode: item.itemCode,
              category: itemCategory,
              imageUrl: '',
              invoiceReference: cn.creditNoteNumber,
              invoiceDate: cn.date
            };
            
            allReturns.push(returnItem);
            
            // Update summary
            if (isExpired) {
              monthlySummary.grm.totalReturns += 1;
              monthlySummary.grm.totalQuantity += quantity;
              monthlySummary.grm.totalLoss += loss;
            } else if (isDamaged) {
              monthlySummary.gvn.totalDamages += 1;
              monthlySummary.gvn.totalQuantity += quantity;
            }
          });
        });

        // Group all monthly returns by product name to remove duplicates
        const monthlyGrouped = Object.values(
          allReturns.reduce((acc: any, item: any) => {
            const key = item.productName;
            
            if (acc[key]) {
              // Item already exists, add quantities and loss amounts
              acc[key].quantity += item.quantity;
              acc[key].loss += item.loss;
            } else {
              // New item
              acc[key] = { ...item };
            }
            
            return acc;
          }, {})
        );
        
        setReturns(monthlyGrouped as ReturnItem[]);
        setSummary(monthlySummary);
        
      } catch (err: any) {
        setError(err.message);
        setTimeout(() => setError(""), 5000);
      } finally {
        setIsLoading(false);
      }
    };


    // Initialize with current month, then drive via selectedYear and selectedMonthOnly
    useEffect(() => {
      let monthStr;
      if (useDateRange && dateRange?.from) {
        const startDateStr = localDateStr(dateRange.from);
        monthStr = startDateStr.slice(0, 7);
      } else {
        const monthParam = selectedMonthOnly === 0 ? 'all' : selectedMonthOnly.toString().padStart(2, '0');
        monthStr = selectedMonthOnly === 0 ? `${selectedYear}-all` : `${selectedYear}-${monthParam}`;
      }
      setCustomMonth(monthStr);
      fetchReturns(monthStr);
    }, [selectedYear, selectedMonthOnly, useDateRange, dateRange]);

    // Fetch MTD/YTD comparison once (skip in date-range mode)
    useEffect(() => {
      if (useDateRange) { setYtdMtdData(null); return; }
      const fetchComparison = async () => {
        try {
          const token = localStorage.getItem("token") || sessionStorage.getItem("authToken");
          if (!token) return;
          const currentYear = istYear;
          const resp = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes/year-comparison/${currentYear}`, {
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          });
          const data = await resp.json();
          if (resp.ok && data.success) setYtdMtdData(data.data);
        } catch {
          // non-critical
        }
      };
      fetchComparison();
    }, [useDateRange]);

    // Reset month to current when leaving Returns Summary page
    useEffect(() => {
      const currentMonth = istMonth();
      return () => {
        setCustomMonth(currentMonth);
      };
    }, []);

    // Auto refresh happens on date change

    const totalReturns = returns.reduce((sum, item) => sum + item.quantity, 0);

    // Calculate outliers and analytics
    const formatCategory = (category?: string) => {
      if (!category) return '';
      return category.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    };

    const getOutliers = () => {
      const grmReturns = returns.filter(item => item.reason === 'GRM Return');
      return grmReturns
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, 5); // Top 5 most returned items
    };

    const getTopLossItems = () => {
      return returns
        .sort((a, b) => b.loss - a.loss)
        .slice(0, 5); // Top 5 items with highest loss
    };

    return (
      <main className="container mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-6xl mx-auto space-y-4 sm:space-y-6">
          {/* Header */}
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <FileText className="h-5 w-5 sm:h-6 sm:w-6" />
                  Returns Summary
                </h1>
                <p className="text-slate-600 mt-1 text-sm sm:text-base">
                  Returns overview for {selectedMonthOnly === 0 ? 'Full Year' : getAvailableMonths(selectedYear).find(m => m.value === selectedMonthOnly)?.label} {selectedYear}
                </p>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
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
                    onDateRangeChange={setDateRange}
                    onApply={() => {}}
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
                      <SelectTrigger className="h-9 w-[140px] bg-white border-slate-300 focus:border-slate-500">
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
                      <SelectTrigger className="h-9 w-[100px] bg-white border-slate-300 focus:border-slate-500">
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

          {/* Tab Content */}
          {(
            <div className="space-y-4 sm:space-y-6">
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <div className="grid grid-cols-2 gap-3 sm:gap-4">
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                  <div className="flex items-center gap-2 mb-3">
                    <Calendar className="h-4 w-4 text-blue-500" />
                    <div className="text-sm font-medium text-slate-600">GRM Returns</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div>
                      <div className="text-lg sm:text-xl font-bold text-slate-900">{summary.grm.totalReturns}</div>
                      <div className="text-xs sm:text-sm text-slate-600">Total Items</div>
                    </div>
                    <div>
                      <div className="text-lg sm:text-xl font-bold text-slate-900">{summary.grm.totalQuantity}</div>
                      <div className="text-xs sm:text-sm text-slate-600">Total Qty</div>
                    </div>
                  </div>
                </div>
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                  <div className="flex items-center gap-2 mb-3">
                    <Calendar className="h-4 w-4 text-orange-500" />
                    <div className="text-sm font-medium text-slate-600">GVN Damages</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div>
                      <div className="text-lg sm:text-xl font-bold text-slate-900">{summary.gvn.totalDamages}</div>
                      <div className="text-xs sm:text-sm text-slate-600">Total Items</div>
                    </div>
                    <div>
                      <div className="text-lg sm:text-xl font-bold text-slate-900">{summary.gvn.totalQuantity}</div>
                      <div className="text-xs sm:text-sm text-slate-600">Total Qty</div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:gap-4">
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-green-500" />
                    <div className="text-sm font-medium text-slate-600">Total Items</div>
                  </div>
                  <div className="text-xl sm:text-2xl font-bold text-slate-900">{totalReturns}</div>
                  <div className="text-sm text-slate-600">All returns</div>
                </div>
                <div className="bg-gradient-to-br from-red-50 via-red-100 to-red-50 rounded-lg border border-red-300 shadow-lg p-4 sm:p-6">
                  <div className="flex items-center gap-2">
                    <TrendingDown className="h-4 w-4 text-red-600" />
                    <div className="text-sm font-medium text-red-700">Total Loss</div>
                  </div>
                  <div className="text-xl sm:text-2xl font-bold text-red-700">₹{summary.grm.totalLoss.toLocaleString()}</div>
                </div>
              </div>

              {/* Outliers and Analytics Sections */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
                {/* GRM Outliers Section */}
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
                  <div className="p-4 sm:p-6 border-b border-slate-200">
                    <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                      <TrendingDown className="h-5 w-5 text-red-500" />
                      GRM Outliers - Most Returned Items
                    </h2>
                    <p className="text-slate-600 mt-1 text-sm">
                      Items with highest return quantities in GRM this month
                    </p>
                  </div>
                  <div className="p-4 sm:p-6">
                {getOutliers().length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    No GRM returns recorded this month
                  </div>
                ) : (
                  <div className="space-y-3">
                    {getOutliers().map((item, index) => (
                      <div key={item.id} className="flex items-center justify-between p-3 border rounded-lg bg-red-50">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 bg-red-500 text-white rounded-full flex items-center justify-center text-sm font-bold">
                            {index + 1}
                          </div>
                          <div className="flex-1">
                            <h4 className="font-medium text-sm flex items-center gap-2">
                              {item.productName}
                              {item.category && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{formatCategory(item.category)}</Badge>
                              )}
                            </h4>
                            <p className="text-xs text-muted-foreground">Code: {item.itemCode || 'N/A'}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold text-red-600">{item.quantity}</div>
                          <div className="text-xs text-muted-foreground">Returns</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  )}
                  </div>
                </div>

                {/* Top Loss Items Section */}
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
                  <div className="p-4 sm:p-6 border-b border-slate-200">
                    <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                      <DollarSign className="h-5 w-5 text-orange-500" />
                      Highest Loss Items
                    </h2>
                    <p className="text-slate-600 mt-1 text-sm">
                      Items with highest financial impact this month
                    </p>
                  </div>
                  <div className="p-4 sm:p-6">
                {getTopLossItems().length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    No loss data available this month
                  </div>
                ) : (
                  <div className="space-y-3">
                    {getTopLossItems().map((item, index) => (
                      <div key={item.id} className="flex items-center justify-between p-3 border rounded-lg bg-orange-50">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 bg-orange-500 text-white rounded-full flex items-center justify-center text-sm font-bold">
                            {index + 1}
                          </div>
                          <div className="flex-1">
                            <h4 className="font-medium text-sm flex items-center gap-2">
                              {item.productName}
                              {item.category && (
                                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{formatCategory(item.category)}</Badge>
                              )}
                            </h4>
                            <p className="text-xs text-muted-foreground">Qty: {item.quantity} | {item.reason}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold text-orange-600">₹{item.loss.toLocaleString()}</div>
                          <div className="text-xs text-muted-foreground">Loss</div>
                      </div>
                    </div>
                  ))}
                  </div>
                )}
                  </div>
                </div>
              </div>

              {/* MTD / YTD Returns Comparison */}
              {ytdMtdData && (
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
                  <div className="p-4 sm:p-6 border-b border-slate-200">
                    <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                      <BarChart3 className="h-5 w-5 text-blue-500" />
                      Returns Comparison
                    </h2>
                    <p className="text-slate-600 mt-1 text-sm">
                      Return loss (₹) and quantity compared across the last 4 years — same period every year
                    </p>
                  </div>
                  <div className="p-4 sm:p-6 space-y-6">
                    {(['mtd', 'ytd'] as const).map((key) => (
                      <div key={key} className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5">
                        <div className="flex items-center gap-2 mb-1">
                          {key === 'mtd'
                            ? <Clock className="h-4 w-4 text-purple-600" />
                            : <TrendingUp className="h-4 w-4 text-blue-600" />}
                          <h3 className="font-semibold text-slate-800">
                            {key === 'mtd' ? 'Month-to-Date (MTD)' : 'Year-to-Date (YTD)'}
                          </h3>
                        </div>
                        <p className="text-sm text-slate-500 mb-4">
                          {key === 'mtd'
                            ? `${new Date(`${ytdMtdData.currentYear}-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long' })} 1 – ${new Date(`${ytdMtdData.currentYear}-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long', day: 'numeric' })}`
                            : `Jan 1 – ${new Date(`${ytdMtdData.currentYear}-${ytdMtdData.periodEnd}`).toLocaleString('en-US', { month: 'long', day: 'numeric' })}`}
                          {' '}· same period each year
                        </p>
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                          {ytdMtdData.years.map((y, i) => {
                            const prev = ytdMtdData.years[i + 1];
                            const cur = y[key].loss;
                            const prevVal = prev ? prev[key].loss : null;
                            const growth = prevVal && prevVal !== 0 ? ((cur - prevVal) / Math.abs(prevVal)) * 100 : null;
                            const isCurrent = i === 0;
                            return (
                              <div key={y.year} className={`rounded-lg border p-4 text-center ${isCurrent ? 'border-blue-300 bg-gradient-to-b from-blue-50 to-white shadow-sm' : 'border-slate-200 bg-white'}`}>
                                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                                  {y.year}{isCurrent && <span className="ml-1.5 text-blue-600 normal-case font-bold">(Current)</span>}
                                </div>
                                <div className="mt-1.5 text-xl sm:text-2xl font-bold text-slate-900">₹{Math.round(cur).toLocaleString('en-IN')}</div>
                                <div className="mt-0.5 text-xs text-slate-500">{y[key].qty.toLocaleString('en-IN')} qty</div>
                                <div className="mt-1.5 text-xs min-h-[16px]">
                                  {growth === null ? (
                                    <span className="text-slate-300">—</span>
                                  ) : (
                                    <span className={`inline-flex items-center gap-0.5 font-semibold ${growth > 0 ? 'text-green-600' : growth < 0 ? 'text-red-600' : 'text-slate-500'}`}>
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
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}
        </div>
      </main>
    );
  }