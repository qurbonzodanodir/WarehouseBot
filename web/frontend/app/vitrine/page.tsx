"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import {
  api,
  UserMe,
  VitrineProduct,
  VitrineRequest,
  VitrineRequestStatus,
  VitrineStore,
  VitrineStoreStock,
} from "@/lib/api";
import { getStoredUser, isAuthenticated } from "@/lib/auth";
import { compressImage } from "@/lib/imageUpload";
import { useToast } from "@/lib/ToastContext";
import {
  ArrowRightLeft,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Layers,
  Minus,
  Package,
  Plus,
  Search,
  Store as StoreIcon,
  Warehouse,
  X,
} from "lucide-react";

type TabType = "products" | "requests";
type SimpleVitrineAction = "transfer" | "to_warehouse";

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function VitrinePage() {
  const router = useRouter();
  const { showToast } = useToast();

  const [user, setUser] = useState<UserMe | null>(null);
  const [mounted, setMounted] = useState(false);

  const [activeTab, setActiveTab] = useState<TabType>("products");

  // Products state
  const [products, setProducts] = useState<VitrineProduct[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [selectedBrand, setSelectedBrand] = useState<string>("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});

  // Filters
  const [stores, setStores] = useState<VitrineStore[]>([]);
  const [brands, setBrands] = useState<string[]>([]);

  // Requests state
  const [requests, setRequests] = useState<VitrineRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [statusFilter, setStatusFilter] = useState<VitrineRequestStatus | "all">("pending");
  const [pendingCount, setPendingCount] = useState(0);
  const [processingId, setProcessingId] = useState<number | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);

  // Action modal state (mobile friendly, lock background scroll)
  const [modalProduct, setModalProduct] = useState<VitrineProduct | null>(null);
  const [modalStoreStock, setModalStoreStock] = useState<VitrineStoreStock | null>(null);
  const [actionType, setActionType] = useState<SimpleVitrineAction>("transfer");
  const [toStoreId, setToStoreId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [comment, setComment] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  // Photo upload & lightbox state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetProductId, setUploadTargetProductId] = useState<number | null>(null);
  const [uploadingPhotoId, setUploadingPhotoId] = useState<number | null>(null);
  const [previewPhotoProduct, setPreviewPhotoProduct] = useState<VitrineProduct | null>(null);

  useEffect(() => {
    setMounted(true);
    if (!isAuthenticated()) {
      router.push("/login");
      return;
    }
    const stored = getStoredUser();
    setUser(stored);
    if (stored && !["vitrine", "owner", "admin"].includes(stored.role)) {
      router.push("/dashboard");
    }
  }, [router]);

  // Lock background scroll when modal or photo lightbox is open
  useEffect(() => {
    if ((modalProduct && modalStoreStock) || previewPhotoProduct) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [modalProduct, modalStoreStock, previewPhotoProduct]);

  // Debounce search for smooth mobile typing
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadFilters = useCallback(async () => {
    try {
      const [storesRes, brandsRes] = await Promise.all([
        api.getVitrineStores(),
        api.getVitrineBrands(),
      ]);
      setStores(storesRes);
      setBrands(brandsRes);
    } catch {
      // ignore initial filter load error
    }
  }, []);

  const loadPendingCount = useCallback(async () => {
    try {
      const res = await api.getVitrinePendingCount();
      setPendingCount(res.count);
    } catch {
      // ignore
    }
  }, []);

  const loadProducts = useCallback(async () => {
    setLoadingProducts(true);
    try {
      const res = await api.getVitrineProducts({
        search: debouncedSearch || undefined,
        brand: selectedBrand || undefined,
        store_id: selectedStoreId ?? undefined,
        page,
        page_size: 30,
      });
      setProducts(res.items);
      setTotal(res.total);
      setTotalPages(res.total_pages);
    } catch (error) {
      showToast(getErrorMessage(error, "Ошибка загрузки товаров витрины"), "error");
    } finally {
      setLoadingProducts(false);
    }
  }, [debouncedSearch, selectedBrand, selectedStoreId, page, showToast]);

  const loadRequests = useCallback(async () => {
    setLoadingRequests(true);
    try {
      const res = await api.getVitrineRequests(
        statusFilter === "all" ? undefined : statusFilter
      );
      setRequests(res);
    } catch (error) {
      showToast(getErrorMessage(error, "Ошибка загрузки заявок"), "error");
    } finally {
      setLoadingRequests(false);
    }
  }, [statusFilter, showToast]);

  useEffect(() => {
    if (!mounted) return;
    loadFilters();
    loadPendingCount();
  }, [mounted, loadFilters, loadPendingCount]);

  useEffect(() => {
    if (!mounted) return;
    if (activeTab === "products") {
      loadProducts();
    }
  }, [mounted, activeTab, loadProducts]);

  useEffect(() => {
    if (!mounted) return;
    if (activeTab === "requests") {
      loadRequests();
    }
  }, [mounted, activeTab, loadRequests]);

  function triggerPhotoUpload(productId: number) {
    setUploadTargetProductId(productId);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  }

  async function handlePhotoSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const targetId = uploadTargetProductId;
    if (!file || !targetId) return;

    setUploadingPhotoId(targetId);
    try {
      const compressed = await compressImage(file, 1000, 0.82);
      const res = await api.uploadProductPhoto(targetId, compressed);
      setProducts((prev) =>
        prev.map((p) => (p.product_id === targetId ? { ...p, photo_url: res.photo_url } : p))
      );
      setPreviewPhotoProduct((prev) =>
        prev && prev.product_id === targetId ? { ...prev, photo_url: res.photo_url } : prev
      );
      showToast("Фото сохранено", "success");
    } catch (error) {
      showToast(getErrorMessage(error, "Не удалось загрузить фото"), "error");
    } finally {
      setUploadingPhotoId(null);
      setUploadTargetProductId(null);
    }
  }

  function toggleProduct(productId: number) {
    setExpandedIds((prev) => ({
      ...prev,
      [productId]: !prev[productId],
    }));
  }

  function openActionModal(product: VitrineProduct, storeStock: VitrineStoreStock) {
    const available = Math.max(0, storeStock.quantity - storeStock.pending_outgoing);
    if (available <= 0) {
      showToast("Весь остаток уже в заявках на проверку", "error");
      return;
    }
    const otherStores = stores.filter((s) => s.id !== storeStock.store_id);
    setModalProduct(product);
    setModalStoreStock(storeStock);
    setActionType(otherStores.length > 0 ? "transfer" : "to_warehouse");
    setToStoreId(otherStores.length > 0 ? otherStores[0].id : null);
    setQuantity(1);
    setComment("");
  }

  function closeModal() {
    setModalProduct(null);
    setModalStoreStock(null);
  }

  async function handleSubmitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!modalProduct || !modalStoreStock) return;

    if (actionType === "transfer" && !toStoreId) {
      showToast("Выберите магазин назначения", "error");
      return;
    }

    setSubmitting(true);
    try {
      await api.createVitrineRequest({
        product_id: modalProduct.product_id,
        from_store_id: modalStoreStock.store_id,
        to_store_id: actionType === "transfer" ? toStoreId : null,
        action_type: actionType,
        quantity,
        comment: comment.trim() || null,
      });
      showToast("Добавлено в список для проверки шефу", "success");
      closeModal();
      loadProducts();
      loadPendingCount();
    } catch (error) {
      showToast(getErrorMessage(error, "Не удалось создать заявку"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApproveRequest(id: number) {
    setProcessingId(id);
    try {
      await api.approveVitrineRequest(id);
      showToast("Одобрено! Главный склад и витрина обновлены", "success");
      loadRequests();
      loadPendingCount();
    } catch (error) {
      showToast(getErrorMessage(error, "Ошибка одобрения"), "error");
    } finally {
      setProcessingId(null);
    }
  }

  async function handleRejectRequest(id: number) {
    setProcessingId(id);
    try {
      await api.rejectVitrineRequest(id);
      showToast("Отклонено", "success");
      loadRequests();
      loadPendingCount();
    } catch (error) {
      showToast(getErrorMessage(error, "Ошибка отклонения"), "error");
    } finally {
      setProcessingId(null);
    }
  }

  async function handleApproveAll() {
    setApprovingAll(true);
    try {
      const res = await api.approveAllVitrineRequests();
      showToast(`Одобрено: ${res.approved_count}. Остатки обновлены`, "success");
      loadRequests();
      loadPendingCount();
    } catch (error) {
      showToast(getErrorMessage(error, "Не удалось одобрить все заявки"), "error");
    } finally {
      setApprovingAll(false);
    }
  }

  if (!mounted || !user) return null;

  const availableInModal = modalStoreStock
    ? Math.max(0, modalStoreStock.quantity - modalStoreStock.pending_outgoing)
    : 1;
  const targetStores = modalStoreStock
    ? stores.filter((s) => s.id !== modalStoreStock.store_id)
    : [];

  return (
    <div style={{ display: "flex" }}>
      <Sidebar />
      <main className="main-layout" style={{ paddingBottom: 80 }}>
        {/* Header */}
        <div style={{ marginBottom: 14 }}>
          <h1 style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "1.3rem" }}>
            <Layers size={22} style={{ color: "var(--accent)" }} />
            Товары на витрине
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>
            Нажмите на товар, чтобы увидеть магазины и оформить перенос
          </p>
        </div>

        {/* Mobile-friendly Tabs */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
            marginBottom: 14,
            background: "var(--bg-card)",
            padding: 6,
            borderRadius: 12,
            border: "1px solid var(--border)",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("products")}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "12px 10px",
              borderRadius: 8,
              border: "none",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: 14,
              background: activeTab === "products" ? "var(--accent)" : "transparent",
              color: activeTab === "products" ? "#fff" : "var(--text-secondary)",
              transition: "all 0.15s",
            }}
          >
            <Package size={18} />
            Товары
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("requests")}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              padding: "12px 10px",
              borderRadius: 8,
              border: "none",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: 14,
              background: activeTab === "requests" ? "var(--accent)" : "transparent",
              color: activeTab === "requests" ? "#fff" : "var(--text-secondary)",
              transition: "all 0.15s",
            }}
          >
            <Clock size={18} />
            <span>На проверку</span>
            {pendingCount > 0 && (
              <span
                style={{
                  background: "var(--yellow)",
                  color: "#000",
                  fontSize: 11,
                  fontWeight: 800,
                  padding: "2px 7px",
                  borderRadius: 999,
                  lineHeight: "14px",
                }}
              >
                {pendingCount}
              </span>
            )}
          </button>
        </div>

        {/* TAB 1: PRODUCTS ACCORDION LIST */}
        {activeTab === "products" && (
          <div>
            {/* Search + Filters */}
            <div className="card" style={{ padding: 12, marginBottom: 12 }}>
              <div style={{ position: "relative", marginBottom: 10 }}>
                <Search
                  size={18}
                  style={{
                    position: "absolute",
                    left: 12,
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--text-muted)",
                  }}
                />
                <input
                  className="input"
                  type="text"
                  placeholder="Поиск по артикулу или фирме..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  style={{
                    paddingLeft: 38,
                    paddingRight: searchInput ? 38 : 12,
                    height: 44,
                    fontSize: 16,
                    width: "100%",
                  }}
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput("")}
                    aria-label="Очистить поиск"
                    style={{
                      position: "absolute",
                      right: 10,
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "transparent",
                      border: "none",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                      padding: 4,
                    }}
                  >
                    <X size={18} />
                  </button>
                )}
              </div>

              {/* Store filter chips */}
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  overflowX: "auto",
                  paddingBottom: 2,
                  marginBottom: 10,
                  WebkitOverflowScrolling: "touch",
                  scrollbarWidth: "none",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedStoreId(null);
                    setPage(1);
                  }}
                  style={{
                    flexShrink: 0,
                    padding: "7px 12px",
                    borderRadius: 999,
                    border: "1px solid var(--border)",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: "pointer",
                    background: selectedStoreId === null ? "var(--accent)" : "var(--bg)",
                    color: selectedStoreId === null ? "#fff" : "var(--text-secondary)",
                  }}
                >
                  Все магазины
                </button>
                {stores.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setSelectedStoreId(s.id);
                      setPage(1);
                    }}
                    style={{
                      flexShrink: 0,
                      padding: "7px 12px",
                      borderRadius: 999,
                      border: "1px solid var(--border)",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                      background: selectedStoreId === s.id ? "var(--accent)" : "var(--bg)",
                      color: selectedStoreId === s.id ? "#fff" : "var(--text-secondary)",
                    }}
                  >
                    {s.name}
                  </button>
                ))}
              </div>

              {/* Brand select */}
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <select
                  className="input"
                  value={selectedBrand}
                  onChange={(e) => {
                    setSelectedBrand(e.target.value);
                    setPage(1);
                  }}
                  style={{ height: 42, fontSize: 16, flex: 1, minWidth: 0 }}
                >
                  <option value="">Все фирмы ({brands.length})</option>
                  {brands.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                  Всего: <strong>{total}</strong>
                </div>
              </div>
            </div>

            {/* Compact Product List (Accordion like main site) */}
            {loadingProducts ? (
              <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--text-secondary)" }}>
                Загрузка товаров...
              </div>
            ) : products.length === 0 ? (
              <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--text-secondary)" }}>
                На витринах ничего не найдено
              </div>
            ) : (
              <div
                style={{
                  background: "var(--bg-card)",
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  overflow: "hidden",
                }}
              >
                {products.map((prod, idx) => {
                  const isOpen = !!expandedIds[prod.product_id];
                  const isLast = idx === products.length - 1;
                  return (
                    <div
                      key={prod.product_id}
                      style={{
                        borderBottom: isLast ? "none" : "1px solid var(--border)",
                      }}
                    >
                      {/* Clickable Product Row */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleProduct(prod.product_id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleProduct(prod.product_id);
                          }
                        }}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          padding: "11px 14px",
                          background: isOpen ? "var(--bg-hover)" : "transparent",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          {isOpen ? (
                            <ChevronDown size={18} style={{ color: "var(--accent)", flexShrink: 0 }} />
                          ) : (
                            <ChevronRight size={18} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                          )}

                          {/* Product photo thumbnail or camera upload button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (prod.photo_url) {
                                setPreviewPhotoProduct(prod);
                              } else {
                                triggerPhotoUpload(prod.product_id);
                              }
                            }}
                            disabled={uploadingPhotoId === prod.product_id}
                            aria-label={prod.photo_url ? "Открыть фото" : "Добавить фото"}
                            style={{
                              width: 44,
                              height: 44,
                              borderRadius: 8,
                              border: "1px solid var(--border)",
                              background: "var(--bg)",
                              padding: 0,
                              overflow: "hidden",
                              flexShrink: 0,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                              color: "var(--text-muted)",
                            }}
                          >
                            {uploadingPhotoId === prod.product_id ? (
                              <span style={{ fontSize: 10, fontWeight: 700 }}>...</span>
                            ) : prod.photo_url ? (
                              <img
                                src={prod.photo_url}
                                alt={prod.sku}
                                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                              />
                            ) : (
                              <Camera size={18} />
                            )}
                          </button>

                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 15, fontWeight: 700, lineHeight: "20px" }}>
                              {prod.sku}
                            </div>
                            <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                              {prod.brand || "Без фирмы"} · {prod.stores.length} маг.
                            </div>
                          </div>
                        </div>

                        <div
                          style={{
                            background: "var(--accent-muted)",
                            color: "var(--accent)",
                            fontWeight: 700,
                            fontSize: 13,
                            padding: "5px 10px",
                            borderRadius: 999,
                            whiteSpace: "nowrap",
                            flexShrink: 0,
                          }}
                        >
                          {prod.total_display_qty} шт
                        </div>
                      </div>

                      {/* Expanded Stores List */}
                      {isOpen && (
                        <div
                          style={{
                            padding: "8px 14px 12px 14px",
                            background: "var(--bg)",
                            borderTop: "1px solid var(--border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          {prod.stores.map((st) => (
                            <button
                              key={st.store_id}
                              type="button"
                              onClick={() => openActionModal(prod, st)}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                                width: "100%",
                                padding: "10px 12px",
                                borderRadius: 10,
                                background: "var(--bg-card)",
                                border: "1px solid var(--border)",
                                color: "var(--text-primary)",
                                cursor: "pointer",
                                textAlign: "left",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                                <StoreIcon size={15} style={{ color: "var(--text-secondary)", flexShrink: 0 }} />
                                <span
                                  style={{
                                    fontWeight: 600,
                                    fontSize: 14,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {st.store_name}
                                </span>
                                {st.pending_outgoing > 0 && (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 600,
                                      background: "rgba(245, 158, 11, 0.16)",
                                      color: "var(--yellow)",
                                      padding: "2px 6px",
                                      borderRadius: 6,
                                      flexShrink: 0,
                                    }}
                                  >
                                    ждёт: {st.pending_outgoing}
                                  </span>
                                )}
                              </div>

                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                                <span style={{ fontWeight: 700, fontSize: 14 }}>{st.quantity} шт</span>
                                <span
                                  style={{
                                    fontSize: 12,
                                    fontWeight: 600,
                                    color: "var(--accent)",
                                    background: "var(--accent-muted)",
                                    padding: "5px 10px",
                                    borderRadius: 8,
                                  }}
                                >
                                  Перенести
                                </span>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Mobile Pagination */}
            {totalPages > 1 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginTop: 14,
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  style={{ flex: 1, height: 44, justifyContent: "center" }}
                >
                  <ChevronLeft size={18} />
                  Назад
                </button>
                <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" }}>
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  style={{ flex: 1, height: 44, justifyContent: "center" }}
                >
                  Вперёд
                  <ChevronRight size={18} />
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: REQUESTS FOR BOSS REVIEW IN PERSON */}
        {activeTab === "requests" && (
          <div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
              <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
                {(
                  [
                    { key: "pending", label: "Ожидают" },
                    { key: "approved", label: "Одобренные" },
                    { key: "rejected", label: "Отклонённые" },
                    { key: "all", label: "Все" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setStatusFilter(item.key)}
                    style={{
                      flexShrink: 0,
                      padding: "8px 14px",
                      borderRadius: 999,
                      border: "1px solid var(--border)",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                      background: statusFilter === item.key ? "var(--accent)" : "var(--bg-card)",
                      color: statusFilter === item.key ? "#fff" : "var(--text-secondary)",
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {pendingCount > 0 && statusFilter === "pending" && (
                <button
                  type="button"
                  onClick={handleApproveAll}
                  disabled={approvingAll}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    width: "100%",
                    height: 48,
                    borderRadius: 10,
                    border: "none",
                    background: "var(--green)",
                    color: "#fff",
                    fontSize: 15,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  <CheckCheck size={20} />
                  {approvingAll ? "Применяем..." : `Одобрить все (${pendingCount})`}
                </button>
              )}
            </div>

            {loadingRequests ? (
              <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--text-secondary)" }}>
                Загрузка...
              </div>
            ) : requests.length === 0 ? (
              <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--text-secondary)" }}>
                Список пуст
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {requests.map((req) => {
                  const isTransfer = req.action_type === "transfer";
                  const actionLabel = isTransfer
                    ? `${req.from_store_name} → ${req.to_store_name || "?"}`
                    : `${req.from_store_name} → Главный склад`;
                  const actionColor = isTransfer ? "var(--blue)" : "var(--yellow)";
                  const actionBg = isTransfer ? "rgba(59, 130, 246, 0.14)" : "rgba(245, 158, 11, 0.15)";

                  const statusLabel =
                    req.status === "pending"
                      ? "Ждёт одобрения"
                      : req.status === "approved"
                        ? "Одобрено"
                        : req.status === "rejected"
                          ? "Отклонено"
                          : "Отменено";

                  const statusColor =
                    req.status === "pending"
                      ? "var(--yellow)"
                      : req.status === "approved"
                        ? "var(--green)"
                        : "var(--red)";

                  return (
                    <div key={req.id} className="card" style={{ padding: 14 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "flex-start",
                          gap: 10,
                          marginBottom: 8,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 16, fontWeight: 700 }}>
                            {req.product_sku}{" "}
                            <span style={{ fontWeight: 500, fontSize: 13, color: "var(--text-secondary)" }}>
                              · {req.product_brand}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                            {formatDateTime(req.created_at)}
                          </div>
                        </div>

                        <div
                          style={{
                            fontSize: 15,
                            fontWeight: 800,
                            padding: "4px 10px",
                            borderRadius: 8,
                            background: "var(--bg)",
                            border: "1px solid var(--border)",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {req.quantity} шт
                        </div>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "8px 10px",
                          borderRadius: 8,
                          background: actionBg,
                          marginBottom: req.comment || req.status === "pending" ? 10 : 0,
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 700, color: actionColor }}>
                          {actionLabel}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, color: statusColor }}>
                          {statusLabel}
                        </span>
                      </div>

                      {req.comment && (
                        <div
                          style={{
                            fontSize: 13,
                            color: "var(--text-secondary)",
                            marginBottom: req.status === "pending" ? 10 : 0,
                            fontStyle: "italic",
                          }}
                        >
                          «{req.comment}»
                        </div>
                      )}

                      {req.status === "pending" && (
                        <div style={{ display: "flex", gap: 8 }}>
                          <button
                            type="button"
                            disabled={processingId === req.id}
                            onClick={() => handleApproveRequest(req.id)}
                            style={{
                              flex: 1,
                              height: 44,
                              borderRadius: 8,
                              border: "none",
                              background: "var(--green)",
                              color: "#fff",
                              fontWeight: 700,
                              fontSize: 14,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 6,
                              cursor: "pointer",
                            }}
                          >
                            <Check size={18} />
                            Одобрить
                          </button>
                          <button
                            type="button"
                            disabled={processingId === req.id}
                            onClick={() => handleRejectRequest(req.id)}
                            style={{
                              flex: 1,
                              height: 44,
                              borderRadius: 8,
                              border: "1px solid var(--red)",
                              background: "var(--red-muted)",
                              color: "var(--red)",
                              fontWeight: 700,
                              fontSize: 14,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 6,
                              cursor: "pointer",
                            }}
                          >
                            <X size={18} />
                            Отклонить
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Mobile-friendly Action Modal with locked background scroll */}
      {modalProduct && modalStoreStock && (
        <div
          className="modal-overlay"
          onClick={closeModal}
          style={{
            padding: 12,
            overscrollBehavior: "contain",
            touchAction: "none",
          }}
        >
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 440,
              maxHeight: "90dvh",
              overflowY: "auto",
              overscrollBehavior: "contain",
              touchAction: "pan-y",
              padding: 16,
              borderRadius: 16,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: 14,
              }}
            >
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{modalProduct.sku}</div>
                <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                  {modalProduct.brand} · {modalStoreStock.store_name} (доступно {availableInModal} шт)
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  padding: 4,
                }}
              >
                <X size={22} />
              </button>
            </div>

            <form onSubmit={handleSubmitRequest} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Action selector: only 2 simple buttons */}
              <div>
                <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--text-secondary)", marginBottom: 8, textTransform: "uppercase" }}>
                  Куда перенести?
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <button
                    type="button"
                    disabled={targetStores.length === 0}
                    onClick={() => setActionType("transfer")}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      padding: "12px 10px",
                      borderRadius: 10,
                      border: actionType === "transfer" ? "2px solid var(--accent)" : "1px solid var(--border)",
                      background: actionType === "transfer" ? "var(--accent-muted)" : "var(--bg)",
                      color: "var(--text-primary)",
                      fontWeight: 600,
                      fontSize: 13,
                      textAlign: "center",
                      cursor: targetStores.length === 0 ? "not-allowed" : "pointer",
                      opacity: targetStores.length === 0 ? 0.5 : 1,
                    }}
                  >
                    <ArrowRightLeft size={20} style={{ color: "var(--blue)" }} />
                    В другой магазин
                  </button>

                  <button
                    type="button"
                    onClick={() => setActionType("to_warehouse")}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      padding: "12px 10px",
                      borderRadius: 10,
                      border: actionType === "to_warehouse" ? "2px solid var(--accent)" : "1px solid var(--border)",
                      background: actionType === "to_warehouse" ? "var(--accent-muted)" : "var(--bg)",
                      color: "var(--text-primary)",
                      fontWeight: 600,
                      fontSize: 13,
                      textAlign: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Warehouse size={20} style={{ color: "var(--yellow)" }} />
                    На главный склад
                  </button>
                </div>
              </div>

              {/* Target store if transfer */}
              {actionType === "transfer" && targetStores.length > 0 && (
                <div>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 700, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase" }}>
                    Выберите магазин
                  </label>
                  <select
                    className="input"
                    value={toStoreId ?? ""}
                    onChange={(e) => setToStoreId(Number(e.target.value))}
                    style={{ width: "100%", height: 46, fontSize: 16 }}
                  >
                    {targetStores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Quantity stepper */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase" }}>
                    Количество (шт)
                  </label>
                  <button
                    type="button"
                    onClick={() => setQuantity(availableInModal)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--accent)",
                      fontWeight: 600,
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    Все ({availableInModal})
                  </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    style={{
                      width: 50,
                      height: 46,
                      borderRadius: 10,
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      color: "var(--text-primary)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Minus size={20} />
                  </button>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={availableInModal}
                    value={quantity}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (Number.isNaN(val)) {
                        setQuantity(1);
                      } else {
                        setQuantity(Math.max(1, Math.min(availableInModal, val)));
                      }
                    }}
                    style={{
                      flex: 1,
                      height: 46,
                      textAlign: "center",
                      fontSize: 18,
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setQuantity((q) => Math.min(availableInModal, q + 1))}
                    style={{
                      width: 50,
                      height: 46,
                      borderRadius: 10,
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      color: "var(--text-primary)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <Plus size={20} />
                  </button>
                </div>
              </div>

              {/* Optional comment */}
              <div>
                <input
                  className="input"
                  type="text"
                  placeholder="Комментарий (необязательно)"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  style={{ width: "100%", height: 44, fontSize: 16 }}
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="btn btn-primary"
                style={{
                  width: "100%",
                  height: 48,
                  justifyContent: "center",
                  fontSize: 15,
                  fontWeight: 700,
                }}
              >
                {submitting ? "Сохраняем..." : "Добавить в список на проверку"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Hidden photo file input (opens camera or gallery on phone) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={handlePhotoSelected}
      />

      {/* Fullscreen Photo Lightbox */}
      {previewPhotoProduct && previewPhotoProduct.photo_url && (
        <div
          className="modal-overlay"
          onClick={() => setPreviewPhotoProduct(null)}
          style={{
            padding: 16,
            background: "rgba(0, 0, 0, 0.85)",
            overscrollBehavior: "contain",
            touchAction: "none",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 480,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              alignItems: "center",
            }}
          >
            <div
              style={{
                width: "100%",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                color: "#fff",
              }}
            >
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{previewPhotoProduct.sku}</div>
                <div style={{ fontSize: 13, color: "rgba(255,255,255,0.75)" }}>
                  {previewPhotoProduct.brand}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPhotoProduct(null)}
                style={{
                  background: "rgba(255,255,255,0.14)",
                  border: "none",
                  borderRadius: 999,
                  width: 38,
                  height: 38,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                <X size={20} />
              </button>
            </div>

            <div
              style={{
                width: "100%",
                maxHeight: "70dvh",
                borderRadius: 14,
                overflow: "hidden",
                background: "#111",
                border: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <img
                src={previewPhotoProduct.photo_url}
                alt={previewPhotoProduct.sku}
                style={{
                  width: "100%",
                  maxHeight: "70dvh",
                  objectFit: "contain",
                  display: "block",
                }}
              />
            </div>

            <button
              type="button"
              onClick={() => triggerPhotoUpload(previewPhotoProduct.product_id)}
              disabled={uploadingPhotoId === previewPhotoProduct.product_id}
              className="btn btn-primary"
              style={{
                width: "100%",
                height: 46,
                justifyContent: "center",
                fontSize: 15,
                fontWeight: 600,
              }}
            >
              <Camera size={18} />
              {uploadingPhotoId === previewPhotoProduct.product_id
                ? "Загрузка..."
                : "Заменить фото"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
