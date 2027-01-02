"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ArrowLeft, RefreshCw, Search, Check, X, Package, Group, XCircle, LayoutGrid } from "lucide-react";
import { SegmentedSwitch } from "@/components/ui/segmented-switch";
import { usePersistedState } from "@/hooks/use-persisted-state";

interface Product {
  id: number;
  product_id: string;
  name: string;
  category: string;
  price: number;
  item_type: string;
  ml_group_id: string | null;
  active: boolean;
  mapping_status: 'pending' | 'approved' | 'notforuse';
  alias_count: number;
  mongenie_id?: string | null;
}

interface MLGroupsPageProps {
  onBack: () => void;
}

type MainTab = "grouping" | "status";
type GroupingView = "products" | "groups";
type StatusView = "all" | "pending" | "approved" | "notforuse";
type ProductFilter = "all" | "pending" | "grouped";
type GroupStatus = 'pending' | 'approved' | 'notforuse';

interface GroupRow {
  ml_group_id: string;
  product_count: number;
  products: string;
  members: Product[];
  status: GroupStatus;
}

const PAGE_SIZE = 60;

const isRealGroup = (gid: string | null | undefined): gid is string => !!gid && gid !== '0';

export function MLGroupsPage({ onBack }: MLGroupsPageProps) {
  const [mainTab, setMainTab] = usePersistedState<MainTab>('pg_main_tab', "grouping");
  const [groupingView, setGroupingView] = usePersistedState<GroupingView>('pg_grouping_view', "products");
  const [statusView, setStatusView] = usePersistedState<StatusView>('pg_status_view', "all");
  const [productFilter, setProductFilter] = usePersistedState<ProductFilter>('pg_product_filter', "all");

  const [products, setProducts] = useState<Product[]>([]);
  const [summaryRows, setSummaryRows] = useState<{ ml_group_id: string; product_count: number; products: string }[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");

  // selection + grouping
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showGroupDialog, setShowGroupDialog] = useState(false);
  const [showSingleDialog, setShowSingleDialog] = useState(false);
  const [groupSearch, setGroupSearch] = useState("");
  const [groupChoice, setGroupChoice] = useState("");
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  // pagination (client-side chunks over the full product list)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setIsLoading(true);
    try {
      const token = localStorage.getItem('token');
      const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

      const [pRes, gRes] = await Promise.all([
        fetch(`${api}/api/tomorrow-ai/products`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${api}/api/tomorrow-ai/products/ml-group-summary`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      const pData = await pRes.json();
      const gData = await gRes.json();
      if (pData.success) setProducts(pData.data || []);
      if (gData.success) setSummaryRows(gData.data || []);
    } catch (error) {
      console.error('Error fetching data:', error);
    } finally {
      setIsLoading(false);
    }
  };

  // Members per group + derived group status
  const groups = useMemo<GroupRow[]>(() => {
    const byGroup = new Map<string, Product[]>();
    for (const p of products) {
      if (!isRealGroup(p.ml_group_id)) continue;
      const gid = p.ml_group_id as string;
      if (!byGroup.has(gid)) byGroup.set(gid, []);
      byGroup.get(gid)!.push(p);
    }
    const summaryMap = new Map(summaryRows.map((g) => [g.ml_group_id, g]));
    const rows: GroupRow[] = [];
    for (const [gid, members] of byGroup) {
      const s = summaryMap.get(gid);
      const status: GroupStatus =
        members.every((m) => m.mapping_status === 'approved') ? 'approved'
        : members.every((m) => m.mapping_status === 'notforuse') ? 'notforuse'
        : 'pending';
      rows.push({
        ml_group_id: gid,
        product_count: s?.product_count ?? members.length,
        products: s?.products ?? members.map((m) => m.name).join(', '),
        members,
        status,
      });
    }
    // include summary groups that have no loaded members (safety)
    for (const s of summaryRows) {
      if (!byGroup.has(s.ml_group_id)) {
        rows.push({ ml_group_id: s.ml_group_id, product_count: s.product_count, products: s.products, members: [], status: 'pending' });
      }
    }
    return rows.sort((a, b) => a.ml_group_id.localeCompare(b.ml_group_id, undefined, { numeric: true }));
  }, [products, summaryRows]);

  // --- data helpers ---
  const patchProducts = useCallback((ids: Set<string>, patch: (p: Product) => Product) => {
    setProducts((prev) => prev.map((p) => (ids.has(p.product_id) ? patch(p) : p)));
  }, []);

  const handleBulkStatus = async (productIds: string[], status: 'approved' | 'notforuse'): Promise<boolean> => {
    if (!productIds.length || isBulkSaving) return false;
    setIsBulkSaving(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/tomorrow-ai/products/${status === 'approved' ? 'approve' : 'notforuse'}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ productIds })
      });
      const data = await res.json();
      if (!data.success) return false;
      const idSet = new Set(productIds);
      patchProducts(idSet, (p) => ({ ...p, mapping_status: status }));
      return true;
    } catch {
      return false;
    } finally {
      setIsBulkSaving(false);
    }
  };

  const groupStatusAction = (g: GroupRow, status: 'approved' | 'notforuse') =>
    handleBulkStatus(g.members.map((m) => m.product_id), status);

  // Each selected product becomes its own group, born with the chosen status
  const createSingleGroups = async (mappingStatus: 'approved' | 'notforuse') => {
    if (!selectedIds.size || isBulkSaving) return;
    setIsBulkSaving(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/tomorrow-ai/products/single-groups`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ productIds: Array.from(selectedIds), mappingStatus })
      });
      const data = await res.json();
      if (data.success) {
        const assigned = new Map<string, string>((data.data || []).map((a: { product_id: string; ml_group_id: string }) => [a.product_id, a.ml_group_id]));
        patchProducts(new Set(assigned.keys()), (p) => ({ ...p, ml_group_id: assigned.get(p.product_id) || p.ml_group_id, mapping_status: mappingStatus }));
        setShowSingleDialog(false);
        setSelectedIds(new Set());
        fetchData();
      } else {
        alert(data.error || 'Failed to create groups');
      }
    } catch {
      alert('Failed to create groups');
    } finally {
      setIsBulkSaving(false);
    }
  };

  // Rebuilds daily_sales for all stores so new/regrouped products get
  // their sales history on Events AI. Runs as a background job on the
  // server - we poll the status endpoint so no request timeout can kill it.
  const syncNow = async () => {
    if (isSyncing) return;
    if (!confirm('Sync sales data for all stores? This rebuilds the forecast data so new groups show their quantities. It can take a few minutes.')) return;
    setIsSyncing(true);
    setSyncMsg('Starting sync...');
    const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";
    const token = localStorage.getItem('token');
    const headers = { 'Authorization': `Bearer ${token}` };

    const poll = async () => {
      try {
        const res = await fetch(`${api}/api/tomorrow-ai/sync/all-stores/status`, { headers });
        const data = await res.json();
        const s = data.data;
        if (!s) return setTimeout(poll, 3000);
        if (s.status === 'running') {
          setSyncMsg(`Syncing ${s.currentStore || ''} (${s.completedStores}/${s.totalStores} done)`);
          return setTimeout(poll, 3000);
        }
        if (s.status === 'done') {
          setSyncMsg(`Sync done — ${s.completedStores} store(s)${s.failedStores ? `, ${s.failedStores} failed` : ''}`);
        } else if (s.status === 'error') {
          setSyncMsg(`Sync error — ${s.error || 'unknown'}`);
        } else {
          setSyncMsg('Sync finished');
        }
        setIsSyncing(false);
        fetchData();
      } catch {
        // transient poll failure - keep trying
        setTimeout(poll, 5000);
      }
    };

    try {
      await fetch(`${api}/api/tomorrow-ai/sync/all-stores`, { method: 'POST', headers });
      setTimeout(poll, 1500);
    } catch {
      setSyncMsg('Sync failed — check connection');
      setIsSyncing(false);
    }
  };

  const deleteGroup = async (g: GroupRow) => {
    if (!confirm(`Delete group ${g.ml_group_id}? Its ${g.members.length} product(s) go back to pending.`)) return;
    setIsBulkSaving(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/tomorrow-ai/products/group/${encodeURIComponent(g.ml_group_id)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.success) fetchData();
      else alert(data.error || 'Failed to delete group');
    } catch {
      alert('Failed to delete group');
    } finally {
      setIsBulkSaving(false);
    }
  };

  const doBulkGroup = async (mlGroupId: string) => {
    if (!selectedIds.size || isBulkSaving) return;
    setIsBulkSaving(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/tomorrow-ai/products/ml-group`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ productIds: Array.from(selectedIds), mlGroupId })
      });
      const data = await res.json();
      if (data.success) {
        const assigned = data.ml_group_id || mlGroupId;
        const idSet = new Set(Array.from(selectedIds));
        patchProducts(idSet, (p) => ({ ...p, ml_group_id: assigned }));
        setShowGroupDialog(false);
        setGroupChoice("");
        setGroupSearch("");
        setSelectedIds(new Set());
        fetchData();
      }
    } finally {
      setIsBulkSaving(false);
    }
  };

  // Group button: mixed selection with exactly one existing group -> auto-assign, no popup
  const openGroupFlow = () => {
    const selected = products.filter((p) => selectedIds.has(p.product_id));
    const distinct = new Set(selected.map((p) => p.ml_group_id).filter(isRealGroup));
    if (distinct.size === 1) {
      doBulkGroup([...distinct][0]);
    } else {
      setGroupSearch("");
      setGroupChoice("");
      setShowGroupDialog(true);
    }
  };

  // --- derived views ---
  const groupedCount = products.filter((p) => isRealGroup(p.ml_group_id)).length;
  const pendingCount = products.length - groupedCount;

  const filteredProducts = useMemo(() => {
    const q = searchTerm.toLowerCase();
    return products
      .filter((p) => {
        if (productFilter === 'pending' && isRealGroup(p.ml_group_id)) return false;
        if (productFilter === 'grouped' && !isRealGroup(p.ml_group_id)) return false;
        return !q ||
          p.name.toLowerCase().includes(q) ||
          p.product_id.toLowerCase().includes(q) ||
          (p.mongenie_id || '').toLowerCase().includes(q);
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, searchTerm, productFilter]);

  const visibleProducts = filteredProducts.slice(0, visibleCount);
  const hasMoreProducts = visibleCount < filteredProducts.length;

  const filteredGroups = useMemo(() => {
    if (mainTab !== 'status') return groups;
    if (statusView === 'all') return groups;
    return groups.filter((g) => g.status === statusView);
  }, [groups, mainTab, statusView]);

  // group options for the picker dialog (searchable)
  const groupOptions = useMemo(() => {
    const q = groupSearch.toLowerCase();
    if (!q) return groups;
    return groups.filter((g) =>
      g.ml_group_id.toLowerCase().includes(q) ||
      g.members.some((m) => m.name.toLowerCase().includes(q)) ||
      g.products.toLowerCase().includes(q)
    );
  }, [groups, groupSearch]);

  const statusCounts = useMemo(() => ({
    all: groups.length,
    pending: groups.filter((g) => g.status === 'pending').length,
    approved: groups.filter((g) => g.status === 'approved').length,
    notforuse: groups.filter((g) => g.status === 'notforuse').length,
  }), [groups]);

  const groupStatusBadge = (s: GroupStatus) =>
    s === 'approved' ? <Badge className="bg-green-500">Approved</Badge>
    : s === 'notforuse' ? <Badge className="bg-red-500">Not For Use</Badge>
    : <Badge variant="secondary">Pending</Badge>;

  const groupList = (showStatusBadge: boolean, compact: boolean, mode: 'grouping' | 'status' = 'status') => (
    <Card>
      <CardContent className="p-0">
        <div className="divide-y divide-slate-200">
          {filteredGroups.length === 0 && (
            <div className="py-10 text-center text-sm text-slate-500">
              {mainTab === 'status' ? 'No groups in this state.' : 'No groups yet — select products in All Products and click Group.'}
            </div>
          )}
          {filteredGroups.map((g) => {
            const allApproved = g.members.length > 0 && g.members.every((p) => p.mapping_status === 'approved');
            const allRejected = g.members.length > 0 && g.members.every((p) => p.mapping_status === 'notforuse');
            return (
              <div key={g.ml_group_id} className={`flex items-center gap-4 px-4 ${compact ? 'py-2.5' : 'py-3'}`} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 60px' }}>
                <span className="font-mono font-bold text-slate-900 w-14 shrink-0">{g.ml_group_id}</span>
                {showStatusBadge && <span className="w-28 shrink-0">{groupStatusBadge(g.status)}</span>}
                <span className="text-xs text-slate-500 w-20 shrink-0">{g.members.length || g.product_count} product(s)</span>
                <div className="flex-1 flex flex-wrap gap-1 min-w-0">
                  {(g.members.length ? g.members.map((p) => p.name) : g.products.split(', ')).slice(0, 8).map((name, i) => (
                    <span key={i} className="px-2 py-0.5 rounded bg-slate-100 text-xs text-slate-600">{name}</span>
                  ))}
                  {(g.members.length ? g.members.length : g.product_count) > 8 && (
                    <span className="px-2 py-0.5 text-xs text-slate-400">+{(g.members.length ? g.members.length : g.product_count) - 8} more</span>
                  )}
                </div>
                <div className="flex gap-1.5 shrink-0">
                  {mode === 'grouping' ? (
                    <>
                      <Button variant="outline" size="sm" disabled={allApproved || isBulkSaving}
                        onClick={() => groupStatusAction(g, 'approved')}>
                        Approve
                      </Button>
                      <Button variant="outline" size="sm" disabled={isBulkSaving}
                        className="text-red-600 border-red-200 hover:bg-red-50"
                        onClick={() => deleteGroup(g)}>
                        Delete
                      </Button>
                    </>
                  ) : (
                    <>
                      {!(statusView === 'approved' || allApproved) && (
                        <Button variant="outline" size="sm" disabled={allApproved || isBulkSaving}
                          onClick={() => groupStatusAction(g, 'approved')}>
                          Approve
                        </Button>
                      )}
                      {!(statusView === 'notforuse' || allRejected) && (
                        <Button variant="outline" size="sm" disabled={allRejected || isBulkSaving}
                          className="text-red-600 border-red-200 hover:bg-red-50"
                          onClick={() => groupStatusAction(g, 'notforuse')}>
                          Reject
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="h-full bg-white flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <Button variant="ghost" size="sm" onClick={onBack}>
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back
              </Button>
              <div>
                <h1 className="text-2xl font-bold text-slate-900">Product Groups</h1>
                <p className="text-sm text-slate-600">Group duplicate products for unified forecasting</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {syncMsg && <span className="text-xs text-slate-500">{syncMsg}</span>}
              <Button onClick={syncNow} variant="outline" size="sm" disabled={isSyncing}>
                <RefreshCw className={`h-4 w-4 mr-2 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Syncing...' : 'Sync now'}
              </Button>
              <Button onClick={() => fetchData()} variant="outline" size="sm">
                <RefreshCw className="h-4 w-4 mr-2" />
                Refresh
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-auto">
        <div className="container mx-auto px-4 py-6">
          {/* Main switcher */}
          <div className="mb-5">
            <SegmentedSwitch
              value={mainTab}
              onChange={(v) => setMainTab(v as MainTab)}
              accentClassName="text-slate-900"
              options={[
                { value: "grouping", label: "Grouping", icon: Group },
                { value: "status", label: "Status", icon: Check },
              ]}
            />
          </div>

          {mainTab === "grouping" && (
            <>
              <div className="mb-5">
                <SegmentedSwitch
                  value={groupingView}
                  onChange={(v) => setGroupingView(v as GroupingView)}
                  accentClassName="text-slate-900"
                  options={[
                    { value: "products", label: `All Products (${products.length})`, icon: Package },
                    { value: "groups", label: `Groups (${groups.length})`, icon: LayoutGrid },
                  ]}
                />
              </div>

              {groupingView === "groups" && groupList(false, false, 'grouping')}

              {groupingView === "products" && (
                <>
                <div className="mb-4">
                  <SegmentedSwitch
                    value={productFilter}
                    onChange={(v) => { setProductFilter(v as ProductFilter); setVisibleCount(PAGE_SIZE); }}
                    accentClassName="text-slate-900"
                    options={[
                      { value: "all", label: `All (${products.length})`, icon: Package },
                      { value: "pending", label: `Pending (${pendingCount})`, icon: X },
                      { value: "grouped", label: `Grouped (${groupedCount})`, icon: Check },
                    ]}
                  />
                </div>
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-4">
                      <CardTitle className="text-base">
                        All Products
                        <span className="ml-2 text-sm font-normal text-slate-500">
                          {groupedCount} grouped · {products.length - groupedCount} pending
                        </span>
                      </CardTitle>
                      <div className="relative w-72">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                        <Input
                          placeholder="Search name, group or P-id..."
                          value={searchTerm}
                          onChange={(e) => { setSearchTerm(e.target.value); setVisibleCount(PAGE_SIZE); }}
                          className="pl-10"
                        />
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-12"></TableHead>
                          <TableHead>Group</TableHead>
                          <TableHead>Name</TableHead>
                          <TableHead>P-ID</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Grouped</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleProducts.map((product) => {
                          const selected = selectedIds.has(product.product_id);
                          const grouped = isRealGroup(product.ml_group_id);
                          return (
                            // content-visibility:auto skips layout/paint for off-screen
                            // rows — critical for smooth scrolling on phones.
                            <TableRow key={product.id} className={selected ? 'bg-green-100' : ''} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 48px' }}>
                              <TableCell className="w-12">
                                <button
                                  type="button"
                                  onClick={() => setSelectedIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(product.product_id)) next.delete(product.product_id); else next.add(product.product_id);
                                    return next;
                                  })}
                                  className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold transition ${
                                    selected
                                      ? 'border-green-600 bg-green-600 text-white'
                                      : 'border-slate-300 text-slate-500 hover:border-green-500 hover:text-green-600'
                                  }`}
                                  title={selected ? 'Deselect' : 'Select'}
                                >
                                  {selected ? '✓' : ''}
                                </button>
                              </TableCell>
                              <TableCell className="font-mono text-xs font-bold text-slate-900">
                                {grouped ? product.ml_group_id : <span className="text-slate-400">—</span>}
                              </TableCell>
                              <TableCell className="font-medium">{product.name}</TableCell>
                              <TableCell className="font-mono text-xs text-slate-500">{product.mongenie_id || '—'}</TableCell>
                              <TableCell className="text-sm text-slate-600">{product.category}</TableCell>
                              <TableCell>
                                {grouped
                                  ? <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Done</Badge>
                                  : <Badge variant="secondary">Pending</Badge>}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                        {visibleProducts.length === 0 && (
                          <TableRow>
                            <TableCell colSpan={6} className="text-center py-10 text-slate-500">
                              {isLoading ? 'Loading…' : 'No products found'}
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>

                    {/* explicit pagination */}
                    <div className="flex items-center justify-center gap-3 pt-4">
                      {hasMoreProducts ? (
                        <>
                          <Button variant="outline" size="sm" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                            Load next ({Math.min(PAGE_SIZE, filteredProducts.length - visibleCount)} more)
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setVisibleCount(filteredProducts.length)}>
                            Load all ({filteredProducts.length})
                          </Button>
                        </>
                      ) : (
                        <p className="text-xs text-slate-400">Showing all {filteredProducts.length} products</p>
                      )}
                    </div>
                  </CardContent>
                </Card>
                </>
              )}
            </>
          )}

          {mainTab === "status" && (
            <>
              <div className="mb-5">
                <SegmentedSwitch
                  value={statusView}
                  onChange={(v) => setStatusView(v as StatusView)}
                  accentClassName="text-slate-900"
                  options={[
                    { value: "all", label: `All Groups (${statusCounts.all})`, icon: LayoutGrid },
                    { value: "pending", label: `Pending (${statusCounts.pending})`, icon: X },
                    { value: "approved", label: `Approved (${statusCounts.approved})`, icon: Check },
                    { value: "notforuse", label: `Not For Use (${statusCounts.notforuse})`, icon: XCircle },
                  ]}
                />
              </div>
              {groupList(true, true)}
            </>
          )}
        </div>
      </div>

      {/* Bulk action bar — grouping only */}
      {mainTab === "grouping" && selectedIds.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white rounded-full shadow-2xl px-4 py-2 flex items-center gap-2">
          <span className="text-sm font-medium px-2">{selectedIds.size} selected</span>
          <Button
            size="sm"
            onClick={openGroupFlow}
            disabled={isBulkSaving}
            className="bg-violet-600 hover:bg-violet-700 text-white rounded-full"
          >
            <Group className="h-4 w-4 mr-1" />
            Group
          </Button>
          <Button
            size="sm"
            onClick={() => setShowSingleDialog(true)}
            disabled={isBulkSaving}
            className="bg-sky-600 hover:bg-sky-700 text-white rounded-full"
          >
            <Package className="h-4 w-4 mr-1" />
            Single
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSelectedIds(new Set())}
            className="text-slate-300 hover:text-white hover:bg-slate-700 rounded-full px-2"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* Group picker dialog — searchable */}
      {showGroupDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-lg max-h-[85vh] flex flex-col">
            <CardHeader>
              <CardTitle>Group {selectedIds.size} product(s)</CardTitle>
              <CardDescription>
                Search and pick an existing group — or leave empty and hit the button to create a new one.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 flex-1 overflow-hidden flex flex-col">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Search group id or product name..."
                  value={groupSearch}
                  onChange={(e) => setGroupSearch(e.target.value)}
                  className="pl-10"
                  autoFocus
                />
              </div>

              <div className="flex-1 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
                {groupOptions.map((g) => {
                  const names = (g.members.length ? g.members.map((m) => m.name) : g.products.split(', ')).slice(0, 4);
                  const extra = (g.members.length ? g.members.length : g.product_count) - names.length;
                  return (
                    <button
                      key={g.ml_group_id}
                      type="button"
                      onClick={() => setGroupChoice(g.ml_group_id)}
                      className={`w-full text-left px-3 py-2.5 ${groupChoice === g.ml_group_id ? 'bg-violet-50' : 'hover:bg-slate-50'}`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-slate-900">{g.ml_group_id}</span>
                        <span className="text-xs text-slate-500">{g.members.length || g.product_count} product(s)</span>
                        {groupChoice === g.ml_group_id && <Check className="h-4 w-4 text-violet-600 ml-auto" />}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {names.map((n, i) => (
                          <span key={i} className="px-1.5 py-0.5 rounded bg-slate-100 text-[11px] text-slate-600">{n}</span>
                        ))}
                        {extra > 0 && <span className="text-[11px] text-slate-400 px-1">+{extra} more</span>}
                      </div>
                    </button>
                  );
                })}
                {groupOptions.length === 0 && (
                  <div className="py-8 text-center text-sm text-slate-500">No groups match "{groupSearch}"</div>
                )}
              </div>

              <div className="flex gap-2">
                <Button
                  onClick={() => doBulkGroup(groupChoice || "NEW")}
                  disabled={isBulkSaving}
                  className="flex-1"
                >
                  {isBulkSaving
                    ? 'Grouping...'
                    : groupChoice
                      ? `Add to group ${groupChoice}`
                      : `Create new group (${selectedIds.size} product(s))`}
                </Button>
                <Button variant="outline" onClick={() => setShowGroupDialog(false)} className="flex-1">
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Single-group status dialog */}
      {showSingleDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <Card className="w-full max-w-sm">
            <CardHeader>
              <CardTitle>Single groups — {selectedIds.size} product(s)</CardTitle>
              <CardDescription>
                Each product gets its own group (for items with no duplicates). Pick its status:
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Button
                onClick={() => createSingleGroups('approved')}
                disabled={isBulkSaving}
                className="w-full bg-green-600 hover:bg-green-700 text-white"
              >
                <Check className="h-4 w-4 mr-2" />
                Approve all as single groups
              </Button>
              <Button
                onClick={() => createSingleGroups('notforuse')}
                disabled={isBulkSaving}
                variant="outline"
                className="w-full text-red-600 border-red-200 hover:bg-red-50"
              >
                <XCircle className="h-4 w-4 mr-2" />
                Not For Use all as single groups
              </Button>
              <Button variant="ghost" onClick={() => setShowSingleDialog(false)} className="w-full">
                Cancel
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

    </div>
  );
}
