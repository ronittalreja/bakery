"use client";

import { useState, useEffect, useCallback } from "react";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Calendar, TrendingUp, Activity, FileText, AlertTriangle } from "lucide-react";
import { istToday } from "@/lib/businessDates";
import { formatDisplayDate } from "@/lib/dateUtils";

interface ReturnsInsiderAnalysisProps {
  storeId: number;
}

export function ReturnsInsiderAnalysis({ storeId }: ReturnsInsiderAnalysisProps) {
  const [insiderDate, setInsiderDate] = useState(istToday());
  const [grmAvailableItems, setGrmAvailableItems] = useState<any[]>([]);
  const [grmProcessedItems, setGrmProcessedItems] = useState<any[]>([]);
  const [insiderLoading, setInsiderLoading] = useState(false);
  const [insiderError, setInsiderError] = useState("");

  const fetchInsiderAnalysis = useCallback(async () => {
    setInsiderLoading(true);
    setInsiderError("");

    try {
      const token = localStorage.getItem("token") || sessionStorage.getItem("authToken");
      if (!token) {
        throw new Error("No authentication token found");
      }

      // Fetch all items that expire on this date (available items)
      const availableResponse = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/returns/items-by-expiry/${insiderDate}?store_id=${storeId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });

      // Fetch processed GRM items that had expiry date = insiderDate (regardless of when processed)
      const processedResponse = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/returns/processed-by-expiry/${insiderDate}?store_id=${storeId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });

      if (!availableResponse.ok || !processedResponse.ok) {
        throw new Error(`Failed to fetch data: Available: ${availableResponse.status}, Processed: ${processedResponse.status}`);
      }

      const availableData = await availableResponse.json();
      const processedData = await processedResponse.json();

      let availableGrouped: any[] = [];
      let processedGrouped: any[] = [];

      if (availableData.success) {
        const availableItems = availableData.items || [];
        availableGrouped = Object.values(
          availableItems.reduce((acc: any, item: any) => {
            const key = item.productName;
            if (acc[key]) {
              acc[key].availableQuantity += item.availableQuantity;
              acc[key].batchQuantity += item.batchQuantity;
            } else {
              acc[key] = { ...item };
            }
            return acc;
          }, {})
        );
      }

      if (processedData.success) {
        const processedItems = processedData.grm || [];
        processedGrouped = Object.values(
          processedItems.reduce((acc: any, item: any) => {
            const key = item.productName;
            if (acc[key]) {
              acc[key].quantity += item.quantity;
              acc[key].lossAmount += item.lossAmount;
            } else {
              acc[key] = { ...item };
            }
            return acc;
          }, {})
        );
      }

      const processedWithRemaining = processedGrouped.map((processedItem: any) => {
        const availableItem = availableGrouped.find((avail: any) => avail.productName === processedItem.productName);
        const availableQty = availableItem ? availableItem.availableQuantity : 0;
        const processedQty = processedItem.quantity;
        const remainingQty = Math.max(0, availableQty - processedQty);
        return {
          ...processedItem,
          remainingQuantity: remainingQty
        };
      });

      setGrmAvailableItems(availableGrouped);
      setGrmProcessedItems(processedWithRemaining);

    } catch (err: any) {
      setInsiderError(err.message || "Failed to load insider analysis");
      setGrmAvailableItems([]);
      setGrmProcessedItems([]);
    } finally {
      setInsiderLoading(false);
    }
  }, [insiderDate, storeId]);

  useEffect(() => {
    fetchInsiderAnalysis();
  }, [fetchInsiderAnalysis]);

  const getProcessingEfficiency = () => {
    const availableCount = grmAvailableItems.length;
    const processedCount = grmProcessedItems.length;
    if (availableCount === 0) return 0;
    return Math.round((processedCount / availableCount) * 100);
  };

  const getQuantityEfficiency = () => {
    const availableQty = grmAvailableItems.reduce((sum: number, item: any) => sum + (item.availableQuantity || 0), 0);
    const processedQty = grmProcessedItems.reduce((sum: number, item: any) => sum + (item.quantity || 0), 0);
    if (availableQty === 0) return 0;
    return Math.round((processedQty / availableQty) * 100);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Date Selector */}
      <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
        <div className="p-4 sm:p-6 border-b border-slate-200">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Calendar className="h-5 w-5" />
            Expiry Date Analysis
          </h2>
          <p className="text-slate-600 mt-1 text-sm">Select an expiry date to compare available vs processed items</p>
        </div>
        <div className="p-4 sm:p-6">
          <Input
            type="date"
            value={insiderDate}
            onChange={(e) => setInsiderDate(e.target.value)}
            className="w-full sm:w-fit bg-white border-slate-300 focus:border-slate-500"
          />
        </div>
      </div>

      {insiderError && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{insiderError}</AlertDescription>
        </Alert>
      )}

      {/* Key Metrics */}
      {!insiderLoading && (grmAvailableItems.length > 0 || grmProcessedItems.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-medium text-slate-600">Processing Efficiency</h3>
              <TrendingUp className="h-4 w-4 text-slate-400" />
            </div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">{getProcessingEfficiency()}%</div>
            <p className="text-xs text-slate-500 mt-1">
              {grmProcessedItems.length} of {grmAvailableItems.length} items processed
            </p>
          </div>

          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-medium text-slate-600">Quantity Efficiency</h3>
              <Activity className="h-4 w-4 text-slate-400" />
            </div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">{getQuantityEfficiency()}%</div>
            <p className="text-xs text-slate-500 mt-1">
              {grmProcessedItems.reduce((sum: number, item: any) => sum + (item.quantity || 0), 0)} of {grmAvailableItems.reduce((sum: number, item: any) => sum + (item.availableQuantity || 0), 0)} qty processed
            </p>
          </div>

          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-medium text-slate-600">Total Loss Value</h3>
              <FileText className="h-4 w-4 text-slate-400" />
            </div>
            <div className="text-xl sm:text-2xl font-bold text-slate-900">
              ₹{grmProcessedItems.reduce((sum: number, item: any) => sum + (item.lossAmount || 0), 0).toFixed(2)}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Total processed loss amount
            </p>
          </div>
        </div>
      )}

      {insiderLoading ? (
        <div className="text-center py-8">
          <p className="text-slate-600">Loading analysis...</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          {/* Available Items */}
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
            <div className="p-4 sm:p-6 border-b border-slate-200">
              <h2 className="text-lg font-bold text-slate-900">Available for Return ({grmAvailableItems.length})</h2>
              <p className="text-slate-600 mt-1 text-sm">Items expiring on {formatDisplayDate(insiderDate)} that were available for return</p>
            </div>
            <div className="p-4 sm:p-6">
              {grmAvailableItems.length === 0 ? (
                <p className="text-slate-600 text-center py-4">No items available for return on this date</p>
              ) : (
                <div className="space-y-3 max-h-96 overflow-y-auto">
                  {grmAvailableItems.map((item: any, index: number) => (
                    <div key={index} className="flex items-center justify-between p-3 bg-white border border-slate-200 rounded-lg">
                      <div className="flex-1">
                        <h4 className="font-medium text-sm text-slate-900">{item.productName}</h4>
                        <p className="text-xs text-slate-600">Available: {item.availableQuantity}</p>
                        <p className="text-xs text-slate-600">Total Qty: {item.batchQuantity}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-medium text-slate-900">₹{item.invoicePrice}</p>
                        <p className="text-xs text-slate-600">Unit Price</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Processed Items */}
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
            <div className="p-4 sm:p-6 border-b border-slate-200">
              <h2 className="text-lg font-bold text-slate-900">Actually Processed ({grmProcessedItems.length})</h2>
              <p className="text-slate-600 mt-1 text-sm">Items with expiry date {formatDisplayDate(insiderDate)} that were processed for GRM return</p>
            </div>
            <div className="p-4 sm:p-6">
              {grmProcessedItems.length === 0 ? (
                <p className="text-slate-600 text-center py-4">No items with this expiry date were processed</p>
              ) : (
                <div className="space-y-3 max-h-96 overflow-y-auto">
                  {grmProcessedItems.map((item: any, index: number) => (
                    <div key={index} className="flex items-center justify-between p-3 bg-white border border-slate-200 rounded-lg">
                      <div className="flex-1">
                        <h4 className="font-medium text-sm text-slate-900">{item.productName}</h4>
                        <p className="text-xs text-slate-600">Processed Qty: {item.quantity}</p>
                        <p className="text-xs text-slate-600">Remaining to Process: {item.remainingQuantity || 0}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-medium text-slate-900">₹{(item.lossAmount || 0).toFixed(2)}</p>
                        <p className="text-xs text-slate-600">Loss Amount</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Detailed Comparison Summary */}
      {!insiderLoading && (grmAvailableItems.length > 0 || grmProcessedItems.length > 0) && (
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
          <div className="p-4 sm:p-6 border-b border-slate-200">
            <h2 className="text-lg font-bold text-slate-900">Expiry Date Analysis for {formatDisplayDate(insiderDate)}</h2>
          </div>
          <div className="p-4 sm:p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <h4 className="font-semibold text-lg">Available Items</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Total Items:</span>
                    <span className="font-medium">{grmAvailableItems.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Total Available Quantity:</span>
                    <span className="font-medium">{grmAvailableItems.reduce((sum: number, item: any) => sum + (item.availableQuantity || 0), 0)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Potential Loss Value:</span>
                    <span className="font-medium">₹{grmAvailableItems.reduce((sum: number, item: any) => sum + ((item.invoicePrice || 0) * (item.availableQuantity || 0)), 0).toFixed(2)}</span>
                  </div>
                </div>
              </div>
              <div className="space-y-4">
                <h4 className="font-semibold text-lg">Processed Items</h4>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Total Items:</span>
                    <span className="font-medium">{grmProcessedItems.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Total Processed Quantity:</span>
                    <span className="font-medium">{grmProcessedItems.reduce((sum: number, item: any) => sum + (item.quantity || 0), 0)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Actual Loss Value:</span>
                    <span className="font-medium">₹{grmProcessedItems.reduce((sum: number, item: any) => sum + (item.lossAmount || 0), 0).toFixed(2)}</span>
                  </div>
                </div>
              </div>
            </div>

            {grmAvailableItems.length > 0 && (
              <div className="mt-6 p-4 bg-slate-100 rounded-lg">
                <h5 className="font-semibold mb-2 text-slate-900">Efficiency Insights</h5>
                <div className="text-sm text-slate-600 space-y-1">
                  <p>• Processing Rate: {getProcessingEfficiency()}% of available items were processed</p>
                  <p>• Quantity Utilization: {getQuantityEfficiency()}% of available quantity was processed</p>
                  <p>• {grmAvailableItems.length - grmProcessedItems.length} items remained unprocessed</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
