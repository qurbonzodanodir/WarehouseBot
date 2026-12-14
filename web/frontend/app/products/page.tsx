"use client";
import React, { useEffect, useState, useCallback, useRef, Fragment } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import { api, Brand, BrandStat, Product, ProductInventoryOut, Store, UserMe } from "@/lib/api";
import { isAuthenticated, getStoredUser } from "@/lib/auth";
import { compressImage } from "@/lib/imageUpload";
import { useTranslation } from "@/lib/i18n/LanguageContext";
import { useToast } from "@/lib/ToastContext";
import { Search, Plus, StoreIcon, ChevronDown, ChevronRight, ChevronLeft, PackageOpen, Package, FileUp, X, ShoppingCart, Trash2, Pencil, History, MoreVertical, RotateCcw, Camera } from "lucide-react";
import * as XLSX from "xlsx";
import { createPortal } from "react-dom";

function fmt(n: number) {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(n);
}

function normalizeSku(raw: unknown): string {
  return String(raw ?? "").trim().toUpperCase();
}

// Clean SKU on import: strip leading/trailing letters and remove dashes
// Examples: "HY6812-05" -> "681205", "31706L" -> "31706", "80029-31" -> "8002931"
function cleanImportSku(raw: unknown): string {
  let s = String(raw ?? "").trim().toUpperCase();
  s = s.replace(/^[A-ZА-Я]+/, "");
  s = s.replace(/[A-ZА-Я]+$/, "");
  s = s.replace(/-/g, "");
  return s;
}

function normalizeBrandName(brand: string | undefined): string {
  const normalized = String(brand || "").trim();
  if (normalized) return normalized.toUpperCase();
  return "UNKNOWN";
}

function parseLocalizedNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const text = String(value ?? "").trim().replace(",", ".");
  if (!text) return NaN;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

interface OrderModalItem {
  product_id: number;
  sku: string;
  quantity: number;
}

interface ImportItem {
  sku: string;
  total: number;
  price: number;
  brand: string;
}

export default function ProductsPage() {
  const router = useRouter();
  const { t } = useTranslation();
  const { showToast } = useToast();
  
  const [user] = useState<UserMe | null>(() => getStoredUser());
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [brandOptions, setBrandOptions] = useState<{ name: string; count: number }[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [showInactive, setShowInactive] = useState(false);
  const [selectedBrand, setSelectedBrand] = useState<string>("");
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const PAGE_SIZE = 50;

  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ sku: "", brand: "", price: "", store_price: "", quantity: "" });
  const [pendingToggleProduct, setPendingToggleProduct] = useState<Product | null>(null);
  const [toggling, setToggling] = useState(false);
  const [pendingDeleteProduct, setPendingDeleteProduct] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState({ sku: "", brand: "", price: "", store_price: "", warehouse_qty: "" });
  const [isEditModalOpen, setEditModalOpen] = useState(false);

  const photoFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadPhotoTargetId, setUploadPhotoTargetId] = useState<number | null>(null);
  const [uploadingPhotoId, setUploadingPhotoId] = useState<number | null>(null);
  const [previewPhotoProduct, setPreviewPhotoProduct] = useState<Product | null>(null);

  const triggerPhotoUpload = (productId: number) => {
    setUploadPhotoTargetId(productId);
    if (photoFileInputRef.current) {
      photoFileInputRef.current.value = "";
      photoFileInputRef.current.click();
    }
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = uploadPhotoTargetId;
    if (!file || !targetId) return;

    setUploadingPhotoId(targetId);
    try {
      const compressed = await compressImage(file, 1000, 0.82);
      const res = await api.uploadProductPhoto(targetId, compressed);
      setProducts((prev) =>
        prev.map((item) => (item.id === targetId ? { ...item, photo_url: res.photo_url } : item))
      );
      setPreviewPhotoProduct((prev) =>
        prev && prev.id === targetId ? { ...prev, photo_url: res.photo_url } : prev
      );
      showToast("Фото сохранено", "success");
    } catch (err) {
      showToast(getErrorMessage(err, "Не удалось загрузить фото"), "error");
    } finally {
      setUploadingPhotoId(null);
      setUploadPhotoTargetId(null);
    }
  };

  const handleDeletePhoto = async (productId: number) => {
    try {
      await api.deleteProductPhoto(productId);
      setProducts((prev) =>
        prev.map((item) => (item.id === productId ? { ...item, photo_url: null } : item))
      );
      setPreviewPhotoProduct(null);
      showToast("Фото удалено", "success");
    } catch (err) {
      showToast(getErrorMessage(err, "Не удалось удалить фото"), "error");
    }
  };

  const [expandedRow, setExpandedRow] = useState<number | null>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);

  // Close action menu on outside click
  useEffect(() => {
    if (openMenuId === null) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.row-action-menu') && !target.closest('.row-action-trigger')) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [openMenuId]);
  const [inventoryLoaders, setInventoryLoaders] = useState<Record<number, boolean>>({});
  const [inventoryCache, setInventoryCache] = useState<Record<number, ProductInventoryOut[]>>({});

  const [stores, setStores] = useState<Store[]>([]);
  
  // Modals
  const [receivingProduct, setReceivingProduct] = useState<Product | null>(null);
  const [receiveQty, setReceiveQty] = useState("");

  const [dispatchProduct, setDispatchProduct] = useState<Product | null>(null);
  const [isDispatchModalOpen, setIsDispatchModalOpen] = useState(false);
  const [targetStoreIds, setTargetStoreIds] = useState<number[]>([]);
  const [dispatchQty, setDispatchQty] = useState<string>("1");

  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);
  const [orderItem, setOrderItem] = useState<OrderModalItem | null>(null);

  // Return request modal
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [returnProduct, setReturnProduct] = useState<Product | null>(null);
  const [returnStoreId, setReturnStoreId] = useState<number | string>("");
  const [returnQty, setReturnQty] = useState<string>("1");
  const [preferDisplay, setPreferDisplay] = useState<boolean>(true);

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importFillBrand, setImportFillBrand] = useState(""); // global fill-all brand
  const [importData, setImportData] = useState<ImportItem[]>([]);
  const [importing, setImporting] = useState(false);
  const [mounted, setMounted] = useState(false);

  const isWarehouse = user?.role === "owner" || user?.role === "warehouse" || user?.role === "admin";
  const isSeller = user?.role === "seller";
  const visibleBrands = React.useMemo(
    () => brandOptions.filter((b) => b.name !== "UNKNOWN"),
    [brandOptions]
  );
  // Return options: only non-warehouse stores with positive qty for selected product
  const returnOptions = React.useMemo(() => {
    if (!returnProduct) return [] as ProductInventoryOut[];
    const inv = inventoryCache[returnProduct.id] || [];
    return inv.filter(o => o.quantity > 0 && stores.find(s => s.id === o.store_id)?.store_type !== "warehouse");
  }, [returnProduct, inventoryCache, stores]);
  const selectedInv = React.useMemo(() => {
    const sid = Number(returnStoreId || 0);
    return returnOptions.find(o => o.store_id === sid);
  }, [returnOptions, returnStoreId]);
  const maxReturnQty = selectedInv?.quantity ?? 0;
  // Sync modal state when product changes or modal opens
  useEffect(() => {
    if (isReturnModalOpen && returnProduct) {
      const options = returnOptions;
      const sid = Number(returnStoreId || 0);
      // Ensure selected store is in valid options
      const valid = options.find(o => o.store_id === sid);
      if (!valid && options.length > 0) {
        setReturnStoreId(String(options[0].store_id));
      }
      // Default preferDisplay based on selected inventory's is_display
      if (valid) {
        setPreferDisplay(valid.is_display);
      } else if (options.length > 0) {
        setPreferDisplay(options[0].is_display);
      }
      // Clamp quantity
      const qty = Number(returnQty || 0);
      const max = valid ? valid.quantity : (options.length > 0 ? options[0].quantity : 0);
      if (qty < 1 || qty > max) {
        setReturnQty(max > 0 ? "1" : "");
      }
    }
  }, [isReturnModalOpen, returnProduct, returnStoreId, returnQty, returnOptions]);
  // Backend now filters by brand, so filteredProducts === products
  const filteredProducts = products;

  const fetchProducts = useCallback(async (overrides?: { search?: string; page?: number; showInactive?: boolean; brand?: string | null }) => {
    const searchValue = overrides?.search ?? search;
    const pageValue = overrides?.page ?? page;
    const showInactiveValue = overrides?.showInactive ?? showInactive;
    const brandValue = overrides?.brand !== undefined ? overrides.brand : selectedBrand;
    try {
      setLoading(true);
      const data = await api.getProducts({
        search: searchValue,
        brand: brandValue || undefined,
        page: pageValue,
        page_size: PAGE_SIZE,
        only_inactive: showInactiveValue,
      });
      setProducts(data.items);
      setTotal(data.total);
      setTotalPages(data.total_pages);
    } catch (error) {
      showToast(getErrorMessage(error, "Failed to fetch products"), "error");
    } finally {
      setLoading(false);
    }
  }, [search, page, showInactive, selectedBrand, showToast]);

  const openReturnModal = (p: Product, storeId: number) => {
    setReturnProduct(p);
    setReturnStoreId(storeId);
    setReturnQty("1");
    setPreferDisplay(true);
    setIsReturnModalOpen(true);
  };

  const handleCreateReturn = async () => {
    const qty = parseInt(returnQty);
    if (!returnProduct || !returnStoreId || isNaN(qty) || qty <= 0) return;
    try {
      await api.requestReturn({ product_id: returnProduct.id, from_store_id: Number(returnStoreId), quantity: qty, prefer_display: preferDisplay });
      showToast(t("products.return_success"), "success");
      setIsReturnModalOpen(false);
      setReturnProduct(null);
      setReturnStoreId("");
      setReturnQty("1");
      const updated = await api.getProductInventory(returnProduct.id);
      setInventoryCache((prev) => ({ ...prev, [returnProduct.id]: updated }));
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
  };

  const fetchBrandOptions = useCallback(async () => {
    try {
      const [catalog, stats] = await Promise.all([
        api.getBrands(),
        api.getBrandStats(),
      ]);
      setBrands(catalog);
      const counts = new Map<string, number>(
        stats.map((item: BrandStat) => [item.name.toUpperCase(), item.product_count])
      );
      const list = catalog
        .map((brand) => ({ name: brand.name, count: counts.get(brand.name.toUpperCase()) || 0 }))
        .sort((a, b) => a.name.localeCompare(b.name));
      setBrandOptions(list);
    } catch (e) {
      showToast(getErrorMessage(e, t("common.error")), "error");
    }
  }, [showToast, t]);

  useEffect(() => {
    if (!isAuthenticated()) { router.push("/login"); return; }
    api.getStores().then(setStores).catch((error) => {
      showToast(getErrorMessage(error, t("common.error")), "error");
    });
    void fetchProducts();
    void fetchBrandOptions();
  }, [router, fetchProducts, fetchBrandOptions, showToast, t]);

  useEffect(() => {
    setPage(1);
  }, [search, selectedBrand]);

  useEffect(() => {
    setMounted(true);
  }, []);

  async function handleToggleActive(p: Product) {
    try {
      setToggling(true);
      await api.updateProduct(p.id, { is_active: !p.is_active });
      setPendingToggleProduct(null);
      await fetchProducts();
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    } finally {
      setToggling(false);
    }
  }

  async function handleHardDelete(p: Product) {
    try {
      setDeleting(true);
      await api.deleteProduct(p.id);
      setPendingDeleteProduct(null);
      await fetchProducts();
      showToast(t("products.hard_delete_success"), "success");
    } catch (error) {
      showToast(getErrorMessage(error, t("products.hard_delete_failed")), "error");
    } finally {
      setDeleting(false);
    }
  }

  async function handleToggleExpand(productId: number) {
    if (expandedRow === productId) {
      setExpandedRow(null);
      return;
    }
    setExpandedRow(productId);

    if (!inventoryCache[productId]) {
      setInventoryLoaders((prev) => ({ ...prev, [productId]: true }));
      try {
        const data = await api.getProductInventory(productId);
        setInventoryCache((prev) => ({ ...prev, [productId]: data }));
      } catch (error) {
        console.error("Failed to load inventory for product", error);
      } finally {
        setInventoryLoaders((prev) => ({ ...prev, [productId]: false }));
      }
    }
  }

  async function handleReceiveStock(e: React.FormEvent) {
    e.preventDefault();
    if (!receivingProduct || !receiveQty) return;
    const qty = parseInt(receiveQty, 10);
    if (qty <= 0) return showToast(t("products.invalid_qty"), "error");
    try {
      await api.receiveStock({ product_id: receivingProduct.id, quantity: qty });
      setReceivingProduct(null);
      setReceiveQty("");
      const inv = await api.getProductInventory(receivingProduct.id);
      setInventoryCache((prev) => ({ ...prev, [receivingProduct.id]: inv }));
      showToast(t("products.receive_success", { qty, sku: receivingProduct.sku }));
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
  }

  const handleDispatch = async () => {
    const qty = parseInt(dispatchQty);
    if (!dispatchProduct || targetStoreIds.length === 0 || isNaN(qty) || qty <= 0) return;
    try {
      await api.dispatchDisplay({
        product_id: dispatchProduct.id,
        target_store_ids: targetStoreIds,
        quantity: qty
      });
      const updated = await api.getProductInventory(dispatchProduct.id);
      setInventoryCache((prev) => ({ ...prev, [dispatchProduct.id]: updated }));
      setIsDispatchModalOpen(false);
      setDispatchProduct(null);
      setTargetStoreIds([]);
      setDispatchQty("1");
      showToast(t("inventory.dispatch_success"), "success");
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
  };

  async function handleQuickOrder() {
    if (!orderItem || !user?.store_id) return;
    const qty = parseInt(dispatchQty);
    if (isNaN(qty) || qty <= 0) return;
    try {
      await api.createOrder({
        product_id: orderItem.product_id,
        quantity: qty,
        store_id: user.store_id
      });
      showToast(t("products.order_success") || "Заявка создана!", "success");
      setIsOrderModalOpen(false);
      setOrderItem(null);
      setDispatchQty("1");
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createProduct({
        sku: form.sku,
        brand: form.brand,
        price: Number(form.price),
        store_price: form.store_price ? Number(form.store_price) : undefined,
      });
      const qty = parseInt(form.quantity, 10);
      if (!isNaN(qty) && qty > 0) {
        try {
          await api.receiveStock({ product_id: created.id, quantity: qty });
          showToast(`Товар создан. Добавлено ${qty} шт на склад`, "success");
        } catch (stockError) {
          showToast(`Товар создан, но не удалось добавить остаток: ${getErrorMessage(stockError, t("common.error"))}`, "error");
        }
      } else {
        showToast(t("products.create_success") || "Товар создан", "success");
      }
      setForm({ sku: "", brand: "", price: "", store_price: "", quantity: "" });
      setAdding(false);
      setSearch("");
      setSelectedBrand("");
      setShowInactive(false);
      setPage(1);
      await fetchProducts({ search: "", page: 1, showInactive: false });
      await fetchBrandOptions();
    } catch (error) { 
      const message = getErrorMessage(error, t("common.error"));
      if (message === "Product with this SKU already exists") {
        showToast(t("products.sku_exists") || "Товар с таким артикулом (SKU) уже существует", "error");
      } else {
        showToast(message, "error"); 
      }
    }
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingProduct) return;
    try {
      await api.updateProduct(editingProduct.id, {
        sku: editForm.sku,
        brand: editForm.brand,
        price: Number(editForm.price),
        store_price: editForm.store_price ? Number(editForm.store_price) : null,
      });
      // Update warehouse quantity if changed
      if (editForm.warehouse_qty !== "") {
        await api.setWarehouseQuantity({
          product_id: editingProduct.id,
          quantity: Number(editForm.warehouse_qty),
        });
      }
      showToast(t("products.edit_success"), "success");
      setEditingProduct(null);
      setEditModalOpen(false);
      setInventoryCache((prev) => { const n = { ...prev }; delete n[editingProduct.id]; return n; });
      await fetchProducts({ search, page, brand: selectedBrand || undefined, showInactive });
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: "binary" });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][];
        const grouped = new Map<string, { sku: string; total: number; priceSum: number; priceCount: number }>();
        const errors: string[] = [];
        
        for (let i = 0; i < data.length; i++) {
          const row = data[i];
          if (!row || row.length < 6) continue;
          
          const skuRaw = String(row[2] || "").trim();
          const sku = cleanImportSku(skuRaw);
          
          if (!sku) continue;

          // Skip header or footer rows
          const upperSku = sku.toUpperCase();
          if (upperSku.includes("НОМГУИ") || upperSku.includes("ЧАМЪ") || upperSku.includes("АРТИКУЛ")) {
            continue;
          }

          const unitsPerBox = parseLocalizedNumber(row[3]);
          const boxes = parseLocalizedNumber(row[4]);
          const total = parseLocalizedNumber(row[5]);
          const price = parseLocalizedNumber(row[6]);
          
          // Determine quantity
          const derivedTotal = !Number.isNaN(total) ? total : (Number.isNaN(boxes) || Number.isNaN(unitsPerBox) ? NaN : boxes * unitsPerBox);

          // Silent skip for rows that don't look like products (e.g. empty rows or extra text)
          if (Number.isNaN(derivedTotal)) {
            continue;
          }

          if (derivedTotal <= 0) {
            errors.push(`row ${i + 1}: invalid quantity (${derivedTotal}) for SKU ${sku}`);
            continue;
          }

          if (!Number.isNaN(price) && price < 0) {
            errors.push(`row ${i + 1}: negative price for SKU ${sku}`);
            continue;
          }

          const current = grouped.get(sku) ?? {
            sku,
            total: 0,
            priceSum: 0,
            priceCount: 0,
          };
          current.total += derivedTotal;
          if (!Number.isNaN(price) && price > 0) {
            current.priceSum += price;
            current.priceCount += 1;
          }
          grouped.set(sku, current);
        }

        const parsedItems = Array.from(grouped.values()).map((item) => ({
          sku: item.sku,
          total: Math.round(item.total),
          price: item.priceCount > 0 ? item.priceSum / item.priceCount : 0,
          brand: "",
        }));

        if (errors.length) {
          showToast(`Import warnings: ${errors.slice(0, 3).join("; ")}`, "error");
        }
        setImportData(parsedItems);
      } catch {
        showToast(t("products.import_error"), "error");
      }
    };
    reader.readAsBinaryString(file);
  };

  const handleProcessImport = async () => {
    if (importData.length === 0) return;
    setImporting(true);
    try {
      const res = await api.bulkReceiveStock({
        items: importData.map(d => ({
          sku: d.sku,
          quantity: Math.round(d.total),
          price: d.price > 0 ? d.price : undefined,
          brand: d.brand || undefined,
        })),
        replace_quantity: false,
      });
      showToast(t("products.import_success", { processed: res.processed, created: res.created }));
      setImportModalOpen(false);
      setImportData([]);
      setImportFillBrand("");
      setSelectedBrand("");
      setSearch("");
      setPage(1);
      await fetchBrandOptions();
      await fetchProducts({ page: 1, search: "", showInactive: false });
    } catch (error) {
      showToast(getErrorMessage(error, t("common.error")), "error");
    }
    finally { setImporting(false); }
  };

  // Fill all rows with selected brand
  const handleFillAllBrand = (brandName: string) => {
    setImportFillBrand(brandName);
    setImportData(prev => prev.map(d => ({ ...d, brand: brandName })));
  };

  const handleItemBrandChange = (idx: number, brandName: string) => {
    setImportData(prev => prev.map((d, i) => i === idx ? { ...d, brand: brandName } : d));
  };

  return (
    <div style={{ display: "flex" }}>
      <Sidebar />
      <main className="main-layout">
        <div className="page-header">
          <div>
            <h1 className="page-title" style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Package size={32} style={{ color: "var(--accent)" }} />
              {t("products.title")}
            </h1>
            <p style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 4, marginLeft: 44 }}>
              {t("products.found", { count: total })}
            </p>
          </div>
          {isWarehouse && (
            <div style={{ display: "flex", gap: 10 }}>
               <button className="btn btn-ghost" style={{ border: "1px solid var(--border)" }} onClick={() => setImportModalOpen(true)}>
                <FileUp size={15} /> {t("products.import_btn")}
              </button>
              <button className="btn btn-primary" onClick={() => setAdding(!adding)}>
                <Plus size={15} /> {t("products.add")}
              </button>
            </div>
          )}
        </div>

        {adding && isWarehouse && (
          <div className="card" style={{ marginBottom: 20 }}>
            <h3 style={{ marginBottom: 14 }}>{t("products.new")}</h3>
            <form onSubmit={handleCreate} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}>
              <div style={{ flex: "1 1 150px" }}>
                <label style={{ display: "block", fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>{t("products.col_sku")}</label>
                <input className="input" placeholder={t("products.sku_ph")} value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} required />
              </div>
              <div style={{ flex: "1 1 160px" }}>
                <label style={{ display: "block", fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>{t("products.col_brand")}</label>
                <select className="input" value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} required style={{ width: "100%" }}>
                  <option value="">{t("products.brand_select")}</option>
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.name}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ flex: "1 1 150px" }}>
                <label style={{ display: "block", fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>{t("products.price_tjs")}</label>
                <input className="input" type="number" placeholder="1500" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required style={{ width: "100%" }} />
              </div>
              <div style={{ flex: "1 1 170px" }}>
                <label style={{ display: "block", fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>{t("products.store_price_tjs")}</label>
                <input className="input" type="number" placeholder={t("products.store_price_hint")} value={form.store_price} onChange={(e) => setForm({ ...form, store_price: e.target.value })} style={{ width: "100%" }} />
              </div>
              <div style={{ flex: "1 1 130px" }}>
                <label style={{ display: "block", fontSize: 11, color: "var(--text-muted)", marginBottom: 5 }}>Кол-во (необязательно)</label>
                <input className="input" type="number" min="0" placeholder="0" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} style={{ width: "100%" }} />
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="submit" className="btn btn-primary">{t("common.save")}</button>
                <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>{t("common.cancel")}</button>
              </div>
            </form>
          </div>
        )}

        <div style={{ position: "relative", marginBottom: 16 }}>
          <Search size={14} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }} />
          <input className="input" style={{ paddingLeft: 36, width: "100%" }} placeholder={t("products.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div style={{ marginBottom: 16 }}>
          <div
            style={{
              border: "1px solid var(--border)",
              borderRadius: 12,
              background: "var(--bg-card)",
              padding: 10,
            }}
          >
            <label
              style={{
                display: "block",
                fontSize: 11,
                color: "var(--text-muted)",
                marginBottom: 6,
                textTransform: "uppercase",
                letterSpacing: 0.4,
              }}
            >
              {t("products.col_brand")}
            </label>
            <select
              className="input"
              style={{
                width: "100%",
                fontSize: 13,
                height: 38,
                borderRadius: 10,
                background: "var(--bg-elevated)",
              }}
              value={selectedBrand}
              onChange={(e) => setSelectedBrand(e.target.value)}
            >
              <option value="">{t("products.brand_all")}</option>
              {visibleBrands.map((brand) => (
                <option key={brand.name} value={normalizeBrandName(brand.name)}>
                  {brand.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div style={{ marginBottom: 16 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "var(--text-secondary)", fontSize: 13, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => {
                setShowInactive(e.target.checked);
                setPage(1);
              }}
            />
            {t("products.show_only_inactive")}
          </label>
        </div>

        <div className="card" style={{ padding: 0 }}>
          {loading ? (
            <div style={{ display: "flex", justifyContent: "center", padding: 60 }}>
              <div className="spinner" />
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: "30px", textAlign: "center", color: "var(--text-muted)" }}>#</th>
                    <th style={{ minWidth: "70px" }}>{t("products.col_sku")}</th>
                    <th>{t("products.col_brand")}</th>
                    <th style={{ textAlign: "right" }}>{t("products.col_price")}</th>
                    <th style={{ textAlign: "right" }}>{t("products.col_store_price")}</th>
                    <th style={{ textAlign: "center" }}>{t("common.status")}</th>
                    {isWarehouse && <th style={{ textAlign: "center" }}>{t("common.actions")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredProducts.map((p, idx) => (
                    <Fragment key={p.id}>
                      <tr 
                        style={{ cursor: "pointer", background: expandedRow === p.id ? "var(--bg-hover)" : "transparent", transition: "background 0.2s", opacity: p.is_active ? 1 : 0.55 }}
                        onClick={() => handleToggleExpand(p.id)}
                      >
                        <td style={{ textAlign: "center", fontSize: 12, color: "var(--text-muted)", fontWeight: 500 }}>
                          {(page - 1) * 50 + idx + 1}
                        </td>
                        <td data-label={t("products.col_sku")} style={{ fontWeight: 700, color: "var(--accent)", fontSize: 13 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            {expandedRow === p.id ? <ChevronDown size={14} color="var(--text-muted)" /> : <ChevronRight size={14} color="var(--text-muted)" />}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (p.photo_url) {
                                  setPreviewPhotoProduct(p);
                                } else {
                                  triggerPhotoUpload(p.id);
                                }
                              }}
                              disabled={uploadingPhotoId === p.id}
                              title={p.photo_url ? "Открыть фото" : "Добавить фото"}
                              style={{
                                width: 32,
                                height: 32,
                                borderRadius: 6,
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
                              {uploadingPhotoId === p.id ? (
                                <span style={{ fontSize: 10 }}>...</span>
                              ) : p.photo_url ? (
                                <img
                                  src={p.photo_url}
                                  alt={p.sku}
                                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                                />
                              ) : (
                                <Camera size={14} />
                              )}
                            </button>
                            {p.sku}
                          </div>
                        </td>
                        <td data-label={t("products.col_brand")} style={{ fontSize: 12, fontWeight: 600 }}>
                          {normalizeBrandName(p.brand) === "UNKNOWN" ? "-" : normalizeBrandName(p.brand)}
                        </td>
                        <td data-label={t("products.col_price")} style={{ textAlign: "right", fontWeight: 600 }}>{fmt(Number(p.price))} TJS</td>
                        <td data-label={t("products.col_store_price")} style={{ textAlign: "right", fontWeight: 700, color: "var(--accent)" }}>
                          {fmt(Number(p.store_price ?? p.price))} TJS
                        </td>
                        <td data-label={t("common.status")} style={{ textAlign: "center" }}>
                          <span className={p.is_active ? "badge badge-delivered" : "badge badge-rejected"}>
                            {p.is_active ? t("products.active") : t("products.inactive")}
                          </span>
                        </td>
                        {isWarehouse && (
                          <td data-label={t("common.actions")} style={{ textAlign: "center" }}>
                            <div style={{ position: "relative", display: "inline-block" }}>
                              <button
                                className="row-action-trigger"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenMenuId(openMenuId === p.id ? null : p.id);
                                }}
                                title={t("common.actions")}
                              >
                                <MoreVertical size={16} />
                              </button>
                              {openMenuId === p.id && (
                                <div className="row-action-menu" onClick={(e) => e.stopPropagation()}>
                                  {p.is_active && (
                                    <button
                                      className="row-action-item"
                                      onClick={() => { setReceivingProduct(p); setOpenMenuId(null); }}
                                    >
                                      <PackageOpen size={14} /> {t("products.btn_receive") || "Добавить"}
                                    </button>
                                  )}
                                  <button
                                    className="row-action-item"
                                    onClick={() => {
                                      setEditingProduct(p);
                                      const cachedInv = inventoryCache[p.id];
                                      const whInv = cachedInv?.find(i => !i.is_display);
                                      const whQty = whInv ? String(whInv.quantity) : "";
                                      setEditForm({ sku: p.sku, brand: p.brand, price: String(p.price), store_price: p.store_price ? String(p.store_price) : "", warehouse_qty: whQty });
                                      // Load inventory if not cached to get warehouse qty
                                      if (!cachedInv) {
                                        api.getProductInventory(p.id).then((inv) => {
                                          setInventoryCache((prev) => ({ ...prev, [p.id]: inv }));
                                          const wh = inv.find(i => !i.is_display);
                                          setEditForm(prev => ({ ...prev, warehouse_qty: wh ? String(wh.quantity) : "0" }));
                                        });
                                      }
                                      setEditModalOpen(true);
                                      setOpenMenuId(null);
                                    }}
                                  >
                                    <Pencil size={14} /> {t("products.btn_edit") || "Редактировать"}
                                  </button>
                                  <button
                                    className={`row-action-item ${p.is_active ? "danger" : ""}`}
                                    onClick={() => { setPendingToggleProduct(p); setOpenMenuId(null); }}
                                  >
                                    {p.is_active ? <><Trash2 size={14} /> {t("products.btn_delete") || "Удалить"}</> : <><RotateCcw size={14} /> {t("products.btn_restore") || "Восстановить"}</>}
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                      {expandedRow === p.id && (
                        <tr style={{ background: "var(--bg-hover)" }}>
                          <td colSpan={isWarehouse ? 5 : 4} style={{ padding: 0 }}>
                            <div style={{ padding: "16px 20px 24px 38px", borderTop: "1px dashed rgba(139,143,168,0.2)" }}>
                              <h4 style={{ fontSize: 12, textTransform: "uppercase", color: "var(--text-secondary)", marginBottom: 12, display: "flex", alignItems: "center", gap: 6 }}>
                                <StoreIcon size={14} /> {t("products.availability")}
                              </h4>
                              {inventoryLoaders[p.id] ? (
                                <div className="spinner" style={{ width: 14, height: 14 }} />
                              ) : (
                                <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                                  {inventoryCache[p.id]?.map((inv) => (
                                    <div key={inv.store_id} style={{ background: "var(--bg-card)", border: "1px solid var(--border)", padding: "10px 16px", borderRadius: 12, display: "flex", alignItems: "center", gap: 12, minWidth: 200 }}>
                                      <div style={{ width: 32, height: 32, borderRadius: 8, background: "rgba(108,99,255,0.1)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                        <StoreIcon size={16} color="var(--accent)" />
                                      </div>
                                      <div>
                                        <div style={{ fontSize: 13, fontWeight: 600 }}>{inv.store_name}</div>
                                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{inv.quantity} шт</div>
                                      </div>
                                      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
                                        {isWarehouse && inv.quantity > 0 && stores.find(s => s.id === inv.store_id)?.store_type !== "warehouse" && (
                                          <button className="btn-sample-action" title={t("products.action_request_return")} onClick={() => openReturnModal(p, inv.store_id)}>
                                            <History size={14} />
                                          </button>
                                        )}
                                        {isWarehouse && inv.quantity > 0 && !inv.is_display && stores.find(s => s.id === inv.store_id)?.store_type === "warehouse" && (
                                          <button className="btn-sample-action" onClick={() => { setDispatchProduct(p); setIsDispatchModalOpen(true); }}>
                                            <PackageOpen size={14} />
                                          </button>
                                        )}
                                        {isSeller && inv.quantity > 0 && !inv.is_display && stores.find(s => s.id === inv.store_id)?.store_type === "warehouse" && (
                                          <button className="btn-sample-action" style={{ color: "var(--green)", borderColor: "var(--green)" }} onClick={() => { setOrderItem({ ...inv, product_id: p.id, sku: p.sku }); setIsOrderModalOpen(true); }}>
                                            <ShoppingCart size={14} />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                  {filteredProducts.length === 0 && (
                    <tr>
                      <td colSpan={isWarehouse ? 5 : 4} style={{ textAlign: "center", color: "var(--text-secondary)", padding: "22px 12px" }}>
                        {t("common.no_results")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {!loading && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 24, marginBottom: 40 }}>
            <button
              className="btn btn-ghost"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              <ChevronLeft size={16} /> {t("common.back")}
            </button>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{page} / {Math.max(totalPages, 1)}</div>
            <button
              className="btn btn-ghost"
              onClick={() => setPage(p => Math.min(Math.max(totalPages, 1), p + 1))}
              disabled={page >= Math.max(totalPages, 1)}
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              {t("common.next")} <ChevronRight size={16} />
            </button>
          </div>
        )}
      </main>

      {mounted && receivingProduct && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 400 }}>
            <h3 style={{ marginBottom: 8 }}>{t("products.receive_title")}</h3>
            <p style={{ marginBottom: 20, fontSize: 14, color: "var(--text-secondary)" }}>{receivingProduct.sku}</p>
            <form onSubmit={handleReceiveStock}>
              <input type="number" min="1" className="input" style={{ width: "100%", marginBottom: 20 }} value={receiveQty} onChange={e => setReceiveQty(e.target.value)} autoFocus required />
              <div style={{ display: "flex", gap: 12, justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-ghost" onClick={() => setReceivingProduct(null)}>{t("common.cancel")}</button>
                <button type="submit" className="btn btn-primary">{t("common.save")}</button>
              </div>
            </form>
          </div>
        </div>
      ), document.body)}

      {mounted && isReturnModalOpen && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 420 }}>
            <h3 style={{ marginBottom: 8 }}>
              {t("products.return_modal_title")}
            </h3>
            <p style={{ marginBottom: 12, fontSize: 14, color: "var(--text-secondary)" }}>{returnProduct?.sku}</p>
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("dashboard.store")}</label>
              <select className="input" style={{ width: "100%" }} value={returnStoreId} onChange={(e) => setReturnStoreId(e.target.value)}>
                <option value="">---</option>
                {returnOptions.map(o => {
                  const s = stores.find(st => st.id === o.store_id);
                  return s ? <option key={s.id} value={s.id}>{s.name} ({o.quantity} шт)</option> : null;
                })}
              </select>
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>
                {t("inventory.col_qty")} {maxReturnQty > 0 && <span style={{ color: "var(--text-secondary)" }}>(макс: {maxReturnQty})</span>}
              </label>
              <input type="number" min="1" max={maxReturnQty} className="input" style={{ width: "100%" }} value={returnQty} onChange={e => {
                const val = Number(e.target.value);
                if (val >= 1 && val <= maxReturnQty) setReturnQty(e.target.value);
                else if (val > maxReturnQty) setReturnQty(String(maxReturnQty));
              }} />
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: preferDisplay ? "var(--accent)" : "var(--text-secondary)", marginBottom: 16 }}>
              <input type="checkbox" checked={preferDisplay} onChange={e => setPreferDisplay(e.target.checked)} />
              {t("products.prefer_display")}
            </label>
            <div style={{ display: "flex", gap: 12, justifyContent: "flex-end" }}>
              <button className="btn btn-ghost" onClick={() => setIsReturnModalOpen(false)}>{t("common.cancel")}</button>
              <button className="btn btn-primary" onClick={handleCreateReturn} disabled={!returnQty || Number(returnQty) < 1 || Number(returnQty) > maxReturnQty}>{t("common.confirm")}</button>
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && isOrderModalOpen && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 400 }}>
            <h3 style={{ marginBottom: 8, color: "var(--green)", display: "flex", alignItems: "center", gap: 10 }}>
              <ShoppingCart size={22} /> {t("products.action_order") || "Заказать"}
            </h3>
            <p style={{ marginBottom: 20, fontSize: 14, color: "var(--text-secondary)" }}>{orderItem?.sku}</p>
            <input type="number" min="1" max={orderItem?.quantity} className="input" style={{ width: "100%", marginBottom: 20 }} value={dispatchQty} onChange={e => setDispatchQty(e.target.value)} autoFocus required />
            <div style={{ display: "flex", gap: 12 }}>
              <button className="btn btn-ghost" style={{ flex: 1 }} onClick={() => setIsOrderModalOpen(false)}>{t("common.cancel")}</button>
              <button className="btn btn-primary" style={{ flex: 1, background: "var(--green)" }} onClick={handleQuickOrder}>{t("common.confirm")}</button>
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && isDispatchModalOpen && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 400 }}>
            <h3 style={{ marginBottom: 8 }}>{t("inventory.dispatch_modal_title")}</h3>
            <p style={{ marginBottom: 20, color: "var(--text-secondary)" }}>{dispatchProduct?.sku}</p>
            
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 13, color: "var(--text-secondary)", fontWeight: 600 }}>Выберите магазины:</span>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setTargetStoreIds(stores.filter(s => s.store_type !== "warehouse").map(s => s.id))}
                  style={{ background: "transparent", border: "none", color: "var(--accent)", fontSize: 12, cursor: "pointer" }}
                >
                  Выбрать все
                </button>
                <span style={{ color: "var(--text-muted)", fontSize: 12 }}>|</span>
                <button
                  type="button"
                  onClick={() => setTargetStoreIds([])}
                  style={{ background: "transparent", border: "none", color: "var(--text-secondary)", fontSize: 12, cursor: "pointer" }}
                >
                  Сбросить
                </button>
              </div>
            </div>
            
            <div style={{
              maxHeight: 180,
              overflowY: "auto",
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: "6px 12px",
              marginBottom: 16,
              background: "var(--bg)"
            }}>
              {stores.filter(s => s.store_type !== "warehouse").map(s => {
                const checked = targetStoreIds.includes(s.id);
                return (
                  <label
                    key={s.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 0",
                      borderBottom: "1px solid rgba(139,143,168,0.1)",
                      cursor: "pointer",
                      fontSize: 13,
                      userSelect: "none"
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        if (checked) {
                          setTargetStoreIds(prev => prev.filter(id => id !== s.id));
                        } else {
                          setTargetStoreIds(prev => [...prev, s.id]);
                        }
                      }}
                      style={{ cursor: "pointer", width: 16, height: 16, accentColor: "var(--accent)" }}
                    />
                    <span>{s.name}</span>
                  </label>
                );
              })}
            </div>
            
            <div style={{ marginBottom: 20 }}>
              <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>Количество на каждый магазин:</label>
              <input type="number" className="input" style={{ width: "100%" }} value={dispatchQty} onChange={(e) => setDispatchQty(e.target.value)} min={1} />
            </div>
            
            <div style={{ display: "flex", gap: 12 }}>
               <button className="btn btn-ghost" style={{ flex: 1 }} onClick={() => { setIsDispatchModalOpen(false); setTargetStoreIds([]); }}>{t("common.cancel")}</button>
               <button className="btn btn-primary" style={{ flex: 1 }} onClick={handleDispatch}>{t("common.confirm")}</button>
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && importModalOpen && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 960, maxHeight: "90vh", display: "flex", flexDirection: "column" }}>
            {/* Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 style={{ margin: 0 }}>{t("products.import_title")}</h3>
              <button onClick={() => { setImportModalOpen(false); setImportData([]); setImportFillBrand(""); }} style={{ background: "transparent", border: "none", cursor: "pointer" }}><X size={24} /></button>
            </div>

            {/* Controls bar (shown only after file loaded) */}
            {importData.length > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14, padding: "10px 14px", background: "var(--bg-secondary)", borderRadius: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, color: "var(--text-secondary)", fontWeight: 500 }}>{t("products.import_fill_all")}</span>
                <select
                  className="input"
                  style={{ padding: "4px 10px", fontSize: 13, height: "auto", minWidth: 160 }}
                  value={importFillBrand}
                  onChange={e => handleFillAllBrand(e.target.value)}
                >
                  <option value="">{t("products.import_select_placeholder")}</option>
                  {brands.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                </select>
                <div style={{ width: 1, height: 20, background: "var(--border)", margin: "0 4px" }} />
                <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--text-muted)" }}>
                  {importData.filter(d => !d.brand).length > 0
                    ? t("products.import_warn_no_brand", { count: importData.filter(d => !d.brand).length })
                    : t("products.import_all_brands_ok")}
                </span>
              </div>
            )}

            {/* Body */}
            <div style={{ overflowY: "auto", flex: 1 }}>
              {importData.length === 0 ? (
                <div style={{ border: "2px dashed var(--border)", padding: 40, textAlign: "center", borderRadius: 10 }}>
                  <FileUp size={48} color="var(--text-muted)" style={{ marginBottom: 16 }} />
                  <label className="btn btn-primary" style={{ cursor: "pointer" }}>
                    {t("products.import_select_file")}
                    <input type="file" accept=".xlsx, .xls" onChange={handleFileUpload} style={{ display: "none" }} />
                  </label>
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{t("products.col_sku")}</th>
                        <th style={{ textAlign: "center" }}>{t("products.import_col_total")}</th>
                        <th style={{ textAlign: "right" }}>{t("products.import_col_price")}</th>
                        <th style={{ minWidth: 160 }}>{t("products.col_brand")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importData.map((d, i) => (
                        <tr key={i} style={{ background: !d.brand ? "rgba(239,68,68,.04)" : undefined }}>
                          <td style={{ fontWeight: 500 }}>{d.sku}</td>
                          <td style={{ textAlign: "center" }}>{d.total}</td>
                          <td style={{ textAlign: "right" }}>{fmt(d.price)}</td>
                          <td>
                            <select
                              className="input"
                              style={{ padding: "3px 8px", fontSize: 12, height: "auto", width: "100%",
                                borderColor: !d.brand ? "var(--red, #ef4444)" : undefined }}
                              value={d.brand}
                              onChange={e => handleItemBrandChange(i, e.target.value)}
                            >
                              <option value="">{t("products.import_brand_placeholder")}</option>
                              {brands.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 12, marginTop: 16 }}>
              <button className="btn btn-ghost" onClick={() => { setImportModalOpen(false); setImportData([]); setImportFillBrand(""); }}>{t("common.cancel")}</button>
              {importData.length > 0 && (
                <button
                  className="btn btn-primary"
                  onClick={handleProcessImport}
                  disabled={importing || importData.some(d => !d.brand)}
                  title={importData.some(d => !d.brand) ? t("products.import_btn_warn") : undefined}
                  style={{ opacity: importData.some(d => !d.brand) ? 0.6 : 1, cursor: importData.some(d => !d.brand) ? "not-allowed" : "pointer" }}
                >
                  {importing ? "..." : t("products.import_process")}
                </button>
              )}
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && pendingToggleProduct && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 420 }}>
            <h3 style={{ marginBottom: 8 }}>
              {pendingToggleProduct.is_active
                ? t("products.toggle_deactivate_title")
                : t("products.toggle_activate_title")}
            </h3>
            <p style={{ marginBottom: 20, fontSize: 14, color: "var(--text-secondary)" }}>
              {pendingToggleProduct.is_active
                ? t("products.toggle_deactivate_confirm", { sku: pendingToggleProduct.sku })
                : t("products.toggle_activate_confirm", { sku: pendingToggleProduct.sku })}
            </p>
            <div style={{ display: "flex", gap: 12, justifyContent: "flex-end" }}>
              <button
                className="btn btn-ghost"
                onClick={() => setPendingToggleProduct(null)}
                disabled={toggling}
              >
                {t("common.cancel")}
              </button>
              <button
                className={pendingToggleProduct.is_active ? "btn btn-danger" : "btn btn-success"}
                onClick={() => handleToggleActive(pendingToggleProduct)}
                disabled={toggling}
                style={!pendingToggleProduct.is_active ? { background: "var(--green)", color: "#fff" } : undefined}
              >
                {toggling ? "..." : t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && pendingDeleteProduct && createPortal((
        <div className="modal-overlay">
          <div className="modal-card" style={{ maxWidth: 460 }}>
            <h3 style={{ marginBottom: 8 }}>{t("products.hard_delete_title")}</h3>
            <p style={{ marginBottom: 20, fontSize: 14, color: "var(--text-secondary)" }}>
              {t("products.hard_delete_confirm", { sku: pendingDeleteProduct.sku })}
            </p>
            <div style={{ display: "flex", gap: 12, justifyContent: "flex-end" }}>
              <button
                className="btn btn-ghost"
                onClick={() => setPendingDeleteProduct(null)}
                disabled={deleting}
              >
                {t("common.cancel")}
              </button>
              <button
                className="btn btn-danger"
                onClick={() => handleHardDelete(pendingDeleteProduct)}
                disabled={deleting}
              >
                {deleting ? "..." : t("products.btn_hard_delete")}
              </button>
            </div>
          </div>
        </div>
      ), document.body)}

      {mounted && isEditModalOpen && editingProduct && createPortal((
        <div className="modal-overlay" onClick={() => setEditModalOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 400, width: "90%" }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginBottom: 20 }}>{t("products.edit_title")}</h3>
            <form onSubmit={handleEditSubmit}>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("products.col_sku")}</label>
                <input className="input" style={{ width: "100%" }} value={editForm.sku} onChange={(e) => setEditForm({ ...editForm, sku: e.target.value })} required />
              </div>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("products.col_brand")}</label>
                <select
                  className="input"
                  style={{ width: "100%" }}
                  value={editForm.brand}
                  onChange={(e) => setEditForm({ ...editForm, brand: e.target.value })}
                  required
                >
                  <option value="">{t("products.brand_select")}</option>
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.name}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ marginBottom: 24 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("products.col_price")}</label>
                <input className="input" style={{ width: "100%" }} type="number" value={editForm.price} onChange={(e) => setEditForm({ ...editForm, price: e.target.value })} required />
              </div>
              <div style={{ marginBottom: 24 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>{t("products.col_store_price")}</label>
                <input className="input" style={{ width: "100%" }} type="number" placeholder={t("products.store_price_hint")} value={editForm.store_price} onChange={(e) => setEditForm({ ...editForm, store_price: e.target.value })} />
              </div>
              <div style={{ marginBottom: 24 }}>
                <label style={{ display: "block", fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 }}>Кол-во на складе</label>
                <input className="input" style={{ width: "100%" }} type="number" min={0} value={editForm.warehouse_qty} onChange={(e) => setEditForm({ ...editForm, warehouse_qty: e.target.value })} />
              </div>
              <div style={{ display: "flex", gap: 12, justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-ghost" onClick={() => setEditModalOpen(false)}>{t("common.cancel")}</button>
                <button type="submit" className="btn btn-primary">{t("common.save")}</button>
              </div>
            </form>
          </div>
        </div>
      ), document.body)}

      <input
        ref={photoFileInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={handlePhotoSelected}
      />

      {previewPhotoProduct && previewPhotoProduct.photo_url && typeof document !== "undefined" && createPortal((
        <div
          className="modal-overlay"
          onClick={() => setPreviewPhotoProduct(null)}
          style={{ background: "rgba(0,0,0,0.85)", padding: 16 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 480, display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", color: "#fff" }}>
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{previewPhotoProduct.sku}</div>
                <div style={{ fontSize: 13, color: "rgba(255,255,255,0.75)" }}>{previewPhotoProduct.brand}</div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPhotoProduct(null)}
                style={{ background: "rgba(255,255,255,0.14)", border: "none", borderRadius: 999, width: 38, height: 38, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", cursor: "pointer" }}
              >
                <X size={20} />
              </button>
            </div>
            <div style={{ borderRadius: 12, overflow: "hidden", background: "#111", border: "1px solid rgba(255,255,255,0.15)" }}>
              <img
                src={previewPhotoProduct.photo_url}
                alt={previewPhotoProduct.sku}
                style={{ width: "100%", maxHeight: "70dvh", objectFit: "contain", display: "block" }}
              />
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1, justifyContent: "center" }}
                onClick={() => triggerPhotoUpload(previewPhotoProduct.id)}
              >
                <Camera size={16} />
                Заменить фото
              </button>
              {user?.role === "owner" && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ color: "var(--red)", borderColor: "var(--red)" }}
                  onClick={() => handleDeletePhoto(previewPhotoProduct.id)}
                >
                  <Trash2 size={16} />
                  Удалить
                </button>
              )}
            </div>
          </div>
        </div>
      ), document.body)}

    </div>
  );
}
