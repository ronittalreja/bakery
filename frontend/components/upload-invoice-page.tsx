// File: src/pages/UploadInvoicePage.tsx
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Upload, AlertTriangle, Check, ArrowLeft, Eye, FileText, Receipt, CreditCard } from "lucide-react";
import { useAuth, getAuthToken } from "@/hooks/use-auth";
import { useDateContext } from "@/hooks/use-date-context";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { useSaleContext } from "@/contexts/SaleContext";
import { apiClient } from "@/lib/apiClient";
import { InvoiceDataSchema } from "@/lib/schemas";
import { useRouter } from "next/navigation";

interface InvoiceItem {
  slNo: number;
  itemCode: string;
  itemName: string;
  hsnCode: string;
  qty: number;
  uom: string;
  rate: number;
  total: number;
}

interface InvoiceData {
  invoiceNo: string;
  invoiceDate: string;
  store: string;
  items: InvoiceItem[];
  totalQty: number;
  totalAmount: number;
  pageCount: number;
  validation: {
    isToday: boolean;
    isCorrectStore: boolean;
    isValid: boolean;
  };
}

interface CreditNoteItem {
  itemCode: string;
  description: string;
  hsnCode: string;
  quantity: number;
  rate: number;
  total: number;
  rtd: number;
  taxable: number;
  taxRate: number;
  amount: number;
  returnDate?: string;
}

interface CreditNoteData {
  creditNoteNumber: string;
  date: string;
  returnDate?: string;
  receiver: { name: string; gstin?: string; address?: string };
  items: CreditNoteItem[];
  totals: { grossValue?: number; netValue?: number; totalQuantity?: number; grossTotal?: number; taxableTotal?: number; amountTotal?: number; quantity?: number; taxableValue?: number; taxAmount?: number };
  docTotals?: { grossQty?: number; grossTotal?: number; taxableTotal?: number; taxTotal?: number; grossValue?: number; returnCharges?: number; roundOff?: number; netValue?: number };
  reason: string;
  type?: string;
  totalItems: number;
  index: number | string;
}

interface CreditPreviewData {
  success: boolean;
  creditNotes: CreditNoteData[];
  totalCreditNotes: number;
  debugInfo: { totalLines: number; firstLines: string[] };
  error?: string;
}

interface UploadInvoicePageProps {
  onBack: () => void;
  storeId?: number;
}

type UploadTab = 'invoice' | 'ros-receipt' | 'credit-notes';

export function UploadInvoicePage({ onBack, storeId }: UploadInvoicePageProps) {
  const { user, loading } = useAuth();
  const { selectedDate } = useDateContext();
  const { refreshSales } = useSaleContext();
  const router = useRouter();
  const effectiveStoreId = storeId || (typeof window !== 'undefined' ? parseInt(localStorage.getItem('selectedStoreId') || '0') : 0);
  
  // Tab state - persisted
  const [activeTab, setActiveTab] = usePersistedState<UploadTab>('upload_invoice_tab', 'invoice');
  
  // Invoice upload states (existing functionality)
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadSuccess, setUploadSuccess] = useState(false);
  const [uploadResult, setUploadResult] = useState<{
    message?: string;
    totalInvoices?: number;
    successfulUploads?: { invoiceNo: string; itemsCount?: number; totalAmount?: number }[];
    skippedUploads?: { invoiceNo: string }[];
    failedUploads?: { invoiceNo: string; error: string }[];
  } | null>(null);
  const [previewData, setPreviewData] = useState<InvoiceData | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  
  // ROS Receipt states
  const [rosFile, setRosFile] = useState<File | null>(null);
  const [rosError, setRosError] = useState("");
  const [rosUploading, setRosUploading] = useState(false);
  const [rosSuccess, setRosSuccess] = useState(false);
  const [rosPreviewData, setRosPreviewData] = useState<any>(null);
  const [rosPreviewLoading, setRosPreviewLoading] = useState(false);
  
  // Credit Notes states
  const [creditFile, setCreditFile] = useState<File | null>(null);
  const [creditError, setCreditError] = useState("");
  const [creditUploading, setCreditUploading] = useState(false);
  const [creditSuccess, setCreditSuccess] = useState(false);
  const [creditPreviewData, setCreditPreviewData] = useState<CreditPreviewData | null>(null);
  const [creditPreviewLoading, setCreditPreviewLoading] = useState(false);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile && selectedFile.type === "application/pdf") {
      setFile(selectedFile);
      setError("");
      setPreviewData(null);
    } else {
      setError("Please select a valid PDF file");
      setFile(null);
      setPreviewData(null);
    }
  };

  const handleRosFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile && selectedFile.type === "application/pdf") {
      setRosFile(selectedFile);
      setRosError("");
      setRosPreviewData(null);
    } else {
      setRosError("Please select a valid PDF file");
      setRosFile(null);
      setRosPreviewData(null);
    }
  };

  const handleRosPreview = async () => {
    if (!rosFile) {
      setRosError("No file selected");
      return;
    }

    if (!user) {
      setRosError("You must be logged in to preview ROS receipts");
      router.push("/");
      return;
    }

    setRosPreviewLoading(true);
    setRosError("");

    try {
      const formData = new FormData();
      formData.append("rosReceipt", rosFile);

      const token = getAuthToken();
      if (!token) {
        setRosError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const response = await fetch(`${baseUrl}/api/ros-receipts/preview`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || "Failed to preview ROS receipt");
      }

      const data = await response.json();
      
      if (data.success) {
        setRosPreviewData(data.data);
      } else {
        setRosError(data.error || "Failed to preview ROS receipt");
      }
    } catch (err: any) {
      setRosError(err.message || "Failed to preview ROS receipt. Please try again.");
    } finally {
      setRosPreviewLoading(false);
    }
  };

  const handleRosUpload = async () => {
    if (!rosFile) {
      setRosError("No file selected");
      return;
    }

    if (!user) {
      setRosError("You must be logged in to upload ROS receipts");
      router.push("/");
      return;
    }

    setRosUploading(true);
    setRosError("");

    try {
      const formData = new FormData();
      formData.append("rosReceipt", rosFile);

      const token = getAuthToken();
      if (!token) {
        setRosError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/ros-receipts/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || "Failed to upload ROS receipt");
      }

      const data = await response.json();
      
      if (data.success) {
        setRosSuccess(true);
        // Clear preview data and file after successful upload
        setRosPreviewData(null);
        setRosFile(null);
        setTimeout(() => {
          setRosSuccess(false);
        }, 3000);
      } else {
        setRosError(data.error || "Failed to upload ROS receipt");
      }
    } catch (err: any) {
      setRosError(err.message || "Failed to upload ROS receipt. Please try again.");
    } finally {
      setRosUploading(false);
    }
  };

  const handleCreditFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile && selectedFile.type === "application/pdf") {
      setCreditFile(selectedFile);
      setCreditError("");
    } else {
      setCreditError("Please select a valid PDF file");
      setCreditFile(null);
    }
  };

  const handleCreditNoteUpload = async () => {
    if (!creditFile) {
      setCreditError("No file selected");
      return;
    }

    if (!user) {
      setCreditError("You must be logged in to upload credit notes");
      router.push("/");
      return;
    }

    setCreditUploading(true);
    setCreditError("");

    try {
      const formData = new FormData();
      formData.append("file", creditFile);
      formData.append("date", selectedDate);
      if (effectiveStoreId) formData.append("store_id", effectiveStoreId.toString());

      const token = getAuthToken();
      if (!token) {
        setCreditError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      // TODO: Replace with actual credit notes API endpoint
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/credit-notes/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
        console.error('Credit note upload error:', errorData);
        throw new Error(errorData.error || `HTTP ${response.status}: Failed to upload credit note`);
      }

      const data = await response.json();
      
      if (data.success) {
        // Clear preview data after successful upload
        setCreditPreviewData(null);
        
        // Show success message with comparison results
        if (data.failedUploads > 0) {
          setCreditError(data.error || "Some credit notes could not be uploaded");
        } else {
          setCreditSuccess(true);
          
          // Show comparison results if available
          if (data.comparisonResults && data.comparisonResults.length > 0) {
            const totalReceived = data.comparisonResults.reduce((sum: number, r: any) => sum + (r.perfectMatches || 0), 0);
            const totalAlerts = data.comparisonResults.reduce((sum: number, r: any) => sum + (r.alerts || 0), 0);
            
            if (totalReceived > 0 || totalAlerts > 0) {
              console.log(`Auto-comparison results: ${totalReceived} items marked as received, ${totalAlerts} items marked as alert`);
            }
          }
        }
        
        setTimeout(() => {
          setCreditFile(null);
          setCreditSuccess(false);
          setCreditError("");
        }, 5000);
      } else {
        throw new Error(data.error || "Failed to upload credit note");
      }
    } catch (err: any) {
      setCreditError(err.message || "Failed to upload credit note. Please try again.");
    } finally {
      setCreditUploading(false);
    }
  };

  const handleCreditNotePreview = async () => {
    if (!creditFile) {
      setCreditError("No file selected");
      return;
    }

    setCreditPreviewLoading(true);
    setCreditError("");
    setCreditPreviewData(null); // Reset preview data on new preview attempt

    try {
      const formData = new FormData();
      formData.append("file", creditFile); // Use 'file' to match Multer configuration
      if (effectiveStoreId) formData.append("store_id", effectiveStoreId.toString());

      const token = getAuthToken();
      if (!token) {
        setCreditError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      console.log("🔍 Starting credit note preview...", { fileName: creditFile.name, size: creditFile.size });

      // Parse the file directly
      const baseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
      const parseResponse = await fetch(`${baseUrl}/api/credit-notes/parse`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      console.log("📡 Parse response status:", parseResponse.status, parseResponse.statusText);

      const parseData = await parseResponse.json() as CreditPreviewData;
      
      console.log("📄 Parse response data:", parseData);
      
      if (!parseResponse.ok) {
        throw new Error(parseData.error || "Parsing failed");
      }

      if (parseData.success) {
        console.log("✅ Credit note preview successful:", parseData);
        setCreditPreviewData(parseData);
      } else {
        console.log("❌ Credit note preview failed:", parseData.error);
        setCreditError(parseData.error || "Parsing failed");
      }
    } catch (error: any) {
      setCreditError(error.message || "Preview failed. Please check the file format or server connection.");
    } finally {
      setCreditPreviewLoading(false);
    }
  };

  const previewInvoice = async () => {
    if (!file) {
      setError("No file selected");
      return;
    }

    if (loading) {
      setError("Authenticating, please wait...");
      return;
    }

    if (!user) {
      setError("You must be logged in to preview invoices");
      router.push("/");
      return;
    }

    setIsPreviewing(true);
    setError("");

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("invoiceDate", selectedDate);
      formData.append("store_id", effectiveStoreId.toString());

      const token = getAuthToken();
      if (!token) {
        setError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      const response = await apiClient<{ success: boolean; message: string; data: InvoiceData }>(
        "/api/invoices/check",
        {
          method: "POST",
          body: formData,
        },
        token
      );

      if (!response.success) {
        throw new Error(response.message || "Failed to preview invoice");
      }

      // Handle multiple invoices response
      if (response.invoiceCount && response.invoiceCount > 1) {
        // Multiple invoices - create a combined preview data structure
        const combinedData = {
          ...response.data, // First invoice data
          invoiceCount: response.invoiceCount,
          allInvoices: response.allInvoices
        };
        setPreviewData(combinedData);
      } else {
        // Single invoice - validate normally
        const validatedData = InvoiceDataSchema.parse(response.data);
        setPreviewData(validatedData);
      }
    } catch (err: any) {
      console.error("Preview error:", err.message, err.stack);
      if (err.message.includes("Unauthorized")) {
        setError("Session expired. Please log in again.");
        router.push("/");
      } else if (err.message.includes("Unable to connect")) {
        setError("Cannot connect to the server. Please ensure the backend is running.");
      } else {
        setError(err.message || "Failed to preview invoice. Please try again.");
      }
      setPreviewData(null);
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleUpload = async () => {
    if (!file) {
      setError("No file selected");
      return;
    }

    if (!previewData) {
      setError("Please preview the invoice before uploading");
      return;
    }

    if (loading) {
      setError("Authenticating, please wait...");
      return;
    }

    if (!user) {
      setError("You must be logged in to upload invoices");
      router.push("/");
      return;
    }

    setIsUploading(true);
    setError("");

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("invoiceDate", selectedDate);
      formData.append("store_id", effectiveStoreId.toString());

      const token = getAuthToken();
      if (!token) {
        setError("Session expired. Please log in again.");
        router.push("/");
        return;
      }

      console.log("Uploading with token:", token);
      const response = await apiClient<{
        success: boolean;
        message: string;
        data: InvoiceData;
        totalInvoices?: number;
        successfulUploads?: { invoiceNo: string; itemsCount?: number; totalAmount?: number }[];
        skippedUploads?: { invoiceNo: string }[];
        failedUploads?: { invoiceNo: string; error: string }[];
      }>(
        "/api/invoices/upload",
        {
          method: "POST",
          body: formData,
        },
        token
      );

      console.log("Upload response:", response);

      if (!response.success) {
        throw new Error(response.message || "Failed to upload invoice");
      }

      InvoiceDataSchema.parse(response.data);
      setUploadResult({
        message: response.message,
        totalInvoices: response.totalInvoices,
        successfulUploads: response.successfulUploads,
        skippedUploads: response.skippedUploads,
        failedUploads: response.failedUploads,
      });
      setUploadSuccess(true);
      setTimeout(() => {
        setFile(null);
        setUploadSuccess(false);
        setUploadResult(null);
        setPreviewData(null);
        refreshSales();
      }, 10000);
    } catch (err: any) {
      console.error("Upload error:", err.message, err.stack);
      if (err.message.includes("Unauthorized")) {
        setError("Session expired. Please log in again.");
        router.push("/");
      } else if (err.message.includes("Unable to connect")) {
        setError("Cannot connect to the server. Please ensure the backend is running.");
      } else {
        setError(err.message || "Failed to upload invoice. Please try again.");
      }
    } finally {
      setIsUploading(false);
    }
  };

  if (loading) {
    return <div>Loading authentication...</div>;
  }

  // Success states
  if (uploadSuccess) {
    const hasBreakdown =
      uploadResult &&
      ((uploadResult.successfulUploads?.length ?? 0) > 0 ||
        (uploadResult.skippedUploads?.length ?? 0) > 0 ||
        (uploadResult.failedUploads?.length ?? 0) > 0);

    return (
      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6 space-y-4">
            <Alert>
              <Check className="h-4 w-4" />
              <AlertDescription className="text-lg">
                {uploadResult?.message || "Invoice uploaded successfully! Stock has been updated."}
              </AlertDescription>
            </Alert>

            {hasBreakdown && (
              <div className="space-y-3 text-sm">
                {(uploadResult?.successfulUploads?.length ?? 0) > 0 && (
                  <div>
                    <p className="font-semibold text-green-700 mb-1">
                      Uploaded ({uploadResult?.successfulUploads?.length})
                    </p>
                    <ul className="list-disc list-inside text-slate-700 space-y-0.5">
                      {uploadResult?.successfulUploads?.map((inv) => (
                        <li key={inv.invoiceNo}>
                          {inv.invoiceNo}
                          {inv.itemsCount != null && (
                            <span className="text-slate-500"> — {inv.itemsCount} items{inv.totalAmount != null ? `, ₹${Number(inv.totalAmount).toLocaleString("en-IN")}` : ""}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {(uploadResult?.skippedUploads?.length ?? 0) > 0 && (
                  <div>
                    <p className="font-semibold text-amber-700 mb-1">
                      Already existed — skipped ({uploadResult?.skippedUploads?.length})
                    </p>
                    <ul className="list-disc list-inside text-slate-700 space-y-0.5">
                      {uploadResult?.skippedUploads?.map((inv) => (
                        <li key={inv.invoiceNo}>{inv.invoiceNo}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {(uploadResult?.failedUploads?.length ?? 0) > 0 && (
                  <div>
                    <p className="font-semibold text-red-700 mb-1">
                      Failed ({uploadResult?.failedUploads?.length})
                    </p>
                    <ul className="list-disc list-inside text-slate-700 space-y-0.5">
                      {uploadResult?.failedUploads?.map((inv, idx) => (
                        <li key={`${inv.invoiceNo}-${idx}`}>
                          {inv.invoiceNo}
                          <span className="text-red-600"> — {inv.error}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  if (rosSuccess) {
    return (
      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <Alert>
              <Check className="h-4 w-4" />
              <AlertDescription className="text-lg">
                ROS Receipt uploaded successfully!
              </AlertDescription>
            </Alert>
          </div>
        </div>
      </main>
    );
  }

  if (rosSuccess) {
    return (
      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <Alert>
              <Check className="h-4 w-4" />
              <AlertDescription className="text-lg">
                ROS Receipt uploaded successfully! Invoices and credit notes have been automatically cleared.
              </AlertDescription>
            </Alert>
          </div>
        </div>
      </main>
    );
  }

  if (creditSuccess) {
    return (
      <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <div className="max-w-2xl mx-auto">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <Alert>
              <Check className="h-4 w-4" />
              <AlertDescription className="text-lg">
                Credit Note uploaded successfully!
              </AlertDescription>
            </Alert>
          </div>
        </div>
      </main>
    );
  }

  const renderUploadInvoiceTab = () => (
    <div className="space-y-6">
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
        <div className="mb-6">
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 mb-2">
            <Upload className="h-5 w-5" />
            Upload Invoice
          </h2>
          <p className="text-slate-600">Upload a PDF invoice to update stock for {selectedDate}</p>
        </div>
        <div>
          {error && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-4">
            <Input type="file" accept="application/pdf" onChange={handleFileChange} />
            <div className="flex gap-2">
              <Button
                onClick={previewInvoice}
                disabled={isPreviewing || !file || loading}
                variant="outline"
                className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                <Eye className="h-4 w-4" />
                {isPreviewing ? "Previewing..." : "Preview Invoice"}
              </Button>
              <Button 
                onClick={handleUpload} 
                disabled={isUploading || !file || !previewData || loading}
                className="bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                {isUploading ? "Uploading..." : "Upload Invoice"}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {previewData && (
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-900 mb-2">Invoice Preview</h2>
            <p className="text-slate-600">
              {previewData.invoiceCount > 1 
                ? `Found ${previewData.invoiceCount} invoices in PDF` 
                : `Invoice ${previewData.invoiceNo} for ${previewData.invoiceDate}`
              }
            </p>
            {previewData.invoiceCount > 1 && (
              <p className="text-sm text-slate-500 mt-1">
                Total Amount: ₹{previewData.summary?.totalAmount?.toFixed(2) || previewData.totalAmount.toFixed(2)} | 
                Total Items: {previewData.summary?.totalItems || previewData.totalQty}
              </p>
            )}
          </div>
          
          {previewData.invoiceCount > 1 ? (
            // Multiple invoices view
            <div className="space-y-6">
              {previewData.allInvoices?.map((invoice, invoiceIndex) => (
                <div key={invoiceIndex} className="border rounded-lg p-4 bg-white">
                  <div className="mb-4">
                    <h3 className="text-lg font-semibold text-slate-900">
                      Invoice {invoiceIndex + 1}: {invoice.invoiceNo}
                    </h3>
                    <p className="text-sm text-slate-600">
                      Date: {invoice.invoiceDate} | Amount: ₹{invoice.totalAmount.toFixed(2)} | Items: {invoice.items.length}
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Sl No</TableHead>
                          <TableHead>Item Code</TableHead>
                          <TableHead>Item Name</TableHead>
                          <TableHead>HSN Code</TableHead>
                          <TableHead>Qty</TableHead>
                          <TableHead>Rate</TableHead>
                          <TableHead>Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {invoice.items.map((item, index) => (
                          <TableRow key={`${invoiceIndex}-${item.slNo}-${item.itemCode}-${index}`}>
                            <TableCell>{item.slNo}</TableCell>
                            <TableCell>{item.itemCode}</TableCell>
                            <TableCell>{item.itemName}</TableCell>
                            <TableCell>{item.hsnCode}</TableCell>
                            <TableCell>{item.qty}</TableCell>
                            <TableCell>₹{item.rate.toFixed(2)}</TableCell>
                            <TableCell>₹{item.total.toFixed(2)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            // Single invoice view (backward compatibility)
            <div>
              <div className="space-y-4">
                <div>
                  <p><strong>Store:</strong> {previewData.store}</p>
                  <p><strong>Total Quantity:</strong> {previewData.totalQty}</p>
                  <p><strong>Total Amount:</strong> ₹{previewData.totalAmount.toFixed(2)}</p>
                </div>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Sl No</TableHead>
                        <TableHead>Item Code</TableHead>
                        <TableHead>Item Name</TableHead>
                        <TableHead>HSN Code</TableHead>
                        <TableHead>Qty</TableHead>
                        <TableHead>Rate</TableHead>
                        <TableHead>Total</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {previewData.items.map((item, index) => (
                        <TableRow key={`${item.slNo}-${item.itemCode}-${index}`}>
                          <TableCell>{item.slNo}</TableCell>
                          <TableCell>{item.itemCode}</TableCell>
                          <TableCell>{item.itemName}</TableCell>
                          <TableCell>{item.hsnCode}</TableCell>
                          <TableCell>{item.qty}</TableCell>
                          <TableCell>₹{item.rate.toFixed(2)}</TableCell>
                          <TableCell>₹{item.total.toFixed(2)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderRosReceiptTab = () => (
    <div className="space-y-6">
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
        <div className="mb-6">
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 mb-2">
            <Receipt className="h-5 w-5" />
            Upload ROS Receipt
          </h2>
          <p className="text-slate-600">Upload a PDF ROS receipt for {selectedDate}</p>
        </div>
        <div>
          {rosError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{rosError}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-4">
            <Input type="file" accept="application/pdf" onChange={handleRosFileChange} />
            <div className="flex gap-2">
              <Button 
                onClick={handleRosPreview} 
                disabled={rosPreviewLoading || !rosFile || loading}
                variant="outline"
                className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                <Eye className="h-4 w-4 mr-2" />
                {rosPreviewLoading ? "Previewing..." : "Preview"}
              </Button>
              <Button 
                onClick={handleRosUpload} 
                disabled={rosUploading || !rosFile || loading}
                className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                {rosUploading ? "Uploading..." : "Upload ROS Receipt"}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {rosPreviewData && (
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-900 mb-2">ROS Receipt Preview</h2>
            <p className="text-slate-600">
              Receipt {rosPreviewData.receipt_number} for {rosPreviewData.receipt_date}
            </p>
          </div>
          <div>
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p><strong>Receipt Number:</strong> {rosPreviewData.receipt_number}</p>
                  <p><strong>Date:</strong> {rosPreviewData.receipt_date}</p>
                  <p><strong>Payment Method:</strong> {rosPreviewData.payment_method}</p>
                </div>
                <div>
                  <p><strong>Total Amount:</strong> ₹{rosPreviewData.total_amount?.toFixed(2) || '0.00'}</p>
                  <p><strong>Total Bills:</strong> {rosPreviewData.bills?.length || 0}</p>
                </div>
              </div>
              
              {rosPreviewData.bills && rosPreviewData.bills.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Doc Type</TableHead>
                        <TableHead>Bill Date</TableHead>
                        <TableHead>Bill Number</TableHead>
                        <TableHead>Amount</TableHead>
                        <TableHead>Dr/Cr</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rosPreviewData.bills.map((bill: any, index: number) => (
                        <TableRow key={`${rosPreviewData.receipt_number}-${bill.bill_number}-${index}`}>
                          <TableCell>
                            <span className={`px-2 py-1 rounded text-xs font-semibold ${
                              bill.doc_type === 'CN' ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'
                            }`}>
                              {bill.doc_type}
                            </span>
                          </TableCell>
                          <TableCell>{bill.bill_date}</TableCell>
                          <TableCell className="font-mono">{bill.bill_number}</TableCell>
                          <TableCell>₹{bill.amount?.toFixed(2) || '0.00'}</TableCell>
                          <TableCell>
                            <span className={`px-2 py-1 rounded text-xs font-semibold ${
                              bill.dr_cr === 'Cr' ? 'bg-green-100 text-green-800' : 'bg-orange-100 text-orange-800'
                            }`}>
                              {bill.dr_cr}
                            </span>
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
      )}
    </div>
  );

  const renderCreditNotesTab = () => (
    <div className="space-y-6">
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
        <div className="mb-6">
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 mb-2">
            <CreditCard className="h-5 w-5" />
            Upload Credit Note
          </h2>
          <p className="text-slate-600">Upload a PDF credit note for {selectedDate}</p>
        </div>
        <div>
          {creditError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{creditError}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-4">
            <Input type="file" accept="application/pdf" onChange={handleCreditFileChange} />
            <div className="flex gap-2">
              <Button 
                onClick={handleCreditNotePreview} 
                disabled={creditPreviewLoading || !creditFile || loading}
                variant="outline"
                className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                <Eye className="h-4 w-4 mr-2" />
                {creditPreviewLoading ? "Previewing..." : "Preview"}
              </Button>
              <Button 
                onClick={handleCreditNoteUpload} 
                disabled={creditUploading || !creditFile || loading}
                className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                {creditUploading ? "Uploading..." : "Upload Credit Note"}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {creditPreviewData && creditPreviewData.success && (
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-900 mb-2">Credit Note Preview</h2>
            <p className="text-slate-600">
              Found {creditPreviewData.totalCreditNotes || creditPreviewData.creditNotes?.length || 0} credit note(s)
            </p>
          </div>
          <div>
            <div className="space-y-6">
              {Object.entries(
                (creditPreviewData.creditNotes || []).reduce((acc, cn) => {
                  const key = cn.creditNoteNumber || `cn-${cn.index}`;
                  (acc[key] = acc[key] || []).push(cn);
                  return acc;
                }, {} as Record<string, CreditNoteData[]>)
              ).map(([cnNumber, entries]) => {
                const head = entries[0];
                const docNet = head.docTotals?.netValue ?? entries.reduce((s, e) => s + (e.totals?.grossValue || 0), 0);
                const docItems = head.docTotals?.grossQty ?? entries.reduce((s, e) => s + (e.totalItems || 0), 0);
                return (
                  <div key={cnNumber} className="border rounded-lg p-4">
                    {/* Credit note header: CN date + receiver + doc totals */}
                    <div className="mb-4 pb-4 border-b">
                      <h3 className="font-semibold">Credit Note #{head.creditNoteNumber}</h3>
                      <p className="text-sm text-muted-foreground">Credit Note Date: {head.date || 'N/A'}</p>
                      <p className="text-sm text-muted-foreground">Receiver: {head.receiver?.name || 'Unknown'}</p>
                      {head.receiver?.gstin && <p className="text-sm text-muted-foreground">GSTIN: {head.receiver.gstin}</p>}
                      {head.receiver?.address && <p className="text-sm text-muted-foreground">Address: {head.receiver.address}</p>}
                      <div className="flex flex-wrap gap-4 mt-2 text-sm">
                        <span className="font-medium">Net Value: ₹{Number(docNet || 0).toFixed(2)}</span>
                        <span className="text-muted-foreground">Total Items: {docItems}</span>
                        {head.docTotals?.grossTotal != null && <span className="text-muted-foreground">Gross: ₹{Number(head.docTotals.grossTotal).toFixed(2)}</span>}
                      </div>
                    </div>

                    {/* One section per return-date split */}
                    <div className="space-y-4">
                      {entries.map((creditNote: CreditNoteData, index: number) => {
                        const splitValue = creditNote.totals?.grossValue ?? creditNote.items?.reduce((s: number, i: any) => s + (i.total || 0), 0) ?? 0;
                        const typeColor = creditNote.type === 'GRM' ? 'bg-red-100 text-red-800'
                          : creditNote.type === 'GVN' ? 'bg-orange-100 text-orange-800'
                          : 'bg-gray-100 text-gray-800';
                        return (
                          <div key={`${creditNote.creditNoteNumber}-${creditNote.returnDate}-${index}`} className="border rounded-lg p-4 bg-slate-50/50">
                            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
                              <span className="font-medium">Return Date: {creditNote.returnDate || creditNote.date || 'N/A'}</span>
                              <Badge className={`${typeColor} border-0`} variant="secondary">{creditNote.type || 'EXTRA'}</Badge>
                              <Badge className="bg-blue-100 text-blue-800 border-0" variant="secondary">{creditNote.reason || 'N/A'}</Badge>
                              <span className="text-sm text-muted-foreground">Items: {creditNote.totalItems}</span>
                              <span className="text-sm font-medium">Net Value: ₹{Number(splitValue || 0).toFixed(2)}</span>
                            </div>
                            <div className="overflow-x-auto">
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Item Code</TableHead>
                                    <TableHead>Description</TableHead>
                                    <TableHead>HSN</TableHead>
                                    <TableHead>Qty</TableHead>
                                    <TableHead>Rate</TableHead>
                                    <TableHead>Total</TableHead>
                                    <TableHead>Type</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {creditNote.items?.map((item: CreditNoteItem & { type?: string }, itemIndex: number) => {
                                    const itemType = item.type || creditNote.type || 'EXTRA';
                                    const itemTypeColor = itemType === 'GRM' ? 'bg-red-100 text-red-800'
                                      : itemType === 'GVN' ? 'bg-green-100 text-green-800'
                                      : 'bg-gray-100 text-gray-800';
                                    return (
                                      <TableRow key={`${creditNote.creditNoteNumber}-${item.itemCode}-${itemIndex}`}>
                                        <TableCell className="font-mono">{item.itemCode}</TableCell>
                                        <TableCell>{item.description}</TableCell>
                                        <TableCell>{item.hsnCode}</TableCell>
                                        <TableCell>{item.quantity}</TableCell>
                                        <TableCell>₹{item.rate?.toFixed(2) || '0.00'}</TableCell>
                                        <TableCell>₹{item.total?.toFixed(2) || '0.00'}</TableCell>
                                        <TableCell>
                                          <span className={`px-2 py-1 rounded text-xs font-semibold ${itemTypeColor}`}>
                                            {itemType} ({item.rtd ?? 0}%)
                                          </span>
                                        </TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <main className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
      {/* Page Header */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6 mb-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Upload</h1>
              <p className="text-slate-600 text-sm sm:text-base">Upload invoices, ROS receipts, and credit notes</p>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto space-y-6">
        {/* Tab Navigation */}
        <div className="flex space-x-1 mb-4 sm:mb-6 bg-slate-100 p-1 rounded-lg w-fit">
          <Button
            variant={activeTab === 'invoice' ? 'default' : 'ghost'}
            onClick={() => setActiveTab('invoice')}
            className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
          >
            <FileText className="h-4 w-4" />
            Upload Invoice
          </Button>
          <Button
            variant={activeTab === 'ros-receipt' ? 'default' : 'ghost'}
            onClick={() => setActiveTab('ros-receipt')}
            className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
          >
            <Receipt className="h-4 w-4" />
            ROS Receipt
          </Button>
          <Button
            variant={activeTab === 'credit-notes' ? 'default' : 'ghost'}
            onClick={() => setActiveTab('credit-notes')}
            className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
          >
            <CreditCard className="h-4 w-4" />
            Credit Notes
          </Button>
        </div>

        {/* Tab Content */}
        {activeTab === 'invoice' && renderUploadInvoiceTab()}
        {activeTab === 'ros-receipt' && renderRosReceiptTab()}
        {activeTab === 'credit-notes' && renderCreditNotesTab()}
      </div>
    </main>
  );
}