// File: app/admin/page.tsx
"use client";

import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { usePersistedState } from "@/hooks/use-persisted-state";
import { useDateContext } from "@/hooks/use-date-context";
import { DateSelector } from "@/components/date-selector";
import {
  Package,
  BarChart3,
  Settings,
  TrendingUp,
  LogOut,
  ArrowLeft,
  FileText,
  Sparkles,
  Database,
  Receipt,
  Calendar,
  Users,
  CreditCard,
  Edit3,
  Cake,
} from "lucide-react";
import { SalesSummaryPage } from "@/components/sales-summary-page";
import { ManageProductsPage } from "@/components/manage-products-page";
import { InsightsPage } from "@/components/insights-page";
import { ReturnsSummaryPage } from "@/components/returns-summary-page";
import { ManageDecorationsPage } from "@/components/manage-decorations-page";
import { ExtraProductsPage } from "@/components/extra-products-page";
import { StockManagementPage } from "@/components/stock-management-page";
import { ExpensesTrackingPage } from "@/components/expenses-tracking-page";
import { PaymentsPage } from "@/components/payments-page";
import { AddSalesPage } from "@/components/edit-sales-page";
import { RecordSalePage } from "@/components/record-sale-page";
import { TodaysStockPage } from "@/components/todays-stock-page";
import { ReturnsPage } from "@/components/newreturns";
import { TodaysSalesPage } from "@/components/todays-sales-page";
import CreditNotesPage from "@/components/credit-notes-page";
import CreditNoteDetailsPage from "@/components/credit-note-details-page";
import TomorrowAIPage from "@/components/tomorrow-ai-page";

import { BirthdayRegistrationPage } from "@/components/birthday-registration-page";
import { BirthdayAnniversariesPage } from "@/components/birthday-anniversaries-page";
import { istMonth } from "@/lib/businessDates";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { RefreshProvider } from "@/hooks/use-refresh";
import { PageLoaderProvider, bumpFetchEpoch } from "@/components/page-loader";

type AdminPage =
  | "dashboard"
  | "sales-summary"
  | "admin"
  | "manage-products"
  | "manage-decorations"
  | "extra-products"
  | "manage-stock"
  | "edit-sales"
  | "record-sale"
  | "expenses"
  | "insights"
  | "returns-summary"
  | "payments"
  | "grm"
  | "todays-stock"
  | "sales"
  | "credit-notes"
  | "credit-note-details"
  | "tomorrow-ai"
  | "birthdays"

export function UserDashboard() {
  const { user, logout } = useAuth();
  const { adminMainDate, setAdminMainDate, isToday } = useDateContext();
  const [currentPage, setCurrentPage] = usePersistedState<AdminPage>('dashboard_currentPage', "dashboard");
  const [selectedCreditNoteId, setSelectedCreditNoteId] = useState<number | null>(null);
  const [selectedCreditNoteMonth, setSelectedCreditNoteMonth] = useState<string>(istMonth());
const [birthdayCount, setBirthdayCount] = useState(0);
const [anniversaryCount, setAnniversaryCount] = useState(0);

useEffect(() => {
  const fetchBirthdayCounts = async () => {
    try {
      const apiUrl =
        process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000";

      const token = localStorage.getItem("token");
      const response = await fetch(`${apiUrl}/api/birthdays`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      if (result.success) {
        const records = result.data || [];

        setBirthdayCount(
          records.filter((r: any) => r.event_type === "birthday").length
        );

        setAnniversaryCount(
          records.filter((r: any) => r.event_type === "anniversary").length
        );
      }
    } catch (error) {
      console.error("Failed to fetch birthday counts:", error);
    }
  };

  fetchBirthdayCounts();
}, []);

  // ---- In-app navigation: simple stack for reliable one-step back ----
  const navStackRef = useRef<AdminPage[]>([]);

  const navigate = (page: AdminPage) => {
    if (page === currentPage) return;
    bumpFetchEpoch();
    navStackRef.current.push(currentPage);
    if (navStackRef.current.length > 20) navStackRef.current.shift();
    setCurrentPage(page);
  };

  const goBack = () => {
    bumpFetchEpoch();
    const prev = navStackRef.current.pop();
    setCurrentPage(prev ?? "dashboard");
  };

  type DashItem = {
    title?: string;
    description?: string;
    icon?: any;
    page?: AdminPage;
    color?: string;
    isDark?: boolean;
    highlight?: boolean;
    divider?: "light" | "heavy";
  };

  const dashboardItems: DashItem[] = [
    {
      title: "Sales",
      description: "View sales by date",
      icon: BarChart3,
      page: "sales" as AdminPage,
      color: "bg-gradient-to-br from-cyan-500 to-cyan-600 text-white shadow-cyan-200",
    },
    {
      title: "Sales Summary",
      description: "View detailed sales with totals",
      icon: BarChart3,
      page: "sales-summary" as AdminPage,
      color: "bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-emerald-200",
    },
    {
      title: "Credit Notes",
      description: "View and manage credit notes",
      icon: CreditCard,
      page: "credit-notes" as AdminPage,
      color: "bg-gradient-to-br from-teal-500 to-teal-600 text-white shadow-teal-200",
    },
    {
      title: "Returns Summary",
      description: "View returns summary, total loss and trends",
      icon: FileText,
      page: "returns-summary" as AdminPage,
      color: "bg-gradient-to-br from-amber-500 to-amber-600 text-white shadow-amber-200",
    },
    { divider: "light" },
    {
      title: "Expenses",
      description: "Track business expenses",
      icon: Receipt,
      page: "expenses" as AdminPage,
      color: "bg-gradient-to-br from-red-500 to-red-600 text-white shadow-red-200",
    },
    {
      title: "Extra Products",
      description: "Sell & manage add-on products",
      icon: Package,
      page: "extra-products" as AdminPage,
      color: "bg-gradient-to-br from-violet-500 to-violet-600 text-white shadow-violet-200",
    },
    {
      title: "Birthdays & Anniversaries",
      description: "Manage customer event registrations",
      icon: Cake,
      page: "birthdays" as AdminPage,
      color: "bg-gradient-to-br from-pink-500 to-rose-600 text-white shadow-pink-200",
    },
    { divider: "heavy" },
    {
      title: "Events AI",
      description: "Demand forecasting system",
      icon: Sparkles,
      page: "tomorrow-ai" as AdminPage,
      color: "bg-gradient-to-br from-slate-800 via-slate-700 to-slate-900 text-white shadow-slate-300",
      isDark: true,
    },
    {
      title: "Payments",
      description: "Manage invoices and credit notes",
      icon: CreditCard,
      page: "payments" as AdminPage,
      color: "bg-gradient-to-br from-teal-500 to-teal-600 text-white shadow-teal-200",
    },
    {
      title: "Net Business",
      description: "Sales analytics and trends",
      icon: TrendingUp,
      page: "insights" as AdminPage,
      color: "bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-emerald-200",
      highlight: true,
    },
  ];

  const renderPage = () => {
    switch (currentPage) {
      case "sales-summary":
        return <SalesSummaryPage onBack={goBack} />;
      case "returns-summary":
        return <ReturnsSummaryPage onBack={goBack} />;
      case "admin":
        return (
          <div className="flex-1 bg-white flex px-[3px]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-4xl m-auto p-6">
              <div
                onClick={() => navigate("manage-products")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-violet-500 to-violet-600 text-white shadow-violet-200 flex items-center justify-center">
                      <Settings className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Manage Products
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("manage-decorations")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-rose-500 to-rose-600 text-white shadow-rose-200 flex items-center justify-center">
                      <Sparkles className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Manage Decorations
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("manage-stock")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-600 text-white shadow-indigo-200 flex items-center justify-center">
                      <Database className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Stock Management
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("edit-sales")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-orange-500 to-orange-600 text-white shadow-orange-200 flex items-center justify-center">
                      <Edit3 className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Add Sales
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("record-sale")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-emerald-200 flex items-center justify-center">
                      <BarChart3 className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Record Sale
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("grm")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-green-500 to-green-600 text-white shadow-green-200 flex items-center justify-center">
                      <Package className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Returns
                    </h3>
                  </div>
                </div>
              </div>
              <div
                onClick={() => navigate("todays-stock")}
                className="group cursor-pointer"
              >
                <div className="bg-gradient-to-br from-white via-slate-50 to-slate-100 rounded-lg border border-slate-200 shadow-lg transition-all duration-200 p-6 h-full hover:-translate-y-0.5">
                  <div className="flex flex-col items-center text-center space-y-4">
                    <div className="w-12 h-12 rounded-lg bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-blue-200 flex items-center justify-center">
                      <Calendar className="h-6 w-6 text-white" />
                    </div>
                    <h3 className="text-sm font-medium text-slate-900 leading-tight">
                      Today's Stock
                    </h3>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      case "manage-products":
        return <ManageProductsPage onBack={goBack} />;
      case "manage-decorations":
        return <ManageDecorationsPage onBack={goBack} />;
      case "extra-products":
        return <ExtraProductsPage onBack={goBack} />;
      case "manage-stock":
        return <StockManagementPage onBack={goBack} />;
      case "edit-sales":
        return <AddSalesPage onBack={goBack} />;
      case "record-sale":
        return <RecordSalePage onBack={goBack} />;
      case "grm":
        return <ReturnsPage onBack={goBack} />;
      case "todays-stock":
        return <TodaysStockPage onBack={goBack} />;
      case "sales":
        return <TodaysSalesPage onBack={goBack} />;
      case "credit-notes":
        return (
          <CreditNotesPage
            onBack={goBack}
            onViewCreditNote={(id, month) => {
              setSelectedCreditNoteId(id);
              setSelectedCreditNoteMonth(month);
              navigate("credit-note-details");
            }}
            initialMonth={istMonth()}
          />
        );
      case "credit-note-details":
        return selectedCreditNoteId ? (
          <CreditNoteDetailsPage 
            creditNoteId={selectedCreditNoteId} 
            selectedMonth={selectedCreditNoteMonth}
            onBack={goBack} 
          />
        ) : (
          <div className="h-full bg-white flex items-center justify-center">
            <div className="text-center">
              <p className="text-muted-foreground">No credit note selected</p>
              <Button onClick={goBack} className="mt-4">
                Go Back
              </Button>
            </div>
          </div>
        );
      case "expenses":
        return <ExpensesTrackingPage onBack={goBack} />;
      case "insights":
        return <InsightsPage onBack={goBack} />;
      case "payments":
        return <PaymentsPage onBack={goBack} />;
      case "tomorrow-ai":
        return <TomorrowAIPage />;  
      case "birthdays":
  return (
    <BirthdayAnniversariesPage
      onBack={goBack}
    />
  );
      default:
        return (
          <div className="flex-1 bg-white flex px-[3px]">
            {/* Dashboard Grid */}
            <div className="grid grid-cols-2 gap-6 max-w-4xl m-auto p-6">
              {dashboardItems.map((item, idx) => {
                if (item.divider) {
                  return (
                    <div key={`divider-${idx}`} className="col-span-2 -my-3">
                      <div className={item.divider === "heavy" ? "border-t-2 border-slate-300" : "border-t border-slate-100"} />
                    </div>
                  );
                }
                const Icon = item.icon;
                const isDarkCard = item.isDark;
                const isFullWidth = item.page === "birthdays" || item.page === "insights";
                const isHighlighted = item.highlight;
                return (
                  <div
                    key={`${item.title}-${idx}`}
                    onClick={() => item.page && navigate(item.page)}
                    className={`group cursor-pointer ${isFullWidth ? "col-span-2 w-full" : ""}`}
                  >
                    <div className={`${isHighlighted
                      ? 'bg-gradient-to-br from-emerald-300 via-teal-300 to-cyan-300 border-emerald-200 shadow-emerald-100'
                      : isDarkCard
                      ? 'bg-gradient-to-br from-slate-800 via-slate-700 to-slate-900 border-slate-600 shadow-slate-300'
                      : 'bg-gradient-to-br from-white via-slate-50 to-slate-100 border-slate-200 shadow-lg'
                    } rounded-lg border transition-all duration-200 p-6 h-full hover:-translate-y-0.5`}>
                      <div className="flex flex-col items-center text-center space-y-4">
                        <div className={`${isHighlighted ? 'bg-white/80' : isDarkCard ? 'bg-white/15' : item.color} w-12 h-12 rounded-lg flex items-center justify-center`}>
                          <Icon className={`h-6 w-6 ${isHighlighted ? 'text-emerald-700' : 'text-white'}`} />
                        </div>
                        <h3 className={`text-sm font-medium leading-tight ${isDarkCard ? 'text-white' : 'text-slate-900'}`}>
                          {item.title}
                        </h3>
                        {item.page === "birthdays" && (
                          <div className="flex gap-3 text-xs font-medium text-slate-600">
                            <span className="rounded-full bg-orange-100 px-2 py-1 text-orange-700">
                              🎂 {birthdayCount} Birthdays
                            </span>
                            <span className="rounded-full bg-pink-100 px-2 py-1 text-pink-700">
                              ❤️ {anniversaryCount} Anniversaries
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
    }
  };

  if (!user) return <div className="container mx-auto px-4 py-8 text-center text-red-600">Please log in</div>;

  return (
    <RefreshProvider>
    <PageLoaderProvider activePage={currentPage}>
    <div className="h-screen flex flex-col bg-background overflow-hidden">
      <header className="bg-gradient-to-r from-pink-50 via-rose-50/70 to-white border-b border-pink-100 shadow-sm shadow-pink-100/50 flex-shrink-0">
        <div className="container mx-auto px-3 sm:px-4 py-3 sm:py-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
            <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
              {currentPage !== "dashboard" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={goBack}
                  className="flex items-center gap-2 bg-white/80 hover:bg-pink-50 text-pink-700 hover:text-pink-800 border border-pink-200 hover:border-pink-300 rounded-full transition-all duration-200 flex-shrink-0 shadow-sm"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Back
                </Button>
              )}
              <div className="min-w-0 flex-1">
                <button
                  onClick={() => currentPage !== "dashboard" && navigate("dashboard")}
                  className="flex items-center gap-3 rounded-2xl px-3 py-2 -ml-3 hover:bg-pink-100/60 transition-colors text-left"
                  title="Go to home"
                >
                  <div className="w-10 h-10 rounded-full bg-gradient-to-br from-pink-500 to-rose-500 text-white flex items-center justify-center font-bold text-sm shadow-md shadow-pink-200 flex-shrink-0">
                    {(user?.username || "U").charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-widest text-pink-500 leading-none">Welcome back</p>
                    <h1 className="text-base sm:text-xl font-bold text-slate-900 truncate leading-tight mt-1">{user?.username}</h1>
                  </div>
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <div className="flex-1 sm:flex-none bg-white/80 backdrop-blur rounded-full border border-pink-100 shadow-sm shadow-pink-100/40 px-2 py-1">
                <DateSelector selectedDate={adminMainDate} onDateChange={setAdminMainDate} />
              </div>
              <Button variant="outline" onClick={logout} className="flex items-center gap-2 bg-white/80 hover:bg-pink-50 text-pink-700 hover:text-pink-800 border border-pink-200 hover:border-pink-300 rounded-full transition-all duration-200 flex-shrink-0">
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">Sign Out</span>
                <span className="sm:hidden">Out</span>
              </Button>
            </div>
          </div>
        </div>
      </header>
      <div className="flex-1 min-h-0 flex flex-col">
        <PTRBridge>
          <div key={currentPage} className="page-enter flex-1 min-h-0 flex flex-col">
            {renderPage()}
          </div>
        </PTRBridge>
        <footer className="shrink-0 py-2 text-center text-[10px] text-slate-400">
          © 2027 MonGenie. All rights reserved.
        </footer>
      </div>
    </div>
    </PageLoaderProvider>
    </RefreshProvider>
  );
}

function PTRBridge({ children }: { children: React.ReactNode }) {
  // Full reload — refreshKey only reaches ~9 pages, so in-app refresh left
  // most pages showing stale data. A real reload always works everywhere.
  return <PullToRefresh onRefresh={() => window.location.reload()}>{children}</PullToRefresh>;
}