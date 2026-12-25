// File: components/manage-products-page.tsx
"use client";

import { useState, useEffect, useMemo, useCallback, memo, Fragment, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Settings, Plus, Edit, Trash2, Check, ArrowLeft, AlertTriangle, RefreshCw, Menu, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { formatDate } from "@/lib/dateUtils";
import { istToday, istDateString } from "@/lib/businessDates";

interface Product {
  id: string;
  item_code?: string;
  name: string;
  hsn_code?: string;
  invoice_price: number;
  sale_price: number;
  grm_value: number;
  is_active?: number | boolean;
  // Enriched from aggregated stock
  total_available?: number;
  next_expiry?: string | null;
  category?: string | null;
  shelf_life_days?: number | null;
  gst_rate?: number | null;
  created_at?: string | null;
}

interface ProductCategory {
  id: number;
  name: string;
  slug: string;
  code: string | null;
  is_expense: number | boolean;
}

interface ManageProductsPageProps {
  onBack: () => void;
  storeId?: number;
}

// Category-based logo mapping
const getCategoryLogo = (category: string | null | undefined) => {
  const categoryMap: { [key: string]: string } = {
    'cakes': '🎂',
    'pastries': '🧁',
    'savouries': '🥐',
    'breads': '🍞',
    'packing_material': '📦',
    'cookies': '🍪',
    'assorted_cakes': '🍰',
    'cake': '🎂',
    'pastry': '🧁',
    'savoury': '🥐',
    'dry': '🍪',
    'decoration': '🎀',
    'packaging': '📦',
  };
  return categoryMap[category?.toLowerCase() || ''] || '📦';
};

const getCategoryLabel = (category: string) =>
  category.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// Fallback options if the categories API is unreachable
const FALLBACK_CATEGORIES = [
  { value: 'cakes', label: 'Cakes' },
  { value: 'pastries', label: 'Pastries' },
  { value: 'savouries', label: 'Savouries' },
  { value: 'breads', label: 'Breads' },
  { value: 'packing_material', label: 'Packing Material' },
  { value: 'cookies', label: 'Cookies' },
  { value: 'assorted_cakes', label: 'Assorted Cakes' },
  { value: 'others', label: 'Others' },
];

// Per-category highlight colors (row tint + section header)
const CATEGORY_STYLE: Record<string, { row: string; head: string }> = {
  cakes: { row: 'bg-pink-50/70', head: 'bg-pink-100' },
  pastries: { row: 'bg-amber-50/70', head: 'bg-amber-100' },
  savouries: { row: 'bg-orange-50/70', head: 'bg-orange-100' },
  breads: { row: 'bg-yellow-50/70', head: 'bg-yellow-100' },
  cookies: { row: 'bg-emerald-50/70', head: 'bg-emerald-100' },
  assorted_cakes: { row: 'bg-rose-50/70', head: 'bg-rose-100' },
  packing_material: { row: 'bg-slate-100/80', head: 'bg-slate-200' },
  others: { row: 'bg-slate-50/70', head: 'bg-slate-100' },
  uncategorized: { row: 'bg-gray-50/70', head: 'bg-gray-100' },
};
const DEFAULT_CATEGORY_STYLE = { row: 'bg-slate-50/50', head: 'bg-slate-100' };

const getStockStatus = (stock: number) => {
  if (stock === 0) return { color: "bg-red-100 text-red-800", text: "Out of Stock" };
  if (stock <= 5) return { color: "bg-yellow-100 text-yellow-800", text: "Low Stock" };
  return { color: "bg-green-100 text-green-800", text: "In Stock" };
};

const daysUntil = (dateStr?: string | null) => {
  if (!dateStr) return null;
  const diff = Math.round((Date.parse(`${dateStr}T00:00:00Z`) - Date.parse(`${istToday()}T00:00:00Z`)) / (1000 * 60 * 60 * 24));
  return diff;
};

interface ProductRowProps {
  product: Product;
  disabled: boolean;
  selected: boolean;
  rowNum: number;
  onEdit: (product: Product) => void;
  onDelete: (productId: string) => void;
  onToggleSelect: (productId: string, checked: boolean) => void;
}

// Memoized so typing in the add/edit dialog doesn't re-render hundreds of rows
const ProductRow = memo(function ProductRow({ product, disabled, selected, rowNum, onEdit, onDelete, onToggleSelect }: ProductRowProps) {
  const stock = Number(product.total_available || 0);
  const stockStatus = getStockStatus(stock);
  const daysLeft = daysUntil(product.next_expiry);
  const style = CATEGORY_STYLE[(product.category || 'uncategorized').toLowerCase()] || DEFAULT_CATEGORY_STYLE;
  return (
    <TableRow className={selected ? 'bg-green-100' : style.row}>
      <TableCell className="w-12">
        <button
          type="button"
          onClick={() => onToggleSelect(product.id, !selected)}
          disabled={disabled}
          className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold transition ${
            selected
              ? 'border-green-600 bg-green-600 text-white'
              : 'border-slate-300 text-slate-500 hover:border-green-500 hover:text-green-600'
          }`}
          title={selected ? 'Deselect' : 'Select'}
        >
          {selected ? '✓' : rowNum}
        </button>
      </TableCell>
      <TableCell className="text-2xl">{getCategoryLogo(product.category)}</TableCell>
      <TableCell className="font-mono text-sm">{product.item_code || "N/A"}</TableCell>
      <TableCell className="font-medium">{product.name || "N/A"}</TableCell>
      <TableCell>{product.hsn_code || "-"}</TableCell>
      <TableCell>₹{(product.sale_price || 0).toLocaleString()}</TableCell>
      <TableCell>₹{(product.invoice_price || 0).toLocaleString()}</TableCell>
      <TableCell className="font-bold">
        {stock}
        <div className={`text-xs font-semibold ${stock > 0 ? "text-green-600" : "text-red-600"}`}>
          ₹{(stock * (Number(product.invoice_price) || 0)).toLocaleString()}
        </div>
      </TableCell>
      <TableCell className="font-mono text-sm">{product.next_expiry ? istDateString(product.next_expiry) : "-"}</TableCell>
      <TableCell>{
        product.shelf_life_days != null
          ? `${product.shelf_life_days} days`
          : daysLeft == null ? "-" : daysLeft >= 0 ? `${daysLeft} days` : `${Math.abs(daysLeft)} days overdue`
      }</TableCell>
      <TableCell>
        <Badge className={`${stockStatus.color} border-0`} variant="secondary">
          {stockStatus.text}
        </Badge>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => onEdit(product)} disabled={disabled}>
            <Edit className="h-3 w-3" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => onDelete(product.id)} disabled={disabled}>
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
});

export function ManageProductsPage({ onBack, storeId }: ManageProductsPageProps) {
  const effectiveStoreId = storeId || (typeof window !== 'undefined' ? parseInt(localStorage.getItem('selectedStoreId') || '0') : 0);
  const [products, setProducts] = useState<Product[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [searchQuery, setSearchQuery] = usePersistedState('manage_products_search', "");
  const [formData, setFormData] = useState({
    item_code: "",
    name: "",
    hsn_code: "",
    invoice_price: "",
    sale_price: "",
    grm_value: "",
    is_active: "1",
    category: "",
    shelf_life_days: "",
  });
  const [successMessage, setSuccessMessage] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCategoryMenu, setShowCategoryMenu] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkDialogOpen, setIsBulkDialogOpen] = useState(false);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [bulkForm, setBulkForm] = useState({ category: "__none", shelf_life_days: "", clear_shelf_life: false, gst_rate: "", clear_gst_rate: false });
  const [listFilter, setListFilter] = usePersistedState<'all' | 'no_shelf_life' | 'uncategorized' | 'no_gst'>('manage_products_list_filter', 'all');
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [isCategoryDialogOpen, setIsCategoryDialogOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<ProductCategory | null>(null);
  const [categoryForm, setCategoryForm] = useState({ name: '', code: '', is_expense: false });
  const [isCategorySaving, setIsCategorySaving] = useState(false);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const RENDER_PAGE_SIZE = 60;
  const [renderLimit, setRenderLimit] = useState(RENDER_PAGE_SIZE);

  // Search and filter products
  useEffect(() => {
    const query = searchQuery.trim().toLowerCase();
    setFilteredProducts(products.filter(product => {
      if (listFilter === 'no_shelf_life' && product.shelf_life_days != null) return false;
      if (listFilter === 'uncategorized' && product.category) return false;
      if (listFilter === 'no_gst' && product.gst_rate != null) return false;
      if (!query) return true;
      return (product.name?.toLowerCase() || '').includes(query) ||
        (product.item_code?.toLowerCase() || '').includes(query) ||
        (product.category?.toLowerCase() || '').includes(query);
    }));
  }, [searchQuery, products, listFilter]);

  // Group filtered products by category (products already sorted newest-first)
  const groupedProducts = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const p of filteredProducts) {
      const cat = (p.category || 'uncategorized').toLowerCase();
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(p);
    }
    return [...map.entries()];
  }, [filteredProducts]);

  // Chunked rendering — only mount RENDER_PAGE_SIZE products at a time so the
  // page stays responsive; auto-loads more as the user scrolls.
  const visibleGroups = useMemo(() => {
    let remaining = renderLimit;
    const out: [string, Product[], number][] = [];
    for (const [cat, items] of groupedProducts) {
      if (remaining <= 0) break;
      const slice = items.slice(0, remaining);
      out.push([cat, slice, items.length]);
      remaining -= slice.length;
    }
    return out;
  }, [groupedProducts, renderLimit]);

  const renderedCount = useMemo(
    () => visibleGroups.reduce((n, [, items]) => n + items.length, 0),
    [visibleGroups]
  );
  const hasMore = renderedCount < filteredProducts.length;

  // Reset chunking whenever the underlying list changes
  useEffect(() => {
    setRenderLimit(RENDER_PAGE_SIZE);
  }, [searchQuery, listFilter, products]);

  const categoryNavItems = useMemo(
    () => groupedProducts.map(([cat, items]) => ({
      id: `mp-cat-${cat}`,
      label: getCategoryLabel(cat),
      icon: getCategoryLogo(cat),
      count: items.length,
    })),
    [groupedProducts]
  );

  const scrollToCategory = useCallback((elementId: string) => {
    setShowCategoryMenu(false);
    const cat = elementId.replace('mp-cat-', '');
    // If the category's rows aren't rendered yet (chunked list), expand the
    // render limit to cover it, then scroll once they've mounted.
    let acc = 0;
    let needed = renderLimit;
    for (const [c, items] of groupedProducts) {
      acc += items.length;
      if (c === cat) { needed = Math.max(needed, acc); break; }
    }
    const doScroll = () => document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (needed !== renderLimit) {
      setRenderLimit(needed);
      // Poll briefly — rendering a few hundred rows can take a moment on phones
      let tries = 0;
      const poll = () => {
        if (document.getElementById(elementId) || ++tries > 20) { doScroll(); return; }
        setTimeout(poll, 100);
      };
      setTimeout(poll, 100);
    } else {
      doScroll();
    }
  }, [groupedProducts, renderLimit]);

  // The page scrolls inside PullToRefresh's overflow-y-auto div, not window.
  // Find that ancestor so we can preserve scroll position across refreshes.
  const getScrollParent = useCallback((): HTMLElement | null => {
    let n = rootRef.current?.parentElement ?? null;
    while (n) {
      const oy = getComputedStyle(n).overflowY;
      if (oy === 'auto' || oy === 'scroll') return n;
      n = n.parentElement;
    }
    return null;
  }, []);

  // Auto-load next chunk when the sentinel scrolls into view
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setRenderLimit((l) => l + RENDER_PAGE_SIZE);
        }
      },
      { root: getScrollParent(), rootMargin: '600px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, getScrollParent]);

  // Multi-select helpers
  const toggleSelect = useCallback((id: string, checked: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  const allVisibleSelected = filteredProducts.length > 0 && filteredProducts.every(p => selectedIds.has(p.id));
  const toggleSelectAll = useCallback(() => {
    setSelectedIds(prev => allVisibleSelected ? new Set() : new Set(filteredProducts.map(p => p.id)));
  }, [allVisibleSelected, filteredProducts]);

  // Row numbers follow the filtered list order (same as birthday page)
  const rowNumById = useMemo(() => {
    const map = new Map<string, number>();
    filteredProducts.forEach((p, i) => map.set(p.id, i + 1));
    return map;
  }, [filteredProducts]);

  // Safe token retrieval function - Fixed for Next.js
  const getAuthToken = (): string | null => {
    try {
      // Check if we're on the client side
      if (typeof window === 'undefined') return null;
      
      // Try sessionStorage first, fallback to localStorage if needed
      return sessionStorage.getItem("authToken") || localStorage.getItem("token");
    } catch (error) {
      return null;
    }
  };

  const fetchProducts = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    try {
      const token = getAuthToken();
      if (!token) {
        throw new Error("No authentication token found");
      }
      
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products?store_id=${effectiveStoreId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });
      
      if (!response.ok) {
        throw new Error(`Failed to fetch products: ${response.status}`);
      }
      
      const data = await response.json();
      const productsArray = Array.isArray(data) ? data : data.products || data.data || [];

      // Fetch aggregated stock to enrich with stock and expiry
      const stockResp = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/stock/aggregated`, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      const stockData = await stockResp.json();
      const stockArray = Array.isArray(stockData) ? stockData : stockData.data || [];
      const stockByProduct: Record<string, { total_available?: number; next_expiry?: string | null }> = {};
      stockArray.forEach((row: any) => {
        stockByProduct[String(row.product_id)] = {
          total_available: Number(row.total_available || 0),
          next_expiry: row.next_expiry || null,
        };
      });

      if (!Array.isArray(productsArray)) {
        setProducts([]);
      } else {
        const mapped = productsArray.map((p: any) => {
          const enrich = stockByProduct[String(p.id)] || {};
          return {
            id: String(p.id),
            item_code: p.item_code,
            name: p.name,
            hsn_code: p.hsn_code,
            invoice_price: Number(p.invoice_price || 0),
            sale_price: Number(p.sale_price || 0),
            grm_value: Number(p.grm_value || 0),
            is_active: p.is_active,
            category: p.category || null,
            shelf_life_days: p.shelf_life_days ?? null,
            gst_rate: p.gst_rate ?? null,
            created_at: p.created_at || null,
            total_available: enrich.total_available || 0,
            next_expiry: enrich.next_expiry || null,
          } as Product;
        });
        // Newest products first
        mapped.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        setProducts(mapped);
      }
    } catch (err: any) {
      setError(err.message || "Failed to fetch products");
      setProducts([]);
      setTimeout(() => setError(""), 5000);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [effectiveStoreId]);

  const refreshPreservingScroll = useCallback(async () => {
    const scroller = getScrollParent();
    const y = scroller ? scroller.scrollTop : window.scrollY;
    await fetchProducts(true);
    // Restore after React re-renders the list (double rAF = post-paint)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = y; else window.scrollTo(0, y);
    }));
  }, [fetchProducts, getScrollParent]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const fetchCategories = useCallback(async () => {
    try {
      const token = getAuthToken();
      if (!token) return;
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products/categories`, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.categories)) setCategories(data.categories);
    } catch {
      // Categories are nice-to-have; fall back to the static list
    }
  }, []);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  const categoryOptions = useMemo(
    () => (categories.length
      ? categories.map((c) => ({ value: c.slug, label: c.name }))
      : FALLBACK_CATEGORIES),
    [categories]
  );

  // --- Category add/edit (long-press a nav item, or "Add category") ---
  const openAddCategoryDialog = () => {
    setEditingCategory(null);
    setCategoryForm({ name: '', code: '', is_expense: false });
    setIsCategoryDialogOpen(true);
  };

  const openEditCategoryDialog = useCallback((slug: string) => {
    const cat = categories.find((c) => c.slug === slug);
    if (!cat) return;
    setEditingCategory(cat);
    setCategoryForm({ name: cat.name, code: cat.code || '', is_expense: !!cat.is_expense });
    setIsCategoryDialogOpen(true);
  }, [categories]);

  const startLongPress = useCallback((slug: string) => {
    longPressFired.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      openEditCategoryDialog(slug);
    }, 500);
  }, [openEditCategoryDialog]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  }, []);

  const handleCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCategorySaving(true);
    setError('');
    try {
      const token = getAuthToken();
      if (!token) throw new Error('No authentication token found');
      const payload: any = {
        name: categoryForm.name.trim(),
        code: categoryForm.code.trim() || null,
        isExpense: categoryForm.is_expense,
      };
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products/categories${editingCategory ? `/${editingCategory.id}` : ''}`,
        {
          method: editingCategory ? 'PUT' : 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to save category');
      const notes: string[] = [];
      if (data.reassigned) notes.push(`${data.reassigned} product(s) auto-assigned by code`);
      if (data.migrated) notes.push(`${data.migrated} product(s) moved to new name`);
      setIsCategoryDialogOpen(false);
      await Promise.all([fetchCategories(), fetchProducts(true)]);
      if (notes.length) setSuccessMessage(notes.join(' · '));
    } catch (err: any) {
      setError(err.message || 'Failed to save category');
    } finally {
      setIsCategorySaving(false);
    }
  };

  const resetForm = () => {
    setFormData({
      item_code: "",
      name: "",
      hsn_code: "",
      invoice_price: "",
      sale_price: "",
      grm_value: "",
      is_active: "1",
      category: "",
      shelf_life_days: "",
    });
    setEditingProduct(null);
  };

  const openAddDialog = () => {
    resetForm();
    setIsDialogOpen(true);
  };

  const openEditDialog = useCallback((product: Product) => {
    setEditingProduct(product);
    setFormData({
      item_code: product.item_code || "",
      name: product.name || "",
      hsn_code: product.hsn_code || "",
      invoice_price: (product.invoice_price ?? 0).toString(),
      sale_price: (product.sale_price ?? 0).toString(),
      grm_value: (product.grm_value ?? 0).toString(),
      is_active: String(product.is_active ? 1 : 0),
      category: product.category || "",
      shelf_life_days: product.shelf_life_days != null ? String(product.shelf_life_days) : "",
    });
    setIsDialogOpen(true);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    
    try {
      const token = getAuthToken();
      if (!token) {
        throw new Error("No authentication token found");
      }

      // Validate required fields
      if (!formData.name.trim()) {
        throw new Error("Name is required");
      }
      const invoice_price = parseFloat(formData.invoice_price);
      const sale_price = parseFloat(formData.sale_price);
      const grm_value = parseFloat(formData.grm_value);
      if (isNaN(invoice_price) || invoice_price < 0) throw new Error("Valid invoice price is required");
      if (isNaN(sale_price) || sale_price < 0) throw new Error("Valid sale price is required");
      if (isNaN(grm_value) || grm_value < 0) throw new Error("Valid GRM value is required");

      const productData = {
        name: formData.name.trim(),
        itemCode: formData.item_code?.trim() || undefined,
        hsnCode: formData.hsn_code?.trim() || undefined,
        invoicePrice: invoice_price,
        salePrice: sale_price,
        grmValue: grm_value,
        isActive: formData.is_active === "1",
        category: formData.category || null,
        // null clears the value; undefined would leave it unchanged
        shelfLifeDays: formData.shelf_life_days === "" ? null : Number(formData.shelf_life_days),
      } as any;

      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products${editingProduct ? `/${editingProduct.id}` : ""}`,
        {
          method: editingProduct ? "PUT" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(productData),
        }
      );
      
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || errorData.error || (editingProduct ? "Failed to update product" : "Failed to add product"));
      }

      // Refresh products to get updated data (keep scroll position)
      await refreshPreservingScroll();
      setSuccessMessage(editingProduct ? "Product updated successfully!" : "Product added successfully!");
      
      setIsDialogOpen(false);
      resetForm();
      setTimeout(() => setSuccessMessage(""), 3000);
    } catch (err: any) {
      setError(err.message || "Failed to save product");
      setTimeout(() => setError(""), 5000);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = useCallback(async (productId: string) => {
    if (!confirm("Are you sure you want to delete this product?")) return;

    setIsLoading(true);
    try {
      const token = getAuthToken();
      if (!token) {
        throw new Error("No authentication token found");
      }
      
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products/${productId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });
      
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || errorData.error || "Failed to delete product");
      }
      
      // Refresh products to get updated data (keep scroll position)
      await refreshPreservingScroll();
      setSelectedIds(prev => { const n = new Set(prev); n.delete(productId); return n; });
      setSuccessMessage("Product deleted successfully!");
      setTimeout(() => setSuccessMessage(""), 3000);
    } catch (err: any) {
      setError(err.message || "Failed to delete product");
      setTimeout(() => setError(""), 5000);
    } finally {
      setIsLoading(false);
    }
  }, [refreshPreservingScroll]);

  // Bulk update category / shelf life for all selected products
  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const updates = [...selectedIds].map(id => {
      const u: any = { id };
      if (bulkForm.category === '__clear') u.category = null;
      else if (bulkForm.category !== '__none') u.category = bulkForm.category;
      if (bulkForm.clear_shelf_life) u.shelfLifeDays = null;
      else if (bulkForm.shelf_life_days !== '') u.shelfLifeDays = Number(bulkForm.shelf_life_days);
      if (bulkForm.clear_gst_rate) u.gstRate = null;
      else if (bulkForm.gst_rate !== '') u.gstRate = Number(bulkForm.gst_rate);
      return u;
    }).filter(u => u.category !== undefined || u.shelfLifeDays !== undefined || u.gstRate !== undefined);

    if (updates.length === 0) {
      setError("Select a category, shelf life, or GST rate to apply");
      setTimeout(() => setError(""), 4000);
      return;
    }

    setIsBulkSaving(true);
    try {
      const token = getAuthToken();
      if (!token) throw new Error("No authentication token found");

      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/products/bulk-update`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || data.message || "Bulk update failed");

      await refreshPreservingScroll();
      setSelectedIds(new Set());
      setIsBulkDialogOpen(false);
      setBulkForm({ category: "__none", shelf_life_days: "", clear_shelf_life: false, gst_rate: "", clear_gst_rate: false });
      setSuccessMessage(`Updated ${data.updated ?? updates.length} product(s)${data.failed ? `, ${data.failed} failed` : ''}`);
      setTimeout(() => setSuccessMessage(""), 4000);
    } catch (err: any) {
      setError(err.message || "Bulk update failed");
      setTimeout(() => setError(""), 5000);
    } finally {
      setIsBulkSaving(false);
    }
  };

  // Safe calculations with proper null checks
  const totalValue = Array.isArray(products)
    ? products.reduce((sum, item) => {
        const price = typeof item.sale_price === 'number' ? item.sale_price : 0;
        const stock = typeof item.total_available === 'number' ? item.total_available : 0;
        return sum + (price * stock);
      }, 0)
    : 0;

  const totalItems = Array.isArray(products)
    ? products.reduce((sum, item) => {
        const stock = typeof item.total_available === 'number' ? item.total_available : 0;
        return sum + stock;
      }, 0)
    : 0;

  return (
    <main className="container mx-auto px-3 sm:px-4 py-4 sm:py-8">
      <div ref={rootRef} className={`max-w-6xl mx-auto space-y-4 sm:space-y-6 pb-24 ${selectedIds.size > 0 ? 'lg:pb-24' : 'lg:pb-6'}`}>
        {/* Header */}
        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
                <Settings className="h-5 w-5 sm:h-6 sm:w-6" />
                Manage Products
              </h1>
              <p className="text-slate-600 mt-1 text-sm sm:text-base">Add, edit, and delete products</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
              <Button 
                variant="outline" 
                onClick={() => fetchProducts(true)} 
                disabled={isRefreshing}
                className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
              >
                <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              <Button onClick={openAddDialog} className="flex items-center gap-2 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200">
                <Plus className="h-4 w-4" />
                Add Product
              </Button>
            </div>
          </div>
        </div>

        {successMessage && (
          <Alert>
            <Check className="h-4 w-4" />
            <AlertDescription>{successMessage}</AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="text-xl sm:text-2xl font-bold text-slate-900">{products.length}</div>
            <div className="text-sm text-slate-600">Product Items</div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="text-xl sm:text-2xl font-bold text-slate-900">{totalItems}</div>
            <div className="text-sm text-slate-600">Total Stock</div>
          </div>
          <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg p-4 sm:p-6">
            <div className="text-xl sm:text-2xl font-bold text-slate-900">₹{totalValue.toLocaleString()}</div>
            <div className="text-sm text-slate-600">Total Stock Value</div>
          </div>
        </div>

        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg">
          <div className="p-4 sm:p-6 border-b border-slate-200">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Product Inventory</h2>
                <p className="text-slate-600 mt-1 text-sm">
                  Showing {hasMore ? `${renderedCount} of ${filteredProducts.length}` : filteredProducts.length} item{filteredProducts.length !== 1 ? "s" : ""}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                <Select value={listFilter} onValueChange={(v) => setListFilter(v as any)}>
                  <SelectTrigger className="bg-white border-slate-300 focus:border-slate-500 sm:w-44">
                    <SelectValue placeholder="Filter" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Products</SelectItem>
                    <SelectItem value="no_shelf_life">No Shelf Life</SelectItem>
                    <SelectItem value="uncategorized">Uncategorized</SelectItem>
                    <SelectItem value="no_gst">No Tax Rate</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Search by name, item code, or category..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="bg-white border-slate-300 focus:border-slate-500 sm:w-72"
                />
              </div>
            </div>
          </div>
          <div className="p-4 sm:p-6">
            {isLoading ? (
              <div className="text-center py-8 text-slate-600">Loading products...</div>
            ) : filteredProducts.length === 0 ? (
              <div className="text-center py-8 text-slate-600">No products available</div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12">
                        <button
                          type="button"
                          onClick={toggleSelectAll}
                          className="flex h-7 w-7 items-center justify-center rounded-full border border-slate-300 text-[10px] font-bold text-slate-500 hover:border-green-500 hover:text-green-600 transition"
                          title={allVisibleSelected ? 'Deselect all' : 'Select all'}
                        >
                          {allVisibleSelected ? '✓' : 'ALL'}
                        </button>
                      </TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>Item Code</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>HSN</TableHead>
                      <TableHead>Sale Price</TableHead>
                      <TableHead>Invoice Price</TableHead>
                      <TableHead>Stock</TableHead>
                      <TableHead>Next Expiry</TableHead>
                      <TableHead>Shelf Life</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleGroups.map(([cat, items, total]) => {
                      const style = CATEGORY_STYLE[cat] || DEFAULT_CATEGORY_STYLE;
                      return (
                        <Fragment key={cat}>
                          <TableRow id={`mp-cat-${cat}`} className={style.head}>
                            <TableCell colSpan={12} className="py-2">
                              <span className="text-lg mr-2">{getCategoryLogo(cat)}</span>
                              <span className="font-bold text-slate-800 uppercase tracking-wide text-sm">{getCategoryLabel(cat)}</span>
                              <span className="ml-2 text-xs font-semibold text-slate-500">{total} item{total !== 1 ? 's' : ''}</span>
                            </TableCell>
                          </TableRow>
                          {items.map((product) => (
                            <ProductRow
                              key={product.id}
                              product={product}
                              disabled={isLoading}
                              selected={selectedIds.has(product.id)}
                              rowNum={rowNumById.get(product.id) || 0}
                              onEdit={openEditDialog}
                              onDelete={handleDelete}
                              onToggleSelect={toggleSelect}
                            />
                          ))}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
                {hasMore && (
                  <div ref={loadMoreRef} className="flex flex-col items-center gap-2 py-4">
                    <div className="text-xs text-slate-500">
                      Showing {renderedCount} of {filteredProducts.length} items
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setRenderLimit((l) => l + RENDER_PAGE_SIZE)}
                        className="border-slate-300 text-slate-700"
                      >
                        Load More
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setRenderLimit(filteredProducts.length)}
                        className="bg-slate-800 hover:bg-slate-700 text-white"
                      >
                        Load All
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto bg-gradient-to-br from-white via-slate-50 to-slate-100 border-slate-200">
            <DialogHeader className="pb-6">
              <DialogTitle className="text-xl font-bold text-slate-900">{editingProduct ? "Edit Product" : "Add New Product"}</DialogTitle>
              <DialogDescription className="text-slate-600">
                {editingProduct ? "Update product details" : "Enter details for the new product"}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="item_code" className="text-sm font-medium text-slate-700">Item Code</Label>
                <Input
                  id="item_code"
                  value={formData.item_code}
                  onChange={(e) => setFormData({ ...formData, item_code: e.target.value })}
                  placeholder="e.g., ITEM-001"
                  disabled={isLoading}
                  maxLength={50}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="name" className="text-sm font-medium text-slate-700">Name</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g., Chocolate Truffle Cake"
                  required
                  disabled={isLoading}
                  maxLength={100}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="hsn_code" className="text-sm font-medium text-slate-700">HSN Code</Label>
                <Input
                  id="hsn_code"
                  value={formData.hsn_code}
                  onChange={(e) => setFormData({ ...formData, hsn_code: e.target.value })}
                  placeholder="19059010"
                  disabled={isLoading}
                  maxLength={20}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="category" className="text-sm font-medium text-slate-700">Category</Label>
                  <Select
                    value={formData.category}
                    onValueChange={(value) => setFormData({ ...formData, category: value })}
                    disabled={isLoading}
                  >
                    <SelectTrigger className="bg-white border-slate-300 focus:border-slate-500">
                      <SelectValue placeholder="Select category" />
                    </SelectTrigger>
                    <SelectContent>
                      {categoryOptions.map((c) => (
                        <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shelf_life_days" className="text-sm font-medium text-slate-700">Shelf Life (Days)</Label>
                  <Input
                    id="shelf_life_days"
                    type="number"
                    min="0"
                    value={formData.shelf_life_days}
                    onChange={(e) => setFormData({ ...formData, shelf_life_days: e.target.value })}
                    placeholder="3"
                    disabled={isLoading}
                    className="bg-white border-slate-300 focus:border-slate-500"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="sale_price" className="text-sm font-medium text-slate-700">Sale Price (₹)</Label>
                  <Input
                    id="sale_price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={formData.sale_price}
                    onChange={(e) => setFormData({ ...formData, sale_price: e.target.value })}
                    placeholder="500.00"
                    required
                    disabled={isLoading}
                    className="bg-white border-slate-300 focus:border-slate-500"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="invoice_price" className="text-sm font-medium text-slate-700">Invoice Price (₹)</Label>
                  <Input
                    id="invoice_price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={formData.invoice_price}
                    onChange={(e) => setFormData({ ...formData, invoice_price: e.target.value })}
                    placeholder="350.00"
                    required
                    disabled={isLoading}
                    className="bg-white border-slate-300 focus:border-slate-500"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="grm_value" className="text-sm font-medium text-slate-700">GRM Loss Value (₹)</Label>
                <Input
                  id="grm_value"
                  type="number"
                  min="0"
                  step="0.01"
                  value={formData.grm_value}
                  onChange={(e) => setFormData({ ...formData, grm_value: e.target.value })}
                  placeholder="75.00"
                  required
                  disabled={isLoading}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="is_active" className="text-sm font-medium text-slate-700">Active</Label>
                <Select
                  value={formData.is_active}
                  onValueChange={(value) => setFormData({ ...formData, is_active: value })}
                  disabled={isLoading}
                >
                  <SelectTrigger className="bg-white border-slate-300 focus:border-slate-500">
                    <SelectValue placeholder="Select status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Active</SelectItem>
                    <SelectItem value="0">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex gap-2 pt-4">
                <Button 
                  type="submit" 
                  className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200" 
                  disabled={isLoading}
                >
                  {isLoading ? "Processing..." : editingProduct ? "Update Product" : "Add Product"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsDialogOpen(false)}
                  disabled={isLoading}
                  className="bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
                >
                  Cancel
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Bulk update dialog */}
        <Dialog open={isBulkDialogOpen} onOpenChange={setIsBulkDialogOpen}>
          <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto bg-gradient-to-br from-white via-slate-50 to-slate-100 border-slate-200">
            <DialogHeader className="pb-6">
              <DialogTitle className="text-xl font-bold text-slate-900">Update {selectedIds.size} Product(s)</DialogTitle>
              <DialogDescription className="text-slate-600">
                Set category, shelf life, and/or GST rate for all selected products. Leave fields empty to keep current values.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleBulkSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label className="text-sm font-medium text-slate-700">Category</Label>
                <Select
                  value={bulkForm.category}
                  onValueChange={(value) => setBulkForm({ ...bulkForm, category: value })}
                  disabled={isBulkSaving}
                >
                  <SelectTrigger className="bg-white border-slate-300 focus:border-slate-500">
                    <SelectValue placeholder="No change" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No change</SelectItem>
                    <SelectItem value="__clear">Clear category</SelectItem>
                    {categoryOptions.map((c) => (
                      <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bulk_shelf_life" className="text-sm font-medium text-slate-700">Shelf Life (Days)</Label>
                <Input
                  id="bulk_shelf_life"
                  type="number"
                  min="0"
                  value={bulkForm.shelf_life_days}
                  onChange={(e) => setBulkForm({ ...bulkForm, shelf_life_days: e.target.value, clear_shelf_life: false })}
                  placeholder="e.g. 90 — leave empty for no change"
                  disabled={isBulkSaving || bulkForm.clear_shelf_life}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
                <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
                  <Checkbox
                    checked={bulkForm.clear_shelf_life}
                    onCheckedChange={(c) => setBulkForm({ ...bulkForm, clear_shelf_life: c === true, shelf_life_days: c === true ? "" : bulkForm.shelf_life_days })}
                    disabled={isBulkSaving}
                  />
                  Clear shelf life for all selected
                </label>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bulk_gst_rate" className="text-sm font-medium text-slate-700">GST Rate (%)</Label>
                <Input
                  id="bulk_gst_rate"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={bulkForm.gst_rate}
                  onChange={(e) => setBulkForm({ ...bulkForm, gst_rate: e.target.value, clear_gst_rate: false })}
                  placeholder="e.g. 5 — leave empty for no change"
                  disabled={isBulkSaving || bulkForm.clear_gst_rate}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
                <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
                  <Checkbox
                    checked={bulkForm.clear_gst_rate}
                    onCheckedChange={(c) => setBulkForm({ ...bulkForm, clear_gst_rate: c === true, gst_rate: c === true ? "" : bulkForm.gst_rate })}
                    disabled={isBulkSaving}
                  />
                  Clear GST rate for all selected
                </label>
              </div>
              <div className="flex gap-2 pt-4">
                <Button
                  type="submit"
                  className="flex-1 bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
                  disabled={isBulkSaving}
                >
                  {isBulkSaving ? "Updating..." : `Update ${selectedIds.size} Product(s)`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsBulkDialogOpen(false)}
                  disabled={isBulkSaving}
                  className="bg-white hover:bg-white text-slate-700 hover:text-slate-900 border border-slate-300 hover:border-slate-500 transition-all duration-200"
                >
                  Cancel
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Bulk-action footer — fixed bottom bar on phone and desktop */}
        {selectedIds.size > 0 && (
          <div className="fixed bottom-0 inset-x-0 z-40 bg-slate-900 text-white shadow-[0_-4px_16px_rgba(0,0,0,0.25)]">
            <div className="max-w-6xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
              <span className="text-sm font-bold whitespace-nowrap">{selectedIds.size} selected</span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => setIsBulkDialogOpen(true)}
                  className="rounded-full bg-white text-slate-900 hover:bg-slate-100 font-bold whitespace-nowrap"
                >
                  <span className="hidden sm:inline">Update Category / Shelf Life</span>
                  <span className="sm:hidden">Bulk Edit</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedIds(new Set())}
                  className="rounded-full text-slate-300 hover:text-white hover:bg-slate-700 px-2"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Add / Edit Category dialog */}
        <Dialog open={isCategoryDialogOpen} onOpenChange={setIsCategoryDialogOpen}>
          <DialogContent className="max-w-md bg-gradient-to-br from-white via-slate-50 to-slate-100 border-slate-200">
            <DialogHeader className="pb-4">
              <DialogTitle className="text-xl font-bold text-slate-900">
                {editingCategory ? 'Edit Category' : 'Add Category'}
              </DialogTitle>
              <DialogDescription className="text-slate-600">
                {editingCategory
                  ? 'Rename or update the item-code prefix for this category.'
                  : 'Create a product category. Optionally set a code prefix to auto-assign it.'}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCategorySubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="cat_name" className="text-sm font-medium text-slate-700">Category Name</Label>
                <Input
                  id="cat_name"
                  value={categoryForm.name}
                  onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })}
                  placeholder="e.g. Other Expenses"
                  required
                  disabled={isCategorySaving}
                  className="bg-white border-slate-300 focus:border-slate-500"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="cat_code" className="text-sm font-medium text-slate-700">
                  Category Code <span className="text-slate-400 font-normal">(optional)</span>
                </Label>
                <Input
                  id="cat_code"
                  value={categoryForm.code}
                  onChange={(e) => setCategoryForm({ ...categoryForm, code: e.target.value.toUpperCase() })}
                  placeholder="e.g. OE — item codes starting with this get auto-assigned"
                  disabled={isCategorySaving}
                  className="bg-white border-slate-300 focus:border-slate-500 font-mono"
                />
                <p className="text-xs text-slate-500">
                  Products whose item code starts with this text are automatically placed in this category — on new invoices and for existing uncategorized products.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <Checkbox
                  checked={categoryForm.is_expense}
                  onCheckedChange={(v) => setCategoryForm({ ...categoryForm, is_expense: v === true })}
                  disabled={isCategorySaving}
                />
                Show products as auto-expenses on the Expenses page
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setIsCategoryDialogOpen(false)} disabled={isCategorySaving}>
                  Cancel
                </Button>
                <Button type="submit" disabled={isCategorySaving || !categoryForm.name.trim()}>
                  {isCategorySaving ? 'Saving...' : editingCategory ? 'Save Changes' : 'Add Category'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        {/* Floating Category Navigation (same pattern as Record Sale) */}
        {(
          <div className={`fixed right-6 z-50 ${selectedIds.size > 0 ? 'bottom-36 lg:bottom-24' : 'bottom-20 lg:bottom-6'}`}>
            <div className="relative">
              {showCategoryMenu && (
                <div className="absolute bottom-16 right-0 mb-2 bg-white rounded-xl shadow-2xl border border-slate-200 max-h-80 overflow-y-auto min-w-52">
                  <div className="p-2">
                    <div className="flex items-center justify-between p-2 border-b border-slate-100">
                      <span className="text-sm font-semibold text-slate-700">Categories</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowCategoryMenu(false)}
                        className="h-6 w-6 p-0 hover:bg-slate-100"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="py-2">
                      {categoryNavItems.map((cat) => (
                        <button
                          key={cat.id}
                          onClick={() => { if (!longPressFired.current) scrollToCategory(cat.id); }}
                          onPointerDown={() => startLongPress(cat.id.replace('mp-cat-', ''))}
                          onPointerUp={cancelLongPress}
                          onPointerLeave={cancelLongPress}
                          onPointerMove={cancelLongPress}
                          onContextMenu={(e) => e.preventDefault()}
                          className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-slate-50 rounded-lg transition-colors"
                          title="Tap to scroll · long-press to edit"
                        >
                          <span className="text-lg">{cat.icon}</span>
                          <span className="text-sm font-medium text-slate-700 flex-1">{cat.label}</span>
                          <span className="text-xs text-slate-400">{cat.count}</span>
                        </button>
                      ))}
                    </div>
                    <div className="border-t border-slate-100 p-2">
                      <button
                        onClick={() => { setShowCategoryMenu(false); openAddCategoryDialog(); }}
                        className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-slate-50 rounded-lg transition-colors text-slate-600"
                      >
                        <Plus className="h-4 w-4" />
                        <span className="text-sm font-medium">Add category</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <Button
                onClick={() => setShowCategoryMenu(!showCategoryMenu)}
                className="h-14 w-14 rounded-full shadow-lg hover:shadow-xl transition-all duration-200 bg-gradient-to-r from-slate-600 to-slate-700 hover:from-slate-700 hover:to-slate-800"
              >
                <Menu className="h-6 w-6 text-white" />
              </Button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}