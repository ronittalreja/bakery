// File: components/credit-notes-page.tsx
"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { CreditCard, Calendar, Search, FileText, ArrowLeft, AlertCircle } from "lucide-react";
import { useAuth, getAuthToken } from "@/hooks/use-auth";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { istMonth } from "@/lib/businessDates";
import { SegmentedSwitch } from "@/components/ui/segmented-switch";
import { useRefresh } from "@/hooks/use-refresh";
import { PdfSourceButton } from "@/components/pdf-source-button";

interface CreditNoteItem {
  itemCode: string;
  description: string;
  hsnCode: string;
  quantity: number;
  rate: number;
  total: number;
  rtd: number;
}

interface CreditNote {
  id: number;
  creditNoteNumber: string;
  date: string;
  returnDate?: string;
  receiverName: string;
  receiverGstin: string;
  reason: string;
  totalItems: number;
  grossValue: number;
  netValue: number;
  fileName: string;
  originalName: string;
  items?: CreditNoteItem[];
  createdAt: string;
}

interface CreditNotesPageProps {
  onBack: () => void;
  onViewCreditNote: (creditNoteId: number, selectedMonth: string) => void;
  initialMonth?: string;
}

export default function CreditNotesPage({ onBack, onViewCreditNote, initialMonth }: CreditNotesPageProps) {
  const { user, loading } = useAuth();
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([]);
  const [filteredCreditNotes, setFilteredCreditNotes] = useState<CreditNote[]>([]);
  const [selectedMonth, setSelectedMonth] = usePersistedState('credit_notes_month', initialMonth || ""); // Empty string means show all months
  const [searchTerm, setSearchTerm] = usePersistedState('credit_notes_search', "");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [missingDates, setMissingDates] = useState<string[]>([]);
  const [categoryFilter, setCategoryFilter] = usePersistedState<'ALL' | 'GRM' | 'GVN' | 'AC' | 'EC' | 'OTHERS'>('credit_notes_category_filter', 'ALL');
  const { refreshKey, setIsRefreshing } = useRefresh();

  // Category follows the parser's reason mapping: EXPIRED GOODS -> GRM,
  // DAMAGED GOODS / SHORT RECEIVE / ADDITIONAL DISCOUNT GIVEN -> GVN, else OTHERS
  const getCreditNoteCategory = (creditNote: CreditNote): 'GRM' | 'GVN' | 'OTHERS' => {
    const reason = (creditNote.reason || '').toUpperCase();
    if (reason.includes('EXPIRED')) return 'GRM';
    if (reason.includes('DAMAGED') || reason.includes('SHORT RECEIVE') || reason.includes('ADDITIONAL DISCOUNT')) return 'GVN';
    return 'OTHERS';
  };

  // Document series from the credit note number, e.g. MUM2526/EC/610 -> 'EC'
  const getCreditNoteSeries = (creditNote: CreditNote): string | null => {
    const parts = (creditNote.creditNoteNumber || '').split('/');
    return parts.length >= 2 ? parts[1].toUpperCase() : null;
  };

  // Tab grouping: AC/EC series get their own tabs; everything else falls back
  // to the reason-based category (GRM / GVN / OTHERS)
  const getCreditNoteTab = (creditNote: CreditNote): 'GRM' | 'GVN' | 'AC' | 'EC' | 'OTHERS' => {
    const series = getCreditNoteSeries(creditNote);
    if (series === 'AC' || series === 'EC') return series;
    return getCreditNoteCategory(creditNote);
  };

  const fetchCreditNotes = async () => {
    setIsLoading(true);
    setError("");

    try {
      const token = getAuthToken();
      if (!token) {
        throw new Error("No authentication token found");
      }

      const url = selectedMonth 
        ? `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes?month=${selectedMonth}`
        : `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes`;
      
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });

      if (!response.ok) {
        throw new Error("Failed to fetch credit notes");
      }

      const data = await response.json();
      if (data.success) {
        // Sort by return date in descending order
        const sortedCreditNotes = data.creditNotes.sort((a: CreditNote, b: CreditNote) => {
          const dateA = new Date(a.returnDate || a.date);
          const dateB = new Date(b.returnDate || b.date);
          return dateB.getTime() - dateA.getTime();
        });
        setCreditNotes(sortedCreditNotes);
        setFilteredCreditNotes(sortedCreditNotes);
      } else {
        throw new Error(data.error || "Failed to fetch credit notes");
      }
    } catch (err: any) {
      setError(err.message || "Failed to fetch credit notes");
      setCreditNotes([]);
      setFilteredCreditNotes([]);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  const fetchMissingDates = async () => {
    if (!selectedMonth) {
      setMissingDates([]);
      return;
    }

    try {
      const token = getAuthToken();
      if (!token) {
        throw new Error("No authentication token found");
      }

      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes/missing-dates?month=${selectedMonth}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (!response.ok) {
        throw new Error("Failed to fetch missing dates");
      }

      const data = await response.json();
      if (data.success) {
        setMissingDates(data.missingDates || []);
      }
    } catch (err: any) {
      console.error('Error fetching missing dates:', err);
      setMissingDates([]);
    }
  };

  useEffect(() => {
    fetchCreditNotes();
    if (categoryFilter === 'GRM' || categoryFilter === 'ALL') {
      fetchMissingDates();
    } else {
      setMissingDates([]);
    }
  }, [selectedMonth, categoryFilter, refreshKey]);

  useEffect(() => {
    const term = searchTerm.trim().toLowerCase();
    const filtered = creditNotes.filter((creditNote) => {
      if (categoryFilter !== 'ALL' && getCreditNoteTab(creditNote) !== categoryFilter) return false;
      if (!term) return true;
      return creditNote.creditNoteNumber.toLowerCase().includes(term) ||
        (creditNote.reason || '').toLowerCase().includes(term);
    });
    setFilteredCreditNotes(filtered);
  }, [searchTerm, creditNotes, categoryFilter]);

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

  const getCategoryColor = (category: string) => {
    if (category === 'GRM') {
      return 'bg-red-100 text-red-800';
    } else if (category === 'GVN') {
      return 'bg-orange-100 text-orange-800';
    } else if (category === 'AC') {
      return 'bg-blue-100 text-blue-800';
    } else if (category === 'EC') {
      return 'bg-purple-100 text-purple-800';
    } else {
      return 'bg-gray-100 text-gray-800';
    }
  };

  // Badge label for the Type column — OTHERS shows the actual reason so the
  // source is visible (e.g. ROS receipt adjustments, miscellaneous reasons)
  const getTypeBadgeLabel = (creditNote: CreditNote): string => {
    const tab = getCreditNoteTab(creditNote);
    if (tab === 'OTHERS') {
      const reason = (creditNote.reason || '').trim();
      return reason ? reason.slice(0, 24).toUpperCase() : 'OTHERS';
    }
    return tab;
  };

  // Amount deducted by supplier = sum of (item total * rtd%) per item
  const getDeduction = (creditNote: CreditNote): number => {
    if (creditNote.items && Array.isArray(creditNote.items)) {
      return creditNote.items.reduce((sum: number, item: any) => {
        const total = typeof item.total === 'string' ? parseFloat(item.total) : item.total || 0;
        const rtd = typeof item.rtd === 'string' ? parseFloat(item.rtd) : item.rtd || 0;
        return sum + (total * rtd / 100);
      }, 0);
    }
    const gross = typeof creditNote.grossValue === 'string' ? parseFloat(creditNote.grossValue) : creditNote.grossValue || 0;
    const net = typeof creditNote.netValue === 'string' ? parseFloat(creditNote.netValue) : creditNote.netValue || 0;
    return gross - net;
  };

  const totalCreditNotes = filteredCreditNotes.length;
  const totalValue = filteredCreditNotes.reduce((sum, cn) => {
    const value = typeof cn.netValue === 'string' ? parseFloat(cn.netValue) : cn.netValue || 0;
    return sum + value;
  }, 0);
  const totalLoss = filteredCreditNotes.reduce((sum, cn) => {
    // Calculate loss from items: sum of (total * rtd / 100) for each item
    if (cn.items && Array.isArray(cn.items)) {
      const itemLoss = cn.items.reduce((itemSum: number, item: any) => {
        const total = typeof item.total === 'string' ? parseFloat(item.total) : item.total || 0;
        const rtd = typeof item.rtd === 'string' ? parseFloat(item.rtd) : item.rtd || 0;
        return itemSum + (total * rtd / 100);
      }, 0);
      return sum + itemLoss;
    }
    // Fallback: gross - net
    const gross = typeof cn.grossValue === 'string' ? parseFloat(cn.grossValue) : cn.grossValue || 0;
    const net = typeof cn.netValue === 'string' ? parseFloat(cn.netValue) : cn.netValue || 0;
    return sum + (gross - net);
  }, 0);
  const totalItems = filteredCreditNotes.reduce((sum, cn) => {
    const items = typeof cn.totalItems === 'string' ? parseInt(cn.totalItems) : cn.totalItems || 0;
    return sum + items;
  }, 0);

  return (
    <main className="w-full max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8 overflow-x-hidden">
      {/* Page Header */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6 mb-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
                <CreditCard className="h-5 w-5" />
                Credit Notes
              </h1>
              <p className="text-slate-600 text-sm sm:text-base">
                {selectedMonth 
                  ? `Manage and view all credit notes for ${new Date(selectedMonth + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`
                  : 'Manage and view all credit notes'
                }
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 w-full sm:w-auto">
            <Input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="h-9 w-[160px] bg-white border-slate-300 focus:border-slate-500"
              max={istMonth()}
              placeholder="All Months"
            />
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto space-y-6">

        {/* Search */}
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="flex items-center gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-500 h-4 w-4" />
              <Input
                placeholder="Search by credit note number or reason..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10 bg-white border-slate-300 focus:border-slate-500"
              />
            </div>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <FileText className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{totalCreditNotes}</div>
                <div className="text-sm text-slate-600">Credit Notes</div>
              </div>
            </div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 rounded-lg">
                <Calendar className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{totalItems}</div>
                <div className="text-sm text-slate-600">Total Items</div>
              </div>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-lg">
                <CreditCard className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(totalValue)}</div>
                <div className="text-sm text-slate-600">Total Value</div>
              </div>
            </div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-red-100 rounded-lg">
                <AlertCircle className="h-5 w-5 text-red-600" />
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(totalLoss)}</div>
                <div className="text-sm text-slate-600">Total Loss</div>
              </div>
            </div>
          </div>
        </div>
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="flex items-center justify-between">
            <div className="text-sm font-medium text-slate-600">Net Receivable</div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">{formatCurrency(Math.max(0, totalValue - totalLoss))}</div>
          </div>
        </div>

        {/* Missing GRM Return Dates Card - GRM/ALL only (expiry claims need every return date covered) */}
        {selectedMonth && (categoryFilter === 'GRM' || categoryFilter === 'ALL') && (
          <div className={`bg-gradient-to-br ${missingDates.length > 0 ? 'from-red-50 to-red-100 border-red-300' : 'from-green-50 to-green-100 border-green-300'} rounded-lg border shadow-lg p-4 sm:p-6`}>
            <div className="flex items-center gap-3 mb-3">
              <AlertCircle className={`h-5 w-5 ${missingDates.length > 0 ? 'text-red-600' : 'text-green-600'}`} />
              <div>
                <div className={`text-lg font-bold ${missingDates.length > 0 ? 'text-red-900' : 'text-green-900'}`}>
                  {missingDates.length > 0 ? 'Missing GRM Credit Notes' : 'All Clear'}
                </div>
                <div className={`text-sm ${missingDates.length > 0 ? 'text-red-700' : 'text-green-700'}`}>
                  {missingDates.length > 0 
                    ? `${missingDates.length} date(s) without GRM credit notes` 
                    : 'All dates have GRM credit notes'}
                </div>
              </div>
            </div>
            {missingDates.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {missingDates.map((date) => (
                  <span
                    key={date}
                    className="inline-flex items-center px-3 py-1 rounded-full bg-red-200 text-red-800 text-sm font-medium border border-red-300"
                  >
                    {formatDate(date)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-red-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <AlertCircle className="h-5 w-5 text-red-600" />
              <span className="text-red-800">{error}</span>
            </div>
          </div>
        )}

        {/* Credit Notes Table */}
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
          <div className="p-4 sm:p-6 border-b border-slate-200">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Credit Notes List</h2>
                <p className="text-slate-600 mt-1 text-sm">
                  {isLoading ? "Loading credit notes..." : `${totalCreditNotes} credit note(s) found`}
                </p>
              </div>
              {/* Category filter: ALL | GRM | GVN | AC | EC | OTHERS */}
              <SegmentedSwitch
                size="sm"
                className="w-fit min-w-[280px] max-w-full"
                value={categoryFilter}
                onChange={(v) => setCategoryFilter(v as 'ALL' | 'GRM' | 'GVN' | 'AC' | 'EC' | 'OTHERS')}
                options={[
                  { value: "ALL", label: "ALL" },
                  { value: "GRM", label: "GRM" },
                  { value: "GVN", label: "GVN" },
                  { value: "AC", label: "AC" },
                  { value: "EC", label: "EC" },
                  { value: "OTHERS", label: "OTHERS" },
                ]}
              />
            </div>
          </div>
          <div className="p-4 sm:p-6">
            {isLoading ? (
              <div className="text-center py-8 text-muted-foreground">
                Loading credit notes...
              </div>
            ) : filteredCreditNotes.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                {searchTerm ? "No credit notes found matching your search" : "No credit notes found for this month"}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Return Date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Items</TableHead>
                      <TableHead>Total</TableHead>
                      <TableHead>Loss</TableHead>
                      <TableHead>Receivable</TableHead>
                      <TableHead className="w-10">PDF</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredCreditNotes.map((creditNote) => {
                      const total = typeof creditNote.grossValue === 'string' ? parseFloat(creditNote.grossValue) : creditNote.grossValue || 0;
                      const loss = getDeduction(creditNote);
                      const receivable = total - loss;
                      return (
                        <TableRow
                          key={creditNote.id}
                          className="cursor-pointer hover:bg-slate-50 transition-colors"
                          onClick={() => onViewCreditNote(creditNote.id, selectedMonth)}
                        >
                          <TableCell className="whitespace-nowrap">
                            <span className="text-slate-700">{formatDate(creditNote.returnDate || creditNote.date)}</span>
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Badge className={`${getCategoryColor(getCreditNoteTab(creditNote))} border-0`} variant="secondary">
                              {getTypeBadgeLabel(creditNote)}
                            </Badge>
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-medium">{creditNote.totalItems || 0}</TableCell>
                          <TableCell className="whitespace-nowrap font-medium">{formatCurrency(total)}</TableCell>
                          <TableCell className="whitespace-nowrap font-medium text-red-600">{formatCurrency(loss)}</TableCell>
                          <TableCell className="whitespace-nowrap font-medium text-green-600">{formatCurrency(receivable)}</TableCell>
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <PdfSourceButton type="credit-notes" id={creditNote.id} title={creditNote.creditNoteNumber} />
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
      </div>
    </main>
  );
}
