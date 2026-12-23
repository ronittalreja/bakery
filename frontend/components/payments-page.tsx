"use client";

import { useState, useEffect, Fragment } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ArrowLeft, CreditCard, FileText, Calendar, Search, Filter, Eye, X, ChevronDown, ChevronRight, Landmark } from "lucide-react";
import { SegmentedSwitch } from "@/components/ui/segmented-switch";
import { TaxationPage } from "@/components/taxation-page";
import { useAuth, getAuthToken } from "@/hooks/use-auth";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { formatDisplayDate } from "@/lib/dateUtils";
import { istToday, shiftPeriod, canShiftPeriodNext } from "@/lib/businessDates";
import { PeriodNav } from "@/components/ui/period-nav";
import { useRefresh } from "@/hooks/use-refresh";
import { PdfSourceButton } from "@/components/pdf-source-button";

interface Invoice {
  id: number;
  invoice_number: string;
  invoice_date: string;
  store: string;
  total_amount: number;
  file_reference: string;
  uploaded_at: string;
  status?: 'pending' | 'cleared';
  has_price_change?: boolean;
  price_changes?: Array<{
    item_code: string;
    item_name: string;
    old_invoice_price: number;
    new_invoice_price: number;
    old_sale_price: number;
    new_sale_price: number;
  }>;
  items?: InvoiceItem[];
}

interface InvoiceItem {
  id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  item_code?: string;
  price_changed?: boolean;
}

interface CreditNote {
  id: number;
  creditNoteNumber: string;
  date: string;
  returnDate: string;
  receiverName: string;
  receiverGstin: string;
  reason: string;
  totalItems: number;
  grossValue: number;
  netValue: number;
  fileName: string;
  originalName: string;
  items: any[];
  createdAt: string;
  status?: 'pending' | 'cleared';
}

interface RosReceipt {
  id: number;
  receiptNumber: string;
  receiptDate: string;
  receivedFrom: string;
  totalAmount: number;
  paymentMethod: string;
  bills: Array<{
    doc_type: string;
    bill_date: string;
    bill_number: string;
    amount: number;
    dr_cr: string;
  }>;
  fileName: string;
  originalName: string;
  createdAt: string;
}

interface PaymentsPageProps {
  onBack: () => void;
}

export function PaymentsPage({ onBack }: PaymentsPageProps) {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = usePersistedState<'invoices' | 'credit-notes' | 'ros-receipts'>('payments_active_tab', 'invoices');
  const [section, setSection] = usePersistedState<'payments' | 'taxation'>('payments_section', 'payments');
  const [invoicesSubTab, setInvoicesSubTab] = usePersistedState<'invoices' | 'others'>('payments_invoices_subtab', 'invoices');
  const [cnTypeFilter, setCnTypeFilter] = usePersistedState<'ALL' | 'CN' | 'AC' | 'EC'>('payments_cn_type_filter', 'ALL');
  const [cnSearch, setCnSearch] = useState("");
  const [rosSearch, setRosSearch] = useState("");
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [rosReceipts, setRosReceipts] = useState<RosReceipt[]>([]);
  const [invoicesFromRos, setInvoicesFromRos] = useState<Invoice[]>([]);
  const [creditNotesFromRos, setCreditNotesFromRos] = useState<CreditNote[]>([]);
  const istNow = istToday();
  const istYear = parseInt(istNow.slice(0, 4), 10);
  const istMonthNum = parseInt(istNow.slice(5, 7), 10);
  const [selectedMonth, setSelectedMonth] = useState(istMonthNum);
  const [selectedYear, setSelectedYear] = useState(istYear);
  const [isLoading, setIsLoading] = useState(false);
  const { refreshKey, setIsRefreshing } = useRefresh();
  const [error, setError] = useState("");
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);

  // Get current month and year for dropdown options (IST)
  const currentMonth = istMonthNum;
  const currentYear = istYear;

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

  const getAvailableYears = () => {
    const currentYear = istYear;
    const years = [];
    for (let year = currentYear; year >= 2023; year--) {
      years.push({ value: year, label: year.toString() });
    }
    return years;
  };

  useEffect(() => {
    if (user) {
      fetchRosReceipts().then(() => {
        fetchInvoices();
        fetchCreditNotes();
        fetchInvoicesFromRos();
        fetchCreditNotesFromRos();
      }).finally(() => setIsRefreshing(false));
    }
  }, [user, selectedMonth, selectedYear, refreshKey]);

  // Calculate invoice status based on ROS receipts
  useEffect(() => {
    if (invoices.length > 0 && rosReceipts.length > 0) {
      
      // Tolerant bill matching: exact match first, then compare alpha prefix
      // + trailing serial (>=4 digits) so glued/6-digit numbers still match.
      const billKey = (s: any) => {
        const str = String(s || '');
        const m = str.match(/^([A-Za-z]+).*?(\d{4,})\s*$/);
        return m ? `${m[1].toUpperCase()}:${m[2]}` : str.toUpperCase();
      };
      const invoicesWithStatus = invoices.map((invoice: Invoice) => {
        const invoiceKey = billKey(invoice.invoice_number);
        const appearsInRos = rosReceipts.some((receipt: RosReceipt) => 
          receipt.bills && receipt.bills.some((bill: any) => {
            if (bill.doc_type !== 'SR') return false;
            return bill.bill_number === invoice.invoice_number || billKey(bill.bill_number) === invoiceKey;
          })
        );
        // DB status is authoritative (maintained on ROS upload + reconciliation);
        // appearsInRos is a fallback for receipts in the currently viewed month.
        const status = (invoice.status === 'cleared' || appearsInRos ? 'cleared' : 'pending') as 'pending' | 'cleared';
        return { ...invoice, status };
      });
      
      setInvoices(invoicesWithStatus);
    }
  }, [rosReceipts]); // Only depend on rosReceipts to avoid infinite loop

  const fetchInvoices = async () => {
    try {
      setIsLoading(true);
      const token = getAuthToken();
      if (!token) return;

      const monthParam = selectedMonth === 0 ? `${selectedYear}-all` : selectedMonth;
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/invoices?month=${monthParam}&year=${selectedYear}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(`Failed to fetch invoices: ${response.status}`);
      }

      const data = await response.json();
      const invoices = data.invoices || [];
      setInvoices(invoices);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchCreditNotes = async () => {
    try {
      setIsLoading(true);
      setError("");
      
      const token = getAuthToken();
      if (!token) {
        setError("Authentication token not found");
        return;
      }

      // Use the original endpoint to show ALL credit notes from credit_notes table
      const monthParam = selectedMonth === 0 ? `${selectedYear}-all` : selectedMonth.toString().padStart(2, '0');
      const yearStr = selectedYear.toString();
      const monthYear = selectedMonth === 0 ? `${yearStr}-all` : `${yearStr}-${monthParam}`;
      
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes?month=${monthYear}&by=cn_date`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      
      if (data.success) {
        const creditNotes = data.creditNotes || [];
        setCreditNotes(creditNotes);
      } else {
        setError(data.error || "Failed to fetch credit notes");
        setCreditNotes([]);
      }
    } catch (err: any) {
      setError(err.message || "Failed to fetch credit notes");
      setCreditNotes([]);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchRosReceipts = async () => {
    try {
      setIsLoading(true);
      setError("");
      
      const token = getAuthToken();
      if (!token) {
        setError("Authentication token not found");
        return;
      }

      const monthParam = selectedMonth === 0 ? `${selectedYear}-all` : selectedMonth.toString().padStart(2, '0');
      const yearStr = selectedYear.toString();
      const monthYear = selectedMonth === 0 ? `${yearStr}-all` : `${yearStr}-${monthParam}`;
      
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/ros-receipts?month=${monthYear}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      
      if (data.success) {
        setRosReceipts(data.rosReceipts || []);
      } else {
        setError(data.error || "Failed to fetch ROS receipts");
        setRosReceipts([]);
      }
    } catch (err: any) {
      setError(err.message || "Failed to fetch ROS receipts");
      setRosReceipts([]);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchInvoicesFromRos = async () => {
    try {
      const token = getAuthToken();
      if (!token) return;

      const monthParam = selectedMonth === 0 ? `${selectedYear}-all` : selectedMonth;
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/invoices/from-ros-receipts?month=${monthParam}&year=${selectedYear}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(`Failed to fetch invoices from ROS receipts: ${response.status}`);
      }

      const data = await response.json();
      setInvoicesFromRos(data.invoices || []);
    } catch (err: any) {
      setInvoicesFromRos([]);
    }
  };

  const fetchCreditNotesFromRos = async () => {
    try {
      const token = getAuthToken();
      if (!token) return;

      const monthParam = selectedMonth === 0 ? `${selectedYear}-all` : selectedMonth.toString().padStart(2, '0');
      const yearStr = selectedYear.toString();
      const monthYear = selectedMonth === 0 ? `${yearStr}-all` : `${yearStr}-${monthParam}`;

      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes/in-ros?month=${monthYear}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error(`Failed to fetch credit notes in ROS: ${response.status}`);
      }

      const data = await response.json();
      setCreditNotesFromRos(data.creditNotes || []);
    } catch (err: any) {
      setCreditNotesFromRos([]);
    }
  };

  const [selectedCreditNotes, setSelectedCreditNotes] = useState<CreditNote[] | null>(null);
  const [showCreditNoteModal, setShowCreditNoteModal] = useState(false);
  const [expandedCnKey, setExpandedCnKey] = useState<string | null>(null);

  const viewCreditNote = (creditNote: CreditNote | CreditNote[]) => {
    setSelectedCreditNotes(Array.isArray(creditNote) ? creditNote : [creditNote]);
    setShowCreditNoteModal(true);
  };

  const [selectedRosReceipt, setSelectedRosReceipt] = useState<RosReceipt | null>(null);
  const [showRosReceiptModal, setShowRosReceiptModal] = useState(false);

  const viewRosReceipt = (receipt: RosReceipt) => {
    setSelectedRosReceipt(receipt);
    setShowRosReceiptModal(true);
  };

  const [selectedInvoiceDetails, setSelectedInvoiceDetails] = useState<Invoice | null>(null);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);

  const viewInvoiceDetails = async (invoice: Invoice) => {
    try {
      const token = getAuthToken();
      if (!token) return;

      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/invoices/${invoice.id}/items`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (response.ok) {
        const data = await response.json();

        // Fetch invoice detail for price-change info (old -> new prices)
        let priceChanges: Invoice['price_changes'] = invoice.price_changes;
        try {
          const detailRes = await fetch(
            `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/invoices/${invoice.id}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          if (detailRes.ok) {
            const detail = await detailRes.json();
            priceChanges = detail.invoice?.price_changes || priceChanges;
          }
        } catch { /* non-fatal */ }

        setSelectedInvoiceDetails({ ...invoice, items: data.items || [], price_changes: priceChanges });
        setShowInvoiceModal(true);
      }
    } catch (err: any) {
      setError(err.message);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
    }).format(amount);
  };

  const getReasonColor = (reason: string) => {
    if (reason.toLowerCase().includes('expired')) {
      return 'bg-red-100 text-red-800';
    } else if (reason.toLowerCase().includes('damaged')) {
      return 'bg-orange-100 text-orange-800';
    } else {
      return 'bg-gray-100 text-gray-800';
    }
  };

  // Credit note numbers look like "MU2627/CN/64769" / "MU2627/AC/10375" / "MU2627/EC/12345"
  const getCreditNoteType = (creditNoteNumber: string): string | null => {
    const parts = (creditNoteNumber || '').split('/');
    return parts.length >= 2 ? parts[1].toUpperCase() : null;
  };

  const getCnLoss = (creditNote: CreditNote): number => {
    return creditNote.items?.reduce((loss, item) => {
      const rtdPercentage = item.rtd || 0;
      return loss + ((item.total * rtdPercentage) / 100);
    }, 0) || 0;
  };

  const getCnGross = (creditNote: CreditNote): number => {
    if (creditNote.grossValue && !isNaN(creditNote.grossValue)) {
      return creditNote.grossValue;
    }
    return creditNote.items?.reduce((total, item) => total + (item.total || 0), 0) || 0;
  };

  const getCnReceivable = (creditNote: CreditNote): number => getCnGross(creditNote) - getCnLoss(creditNote);

  const activeCreditNotes = creditNotes;
  const cnSearchTerm = cnSearch.trim().toLowerCase();
  const searchFilteredCreditNotes = cnSearchTerm
    ? activeCreditNotes.filter(cn =>
        (cn.creditNoteNumber || '').toLowerCase().includes(cnSearchTerm) ||
        (cn.returnDate || cn.date || '').toLowerCase().includes(cnSearchTerm) ||
        (cn.receiverName || '').toLowerCase().includes(cnSearchTerm) ||
        (cn.reason || '').toLowerCase().includes(cnSearchTerm))
    : activeCreditNotes;
  const filteredCreditNotes = (cnTypeFilter === 'ALL'
    ? searchFilteredCreditNotes
    : searchFilteredCreditNotes.filter(cn => getCreditNoteType(cn.creditNoteNumber) === cnTypeFilter));

  const rosSearchTerm = rosSearch.trim().toLowerCase();
  const filteredRosReceipts = rosSearchTerm
    ? rosReceipts.filter(r =>
        (r.receiptNumber || '').toLowerCase().includes(rosSearchTerm) ||
        (r.receivedFrom || '').toLowerCase().includes(rosSearchTerm) ||
        String(r.totalAmount ?? '').includes(rosSearchTerm))
    : rosReceipts;

  // Group return-date splits under one row per credit note number
  const cnGroups: CreditNote[][] = [];
  const cnGroupIndex = new Map<string, number>();
  for (const cn of filteredCreditNotes) {
    const key = cn.creditNoteNumber;
    if (!cnGroupIndex.has(key)) {
      cnGroupIndex.set(key, cnGroups.length);
      cnGroups.push([]);
    }
    cnGroups[cnGroupIndex.get(key)!].push(cn);
  }

  const selectedCnHead = selectedCreditNotes?.[0] || null;
  const selectedCnAllItems = (selectedCreditNotes || []).flatMap(cn => cn.items || []);

  return (
    <>
    <main className="w-full max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8 overflow-x-hidden">
      {/* Page Header */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6 mb-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Payments & Tax</h1>
              <p className="text-slate-600 text-sm sm:text-base">Manage invoices, credit notes and taxation</p>
            </div>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <PeriodNav
              onPrev={() => { const p = shiftPeriod(selectedMonth, selectedYear, -1); setSelectedMonth(p.month); setSelectedYear(p.year); }}
              onNext={() => { const p = shiftPeriod(selectedMonth, selectedYear, 1); setSelectedMonth(p.month); setSelectedYear(p.year); }}
              canNext={canShiftPeriodNext(selectedMonth, selectedYear)}
            >
            <Select value={selectedMonth.toString()} onValueChange={(value) => setSelectedMonth(parseInt(value))}>
              <SelectTrigger className="w-40 bg-white border-slate-300 focus:border-slate-500">
                <SelectValue />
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
              <SelectTrigger className="w-24 bg-white border-slate-300 focus:border-slate-500">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {getAvailableYears().map((year) => (
                  <SelectItem key={year.value} value={year.value.toString()}>
                    {year.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            </PeriodNav>
          </div>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

        {/* Top-level switcher: Payments | Taxation */}
        <SegmentedSwitch
          className="mb-4 sm:mb-0"
          accentClassName="text-teal-700"
          value={section}
          onChange={(v) => setSection(v as 'payments' | 'taxation')}
          options={[
            { value: "payments", label: "PAYMENTS", icon: CreditCard },
            { value: "taxation", label: "TAXATION", icon: Landmark },
          ]}
        />

        {section === 'taxation' ? (
          <TaxationPage month={selectedMonth} year={selectedYear} />
        ) : (
        <>
        {/* Payments tabs — unchanged */}
        <SegmentedSwitch
          className="mb-4 sm:mb-6 max-w-2xl"
          size="sm"
          value={activeTab}
          onChange={(v) => setActiveTab(v as 'invoices' | 'credit-notes' | 'ros-receipts')}
          options={[
            { value: "invoices", label: "INVOICES", icon: FileText },
            { value: "credit-notes", label: "CREDIT NOTES", icon: CreditCard },
            { value: "ros-receipts", label: "ROS RECEIPTS", icon: FileText },
          ]}
        />

        {/* Content based on active tab */}
        {activeTab === 'invoices' ? (
          <div className="space-y-4">
            {/* Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-100 rounded-lg">
                    <FileText className="h-5 w-5 text-blue-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">
                      {invoicesSubTab === 'invoices' ? invoices.length : invoicesFromRos.length}
                    </div>
                    <div className="text-sm text-slate-600">
                      {invoicesSubTab === 'invoices' ? 'Invoices' : 'Invoices from ROS'}
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-green-100 rounded-lg">
                    <CreditCard className="h-5 w-5 text-green-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">
                      {formatCurrency((invoicesSubTab === 'invoices' ? invoices : invoicesFromRos).reduce((sum, inv) => {
                        const amount = Number(inv.total_amount) || 0;
                        return sum + amount;
                      }, 0))}
                    </div>
                    <div className="text-sm text-slate-600">Total Amount</div>
                  </div>
                </div>
              </div>
            </div>

            
            {isLoading ? (
              <div className="text-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-slate-500 mx-auto"></div>
                <p className="mt-2 text-slate-600">Loading invoices...</p>
              </div>
            ) : (invoicesSubTab === 'invoices' ? invoices.length === 0 : invoicesFromRos.length === 0) ? (
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-8 text-center">
                <FileText className="h-12 w-12 text-slate-400 mx-auto mb-4" />
                <p className="text-slate-600">
                  {invoicesSubTab === 'invoices' ? 'No invoices found for this month' : 'No invoices from ROS receipts found for this month'}
                </p>
              </div>
            ) : (
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
                <div className="p-4 sm:p-6 border-b border-slate-200">
                  <h2 className="text-lg font-bold text-slate-900">
                    {invoicesSubTab === 'invoices' ? 'Invoices List' : 'Invoices from ROS Receipts'}
                  </h2>
                  <p className="text-slate-600 mt-1 text-sm">
                    for {getAvailableMonths(selectedYear).find(m => m.value === selectedMonth)?.label || 'All Months'} {selectedYear}
                  </p>
                </div>
                <div className="p-4 sm:p-6">
                  {isLoading ? (
                    <div className="text-center py-8 text-muted-foreground">
                      Loading invoices...
                    </div>
                  ) : (invoicesSubTab === 'invoices' ? invoices.length === 0 : invoicesFromRos.length === 0) ? (
                    <div className="text-center py-8 text-muted-foreground">
                      {invoicesSubTab === 'invoices' ? 'No invoices found for this month' : 'No invoices from ROS receipts found for this month'}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Invoice #</TableHead>
                            <TableHead>Invoice Date</TableHead>
                            <TableHead>Amount</TableHead>
                            <TableHead className="w-10">PDF</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {(invoicesSubTab === 'invoices' ? invoices : invoicesFromRos).map((invoice) => {
                            return (
                              <TableRow
                                key={invoice.id}
                                className={`cursor-pointer transition-colors ${invoice.has_price_change ? 'bg-red-50 hover:bg-red-100' : 'hover:bg-slate-50'}`}
                                onClick={() => viewInvoiceDetails(invoice)}
                              >
                                <TableCell className="font-mono font-medium">
                                  {invoice.invoice_number}
                                  {invoice.has_price_change && (
                                    <Badge className="ml-2 bg-red-600 text-white text-[10px] px-1.5 py-0">price change</Badge>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <div className="font-medium">{formatDisplayDate(invoice.invoice_date)}</div>
                                </TableCell>
                                <TableCell className="font-medium">{formatCurrency(invoice.total_amount)}</TableCell>
                                <TableCell onClick={(e) => e.stopPropagation()}>
                                  <PdfSourceButton type="invoices" id={invoice.id} title={invoice.invoice_number} />
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : activeTab === 'credit-notes' ? (
          <div className="space-y-4">
            {/* Search Bar */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="relative max-w-2xl mx-auto">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Search className="h-5 w-5 text-slate-500" />
                </div>
                <Input
                  type="text"
                  placeholder="Search by credit note number, date, receiver, or reason..."
                  value={cnSearch}
                  onChange={(e) => setCnSearch(e.target.value)}
                  className="pl-12 pr-4 py-3 text-lg border-2 border-slate-300 rounded-xl bg-white focus:ring-4 focus:ring-slate-500/20 focus:border-slate-500 transition-all duration-200"
                />
              </div>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-100 rounded-lg">
                    <FileText className="h-5 w-5 text-blue-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">
                      {filteredCreditNotes.length}
                    </div>
                    <div className="text-sm text-slate-600">
                      Credit Notes
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-slate-100 rounded-lg">
                    <CreditCard className="h-5 w-5 text-slate-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">
                      {(() => {
                        const dataSource = filteredCreditNotes;
                        const totalGross = dataSource.reduce((sum, cn) => {
                          // Calculate gross value from items if not available
                          let grossValue = 0;
                          if (cn.grossValue && !isNaN(cn.grossValue)) {
                            grossValue = cn.grossValue;
                          } else if (cn.items && Array.isArray(cn.items)) {
                            grossValue = cn.items.reduce((total, item) => {
                              const itemTotal = item.total || 0;
                              return total + (isNaN(itemTotal) ? 0 : itemTotal);
                            }, 0);
                          }
                          return sum + (isNaN(grossValue) ? 0 : grossValue);
                        }, 0);
                        return formatCurrency(isNaN(totalGross) ? 0 : totalGross);
                      })()}
                    </div>
                    <div className="text-sm text-slate-600">Total Gross</div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-red-100 rounded-lg">
                    <CreditCard className="h-5 w-5 text-red-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-red-600">
                      {formatCurrency(filteredCreditNotes.reduce((sum, cn) => {
                        const totalLoss = cn.items?.reduce((loss, item) => {
                          const rtdPercentage = item.rtd || 0;
                          return loss + ((item.total * rtdPercentage) / 100);
                        }, 0) || 0;
                        return sum + totalLoss;
                      }, 0))}
                    </div>
                    <div className="text-sm text-slate-600">Total Loss</div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-green-100 rounded-lg">
                    <CreditCard className="h-5 w-5 text-green-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-green-600">
                      {formatCurrency(filteredCreditNotes.reduce((sum, cn) => {
                        // Calculate gross value from items if not available
                        let grossValue = 0;
                        if (cn.grossValue && !isNaN(cn.grossValue)) {
                          grossValue = cn.grossValue;
                        } else if (cn.items && Array.isArray(cn.items)) {
                          grossValue = cn.items.reduce((total, item) => {
                            const itemTotal = item.total || 0;
                            return total + (isNaN(itemTotal) ? 0 : itemTotal);
                          }, 0);
                        }
                        
                        const totalLoss = cn.items?.reduce((loss, item) => {
                          const rtdPercentage = item.rtd || 0;
                          const itemTotal = item.total || 0;
                          return loss + ((itemTotal * rtdPercentage) / 100);
                        }, 0) || 0;
                        
                        const receivable = (isNaN(grossValue) ? 0 : grossValue) - (isNaN(totalLoss) ? 0 : totalLoss);
                        return sum + (isNaN(receivable) ? 0 : receivable);
                      }, 0))}
                    </div>
                    <div className="text-sm text-slate-600">Total Receivable</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Error Display */}
            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                <div className="flex items-center gap-2">
                  <div className="text-red-600 font-medium">Error:</div>
                  <div className="text-red-700">{error}</div>
                </div>
              </div>
            )}

            {/* Type filter: ALL | CN | AC | EC */}
            <SegmentedSwitch
              size="sm"
              className="w-fit min-w-[240px]"
              value={cnTypeFilter}
              onChange={(v) => setCnTypeFilter(v as 'ALL' | 'CN' | 'AC' | 'EC')}
              options={[
                { value: "ALL", label: "ALL" },
                { value: "CN", label: "CN" },
                { value: "AC", label: "AC" },
                { value: "EC", label: "EC" },
              ]}
            />

            {/* Credit Notes Table */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
              <div className="p-4 sm:p-6 border-b border-slate-200">
                <h2 className="text-lg font-bold text-slate-900">
                  All Credit Notes
                </h2>
                <p className="text-slate-600 mt-1 text-sm">
                  {isLoading ? "Loading credit notes..." : `${filteredCreditNotes.length} credit note(s) found`}
                </p>
              </div>
              <div className="p-4 sm:p-6">
                {isLoading ? (
                  <div className="text-center py-8 text-muted-foreground">
                    Loading credit notes...
                  </div>
                ) : filteredCreditNotes.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    No credit notes found for this month
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Credit Note #</TableHead>
                          <TableHead>Credit Note Date</TableHead>
                          <TableHead>Reason</TableHead>
                          <TableHead>Items</TableHead>
                          <TableHead>Total</TableHead>
                          <TableHead>Loss</TableHead>
                          <TableHead>Receivable</TableHead>
                          <TableHead className="w-10">PDF</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {cnGroups.map((group) => {
                          const head = group[0];
                          const groupKey = head.creditNoteNumber;
                          const isOpen = expandedCnKey === groupKey;
                          const groupItems = group.reduce((sum, cn) => sum + (cn.totalItems || 0), 0);
                          const groupGross = group.reduce((sum, cn) => sum + getCnGross(cn), 0);
                          const groupLoss = group.reduce((sum, cn) => sum + getCnLoss(cn), 0);
                          const groupReceivable = group.reduce((sum, cn) => sum + getCnReceivable(cn), 0);
                          const hasSplits = group.length > 1;
                          return (
                            <Fragment key={groupKey}>
                              <TableRow
                                className="cursor-pointer hover:bg-slate-50 transition-colors"
                                onClick={() => viewCreditNote(group)}
                              >
                                <TableCell className="font-mono font-medium">
                                  <div className="flex items-center gap-1.5">
                                    {hasSplits && (
                                      <button
                                        className="text-slate-400 hover:text-slate-600 shrink-0"
                                        onClick={(e) => { e.stopPropagation(); setExpandedCnKey(isOpen ? null : groupKey); }}
                                      >
                                        {isOpen
                                          ? <ChevronDown className="h-3.5 w-3.5" />
                                          : <ChevronRight className="h-3.5 w-3.5" />}
                                      </button>
                                    )}
                                    <span>{head.creditNoteNumber}</span>
                                    {hasSplits && <span className="text-xs text-slate-400 font-sans">+{group.length - 1}</span>}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="font-medium">{formatDate(head.date)}</div>
                                </TableCell>
                                <TableCell>
                                  <Badge className={`${getReasonColor(head.reason)} border-0`} variant="secondary">
                                    {head.reason}
                                  </Badge>
                                </TableCell>
                                <TableCell className="font-medium">{groupItems}</TableCell>
                                <TableCell className="font-medium">{formatCurrency(groupGross)}</TableCell>
                                <TableCell className="font-medium text-red-600">{formatCurrency(groupLoss)}</TableCell>
                                <TableCell className="font-medium text-green-600">{formatCurrency(groupReceivable)}</TableCell>
                                <TableCell onClick={(e) => e.stopPropagation()}>
                                  <PdfSourceButton type="credit-notes" id={head.id} title={head.creditNoteNumber} />
                                </TableCell>
                              </TableRow>
                              {isOpen && (
                                <TableRow className="hover:bg-transparent">
                                  <TableCell colSpan={8} className="bg-slate-50 p-0">
                                    <Table>
                                      <TableBody>
                                        {group.map((cn) => (
                                          <TableRow
                                            key={cn.id}
                                            className="cursor-pointer hover:bg-slate-100 transition-colors border-b-0"
                                            onClick={(e) => { e.stopPropagation(); viewCreditNote(cn); }}
                                          >
                                            <TableCell className="pl-10 py-1.5 text-sm text-slate-600">
                                              {formatDate(cn.returnDate || cn.date)}
                                            </TableCell>
                                            <TableCell className="py-1.5" />
                                            <TableCell className="py-1.5">
                                              <Badge className={`${getReasonColor(cn.reason)} border-0`} variant="secondary">
                                                {cn.reason}
                                              </Badge>
                                            </TableCell>
                                            <TableCell className="py-1.5 text-sm font-medium">{cn.totalItems || 0}</TableCell>
                                            <TableCell className="py-1.5 text-sm font-medium">{formatCurrency(getCnGross(cn))}</TableCell>
                                            <TableCell className="py-1.5 text-sm font-medium text-red-600">{formatCurrency(getCnLoss(cn))}</TableCell>
                                            <TableCell className="py-1.5 text-sm font-medium text-green-600">{formatCurrency(getCnReceivable(cn))}</TableCell>
                                            <TableCell className="py-1.5" onClick={(e) => e.stopPropagation()}>
                                              <PdfSourceButton type="credit-notes" id={cn.id} title={cn.creditNoteNumber} />
                                            </TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </TableCell>
                                </TableRow>
                              )}
                            </Fragment>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : activeTab === 'ros-receipts' ? (
          <div className="space-y-4">
            {/* Search Bar */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="relative max-w-2xl mx-auto">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Search className="h-5 w-5 text-slate-500" />
                </div>
                <Input
                  type="text"
                  placeholder="Search by receipt number, received from, or amount..."
                  value={rosSearch}
                  onChange={(e) => setRosSearch(e.target.value)}
                  className="pl-12 pr-4 py-3 text-lg border-2 border-slate-300 rounded-xl bg-white focus:ring-4 focus:ring-slate-500/20 focus:border-slate-500 transition-all duration-200"
                />
              </div>
            </div>

            {/* Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6">
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-100 rounded-lg">
                    <FileText className="h-5 w-5 text-blue-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{rosReceipts.length}</div>
                    <div className="text-sm text-slate-600">ROS Receipts</div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-green-100 rounded-lg">
                    <CreditCard className="h-5 w-5 text-green-600" />
                  </div>
                  <div>
                   <div className="text-xl sm:text-2xl font-bold text-slate-900">
                     {formatCurrency(rosReceipts.reduce((sum, receipt) => sum + (receipt.totalAmount || 0), 0))}
                   </div>
                    <div className="text-sm text-slate-600">Total Amount</div>
                  </div>
                </div>
              </div>
              <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-purple-100 rounded-lg">
                    <FileText className="h-5 w-5 text-purple-600" />
                  </div>
                  <div>
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">
                      {rosReceipts.reduce((sum, receipt) => sum + (receipt.bills?.length || 0), 0)}
                    </div>
                    <div className="text-sm text-slate-600">Total Bills</div>
                  </div>
                </div>
              </div>
            </div>

            {/* ROS Receipts Table */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
              <div className="p-4 sm:p-6 border-b border-slate-200">
                <h2 className="text-lg font-bold text-slate-900">ROS Receipts List</h2>
                <p className="text-slate-600 mt-1 text-sm">
                  {isLoading ? "Loading ROS receipts..." : `${filteredRosReceipts.length} receipt(s) found`}
                </p>
              </div>
              <div className="p-4 sm:p-6">
                {isLoading ? (
                  <div className="text-center py-8 text-muted-foreground">
                    Loading ROS receipts...
                  </div>
                ) : filteredRosReceipts.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    {rosSearch ? "No ROS receipts match your search" : "No ROS receipts found for this month"}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Receipt #</TableHead>
                          <TableHead>Date</TableHead>
                          <TableHead>Amount</TableHead>
                          <TableHead>Bills</TableHead>
                          <TableHead>Payment Method</TableHead>
                          <TableHead className="w-10">PDF</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredRosReceipts.map((receipt) => (
                         <TableRow 
                           key={receipt.id}
                           className="cursor-pointer hover:bg-slate-50 transition-colors"
                           onClick={() => viewRosReceipt(receipt)}
                         >
                           <TableCell className="font-mono font-medium">
                             {receipt.receiptNumber}
                           </TableCell>
                           <TableCell>
                             <div className="font-medium">{formatDate(receipt.receiptDate)}</div>
                           </TableCell>
                           <TableCell className="font-medium text-green-600">
                             {formatCurrency(receipt.totalAmount)}
                           </TableCell>
                           <TableCell className="font-medium">
                             {receipt.bills?.length || 0}
                           </TableCell>
                           <TableCell>
                             <Badge className="bg-blue-100 text-blue-800 border-0" variant="secondary">
                               {receipt.paymentMethod}
                             </Badge>
                           </TableCell>
                           <TableCell onClick={(e) => e.stopPropagation()}>
                             <PdfSourceButton type="ros-receipts" id={receipt.id} title={receipt.receiptNumber} />
                           </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}
        </>
        )}
    </main>

    {/* Invoice Details Modal */}
    <Dialog open={showInvoiceModal} onOpenChange={setShowInvoiceModal}>
      <DialogContent className="max-w-5xl max-h-[95vh] overflow-hidden flex flex-col">
        <DialogHeader className="flex-shrink-0 pb-4">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <FileText className="h-5 w-5" />
            Invoice Details
          </DialogTitle>
        </DialogHeader>
        
        {selectedInvoiceDetails && (
          <div className="flex-1 overflow-y-auto space-y-4">
            {/* Invoice Header */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
                <div>
                  <h3 className="text-lg font-semibold text-slate-900 mb-4">Invoice Information</h3>
                  <div className="space-y-3">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Invoice #:</span>
                      <span className="font-mono font-medium">{selectedInvoiceDetails.invoice_number}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Store:</span>
                      <span className="font-medium">{selectedInvoiceDetails.store}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Date:</span>
                      <span className="font-medium">{formatDisplayDate(selectedInvoiceDetails.invoice_date)}</span>
                    </div>
                  </div>
                </div>
                
                <div>
                  <h3 className="text-lg font-semibold text-slate-900 mb-4">Financial Summary</h3>
                  <div className="space-y-3">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Total Amount:</span>
                      <span className="text-xl font-bold text-green-600">{formatCurrency(selectedInvoiceDetails.total_amount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Uploaded:</span>
                      <span className="text-sm">{formatDisplayDate(selectedInvoiceDetails.uploaded_at)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Invoice Items */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
              <div className="p-4 sm:p-6 border-b border-slate-200">
                <h3 className="text-lg font-semibold text-slate-900">Invoice Items ({selectedInvoiceDetails.items?.length || 0})</h3>
              </div>
              <div className="p-4 sm:p-6">
                {selectedInvoiceDetails.items && selectedInvoiceDetails.items.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="text-xs sm:text-sm">Product</TableHead>
                          <TableHead className="text-xs sm:text-sm">Qty</TableHead>
                          <TableHead className="text-xs sm:text-sm">Unit Price</TableHead>
                          <TableHead className="text-xs sm:text-sm">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selectedInvoiceDetails.items.map((item, index) => (
                          <TableRow key={item.id || index} className={item.price_changed ? 'bg-red-50' : ''}>
                            <TableCell className="text-xs sm:text-sm">
                              <div className="font-medium">{item.product_name || 'Unknown Product'}</div>
                              {item.price_changed && (
                                <Badge className="mt-1 bg-red-600 text-white text-[10px] px-1.5 py-0">price changed</Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-xs sm:text-sm">{item.quantity || 0}</TableCell>
                            <TableCell className="text-xs sm:text-sm">{formatCurrency(item.unit_price || 0)}</TableCell>
                            <TableCell className="font-medium text-xs sm:text-sm">{formatCurrency(item.total_price || 0)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <p className="text-slate-600 text-center py-4">No items found</p>
                )}
              </div>
            </div>

            {/* Price change details */}
            {selectedInvoiceDetails.price_changes && selectedInvoiceDetails.price_changes.length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                <h4 className="text-sm font-semibold text-red-700 mb-2">Price changes on this invoice</h4>
                <ul className="space-y-1">
                  {selectedInvoiceDetails.price_changes.map((pc, i) => (
                    <li key={i} className="text-xs text-red-800">
                      <span className="font-medium">{pc.item_name || pc.item_code}</span>:{' '}
                      ₹{Number(pc.old_invoice_price).toFixed(2)} → ₹{Number(pc.new_invoice_price).toFixed(2)}
                      {Number(pc.old_sale_price) !== Number(pc.new_sale_price) && (
                        <span className="text-red-500"> (MRP ₹{Number(pc.old_sale_price).toFixed(0)} → ₹{Number(pc.new_sale_price).toFixed(0)})</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Actions */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 justify-center">
                <Button
                  variant="outline"
                  onClick={() => setShowInvoiceModal(false)}
                  className="bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
                >
                  Close
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
        
    {/* Credit Note Details Modal */}
    <Dialog open={showCreditNoteModal} onOpenChange={setShowCreditNoteModal}>
      <DialogContent className="max-w-5xl max-h-[95vh] overflow-hidden flex flex-col">
        <DialogHeader className="flex-shrink-0 pb-4">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <FileText className="h-5 w-5" />
            Credit Note Details
          </DialogTitle>
        </DialogHeader>
        
        {selectedCnHead && selectedCreditNotes && (
          <div className="flex-1 overflow-y-auto space-y-4">
            {/* Credit Note Header */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-slate-900">Credit Note Information</h3>
                <div className="space-y-2">
                  <div className="flex justify-between items-center gap-4">
                    <span className="text-slate-600 shrink-0">Credit Note #:</span>
                    <span className="font-mono font-medium text-right break-all">{selectedCnHead.creditNoteNumber}</span>
                  </div>
                  <div className="flex justify-between items-center gap-4">
                    <span className="text-slate-600 shrink-0">Date:</span>
                    <span className="font-medium text-right">{formatDate(selectedCnHead.date)}</span>
                  </div>
                </div>
                <div className="pt-2">
                  <div className="flex justify-between items-center">
                    <span className="text-slate-600">Reason:</span>
                    <Badge className={`${getReasonColor(selectedCnHead.reason)} border-0`} variant="secondary">
                      {selectedCnHead.reason}
                    </Badge>
                  </div>
                </div>
              </div>
            </div>

            {/* Items Table - one section per return-date split */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
              <div className="p-4 sm:p-6 border-b border-slate-200">
                <h3 className="text-lg font-semibold text-slate-900">
                  Items ({selectedCreditNotes.reduce((sum, cn) => sum + (cn.totalItems || 0), 0)})
                </h3>
              </div>
              <div className="p-4 sm:p-6 space-y-6">
                {selectedCreditNotes.map((cn) => (
                  <div key={cn.id}>
                    {selectedCreditNotes.length > 1 && (
                      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700">
                        <span>Return Date: {formatDate(cn.returnDate || cn.date)}</span>
                        <Badge className={`${getReasonColor(cn.reason)} border-0`} variant="secondary">
                          {cn.reason}
                        </Badge>
                      </div>
                    )}
                    {cn.items && cn.items.length > 0 ? (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="text-xs sm:text-sm">Description</TableHead>
                              <TableHead className="text-xs sm:text-sm">Qty</TableHead>
                              <TableHead className="text-xs sm:text-sm">Rate</TableHead>
                              <TableHead className="text-xs sm:text-sm">Total</TableHead>
                              <TableHead className="text-xs sm:text-sm">RTD %</TableHead>
                              <TableHead className="text-xs sm:text-sm">Loss</TableHead>
                              <TableHead className="text-xs sm:text-sm">Receivable</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {cn.items.map((item, index) => {
                              const rtdPercentage = item.rtd || 0;
                              const lossAmount = (item.total * rtdPercentage) / 100;
                              const receivable = item.total - lossAmount;
                              return (
                                <TableRow key={index}>
                                  <TableCell className="text-xs sm:text-sm">
                                    <div className="font-medium">{item.description}</div>
                                  </TableCell>
                                  <TableCell className="text-xs sm:text-sm">{item.quantity}</TableCell>
                                  <TableCell className="text-xs sm:text-sm">{formatCurrency(item.rate)}</TableCell>
                                  <TableCell className="font-medium text-xs sm:text-sm">{formatCurrency(item.total)}</TableCell>
                                  <TableCell className="text-xs sm:text-sm text-red-600">{rtdPercentage}%</TableCell>
                                  <TableCell className="font-medium text-xs sm:text-sm text-red-600">{formatCurrency(lossAmount)}</TableCell>
                                  <TableCell className="font-medium text-xs sm:text-sm text-green-600">{formatCurrency(receivable)}</TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <p className="text-slate-600 text-center py-4">No items found</p>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Summary - aggregated across all return-date splits */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <h3 className="text-lg font-semibold text-slate-900 mb-3 sm:mb-4">Summary</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-6">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-slate-900">{selectedCreditNotes.reduce((sum, cn) => sum + (cn.totalItems || 0), 0)}</div>
                  <div className="text-sm text-slate-600">Items</div>
                </div>
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-blue-600">
                    {formatCurrency(
                      selectedCnAllItems.reduce((totalGross, item) => {
                        return totalGross + (item.total || 0);
                      }, 0)
                    )}
                  </div>
                  <div className="text-sm text-slate-600">Total Gross</div>
                </div>
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-red-600">
                    {formatCurrency(
                      selectedCnAllItems.reduce((totalLoss, item) => {
                        const rtdPercentage = item.rtd || 0;
                        return totalLoss + ((item.total * rtdPercentage) / 100);
                      }, 0)
                    )}
                  </div>
                  <div className="text-sm text-slate-600">Total Loss</div>
                </div>
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-green-600">
                    {formatCurrency(
                      selectedCnAllItems.reduce((totalReceivable, item) => {
                        const rtdPercentage = item.rtd || 0;
                        const lossAmount = (item.total * rtdPercentage) / 100;
                        const receivable = item.total - lossAmount;
                        return totalReceivable + receivable;
                      }, 0)
                    )}
                  </div>
                  <div className="text-sm text-slate-600">Receivable</div>
                </div>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>

    {/* ROS Receipt Details Modal */}
    <Dialog open={showRosReceiptModal} onOpenChange={setShowRosReceiptModal}>
      <DialogContent className="max-w-5xl max-h-[95vh] overflow-hidden flex flex-col">
        <DialogHeader className="flex-shrink-0 pb-4">
          <DialogTitle className="flex items-center gap-2 text-lg">
            <FileText className="h-5 w-5" />
            ROS Receipt Details
          </DialogTitle>
        </DialogHeader>
        
        {selectedRosReceipt && (
          <div className="flex-1 overflow-y-auto space-y-4">
            {/* Receipt Header */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
              <div className="space-y-4">
                <h3 className="text-lg font-semibold text-slate-900">Receipt Information</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                     <div className="flex justify-between">
                       <span className="text-slate-600">Receipt #:</span>
                       <span className="font-mono font-medium">{selectedRosReceipt.receiptNumber}</span>
                     </div>
                     <div className="flex justify-between">
                       <span className="text-slate-600">Date:</span>
                       <span className="font-medium">{formatDate(selectedRosReceipt.receiptDate)}</span>
                     </div>
                     <div className="flex justify-between">
                       <span className="text-slate-600">Payment Method:</span>
                       <Badge className="bg-blue-100 text-blue-800 border-0" variant="secondary">
                         {selectedRosReceipt.paymentMethod}
                       </Badge>
                     </div>
                   </div>
                   <div className="pt-2">
                     <div className="flex justify-between items-center">
                       <span className="text-slate-600">Total Amount:</span>
                       <span className="text-xl font-bold text-green-600">{formatCurrency(selectedRosReceipt.totalAmount)}</span>
                     </div>
                   </div>
              </div>
            </div>

            {/* Bills Table */}
            <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
              <div className="p-4 sm:p-6 border-b border-slate-200">
                <h3 className="text-lg font-semibold text-slate-900">Bills ({selectedRosReceipt.bills?.length || 0})</h3>
              </div>
              <div className="p-4 sm:p-6">
                {selectedRosReceipt.bills && selectedRosReceipt.bills.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="text-xs sm:text-sm">Doc Type</TableHead>
                          <TableHead className="text-xs sm:text-sm">Bill Date</TableHead>
                          <TableHead className="text-xs sm:text-sm">Bill Number</TableHead>
                          <TableHead className="text-xs sm:text-sm">Amount</TableHead>
                          <TableHead className="text-xs sm:text-sm">Dr/Cr</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selectedRosReceipt.bills.map((bill, index) => (
                          <TableRow key={index}>
                            <TableCell className="text-xs sm:text-sm">
                              <Badge className={`${bill.doc_type === 'CN' ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'} border-0`} variant="secondary">
                                {bill.doc_type}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs sm:text-sm">{formatDate(bill.bill_date)}</TableCell>
                            <TableCell className="font-mono text-xs sm:text-sm whitespace-nowrap">{bill.bill_number}</TableCell>
                            <TableCell className="font-medium text-xs sm:text-sm">{formatCurrency(bill.amount)}</TableCell>
                            <TableCell className="text-xs sm:text-sm">
                              <Badge className={`${bill.dr_cr === 'Cr' ? 'bg-green-100 text-green-800' : 'bg-orange-100 text-orange-800'} border-0`} variant="secondary">
                                {bill.dr_cr}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <p className="text-slate-600 text-center py-4">No bills found</p>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}

