"use client"

import { useState, useEffect } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { Clock, Filter, User, Receipt, TrendingUp, Calendar, AlertCircle, ArrowLeft, CheckCircle, XCircle, Package } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { useAuth } from "@/hooks/use-auth"
import { useDateContext } from "@/hooks/use-date-context"
import { usePersistedState } from "@/hooks/use-persisted-state"
import { useRefresh } from "@/hooks/use-refresh"
import { formatTime } from "@/lib/dateUtils"
import { istToday } from "@/lib/businessDates";

interface SaleTransaction {
  id: string
  time: string
  date: string
  staffMember: string
  items: {
    name: string
    quantity: number
    price: number
    isDecoration?: boolean
    creditedQty?: number
    invoicedQty?: number
  }[]
  totalAmount: number
  paymentMethod: string
  discount?: number
  customerType?: "walk-in" | "delivery"
}

interface CrdrStatus {
  available: boolean
  extraItems: Array<{ name: string; quantity: number; mrpValue: number }>
  extraItemsTotalValue: number
  grossSales: number
  netSales: number
}

interface ExtraSaleTransaction {
  id: number
  time: string
  date: string
  paymentMethod: string
  customerType: "walk-in" | "delivery"
  discount: number
  grossTotal: number
  netTotal: number
  itemsCount: number
  items: { name: string; quantity: number; unit_price: number; total_price: number }[]
}

interface SalesTimelinePageProps {
  onBack: () => void;
  storeId?: number;
}

export function TodaysSalesPage({ onBack, storeId }: SalesTimelinePageProps) {
  const { user } = useAuth()
  const { selectedDate, setSelectedDate, setAdminMainDate } = useDateContext()
  const [transactions, setTransactions] = useState<SaleTransaction[]>([])
  const [summary, setSummary] = useState<{ totalTransactions: number; totalItems: number; totalSales: number }>({
    totalTransactions: 0,
    totalItems: 0,
    totalSales: 0,
  })
  const [filterBy, setFilterBy] = usePersistedState('todays_sales_filter', "all")
  const [sortBy, setSortBy] = usePersistedState('todays_sales_sort', "time-desc")
  const [error, setError] = useState("")
  const [invoiceAvailable, setInvoiceAvailable] = useState(false)
  const [crdrStatus, setCrdrStatus] = useState<CrdrStatus | null>(null)
  const [extraTransactions, setExtraTransactions] = useState<ExtraSaleTransaction[]>([])
  const [extraSummary, setExtraSummary] = useState({ totalTransactions: 0, totalItems: 0, totalSales: 0 })
  const [extraPaymentFilter, setExtraPaymentFilter] = usePersistedState('extra_sales_payment_filter', "all")
  const bothAvailable = invoiceAvailable && !!crdrStatus?.available
  const { refreshKey, setIsRefreshing } = useRefresh()

  useEffect(() => {
    const loadExtraSales = async (token: string) => {
      try {
        const extraStoreId = storeId || parseInt(localStorage.getItem("selectedStoreId") || "0")
        const extraResponse = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/extra-products/sales?date=${selectedDate}&store_id=${extraStoreId}`,
          { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
        )
        const extraData = await extraResponse.json()
        if (extraResponse.ok && extraData.success) {
          const mapped = (extraData.data || []).map((s: any) => ({
            id: s.id,
            time: s.sale_date ? formatTime(s.sale_date) : "",
            date: s.sale_date || selectedDate,
            paymentMethod: s.payment_type || "cash",
            customerType: s.customer_type || "walk-in",
            discount: Number(s.discount || 0),
            grossTotal: Number(s.gross_total || 0),
            netTotal: Number(s.net_total || 0),
            itemsCount: Number(s.items_count || 0),
            items: (s.items || []).map((i: any) => ({
              name: i.name,
              quantity: Number(i.quantity || 0),
              unit_price: Number(i.unit_price || 0),
              total_price: Number(i.total_price || 0),
            })),
          }))
          setExtraTransactions(mapped)
          setExtraSummary(extraData.summary || { totalTransactions: 0, totalItems: 0, totalSales: 0 })
        } else {
          setExtraTransactions([])
          setExtraSummary({ totalTransactions: 0, totalItems: 0, totalSales: 0 })
        }
      } catch {
        setExtraTransactions([])
        setExtraSummary({ totalTransactions: 0, totalItems: 0, totalSales: 0 })
      }
    }

    const fetchSalesData = async () => {
      try {
        const token = localStorage.getItem("token")
        if (!token) {
          throw new Error("No authentication token found")
        }

        // Fetch transactions
        const salesResponse = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/${selectedDate}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        })
        const salesData = await salesResponse.json()
        if (!salesResponse.ok || !salesData.success) {
          throw new Error(salesData.error || "Failed to fetch sales transactions")
        }

        // Sales not uploaded for this date (no invoice) - backend returns success with a message
        if (salesData.message) {
          setTransactions([])
          setInvoiceAvailable(false)
          setCrdrStatus(salesData.crdrStatus || null)
          setSummary({ totalTransactions: 0, totalItems: 0, totalSales: 0 })
          await loadExtraSales(token)
          setIsRefreshing(false)
          return
        }

        // Map API -> UI model (backend returns { success, data: [{ id, sale_date, total_amount, payment_type, items: [...] }] })
        const apiSales = Array.isArray(salesData.data)
          ? salesData.data
          : Array.isArray(salesData.sales)
            ? salesData.sales
            : []

        const mappedTransactions = apiSales.map((sale: any) => {
          const saleId = sale.id || sale.sale_id
          const saleDate = sale.sale_date || sale.saleDate
          const payment = sale.payment_type || sale.paymentType || ""
          const total = sale.total_amount ?? sale.totalAmount ?? 0
          const items = Array.isArray(sale.items) ? sale.items : []

          return {
            id: String(saleId ?? ""),
            time: saleDate ? formatTime(saleDate) : "",
            date: saleDate || selectedDate,
            staffMember: String(sale.staff_id ?? sale.staffId ?? ""),
            items: items.map((item: any) => {
              const isDecoration = item.is_decoration || (!item.batch_id && item.decoration_sku);
              const itemName = item.name || "";
              const displayName = isDecoration ? `🎨 ${itemName}` : itemName;
              return {
                name: displayName,
                quantity: Number(item.quantity || 0),
                price: Number(item.unit_price ?? item.unitPrice ?? 0),
                isDecoration: isDecoration,
                creditedQty: Number(item.creditedQty) || 0,
                invoicedQty: Number(item.invoicedQty) || 0,
              };
            }),
            totalAmount: Number(total),
            paymentMethod: payment,
            customerType: sale.customerType || "walk-in",
            discount: sale.discount ? Number(sale.discount) : undefined,
          } as SaleTransaction
        })
        setTransactions(mappedTransactions)
        setInvoiceAvailable(mappedTransactions.length > 0)
        setCrdrStatus(salesData.crdrStatus || {
          available: false,
          extraItems: [],
          extraItemsTotalValue: 0,
          grossSales: 0,
          netSales: 0,
        })

        // Fetch summary
        const summaryResponse = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/sales/summary/${selectedDate}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        })
        const summaryData = await summaryResponse.json()
        if (!summaryResponse.ok || !summaryData.success) {
          throw new Error(summaryData.error || "Failed to fetch sales summary")
        }
        setSummary({
          totalTransactions: summaryData.summary.totalTransactions,
          totalItems: summaryData.summary.totalItems,
          totalSales: summaryData.summary.totalSales,
        })

        // Fetch extra-product sales (separate transaction stream)
        await loadExtraSales(token)
        setIsRefreshing(false)
      } catch (err: any) {
        setError(err.message)
        setTimeout(() => setError(""), 3000)
        setTransactions([])
        setInvoiceAvailable(false)
        setCrdrStatus(null)
        setExtraTransactions([])
        setExtraSummary({ totalTransactions: 0, totalItems: 0, totalSales: 0 })
        setIsRefreshing(false)
      }
    }
    fetchSalesData()
  }, [selectedDate, refreshKey])

  // Reset admin date back to today when leaving this page
  useEffect(() => {
    const today = istToday()
    return () => {
      setSelectedDate(today)
      setAdminMainDate(today)
    }
  }, [setSelectedDate, setAdminMainDate])

  const getPaymentMethodColor = (method: string) => {
    switch (method.toLowerCase()) {
      case "cash":
        return "bg-green-100 text-green-800"
      case "hdfc":
        return "bg-blue-100 text-blue-800"
      case "gpay":
        return "bg-purple-100 text-purple-800"
      case "swiggy":
        return "bg-orange-100 text-orange-800"
      case "zomato":
        return "bg-red-100 text-red-800"
      default:
        return "bg-gray-100 text-gray-800"
    }
  }

  const getCustomerTypeColor = (type: string) => {
    return type === "delivery" ? "bg-blue-50 text-blue-700" : "bg-green-50 text-green-700"
  }

  const getExtraPaymentColor = (method: string) => {
    switch (method.toLowerCase()) {
      case "cash": return "bg-green-100 text-green-800"
      case "online": return "bg-blue-100 text-blue-800"
      case "zomato": return "bg-red-100 text-red-800"
      case "swiggy": return "bg-orange-100 text-orange-800"
      default: return "bg-gray-100 text-gray-800"
    }
  }

  const extraFilteredTransactions = [...extraTransactions]
    .filter(t => extraPaymentFilter === "all" || t.paymentMethod.toLowerCase() === extraPaymentFilter)
    .sort((a, b) => new Date(`${b.date} ${b.time}`).getTime() - new Date(`${a.date} ${a.time}`).getTime())

  const filteredTransactions = transactions.filter((transaction) => {
    if (filterBy === "all") return true
    if (filterBy === "cash") return transaction.paymentMethod.toLowerCase() === "cash"
    if (filterBy === "digital") return !["cash"].includes(transaction.paymentMethod.toLowerCase())
    if (filterBy === "delivery") return transaction.customerType === "delivery"
    if (filterBy === "walk-in") return transaction.customerType === "walk-in"
    return true
  })

  const sortedTransactions = [...filteredTransactions].sort((a, b) => {
    if (sortBy === "time-desc") {
      return new Date(`${b.date} ${b.time}`).getTime() - new Date(`${a.date} ${a.time}`).getTime()
    }
    if (sortBy === "time-asc") {
      return new Date(`${a.date} ${a.time}`).getTime() - new Date(`${b.date} ${b.time}`).getTime()
    }
    if (sortBy === "amount-desc") {
      return b.totalAmount - a.totalAmount
    }
    if (sortBy === "amount-asc") {
      return a.totalAmount - b.totalAmount
    }
    return 0
  })

  return (
    <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
      {/* Page Header */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6 mb-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
                <Clock className="h-5 w-5" />
                Sales Timeline - {selectedDate}
              </h1>
              <p className="text-slate-600 text-sm sm:text-base">Detailed chronological view of all sales transactions</p>
            </div>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Input
              type="date"
              value={selectedDate}
              onChange={(e) => { setSelectedDate(e.target.value); setAdminMainDate(e.target.value); }}
              className="h-9 w-[160px] bg-white border-slate-300 focus:border-slate-500"
            />
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto space-y-6">

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Invoice / CRDR Status Card */}
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="grid grid-cols-2 gap-2 sm:gap-3">
            {/* Invoice */}
            <div
              className={`flex items-center gap-3 p-3 rounded-lg border ${
                invoiceAvailable ? "border-green-500 bg-green-50" : "border-red-500 bg-red-50"
              }`}
            >
              {invoiceAvailable ? (
                <CheckCircle className="h-5 w-5 text-green-600" />
              ) : (
                <XCircle className="h-5 w-5 text-red-600" />
              )}
              <div>
                <div className="text-sm text-slate-600">Invoice</div>
                <div className={`font-semibold ${invoiceAvailable ? "text-green-700" : "text-red-700"}`}>
                  {invoiceAvailable ? "AVAILABLE" : "NOT AVAILABLE"}
                </div>
              </div>
            </div>

            {/* CRDR */}
            <div
              className={`flex items-center gap-3 p-3 rounded-lg border ${
                crdrStatus?.available ? "border-green-500 bg-green-50" : "border-red-500 bg-red-50"
              }`}
            >
              {crdrStatus?.available ? (
                <CheckCircle className="h-5 w-5 text-green-600" />
              ) : (
                <XCircle className="h-5 w-5 text-red-600" />
              )}
              <div>
                <div className="text-sm text-slate-600">CRDR (Credit Note)</div>
                <div className={`font-semibold ${crdrStatus?.available ? "text-green-700" : "text-red-700"}`}>
                  {crdrStatus?.available ? "AVAILABLE" : "NOT AVAILABLE"}
                </div>
              </div>
            </div>
          </div>

          {!bothAvailable && (
            <Alert variant="destructive" className="mt-4">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                <div className="font-semibold">
                  {!invoiceAvailable && !crdrStatus?.available
                    ? `Invoice and credit note not found for ${selectedDate}`
                    : !invoiceAvailable
                    ? `Invoice not found for ${selectedDate}`
                    : `Credit note not found for ${selectedDate}`}
                </div>
                <div className="text-sm mt-1">
                  Sales details will be shown once both are uploaded.
                </div>
              </AlertDescription>
            </Alert>
          )}

          {/* Net sales calculation: only when CRDR is available */}
          {crdrStatus?.available && (
            <div className="space-y-3 mt-4">
              {crdrStatus.extraItems.length > 0 && (
                <div>
                  <div className="text-sm font-medium text-slate-600 mb-2">
                    Extra items in credit notes (not in invoice):
                  </div>
                  <div className="space-y-2">
                    {crdrStatus.extraItems.map((item, index) => (
                      <div key={index} className="flex justify-between items-center text-sm p-2 bg-white/60 rounded">
                        <span>{item.name} × {item.quantity}</span>
                        <span className="font-medium">
                          ₹{item.mrpValue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-between items-center font-semibold pt-2 border-t mt-2">
                    <span>Total extra items value:</span>
                    <span className="text-red-600">
                      -₹{crdrStatus.extraItemsTotalValue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex justify-between items-center text-sm p-3 bg-blue-50 rounded border border-blue-200">
                <div>
                  <div className="font-medium">Net Sales Calculation:</div>
                  <div className="text-slate-600">
                    Gross Sales ({crdrStatus.grossSales.toLocaleString("en-IN")}) - Extra Items ({crdrStatus.extraItemsTotalValue.toLocaleString("en-IN")}) = Net Sales
                  </div>
                </div>
                <div className="font-bold text-lg text-blue-700">
                  ₹{crdrStatus.netSales.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <Receipt className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{summary.totalTransactions}</div>
                <div className="text-sm text-slate-600">Transactions</div>
              </div>
            </div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-lg">
                <TrendingUp className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{summary.totalItems}</div>
                <div className="text-sm text-slate-600">Items Sold</div>
              </div>
            </div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 rounded-lg">
                <Calendar className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">₹{summary.totalSales.toLocaleString()}</div>
                <div className="text-sm text-slate-600">Total Sales</div>
              </div>
            </div>
          </div>
        </div>

        {/* Extra Products sales stats — highlighted differently */}
        <div>
          <div className="flex items-center gap-2 mb-2 px-1">
            <Package className="h-4 w-4 text-violet-600" />
            <span className="text-sm font-bold text-violet-700 uppercase tracking-wide">Extra Products Sales</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
            <div className="bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 rounded-lg border-2 border-violet-300 shadow-md p-4 sm:p-6">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-violet-100 rounded-lg">
                  <Receipt className="h-5 w-5 text-violet-600" />
                </div>
                <div>
                  <div className="text-xl sm:text-2xl font-bold text-slate-900">{extraSummary.totalTransactions}</div>
                  <div className="text-sm text-slate-600">Transactions</div>
                </div>
              </div>
            </div>
            <div className="bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 rounded-lg border-2 border-violet-300 shadow-md p-4 sm:p-6">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-violet-100 rounded-lg">
                  <TrendingUp className="h-5 w-5 text-violet-600" />
                </div>
                <div>
                  <div className="text-xl sm:text-2xl font-bold text-slate-900">{extraSummary.totalItems}</div>
                  <div className="text-sm text-slate-600">Items Sold</div>
                </div>
              </div>
            </div>
            <div className="bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 rounded-lg border-2 border-violet-300 shadow-md p-4 sm:p-6">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-violet-100 rounded-lg">
                  <Calendar className="h-5 w-5 text-violet-600" />
                </div>
                <div>
                  <div className="text-xl sm:text-2xl font-bold text-slate-900">₹{extraSummary.totalSales.toLocaleString()}</div>
                  <div className="text-sm text-slate-600">Total Sales</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Net total across both streams */}
        <div className="bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 rounded-lg shadow-lg p-5 sm:p-6 text-white">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-emerald-100 uppercase tracking-wide">Net Total Sales</div>
              <div className="text-xs text-emerald-100 mt-1">
                ₹{summary.totalSales.toLocaleString()} (regular) + ₹{extraSummary.totalSales.toLocaleString()} (extra products)
              </div>
            </div>
            <div className="text-3xl sm:text-4xl font-bold">
              ₹{(summary.totalSales + extraSummary.totalSales).toLocaleString()}
            </div>
          </div>
        </div>

        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="flex flex-wrap gap-4 items-center">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-slate-500" />
              <span className="text-sm font-medium text-slate-700">Filters:</span>
            </div>
            <Select value={filterBy} onValueChange={setFilterBy}>
              <SelectTrigger className="w-40 bg-white border-slate-300 focus:border-slate-500">
                <SelectValue placeholder="All Transactions" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Transactions</SelectItem>
                <SelectItem value="cash">Cash Only</SelectItem>
                <SelectItem value="digital">Digital Payments</SelectItem>
                <SelectItem value="delivery">Delivery Orders</SelectItem>
                <SelectItem value="walk-in">Walk-in Customers</SelectItem>
              </SelectContent>
            </Select>
            <Select value={sortBy} onValueChange={setSortBy}>
              <SelectTrigger className="w-40 bg-white border-slate-300 focus:border-slate-500">
                <SelectValue placeholder="Latest First" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="time-desc">Latest First</SelectItem>
                <SelectItem value="time-asc">Oldest First</SelectItem>
                <SelectItem value="amount-desc">Highest Amount</SelectItem>
                <SelectItem value="amount-asc">Lowest Amount</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2 border-l border-slate-200 pl-4">
              <Package className="h-4 w-4 text-violet-600" />
              <span className="text-sm font-medium text-slate-700">Extra Payments:</span>
              <Select value={extraPaymentFilter} onValueChange={setExtraPaymentFilter}>
                <SelectTrigger className="w-36 bg-white border-violet-300 focus:border-violet-500">
                  <SelectValue placeholder="All Extra" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Extra</SelectItem>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="online">Online</SelectItem>
                  <SelectItem value="zomato">Zomato</SelectItem>
                  <SelectItem value="swiggy">Swiggy</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
          <div className="p-4 sm:p-6 border-b border-slate-200">
            <h2 className="text-lg font-bold text-slate-900">Transaction History</h2>
            <p className="text-slate-600 mt-1 text-sm">
              Showing {sortedTransactions.length} transaction{sortedTransactions.length !== 1 ? "s" : ""}
            </p>
          </div>
          <div className="p-4 sm:p-6">
            {sortedTransactions.length === 0 ? (
              <div className="text-center py-8 text-slate-600">
                No transactions found for the selected filters
              </div>
            ) : (
              <div className="space-y-4">
                {sortedTransactions.map((transaction) => (
                  <div key={transaction.id} className="border rounded-lg p-4 hover:bg-muted/30 transition-colors">
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-3">
                        <div className="text-sm font-mono text-muted-foreground min-w-[80px]">{transaction.time}</div>
                        <div className="flex items-center gap-2">
                          <User className="h-4 w-4 text-muted-foreground" />
                          <span className="text-sm font-medium">{transaction.staffMember}</span>
                        </div>
                        <Badge
                          className={`${getCustomerTypeColor(transaction.customerType || "walk-in")} border-0 text-xs`}
                          variant="secondary"
                        >
                          {transaction.customerType === "delivery" ? "Delivery" : "Walk-in"}
                        </Badge>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-lg">₹{transaction.totalAmount.toLocaleString()}</div>
                        <Badge
                          className={`${getPaymentMethodColor(transaction.paymentMethod)} border-0`}
                          variant="secondary"
                        >
                          {transaction.paymentMethod}
                        </Badge>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-sm font-medium text-muted-foreground">Items:</div>
                      <div className="space-y-2">
                        {transaction.items.map((item, index) => (
                          <div
                            key={index}
                            className={`flex justify-between items-center rounded p-2 border ${
                              item.isDecoration
                                ? 'bg-blue-50 border-blue-200'
                                : 'bg-slate-100 border-slate-200'
                            }`}
                          >
                            <div className="flex items-start gap-2">
                              <span
                                className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${
                                  (item.creditedQty ?? 0) > 0 ? "bg-green-500" : "bg-slate-300"
                                }`}
                              />
                              <div>
                                <div className="flex items-center gap-2">
                                  {item.isDecoration && (
                                    <span className="text-blue-600">🎨</span>
                                  )}
                                  <span className={`text-sm ${item.isDecoration ? 'font-medium' : ''}`}>
                                    {item.name}
                                  </span>
                                  {item.isDecoration && (
                                    <Badge variant="outline" className="text-xs">
                                      Decoration
                                    </Badge>
                                  )}
                                </div>
                                {(item.creditedQty ?? 0) > 0 && (
                                  <div className="text-xs text-green-700 mt-0.5">
                                    Invoice {item.invoicedQty} − Credit {item.creditedQty} = Sold {item.quantity}
                                  </div>
                                )}
                              </div>
                            </div>
                            <span className="text-sm font-medium">
                              {item.quantity} × ₹{item.price.toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>

                      {transaction.discount && (
                        <div className="flex justify-between items-center text-sm text-green-600 bg-green-50 rounded p-2">
                          <span>Discount Applied:</span>
                          <span className="font-medium">-₹{transaction.discount.toLocaleString()}</span>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 pt-3 border-t text-xs text-muted-foreground">
                      Transaction ID: {transaction.id}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Extra Product transactions — separate stream */}
        <div className="bg-gradient-to-br from-white via-violet-50/40 to-fuchsia-50/40 rounded-lg border-2 border-violet-200 shadow-lg">
          <div className="p-4 sm:p-6 border-b border-violet-200 flex items-center gap-2">
            <Package className="h-5 w-5 text-violet-600" />
            <div>
              <h2 className="text-lg font-bold text-slate-900">Extra Product Transactions</h2>
              <p className="text-slate-600 mt-1 text-sm">
                {extraFilteredTransactions.length} transaction{extraFilteredTransactions.length !== 1 ? "s" : ""}
              </p>
            </div>
          </div>
          <div className="p-4 sm:p-6">
            {extraFilteredTransactions.length === 0 ? (
              <div className="text-center py-8 text-slate-600">No extra product sales for this date</div>
            ) : (
              <div className="space-y-4">
                {extraFilteredTransactions.map((t) => (
                  <div key={`extra-${t.id}`} className="border border-violet-200 rounded-lg p-4 bg-violet-50/50 hover:bg-violet-50 transition-colors">
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-3">
                        <div className="text-sm font-mono text-muted-foreground min-w-[80px]">{t.time}</div>
                        <Badge className="bg-violet-600 text-white border-0 text-xs">Extra</Badge>
                        <Badge
                          className={`${t.customerType === "delivery" ? "bg-blue-50 text-blue-700" : "bg-green-50 text-green-700"} border-0 text-xs`}
                          variant="secondary"
                        >
                          {t.customerType === "delivery" ? "Delivery" : "Walk-in"}
                        </Badge>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-lg">₹{t.netTotal.toLocaleString()}</div>
                        <Badge className={`${getExtraPaymentColor(t.paymentMethod)} border-0`} variant="secondary">
                          {t.paymentMethod}
                        </Badge>
                      </div>
                    </div>
                    <div className="space-y-2">
                      {t.items.map((item, index) => (
                        <div key={index} className="flex justify-between items-center rounded p-2 border bg-white border-violet-100">
                          <span className="text-sm font-medium">{item.name}</span>
                          <span className="text-sm font-medium">
                            {item.quantity} × ₹{item.unit_price.toLocaleString()}
                          </span>
                        </div>
                      ))}
                      {t.discount > 0 && (
                        <div className="flex justify-between items-center text-sm text-green-600 bg-green-50 rounded p-2">
                          <span>Discount Applied:</span>
                          <span className="font-medium">-₹{t.discount.toLocaleString()}</span>
                        </div>
                      )}
                    </div>
                    <div className="mt-3 pt-3 border-t text-xs text-muted-foreground">
                      Transaction ID: extra-{t.id}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}