"use client"

import { useState, useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useAuth } from "@/hooks/use-auth"
import { useDateContext } from "@/hooks/use-date-context"
import { usePersistedState } from "@/hooks/use-persisted-state"
import {
  Upload,
  ShoppingCart,
  Package,
  BarChart3,
  LogOut,
  ArrowLeft,
  RotateCcw,
  Calendar,
  CheckCircle,
  Settings,
  Sparkles,
  Layers,
  Store,
  TrendingUp,
  UserCog,
} from "lucide-react"
import { UploadInvoicePage } from "@/components/upload-invoice-page"
import { RecordSalePage } from "@/components/record-sale-page"
import { TodaysStockPage } from "@/components/todays-stock-page"
import { TodaysSalesPage } from "@/components/todays-sales-page"
import { ReturnsPage } from "@/components/newreturns"
import { ManageProductsPage } from "@/components/manage-products-page"
import { ManageDecorationsPage } from "@/components/manage-decorations-page"
import { StockManagementPage } from "@/components/stock-management-page"
import { AddSalesPage } from "@/components/edit-sales-page"
import { MLGroupsPage } from "@/components/ml-groups-page"
import { ManageEventsPage } from "@/components/manage-events-page"
import { ManageStoresPage } from "@/components/manage-stores-page"
import { ManageDevelopersPage } from "@/components/manage-developers-page"
import { StoreCredentialsPage } from "@/components/store-credentials-page"
import { StoreSetupPage } from "@/components/store-setup-page"
import { OverallAnalyticsPage } from "@/components/overall-analytics-page"
import { MasterProductsPage } from "@/components/master-products-page"
import { useToast } from "@/hooks/use-toast"
import { apiClient } from "@/lib/apiClient"
import { PageLoaderProvider, bumpFetchEpoch } from "@/components/page-loader"
import { PullToRefresh } from "@/components/pull-to-refresh"
import { RefreshProvider, useRefresh } from "@/hooks/use-refresh"
import { LiveNowCard } from "@/components/live-now-card"

type StaffPage = "dashboard" | "upload-invoice" | "record-sale" | "stock" | "sales-summary" | "returns" | "manage-products" | "manage-decorations" | "manage-stock" | "edit-sales" | "ml-groups" | "manage-events" | "manage-stores" | "manage-developers" | "store-credentials" | "store-setup" | "overall-analytics" | "master-products" | "store-view"

interface Store {
  id: number
  store_code: string
  store_name: string
  status: string
  created_at: string
}

export function StaffDashboard() {
  return (
    <RefreshProvider>
      <StaffDashboardInner />
    </RefreshProvider>
  )
}

function PTRBridge({ children }: { children: React.ReactNode }) {
  const { triggerRefresh } = useRefresh();
  return <PullToRefresh onRefresh={triggerRefresh}>{children}</PullToRefresh>;
}

function StaffDashboardInner() {
  const { user, logout } = useAuth()
  const { refreshKey } = useRefresh()
  const { selectedDate, isToday, endDay, isDayEnded, staffCanEndDay } = useDateContext()
  const { toast } = useToast()
  const [currentPage, setCurrentPage] = usePersistedState<StaffPage>('staff_current_page', "dashboard")
  const [hasInvoice, setHasInvoice] = useState(false)
  const [stores, setStores] = useState<Store[]>([])
  const [selectedStore, setSelectedStore] = useState<Store | null>(null)

  useEffect(() => {
    const checkInvoice = async () => {
      try {
        const response = await apiClient(`/api/invoices?date=${selectedDate}`) as any[]
        setHasInvoice(!!response.length)
      } catch (err) {
      }
    }
    if (isToday) checkInvoice()
  }, [selectedDate, isToday])

  const handleEndDay = () => {
    endDay()
    toast({
      title: "Day Ended Successfully",
      description: "The day has been ended and advanced to the next date. All data has been saved.",
    })
  }

  useEffect(() => {
    fetchStores()
  }, [refreshKey])

  const fetchStores = async () => {
    try {
      const response = await apiClient("/api/stores") as { success?: boolean; stores?: Store[] } | Store[]
      const list = Array.isArray(response) ? response : (response.stores || [])
      setStores(list.filter((s) => s.status === "active"))
    } catch (err) {
      console.error("Failed to fetch stores", err)
    }
  }

  // ---- In-app navigation: simple stack for reliable one-step back ----
  const navStackRef = useRef<StaffPage[]>([])

  const applyPage = (page: StaffPage) => {
    bumpFetchEpoch()
    if (page === "dashboard") setSelectedStore(null)
    setCurrentPage(page)
  }

  const navigate = (page: StaffPage) => {
    if (page === currentPage) return
    navStackRef.current.push(currentPage)
    if (navStackRef.current.length > 20) navStackRef.current.shift()
    applyPage(page)
  }

  const goBack = () => {
    const prev = navStackRef.current.pop()
    applyPage(prev ?? "dashboard")
  }

  const handleNavigateToStore = (storeId: number, page: string) => {
    setSelectedStore(stores.find(s => s.id === storeId) || null)
    navigate(page as StaffPage)
  }

  const renderStoreView = () => {
    if (!selectedStore) return null

    return (
      <main className="container mx-auto px-4 py-8">
        <div className="mb-6">
          <h1 className="text-3xl font-bold">{selectedStore.store_name}</h1>
          <p className="text-muted-foreground">Store Code: {selectedStore.store_code}</p>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:gap-6 max-w-4xl mx-auto p-4 sm:p-6">
          {storeFunctionItems.map((item) => {
            const Icon = item.icon
            return (
              <div
                key={item.title}
                onClick={() => {
                  if (!item.disabled) {
                    localStorage.setItem('selectedStoreId', selectedStore.id.toString());
                    navigate(item.page);
                  }
                }}
                className={`group cursor-pointer ${item.disabled ? "opacity-50" : ""}`}
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className={`w-12 h-12 rounded-lg ${item.color} flex items-center justify-center`}>
                      <Icon className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      {item.title}
                    </h3>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </main>
    )
  }

  const mainDashboardItems = [
    {
      title: "Manage Events",
      description: "Manage events across all stores",
      icon: Sparkles,
      page: "manage-events" as StaffPage,
      color: "bg-gradient-to-br from-purple-500 to-purple-600 text-white shadow-purple-200",
      disabled: false,
    },
    {
      title: "Product Groups",
      description: "Group duplicate products for unified forecasting (common across all stores)",
      icon: Layers,
      page: "ml-groups" as StaffPage,
      color: "bg-gradient-to-br from-cyan-500 to-cyan-600 text-white shadow-cyan-200",
      disabled: false,
    },
    {
      title: "Store Setup",
      description: "Create stores and import historical data from Gmail",
      icon: Store,
      page: "store-setup" as StaffPage,
      color: "bg-gradient-to-br from-teal-500 to-teal-600 text-white shadow-teal-200",
      disabled: false,
    },
    {
      title: "Manage Stores",
      description: "Manage bakery stores",
      icon: Store,
      page: "manage-stores" as StaffPage,
      color: "bg-gradient-to-br from-slate-600 to-slate-700 text-white shadow-slate-300",
      disabled: false,
    },
    {
      title: "Manage Developer",
      description: "Create and manage developer credentials",
      icon: UserCog,
      page: "manage-developers" as StaffPage,
      color: "bg-gradient-to-br from-fuchsia-500 to-fuchsia-600 text-white shadow-fuchsia-200",
      disabled: false,
    },
    {
      title: "Manage Products",
      description: "Manage products (common catalog for all stores)",
      icon: Settings,
      page: "manage-products" as StaffPage,
      color: "bg-gradient-to-br from-violet-500 to-violet-600 text-white shadow-violet-200",
      disabled: false,
    },
  ]

  const storeFunctionItems = [
    {
      title: "Upload",
      description: "Add stock from van invoice",
      icon: Upload,
      page: "upload-invoice" as StaffPage,
      color: "bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-blue-200",
      disabled: !isToday || isDayEnded,
    },
    {
      title: "Record Sale",
      description: "Record customer purchases",
      icon: ShoppingCart,
      page: "record-sale" as StaffPage,
      color: "bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-emerald-200",
      disabled: false,
    },
    {
      title: "Today's Stock",
      description: "View available inventory",
      icon: Package,
      page: "stock" as StaffPage,
      color: "bg-gradient-to-br from-violet-500 to-violet-600 text-white shadow-violet-200",
      disabled: false,
    },
    {
      title: "Returns",
      description: "Process GRM and GVN returns",
      icon: RotateCcw,
      page: "returns" as StaffPage,
      color: "bg-gradient-to-br from-amber-500 to-amber-600 text-white shadow-amber-200",
      disabled: false,
    },
    {
      title: "Manage Decorations",
      description: "Manage store decorations",
      icon: Sparkles,
      page: "manage-decorations" as StaffPage,
      color: "bg-gradient-to-br from-rose-500 to-rose-600 text-white shadow-rose-200",
      disabled: false,
    },
    {
      title: "Stock Management",
      description: "Manage stock batches",
      icon: Package,
      page: "manage-stock" as StaffPage,
      color: "bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-indigo-200",
      disabled: false,
    },
    {
      title: "Add Sales",
      description: "Add sales entries",
      icon: BarChart3,
      page: "edit-sales" as StaffPage,
      color: "bg-gradient-to-br from-orange-500 to-orange-600 text-white shadow-orange-200",
      disabled: false,
    },
  ]

  const renderPage = () => {
    const storeId = selectedStore?.id
    switch (currentPage) {
      case "upload-invoice":
        return <UploadInvoicePage onBack={goBack} storeId={storeId} />
      case "record-sale":
        return <RecordSalePage onBack={goBack} storeId={storeId} />
      case "stock":
        return <TodaysStockPage onBack={goBack} storeId={storeId} />
      case "sales-summary":
        return <TodaysSalesPage onBack={goBack} storeId={storeId} />
      case "returns":
        return <ReturnsPage onBack={goBack} storeId={storeId} />
      case "manage-products":
        return <ManageProductsPage onBack={goBack} storeId={storeId} />
      case "manage-decorations":
        return <ManageDecorationsPage onBack={goBack} storeId={storeId} />
      case "manage-stock":
        return <StockManagementPage onBack={goBack} storeId={storeId} />
      case "edit-sales":
        return <AddSalesPage onBack={goBack} storeId={storeId} />
      case "ml-groups":
        return <MLGroupsPage onBack={goBack} />
      case "manage-events":
        return <ManageEventsPage onBack={goBack} />
      case "manage-stores":
        return <ManageStoresPage onBack={goBack} onNavigateToStore={handleNavigateToStore} />
      case "store-setup":
        return <StoreSetupPage onBack={goBack} />
      case "manage-developers":
        return <ManageDevelopersPage onBack={goBack} />
      case "store-credentials":
        return <StoreCredentialsPage storeId={storeId} onBack={goBack} />
      case "overall-analytics":
        return <OverallAnalyticsPage onBack={goBack} />
      case "master-products":
        return <MasterProductsPage onBack={goBack} />
      case "store-view":
        return renderStoreView()
      default:
        return (
          <main className="container mx-auto px-4 py-8">
            <div className="space-y-8">
              {user?.role === "super_admin" && <LiveNowCard />}
              {/* 5 Main Cards */}
              <div>
                <div className="grid grid-cols-2 gap-4 sm:gap-6 max-w-6xl mx-auto p-4 sm:p-6">
                  {mainDashboardItems.map((item) => {
                    const Icon = item.icon
                    return (
                      <div
                        key={item.title}
                        onClick={() => !item.disabled && navigate(item.page)}
                        className={`group cursor-pointer ${item.disabled ? "opacity-50" : ""}`}
                      >
                        <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full">
                          <div className="flex flex-col items-center text-center space-y-4">
                            <div className={`w-12 h-12 rounded-lg ${item.color} flex items-center justify-center`}>
                              <Icon className="h-6 w-6 text-white" />
                            </div>
                            <h3 className="text-sm font-medium text-slate-900 leading-tight">
                              {item.title}
                            </h3>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

            </div>
          </main>
        )
    }
  }

  return (
    <PageLoaderProvider activePage={currentPage}>
    <div className="min-h-screen bg-background">
      <header className="bg-gradient-to-r from-pink-50 via-rose-50/70 to-white border-b border-pink-100 shadow-sm shadow-pink-100/50">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-4">
            {currentPage !== "dashboard" && (
              <Button
                variant="ghost"
                size="sm"
                onClick={goBack}
                className="flex items-center gap-2 bg-white/80 hover:bg-pink-50 text-pink-700 hover:text-pink-800 border border-pink-200 hover:border-pink-300 rounded-full transition-all duration-200 shadow-sm"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </Button>
            )}
            <button
              onClick={() => currentPage !== "dashboard" && navigate("dashboard")}
              className="rounded-xl px-3 py-2 -ml-3 hover:bg-pink-100/60 transition-colors text-left"
              title="Go to home"
            >
              <p className="text-[11px] font-semibold uppercase tracking-widest text-pink-500 leading-none">Welcome back</p>
              <p className="text-base sm:text-lg font-bold text-slate-900 leading-tight mt-0.5">{user?.username}</p>
            </button>
          </div>
          <div className="flex items-center gap-2">
            {staffCanEndDay && (
              <Button variant="outline" onClick={handleEndDay} className="flex items-center gap-2 bg-transparent">
                <CheckCircle className="h-4 w-4" />
                End Day
              </Button>
            )}
            <Button variant="outline" onClick={logout} className="flex items-center gap-2 bg-transparent">
              <LogOut className="h-4 w-4" />
              Sign Out
            </Button>
          </div>
        </div>
      </header>

      <div key={currentPage} className="page-enter flex-1">
        <PTRBridge>
          {renderPage()}
        </PTRBridge>
      </div>
      <footer className="shrink-0 py-2 text-center text-[10px] text-slate-400">
        © 2027 MonGenie. All rights reserved.
      </footer>
    </div>
    </PageLoaderProvider>
  )
}

// Backward-compatible export for AdminDashboard import
export const StaffFunctionsPage = StaffDashboard;