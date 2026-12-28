"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Plus, Minus, ShoppingCart, ArrowLeft, Package, Search, Pencil, Trash2,
  History, CalendarDays, AlertCircle, CheckCircle2, Banknote, Wifi, UtensilsCrossed,
  Bike, Store, ReceiptText,
} from "lucide-react";
import { useSaleContext } from "@/contexts/SaleContext";
import { istToday } from "@/lib/businessDates";
import { formatDate, formatTime } from "@/lib/dateUtils";
import { SegmentedSwitch } from "@/components/ui/segmented-switch";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
const PAYMENT_TYPES = [
  { value: "cash", label: "CASH", icon: Banknote, color: "bg-green-100 text-green-800 border-green-300" },
  { value: "online", label: "ONLINE", icon: Wifi, color: "bg-blue-100 text-blue-800 border-blue-300" },
  { value: "zomato", label: "ZOMATO", icon: UtensilsCrossed, color: "bg-red-100 text-red-800 border-red-300" },
  { value: "swiggy", label: "SWIGGY", icon: Bike, color: "bg-orange-100 text-orange-800 border-orange-300" },
];
const CUSTOMER_TYPES = [
  { value: "walk-in", label: "Walk-in", icon: Store },
  { value: "delivery", label: "Delivery", icon: Bike },
];

interface ExtraProduct {
  id: number;
  name: string;
  cost: number;
  mrp: number;
  stock_qty: number;
  image_url?: string | null;
  last_stock_date?: string | null;
  last_stock_qty?: number;
}
interface CartLine { product: ExtraProduct; quantity: number }
interface StockEntry {
  id: number; product_id: number; name: string; quantity: number;
  unit_cost: number; sale_price: number; stock_date: string;
  note?: string | null; created_by?: string | null; created_at: string;
}
interface ExtraSale {
  id: number; sale_date: string; payment_type: string; customer_type: string;
  discount: number; gross_total: number; net_total: number; items_count: number;
  staff_id?: string | null;
  items: { product_id: number; name: string; quantity: number; unit_price: number; total_price: number }[];
}

type MainTab = "sale" | "manage";
type SaleView = "products" | "cart" | "success";
type ManageView = "list" | "add-stock" | "history";

export function ExtraProductsPage({}: { onBack: () => void }) {
  const { setRefreshSales } = useSaleContext();
  const storeId = typeof window !== "undefined"
    ? parseInt(localStorage.getItem("selectedStoreId") || "0")
    : 0;

  const [mainTab, setMainTab] = useState<MainTab>("sale");
  const [error, setError] = useState("");
  const [products, setProducts] = useState<ExtraProduct[]>([]);
  const [loading, setLoading] = useState(false);

  // ---- Record sale state ----
  const [saleView, setSaleView] = useState<SaleView>("products");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [search, setSearch] = useState("");
  const [paymentType, setPaymentType] = useState("cash");
  const [customerType, setCustomerType] = useState<"walk-in" | "delivery">("walk-in");
  const [discount, setDiscount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [saleResult, setSaleResult] = useState<any>(null);
  const [saleHistoryOpen, setSaleHistoryOpen] = useState(false);
  const [saleHistory, setSaleHistory] = useState<ExtraSale[]>([]);
  const [saleHistorySummary, setSaleHistorySummary] = useState<any>(null);
  const [saleHistoryLoading, setSaleHistoryLoading] = useState(false);

  // ---- Manage state ----
  const [manageView, setManageView] = useState<ManageView>("list");
  const [stockDate, setStockDate] = useState(istToday());
  const [stockQty, setStockQty] = useState<Record<number, number>>({});
  const [savingStock, setSavingStock] = useState(false);
  const [history, setHistory] = useState<StockEntry[]>([]);
  const [productModal, setProductModal] = useState<null | { mode: "create" | "edit"; product?: ExtraProduct }>(null);
  const [form, setForm] = useState({ name: "", cost: "", mrp: "", stock_qty: "" });
  const [savingProduct, setSavingProduct] = useState(false);

  const apiFetch = useCallback(async (path: string, options: RequestInit = {}) => {
    const token = sessionStorage.getItem("token");
    const res = await fetch(`${API}/api/extra-products${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }, []);

  const loadProducts = useCallback(async () => {
    try {
      setLoading(true);
      const data = await apiFetch(`/products?store_id=${storeId}`);
      setProducts(data.products || []);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [apiFetch, storeId]);

  useEffect(() => { loadProducts(); }, [loadProducts]);

  // ---------- Cart helpers ----------
  const cartQty = (id: number) => cart.find(c => c.product.id === id)?.quantity || 0;
  const setCartQty = (p: ExtraProduct, qty: number) => {
    setCart(prev => {
      const next = prev.filter(c => c.product.id !== p.id);
      if (qty > 0) next.push({ product: p, quantity: Math.min(qty, p.stock_qty) });
      return next;
    });
  };
  const cartCount = cart.reduce((a, c) => a + c.quantity, 0);
  const cartSubtotal = cart.reduce((a, c) => a + c.product.mrp * c.quantity, 0);
  const discountNum = Math.min(Math.max(0, parseFloat(discount) || 0), cartSubtotal);
  const netTotal = Math.max(0, cartSubtotal - discountNum);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(p => p.name.toLowerCase().includes(q));
  }, [products, search]);

  const submitSale = async () => {
    if (!cart.length) return;
    try {
      setSubmitting(true);
      setError("");
      const data = await apiFetch("/sales", {
        method: "POST",
        body: JSON.stringify({
          store_id: storeId,
          sale_date: new Date().toISOString(),
          payment_type: paymentType,
          customer_type: customerType,
          discount: discountNum,
          items: cart.map(c => ({ product_id: c.product.id, quantity: c.quantity })),
        }),
      });
      setSaleResult(data);
      setSaleView("success");
      setCart([]);
      setDiscount("");
      setRefreshSales(() => () => {});
      loadProducts();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  // ---------- Manage helpers ----------
  const openProductModal = (mode: "create" | "edit", product?: ExtraProduct) => {
    setForm({
      name: product?.name || "",
      cost: product ? String(product.cost) : "",
      mrp: product ? String(product.mrp) : "",
      stock_qty: product ? String(product.stock_qty) : "",
    });
    setProductModal({ mode, product });
  };

  const saveProduct = async () => {
    if (savingProduct) return;
    if (!form.name.trim() || form.mrp === "" || isNaN(Number(form.mrp))) {
      setError("Name and MRP are required");
      return;
    }
    try {
      setSavingProduct(true);
      const payload: any = {
        store_id: storeId,
        name: form.name.trim(),
        cost: parseFloat(form.cost) || 0,
        mrp: parseFloat(form.mrp) || 0,
      };
      if (productModal?.mode === "edit" && form.stock_qty !== "") {
        payload.stock_qty = parseInt(form.stock_qty) || 0;
      }
      await apiFetch(productModal?.mode === "edit" ? `/products/${productModal.product!.id}` : "/products", {
        method: productModal?.mode === "edit" ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setProductModal(null);
      loadProducts();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingProduct(false);
    }
  };

  const deleteProduct = async (p: ExtraProduct) => {
    if (!confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
    try {
      await apiFetch(`/products/${p.id}?store_id=${storeId}`, { method: "DELETE" });
      loadProducts();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const saveStock = async () => {
    const items = Object.entries(stockQty)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => ({ product_id: Number(product_id), quantity }));
    if (!items.length) { setError("Enter quantity for at least one product"); return; }
    try {
      setSavingStock(true);
      await apiFetch("/stock", {
        method: "POST",
        body: JSON.stringify({ store_id: storeId, stock_date: stockDate, items }),
      });
      setStockQty({});
      setManageView("list");
      loadProducts();
      loadHistory();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingStock(false);
    }
  };

  const loadHistory = useCallback(async () => {
    try {
      const perProduct = await Promise.all(
        products.slice(0, 50).map(p =>
          apiFetch(`/products/${p.id}/history?store_id=${storeId}`)
            .then(d => (d.history || []).map((h: any) => ({ ...h })))
            .catch(() => [])
        )
      );
      const all = perProduct.flat().sort((a: any, b: any) =>
        String(b.stock_date).localeCompare(String(a.stock_date)) || b.id - a.id
      );
      setHistory(all.slice(0, 200));
    } catch { /* ignore */ }
  }, [apiFetch, products, storeId]);

  useEffect(() => {
    if (manageView === "history" && products.length) loadHistory();
  }, [manageView, products.length, loadHistory]);

  const loadSaleHistory = useCallback(async () => {
    try {
      setSaleHistoryLoading(true);
      const data = await apiFetch(`/sales?date=${istToday()}&store_id=${storeId}`);
      setSaleHistory(data.data || []);
      setSaleHistorySummary(data.summary || null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaleHistoryLoading(false);
    }
  }, [apiFetch, storeId]);

  const openSaleHistory = () => {
    setSaleHistoryOpen(true);
    loadSaleHistory();
  };

  // ---------- Render helpers ----------
  // Stock history grouped one card per stock_date (entries already sorted desc)
  const historyByDate = useMemo(() => {
    const map = new Map<string, StockEntry[]>();
    for (const h of history) {
      const d = String(h.stock_date).slice(0, 10);
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(h);
    }
    return [...map.entries()];
  }, [history]);

  const marginPct = parseFloat(form.mrp) > 0 && parseFloat(form.cost) >= 0
    ? ((parseFloat(form.mrp) - parseFloat(form.cost)) / parseFloat(form.mrp)) * 100
    : null;
  const profit = parseFloat(form.mrp) - (parseFloat(form.cost) || 0);
  const hasCost = form.cost !== "" && !isNaN(parseFloat(form.cost));

  const stockValueFor = (p: ExtraProduct) => (stockQty[p.id] || 0) * (Number(p.cost) || 0);

  const extraStockValue = products.reduce((s, p) => s + (Number(p.stock_qty) || 0) * (Number(p.cost) || 0), 0);
  const extraExpectedRevenue = products.reduce((s, p) => s + (Number(p.stock_qty) || 0) * (Number(p.mrp) || 0), 0);

  return (
    <main className="max-w-5xl mx-auto px-3 sm:px-4 py-4 sm:py-6 pb-28">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Package className="h-6 w-6 text-pink-600" />
            Extra Products
          </h1>
          <p className="text-slate-500 text-sm">Sell & manage products outside the regular catalog</p>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="flex justify-between items-center">
            {error}
            <button onClick={() => setError("")} className="ml-2 font-bold">×</button>
          </AlertDescription>
        </Alert>
      )}

      {/* Big visible tab slider */}
      <SegmentedSwitch
        className="mb-6"
        accentClassName="text-pink-700"
        value={mainTab}
        onChange={(v) => setMainTab(v as MainTab)}
        options={[
          { value: "sale", label: "RECORD SALE", icon: ShoppingCart },
          { value: "manage", label: "MANAGE PRODUCTS", icon: Package },
        ]}
      />

      {/* ============ RECORD SALE ============ */}
      {mainTab === "sale" && (
        <>
          {saleView === "success" ? (
            <Card className="border-green-300 bg-green-50">
              <CardContent className="py-10 text-center">
                <CheckCircle2 className="h-14 w-14 text-green-600 mx-auto mb-3" />
                <h2 className="text-xl font-bold text-green-800">Sale Recorded</h2>
                <p className="text-green-700 mt-1">
                  Net total: <b>₹{Number(saleResult?.net_total || 0).toLocaleString()}</b>
                  {saleResult?.discount ? ` (discount ₹${Number(saleResult.discount).toLocaleString()})` : ""}
                </p>
                <Button className="mt-5" onClick={() => { setSaleView("products"); setSaleResult(null); }}>
                  Record Another Sale
                </Button>
              </CardContent>
            </Card>
          ) : saleView === "cart" ? (
            /* ---- CART ---- */
            <div className="space-y-4">
              <Button variant="outline" onClick={() => setSaleView("products")} className="mb-1">
                <ArrowLeft className="h-4 w-4 mr-2" /> Back to Products
              </Button>

              <Card>
                <CardContent className="p-4 space-y-3">
                  {cart.map(c => (
                    <div key={c.product.id} className="flex items-center justify-between gap-3 py-2 border-b last:border-0">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{c.product.name}</div>
                        <div className="text-sm text-slate-500">₹{c.product.mrp} × {c.quantity}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button size="icon" variant="outline" className="h-8 w-8" onClick={() => setCartQty(c.product, c.quantity - 1)}>
                          <Minus className="h-4 w-4" />
                        </Button>
                        <span className="w-8 text-center font-bold">{c.quantity}</span>
                        <Button size="icon" variant="outline" className="h-8 w-8" disabled={c.quantity >= c.product.stock_qty}
                          onClick={() => setCartQty(c.product, c.quantity + 1)}>
                          <Plus className="h-4 w-4" />
                        </Button>
                        <span className="w-20 text-right font-semibold">₹{(c.product.mrp * c.quantity).toLocaleString()}</span>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-4 space-y-4">
                  <div>
                    <Label className="text-sm">Customer Type</Label>
                    <div className="grid grid-cols-2 gap-2 mt-1.5">
                      {CUSTOMER_TYPES.map(t => (
                        <button key={t.value} onClick={() => setCustomerType(t.value as any)}
                          className={`flex items-center justify-center gap-2 py-2.5 rounded-lg border font-semibold text-sm transition ${
                            customerType === t.value ? "bg-pink-600 text-white border-pink-600" : "bg-white text-slate-600 border-slate-300"
                          }`}>
                          <t.icon className="h-4 w-4" />{t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <Label className="text-sm">Payment Type</Label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1.5">
                      {PAYMENT_TYPES.map(p => (
                        <button key={p.value} onClick={() => {
                          setPaymentType(p.value)
                          // preset customer type: cash/online → walk-in, zomato/swiggy → delivery
                          setCustomerType(p.value === "zomato" || p.value === "swiggy" ? "delivery" : "walk-in")
                        }}
                          className={`flex items-center justify-center gap-1.5 py-2.5 rounded-lg border font-bold text-xs sm:text-sm transition ${
                            paymentType === p.value ? p.color + " ring-2 ring-offset-1" : "bg-white text-slate-600 border-slate-300"
                          }`}>
                          <p.icon className="h-4 w-4" />{p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3.5 space-y-3">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm font-bold text-amber-800">Discount (₹)</Label>
                      {discountNum > 0 && (
                        <span className="text-xs font-bold text-green-700 bg-green-100 rounded-full px-2 py-0.5">
                          You save ₹{discountNum.toLocaleString()}
                        </span>
                      )}
                    </div>
                    <Input type="number" min="0" value={discount} onChange={e => setDiscount(e.target.value)} placeholder="0" className="bg-white border-amber-300 font-semibold" />
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-slate-600">Subtotal</span>
                      <span className="font-semibold">₹{cartSubtotal.toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="flex justify-between items-center pt-3 border-t-2 border-slate-200">
                    <span className="text-sm font-medium text-slate-600">Net Total</span>
                    <span className="text-2xl font-bold text-pink-700">₹{netTotal.toLocaleString()}</span>
                  </div>

                  <Button className="w-full h-12 text-base font-bold bg-pink-600 hover:bg-pink-700" onClick={submitSale} disabled={submitting}>
                    {submitting ? "Submitting…" : "SUBMIT SALE"}
                  </Button>
                </CardContent>
              </Card>
            </div>
          ) : (
            /* ---- PRODUCTS ---- */
            <div className="space-y-3">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search extra products…" className="pl-9" />
                </div>
                <Button variant="outline" onClick={openSaleHistory} className="shrink-0 font-bold">
                  <ReceiptText className="h-4 w-4 mr-1" /> SALE HISTORY
                </Button>
              </div>

              {loading ? (
                <div className="text-center py-10 text-slate-500">Loading…</div>
              ) : filteredProducts.length === 0 ? (
                <Card><CardContent className="py-10 text-center text-slate-500">
                  {products.length === 0 ? "No extra products yet — add them in MANAGE PRODUCTS." : "No products match your search."}
                </CardContent></Card>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {filteredProducts.map(p => {
                    const qty = cartQty(p.id);
                    const out = p.stock_qty <= 0;
                    return (
                      <Card key={p.id} className={`overflow-hidden ${out ? "opacity-50" : ""}`}>
                        <div className="h-20 bg-gradient-to-br from-pink-100 to-rose-100 flex items-center justify-center text-3xl">
                          {p.image_url ? <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" /> : "📦"}
                        </div>
                        <CardContent className="p-2.5">
                          <div className="font-semibold text-sm leading-tight truncate">{p.name}</div>
                          <div className="flex items-center justify-between mt-1">
                            <span className="font-bold text-pink-700">₹{p.mrp}</span>
                            <Badge variant={out ? "destructive" : "secondary"} className="text-[10px]">{out ? "Out" : `${p.stock_qty} left`}</Badge>
                          </div>
                          <div className="flex items-center justify-between mt-2">
                            <Button size="icon" variant="outline" className="h-8 w-8" disabled={out || qty <= 0} onClick={() => setCartQty(p, qty - 1)}>
                              <Minus className="h-4 w-4" />
                            </Button>
                            <span className="font-bold w-8 text-center">{qty}</span>
                            <Button size="icon" variant="outline" className="h-8 w-8" disabled={out || qty >= p.stock_qty} onClick={() => setCartQty(p, qty + 1)}>
                              <Plus className="h-4 w-4" />
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Bottom fixed cart bar */}
          {saleView === "products" && cartCount > 0 && (
            <div className="fixed bottom-0 inset-x-0 z-40 p-3 bg-white/95 backdrop-blur border-t shadow-[0_-4px_16px_rgba(0,0,0,0.1)]">
              <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
                <div className="text-sm">
                  <span className="font-bold text-pink-700">{cartCount}</span> item{cartCount !== 1 ? "s" : ""} · ₹{cartSubtotal.toLocaleString()}
                </div>
                <Button className="bg-pink-600 hover:bg-pink-700 font-bold" onClick={() => setSaleView("cart")}>
                  <ShoppingCart className="h-4 w-4 mr-2" /> GO TO CART
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* ============ MANAGE PRODUCTS ============ */}
      {mainTab === "manage" && (
        <div className="space-y-4">
          {manageView === "list" && (
            <>
              {/* 3 stat cards — one line on mobile too */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-3 text-center">
                  <div className="text-lg font-bold text-slate-900">{products.length}</div>
                  <div className="text-[10px] text-slate-500 uppercase">Total Products</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-3 text-center">
                  <div className="text-sm font-bold text-slate-900">₹{extraStockValue.toLocaleString()}</div>
                  <div className="text-[10px] text-slate-500 uppercase">Stock Value</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-3 text-center">
                  <div className="text-sm font-bold text-green-700">₹{extraExpectedRevenue.toLocaleString()}</div>
                  <div className="text-[10px] text-slate-500 uppercase">Expected Revenue</div>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Button onClick={() => openProductModal("create")} className="bg-pink-600 hover:bg-pink-700 font-bold">
                  <Plus className="h-4 w-4 mr-1" /> CREATE NEW PRODUCT
                </Button>
                <Button variant="outline" onClick={() => { setManageView("add-stock"); setStockQty({}); }} className="font-bold">
                  <Plus className="h-4 w-4 mr-1" /> ADD STOCK
                </Button>
                <Button variant="outline" onClick={() => setManageView("history")} className="font-bold">
                  <History className="h-4 w-4 mr-1" /> STOCK HISTORY
                </Button>
              </div>

              {loading ? (
                <div className="text-center py-10 text-slate-500">Loading…</div>
              ) : products.length === 0 ? (
                <Card><CardContent className="py-10 text-center text-slate-500">No products yet — create your first one.</CardContent></Card>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {products.map(p => (
                    <Card key={p.id}>
                      <CardContent className="p-3 flex items-center gap-3">
                        <div className="h-14 w-14 rounded-lg bg-gradient-to-br from-pink-100 to-rose-100 flex items-center justify-center text-2xl shrink-0 overflow-hidden">
                          {p.image_url ? <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" /> : "📦"}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold truncate">{p.name}</div>
                          <div className="text-sm text-slate-600">MRP ₹{p.mrp} · Cost ₹{p.cost}</div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            Stock: <b>{p.stock_qty}</b>
                            {p.last_stock_date && <> · Last add: {String(p.last_stock_date).slice(0, 10)} (+{p.last_stock_qty})</>}
                          </div>
                        </div>
                        <div className="flex flex-col gap-1 shrink-0">
                          <Button size="icon" variant="ghost" className="h-8 w-8 text-blue-600" onClick={() => openProductModal("edit", p)}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-8 w-8 text-red-600" onClick={() => deleteProduct(p)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </>
          )}

          {manageView === "add-stock" && (
            <div className="space-y-4">
              <Button variant="outline" onClick={() => setManageView("list")}>
                <ArrowLeft className="h-4 w-4 mr-2" /> Back
              </Button>
              <Card>
                <CardContent className="p-4">
                  <Label className="text-sm font-semibold flex items-center gap-2">
                    <CalendarDays className="h-4 w-4" /> Stock Date
                  </Label>
                  <DatePicker value={stockDate} onChange={setStockDate} className="mt-1.5 max-w-xs" />
                </CardContent>
              </Card>
              <div className="space-y-2">
                {products.map(p => {
                  const q = stockQty[p.id] || 0;
                  return (
                    <Card key={p.id}>
                      <CardContent className="p-3 flex items-center gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold truncate">{p.name}</div>
                          <div className="text-xs text-slate-500">MRP ₹{p.mrp} · Stock {p.stock_qty}</div>
                          {q > 0 && <div className="text-xs font-semibold text-green-700 mt-0.5">Stock value: ₹{stockValueFor(p).toLocaleString()}</div>}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button size="icon" variant="outline" className="h-9 w-9" disabled={q <= 0}
                            onClick={() => setStockQty(s => ({ ...s, [p.id]: Math.max(0, (s[p.id] || 0) - 1) }))}>
                            <Minus className="h-4 w-4" />
                          </Button>
                          <span className="w-10 text-center font-bold text-lg">{q}</span>
                          <Button size="icon" variant="outline" className="h-9 w-9"
                            onClick={() => setStockQty(s => ({ ...s, [p.id]: (s[p.id] || 0) + 1 }))}>
                            <Plus className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
              <div className="flex gap-2 pb-4">
                <Button variant="outline" className="flex-1" onClick={() => setManageView("list")}>CANCEL</Button>
                <Button className="flex-1 bg-pink-600 hover:bg-pink-700 font-bold" onClick={saveStock} disabled={savingStock}>
                  {savingStock ? "Saving…" : "SAVE STOCK"}
                </Button>
              </div>
            </div>
          )}

          {manageView === "history" && (
            <div className="space-y-3">
              <Button variant="outline" onClick={() => setManageView("list")}>
                <ArrowLeft className="h-4 w-4 mr-2" /> Back
              </Button>
              {history.length === 0 ? (
                <Card><CardContent className="py-10 text-center text-slate-500">No stock history yet.</CardContent></Card>
              ) : (
                <div className="space-y-3">
                  {historyByDate.map(([date, entries]) => {
                    const totalCost = entries.reduce((s, h) => s + Number(h.quantity) * Number(h.unit_cost || 0), 0);
                    const totalRevenue = entries.reduce((s, h) => s + Number(h.quantity) * Number(h.sale_price || 0), 0);
                    const times = [...new Set(entries.map(h => formatTime(h.created_at)).filter(Boolean))].sort();
                    return (
                      <Card key={date}>
                        <CardContent className="p-0">
                          <div className="px-4 py-3 border-b bg-slate-50 rounded-t-lg">
                            <div className="font-bold text-slate-900">{formatDate(date)}</div>
                            <div className="text-xs text-slate-500">
                              {times.length > 1 ? `${times[0]} – ${times[times.length - 1]}` : times[0] || ""}
                            </div>
                            <div className="flex gap-4 mt-1 text-sm">
                              <span className="text-slate-600">Cost: <span className="font-semibold text-slate-900">₹{totalCost.toLocaleString()}</span></span>
                              <span className="text-slate-600">Revenue: <span className="font-semibold text-green-700">₹{totalRevenue.toLocaleString()}</span></span>
                            </div>
                          </div>
                          <div className="divide-y">
                            {entries.map(h => (
                              <div key={h.id} className="flex items-center justify-between px-4 py-2.5">
                                <div>
                                  <div className="font-medium text-sm">{h.name}</div>
                                  {h.note ? <div className="text-xs text-slate-500">{h.note}</div> : null}
                                </div>
                                <div className="text-right">
                                  <div className="font-bold text-green-700">+{h.quantity}</div>
                                  <div className="text-xs text-slate-500">@ ₹{Number(h.unit_cost ?? 0).toLocaleString()}</div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Product create/edit modal */}
      <Dialog open={!!productModal} onOpenChange={o => !o && setProductModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{productModal?.mode === "edit" ? "Edit Product" : "Create New Product"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Name</Label>
              <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Product name" className="mt-1" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Cost (₹)</Label>
                <Input type="number" min="0" value={form.cost} onChange={e => setForm(f => ({ ...f, cost: e.target.value }))} placeholder="0" className="mt-1" />
              </div>
              <div>
                <Label>MRP (₹)</Label>
                <Input type="number" min="0" value={form.mrp} onChange={e => setForm(f => ({ ...f, mrp: e.target.value }))} placeholder="0" className="mt-1" />
              </div>
            </div>
            {hasCost && form.mrp !== "" && !isNaN(Number(form.mrp)) && (
              <div className={`rounded-lg p-3 text-sm font-semibold ${profit >= 0 ? "bg-green-50 text-green-700 border border-green-200" : "bg-red-50 text-red-700 border border-red-200"}`}>
                Margin: {marginPct !== null ? `${marginPct.toFixed(1)}%` : "—"} ·{" "}
                {profit >= 0 ? "Profit" : "Loss"}: ₹{Math.abs(profit).toLocaleString()}
              </div>
            )}
            {productModal?.mode === "edit" && (
              <div>
                <Label>Stock Qty</Label>
                <Input type="number" min="0" value={form.stock_qty} onChange={e => setForm(f => ({ ...f, stock_qty: e.target.value }))} className="mt-1" />
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setProductModal(null)}>CANCEL</Button>
            <Button className="bg-pink-600 hover:bg-pink-700" onClick={saveProduct} disabled={savingProduct}>
              {savingProduct ? "SAVING…" : "SAVE"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sale history dialog — today's extra-product sales */}
      <Dialog open={saleHistoryOpen} onOpenChange={setSaleHistoryOpen}>
        <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ReceiptText className="h-5 w-5 text-pink-600" />
              Sale History — {istToday()}
            </DialogTitle>
          </DialogHeader>
          {saleHistorySummary && (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-50 border p-2">
                <div className="text-lg font-bold">{saleHistorySummary.totalTransactions}</div>
                <div className="text-[10px] text-slate-500 uppercase">Transactions</div>
              </div>
              <div className="rounded-lg bg-slate-50 border p-2">
                <div className="text-lg font-bold">{saleHistorySummary.totalItems}</div>
                <div className="text-[10px] text-slate-500 uppercase">Items</div>
              </div>
              <div className="rounded-lg bg-green-50 border border-green-200 p-2">
                <div className="text-lg font-bold text-green-700">₹{Number(saleHistorySummary.totalSales || 0).toLocaleString()}</div>
                <div className="text-[10px] text-slate-500 uppercase">Net Sales</div>
              </div>
            </div>
          )}
          {saleHistoryLoading ? (
            <div className="text-center py-8 text-slate-500">Loading…</div>
          ) : saleHistory.length === 0 ? (
            <div className="text-center py-8 text-slate-500">No sales recorded today.</div>
          ) : (
            <div className="space-y-2">
              {saleHistory.map(s => (
                <div key={s.id} className="rounded-lg border p-3">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-sm">{formatTime(s.sale_date)}</div>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-[10px] uppercase">{s.payment_type}</Badge>
                      <span className="font-bold text-pink-700">₹{Number(s.net_total).toLocaleString()}</span>
                    </div>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {s.customer_type} · {s.items_count} item{s.items_count !== 1 ? "s" : ""}
                    {Number(s.discount) > 0 ? ` · discount ₹${Number(s.discount).toLocaleString()}` : ""}
                  </div>
                  <div className="mt-1.5 space-y-0.5">
                    {s.items.map((it, idx) => (
                      <div key={idx} className="flex justify-between text-xs text-slate-600">
                        <span>{it.name} × {it.quantity}</span>
                        <span>₹{Number(it.total_price).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}
