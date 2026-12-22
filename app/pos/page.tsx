"use client";



import { useState, useCallback, useRef, useEffect, useMemo } from "react";

import {

  Search,

  Plus,

  Minus,

  Trash2,

  CreditCard,

  Banknote,

  Smartphone,

  ChevronRight,

  ChevronLeft,

  X,

  RotateCcw,

  Gift,

  CheckCircle2,

  Tag,

  ScanLine,

  Printer,

  Split,

  AlertTriangle,

  AlertCircle,

  TrendingDown,

  Users,

  History,

  ShoppingCart,

  PauseCircle,

  ListRestart,

  Monitor,

  MoreVertical,

  FileText,

} from "lucide-react";



import { Button } from "@/components/ui/Button";

import { BarcodeScanner } from "@/components/pos/BarcodeScanner";

import { NewProductModal } from "@/components/forms/NewProductModal";

import { Badge } from "@/components/ui/Badge";

import { useToast } from "@/components/ui/Toast";

import { useRouter } from "next/navigation";

import { formatCurrency, cn, localDateStr } from "@/lib/utils";

import { useI18n } from "@/lib/i18n/context";

import { useProducts, useCreateTransaction, useCustomers, useCreateCustomer, useRecentTransactions, useActiveShifts, useServerProductSearch, usePaginatedTransactions } from "@/lib/hooks/useApi";

import { useBarcodeScanner } from "@/lib/hooks/useBarcodeScanner";

import type { ApiCustomer, ApiTransaction } from "@/lib/api";

import { productsApi, apiProductToFrontend, invoicesApi, shiftsApi, customersApi } from "@/lib/api";

import { useAuth } from "@/lib/auth/context";

import { getEffectivePrice, hasActiveMarkdown, daysToExpiry } from "@/lib/api";
import { ticketBarcodeHtml } from "@/lib/utils/ticketBarcode";

import type { Product, CartItem } from "@/lib/types";

import { STORE_INFO, getStoreInfo } from "./store-info";

import { useLicense } from "@/lib/license/context";



// Web Serial API types
declare global {
  interface Navigator {
    serial?: {
      requestPort(options?: Record<string, unknown>): Promise<SerialPort>;
    };
  }
  interface SerialPort {
    open(options: { baudRate: number; dataBits?: number; stopBits?: number; parity?: string }): Promise<void>;
    close(): Promise<void>;
    writable: WritableStream<Uint8Array> | null;
  }
}



const TAX_RATE = 0;

// Stable backend category keys (match DB seed data) - order matches CATEGORIES labels

const CATEGORY_KEYS = ["Tous", "Grocery", "Beverages", "Dairy", "Hygiene", "Butchery", "Bakery", "Frozen"];



type PaymentMethod = "cash" | "card" | "mobile" | "orange" | "split";

type CheckoutStep = "cart" | "payment" | "receipt";



interface SplitPayment {

  cash: number;

  mobile: number;

  card: number;

  orange: number;

}



interface ReceiptData {

  id: string;

  items: CartItem[];

  subtotal: number;

  discount: number;

  tax: number;

  total: number;

  method: PaymentMethod;

  cashier: string;

  discountReason?: string;

  cashGiven?: number;

  change?: number;

  split?: SplitPayment;

  creditUsed?: number;

}



interface HeldCart {

  id: string;

  holdNumber: number;

  timestamp: string;

  items: CartItem[];

  customer: ApiCustomer | null;

  discountAmount: number;

  discountReason: string;

}



const isUnnamedProduct = (name?: string) => !name || name === "Pending sync" || name.startsWith("A RENOMMER");

export default function POSPage() {

  const { t, locale } = useI18n();

  const { products: apiProducts, loading, reload } = useProducts();

  // FIX: Limites pour éviter que localStorage grandisse indéfiniment
  // Généreuses pour ne jamais perdre de vraies transactions (~1MB max, loin du quota 5MB)
  const MAX_HELD_CARTS = 50;

  // Recherche server-side pour 3000+ produits

  const { results: searchResults, loading: searchLoading, search: serverSearch, scanBarcode, bestsellers } = useServerProductSearch();
  const bestsellersLoaded = bestsellers.length > 0;

  const { data: apiCustomers } = useCustomers();

  const { transactions: recentTransactions, reload: reloadRecentTransactions } = useRecentTransactions(20);

  // Paginated transactions for history modal
  const [historyPage, setHistoryPage] = useState(1);
  const todayStr = localDateStr();
  const [historyStartDate, setHistoryStartDate] = useState(todayStr);
  const [historyEndDate, setHistoryEndDate] = useState(todayStr);
  const { transactions: historyTransactions, total: historyTotal, totalPages: historyTotalPages, loading: historyLoading } = usePaginatedTransactions(historyPage, 20, undefined, historyStartDate, historyEndDate);

  const { create: createTransaction, creating } = useCreateTransaction();

  const { create: createCustomer } = useCreateCustomer();

  const { user } = useAuth();

  const { toast } = useToast();

  const router = useRouter();

  // Seuls boss/manager/supervisor/stockist peuvent créer des produits

  const canCreateProduct = ["boss", "manager", "supervisor", "stockist"].includes(user?.role ?? "");

  // Produit sans nom ("Pending sync" / "A RENOMMER …") ou à 0 F : la caissière le complète au scan
  const [fixProduct, setFixProduct] = useState<Product | null>(null);
  const [fixName, setFixName] = useState("");
  const [fixPrice, setFixPrice] = useState("");
  const [fixSaving, setFixSaving] = useState(false);

  const { data: activeShifts } = useActiveShifts();

  const { config: licenseConfig } = useLicense();

  const storeInfo = getStoreInfo(licenseConfig);

  const CATEGORIES = [

    t.common?.catAll || "Tous",

    t.common?.catGrocery || "Grocery",

    t.common?.catDrinks || "Beverages",

    t.common?.catDairy || "Dairy",

    t.common?.catHygiene || "Hygiene",

    t.common?.catButcher || "Butchery",

    t.common?.catBakery || "Bakery",

    t.common?.catFrozen || "Frozen",

  ];

  const [cart, setCart] = useState<CartItem[]>([]);

  const [search, setSearch] = useState("");

  const [activeCategoryIdx, setActiveCategoryIdx] = useState<number>(0);

  const [checkoutStep, setCheckoutStep] = useState<CheckoutStep>("cart");

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("cash");
  const [sellMode, setSellMode] = useState<"unit" | "pack">("unit");

  const [cashGiven, setCashGiven] = useState("");

  const [receipt, setReceipt] = useState<ReceiptData | null>(null);

  const [showScanner, setShowScanner] = useState(false);

  const [scanResult, setScanResult] = useState<{ code: string; status: "success" | "not_found" | "out_of_stock" } | null>(null);

  const [showNewProductModal, setShowNewProductModal] = useState(false);

  const [pendingBarcode, setPendingBarcode] = useState("");

  const [cashierDiscountAmount, setCashierDiscountAmount] = useState(0);

  const [cashierDiscountReason, setCashierDiscountReason] = useState("");

  const [splitPayment, setSplitPayment] = useState<SplitPayment>({ cash: 0, mobile: 0, card: 0, orange: 0 });

  const [selectedCustomer, setSelectedCustomer] = useState<ApiCustomer | null>(null);
  // Avoir : client pour lequel « utiliser l'avoir » est coché, et solde relu au serveur
  const [creditFor, setCreditFor] = useState<string | null>(null);
  const [freshCredit, setFreshCredit] = useState<{ id: string; amount: number } | null>(null);

  const [showCustomerSearch, setShowCustomerSearch] = useState(false);

  const [showCustomerCreateModal, setShowCustomerCreateModal] = useState(false);

  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // Invoice / Customer advance
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [unpaidInvoices, setUnpaidInvoices] = useState<any[]>([]);
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
  const [invoicePaymentAmount, setInvoicePaymentAmount] = useState("");
  const [invoicePaymentMethod, setInvoicePaymentMethod] = useState("cash");
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceSearchPhone, setInvoiceSearchPhone] = useState("");
  const [invoiceReceipt, setInvoiceReceipt] = useState<any>(null);

  const [showMobileCart, setShowMobileCart] = useState(false);

  const [autoPrint, setAutoPrint] = useState(() => {

    if (typeof window === "undefined") return false;

    return localStorage.getItem("kabrak_pos_auto_print") === "true";

  });

  const [scanSound] = useState(() => {

    if (typeof Audio !== "undefined") {

      const audio = new Audio("data:audio/wav;base64,UklGRnoFAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoFAACAhYqFBAEBAQEBAAA=");

      return audio;

    }

    return null;

  });

  const [successSound] = useState(() => {

    if (typeof Audio !== "undefined") {

      const audio = new Audio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YQAAAAA=");

      return audio;

    }

    return null;

  });

  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);


  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const [heldCarts, setHeldCarts] = useState<HeldCart[]>(() => {

    if (typeof window === "undefined") return [];

    try {

      const raw = localStorage.getItem("kabrak_held_carts");

      // FIX: Limiter à 20 paniers suspendus max au chargement
      const carts = raw ? JSON.parse(raw) : [];
      return Array.isArray(carts) ? carts.slice(-MAX_HELD_CARTS) : [];

    } catch { return []; }

  });

  const [showHeldCarts, setShowHeldCarts] = useState(false);

  const [showMoreMenu, setShowMoreMenu] = useState(false);

  const [usbDisplayConnected, setUsbDisplayConnected] = useState(false);

  // Auto-connecter l'afficheur au démarrage en mode Electron
  useEffect(() => {
    const ed = (window as any).kabrakElectron?.display;
    const isElec = !!(window as any).kabrakElectron?.isElectron;
    if (isElec && ed && !usbDisplayConnected) {
      ed.connect().then((result: any) => {
        if (result.success) {
          setUsbDisplayConnected(true);
          console.log('[Display] Auto-connecté:', result.port);
          ed.message("Bienvenue!");
        } else {
          console.log('[Display] Auto-connect échoué:', result.message);
        }
      }).catch(() => {});
    }
  }, []); // eslint-disable-line

  const usbPortRef = useRef<SerialPort | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

  const beepRef = useRef<HTMLAudioElement>(null);

  // FIX: Tracker les iframes d'impression pour cleanup au démontage
  const printFramesRef = useRef<Set<HTMLIFrameElement>>(new Set());

  useEffect(() => {
    return () => {
      // Cleanup: retirer tous les iframes d'impression encore présents
      printFramesRef.current.forEach((frame) => {
        if (frame.parentNode) document.body.removeChild(frame);
      });
      printFramesRef.current.clear();
    };
  }, []);



  // === DRAFT AUTO-SAVE: save cart to localStorage on every change ===
  // FIX: Debounce 1s pour éviter JSON.stringify + localStorage.setItem à chaque scan
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (cart.length > 0) {
        localStorage.setItem("kabrak_pos_draft", JSON.stringify({ cart, savedAt: Date.now() }));
      } else {
        localStorage.removeItem("kabrak_pos_draft");
      }
    }, 1000);
    return () => clearTimeout(timeoutId);
  }, [cart]);

  // === DRAFT RESTORE: on mount, restore cart from localStorage if it exists ===
  useEffect(() => {
    try {
      const draft = JSON.parse(localStorage.getItem("kabrak_pos_draft") || "null");
      if (draft && draft.cart && draft.cart.length > 0) {
        setCart(draft.cart);
        const age = Math.round((Date.now() - draft.savedAt) / 60000);
        setSyncMsg(`🛒 Panier restauré (${draft.cart.length} article(s), il y a ${age} min)`);
        setTimeout(() => setSyncMsg(null), 6000);
      }
    } catch {}
  }, []);






  // Détection online/offline (indicateur visuel seulement)
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);



  // Utiliser uniquement les vrais produits du backend (pas de fallback mock)

  // Les produits mock ont des IDs qui n'existent pas dans la DB, ce qui cause

  // des erreurs de foreign key lors de la création de transactions

  const products = apiProducts;



  // Détection du mode: server-side si beaucoup de produits, client-side sinon

  const useServerSearch = true;



  // Afficher une erreur si les produits ne chargent pas

  // Ne pas afficher l'erreur tant que les bestsellers sont en cours de chargement

  const productsLoading = loading || (!bestsellersLoaded && apiProducts.length === 0);

  const productsError = !loading && apiProducts.length === 0 && bestsellersLoaded;



  // Déclencher la recherche server-side quand search ou catégorie change
  // FIX: Debounce 300ms pour éviter un appel API par frappe clavier

  useEffect(() => {

    if (!useServerSearch) return;

    const timeoutId = setTimeout(() => {

      const activeCategory = activeCategoryIdx === 0 ? undefined : CATEGORY_KEYS[activeCategoryIdx];

      serverSearch(search, activeCategory);

    }, 300);

    return () => clearTimeout(timeoutId);

  }, [search, activeCategoryIdx, useServerSearch, serverSearch]);



  // Filtrage client-side (pour < 800 produits) ou server-side (pour 3000+)

  const filtered = useServerSearch

    ? searchResults

    : products.filter((p) => {

        const activeCategory = CATEGORY_KEYS[activeCategoryIdx];

        const matchCat = activeCategoryIdx === 0 || p.category === activeCategory;

        const matchSearch =

          !search ||

          p.name.toLowerCase().includes(search.toLowerCase()) ||

          p.sku.toLowerCase().includes(search.toLowerCase()) ||

          p.barcode.includes(search);

        return matchCat && matchSearch;

      });



  const addToCart = useCallback((product: Product, mode: "unit" | "pack" = sellMode) => {

    if (isUnnamedProduct(product.name) || !(product.price > 0)) {
      setFixProduct(product);
      setFixName(isUnnamedProduct(product.name) ? "" : product.name);
      setFixPrice(product.price > 0 ? String(product.price) : "");
      return;
    }

    // Déterminer le prix et la quantité selon le mode
    const isPack = mode === "pack" && product.wholesalePrice && product.packQuantity;
    const effectiveUnitPrice = isPack ? product.wholesalePrice! : getEffectivePrice(product);
    const stockNeeded = isPack ? product.packQuantity! : 1;

    // Bloquer si stock insuffisant
    if (product.stock < stockNeeded) {
      toast(`${product.name} — Insufficient stock (${product.stock} left, need ${stockNeeded})`, "warning");
      return;
    }

    setCart((prev) => {
      const existing = prev.find((i) => i.product.id === product.id && (i as any).sellMode === mode);
      if (existing) {
        const newQty = existing.quantity + 1;
        const newStockNeeded = isPack ? newQty * product.packQuantity! : newQty;
        if (newStockNeeded > product.stock) {
          toast(`Only ${product.stock} in stock`, "warning");
          return prev;
        }
        return prev.map((i) =>
          i.product.id === product.id && (i as any).sellMode === mode
            ? { ...i, quantity: newQty }
            : i
        );
      }
      return [...prev, { product, quantity: 1, discount: 0, sellMode: mode, unitPrice: effectiveUnitPrice } as any];
    });
    // Auto-switch to cart view on mobile when item added
    setShowMobileCart(true);

  }, [toast, sellMode]);



  // Scan code-barres: quand on tape un code-barres exact + Entrée, ajouter directement
  // FIX: Guard pour empêcher scans concurrents (rapid fire scanner)

  const isScanningRef = useRef(false);

  // Recherche active d'un code scanné — essaye jusqu'à 3 sources :
  // 1) endpoint barcode (cache 10 min), 2) retry une fois (réseau instable),
  // 3) recherche texte + match EXACT barcode/SKU/packBarcode.
  // Utilisé quand le dropdown n'a pas encore chargé ses résultats.
  const findProductByCode = useCallback(async (code: string): Promise<Product | undefined> => {
    let p = await scanBarcode(code).catch(() => null);
    if (p) return p;
    await new Promise((r) => setTimeout(r, 400));
    p = await scanBarcode(code).catch(() => null);
    if (p) return p;
    try {
      const res = await productsApi.search({ q: code, limit: 50 });
      const lower = code.toLowerCase();
      const hit = res.data
        .map(apiProductToFrontend)
        .find(
          (x) =>
            x.barcode === code ||
            x.sku.toLowerCase() === lower ||
            (x.packBarcode && x.packBarcode === code)
        );
      if (hit) return hit;
    } catch { /* réseau toujours down */ }
    return undefined;
  }, [scanBarcode]);

  const handleSearchSubmit = useCallback(

    async (e: React.KeyboardEvent) => {

      if (e.key !== "Enter" || !search.trim()) return;

      // FIX: Empêcher scans concurrents
      if (isScanningRef.current) return;
      isScanningRef.current = true;

      const code = search.trim();



      // 1. Chercher en local d'abord (barcode/SKU exact)

      let found = products.find(

        (p) => p.barcode === code || p.sku.toLowerCase() === code.toLowerCase()

      );



      // 2. Si pas trouvé localement et mode serveur, chercher par barcode sur le serveur

      if (!found && useServerSearch) {

        found = await findProductByCode(code);

      }



      // 2b. Si l'appel scan a échoué (réseau lent/coupé), retomber sur les
      // résultats de recherche DÉJÀ affichés — mais seulement sur correspondance
      // EXACTE barcode/SKU/packBarcode, jamais sur le premier résultat au hasard.
      if (!found && useServerSearch && searchResults.length > 0) {
        const lower = code.toLowerCase();
        found = searchResults.find(
          (p) =>
            p.barcode === code ||
            p.sku.toLowerCase() === lower ||
            (p.packBarcode && p.packBarcode === code)
        );
      }



      // 3. Fallback par nom — UNIQUEMENT si le code tapé ressemble à du texte
      // (pas un barcode). Un barcode scanné est numérique (8-13 chiffres).
      // Si on fallback sur searchResults pour un barcode, on risque d'ajouter
      // un produit qui n'a rien à voir (résultat d'une recherche précédente).
      const looksLikeBarcode = /^\d{6,}$/.test(code);
      if (!found && !looksLikeBarcode) {
        if (useServerSearch && searchResults.length > 0) {
          found = searchResults[0];
        } else if (!useServerSearch) {
          // Mode local: chercher par nom dans les produits chargés
          found = products.find(
            (p) => p.name.toLowerCase().includes(code.toLowerCase())
          );
        }
      }



      if (found) {

        // Déterminer le mode de vente:
        // 1. Si le code scanné = packBarcode → vend en pack (auto)
        // 2. Si le toggle est sur PACK et le produit a un pack → vend en pack
        // 3. Sinon → vend en unité
        const isPackBarcodeScan = found.packBarcode && code === found.packBarcode;
        const hasPack = found.wholesalePrice && found.packQuantity;
        const sellAsPack = hasPack && (isPackBarcodeScan || sellMode === "pack");

        // Vérifier le stock avant d'ajouter
        if (sellAsPack) {
          if (found.stock < found.packQuantity!) {
            toast(`${found.name} — Insufficient stock for pack`, "warning");
            setSearch("");
            isScanningRef.current = false;
            return;
          }
        } else if (found.stock <= 0) {
          toast(`${found.name} — Out of stock`, "warning");
          setSearch("");
          isScanningRef.current = false;
          return;
        }

        addToCart(found, sellAsPack ? "pack" : "unit");

        if (beepRef.current) {

          beepRef.current.currentTime = 0;

          beepRef.current.play().catch(() => {});

        }

        setSearch("");

      } else {

        // Produit NON trouvé

        if (canCreateProduct) {

          // Managers/stockists ? ouvrir modal création

          setPendingBarcode(code);

          setSearch("");

          setShowNewProductModal(true);

        } else {

          // Cashier ? message simple, pas de création

          setSearch("");

          toast(t.pos.productNotFoundCashier, "warning");

        }

      }

      isScanningRef.current = false;

    },

    [search, products, searchResults, addToCart, useServerSearch, findProductByCode, canCreateProduct, toast, t]

  );



  // Scan via caméra (ZXing)

  const handleBarcodeScan = useCallback(

    async (code: string) => {

      // Pour le scan barcode: aller directement au serveur (findUnique indexé = instantané)
      // Ne pas chercher dans le cache local de 1000 produits (90% de miss avec 10000 produits)

      let found: Product | undefined;

      if (useServerSearch) {

        const serverProduct = await findProductByCode(code.trim());

        if (serverProduct) found = serverProduct;

      } else {

        // Fallback: chercher en local si pas de serveur

        found = products.find(

          (p) => p.barcode === code.trim() || p.sku.toLowerCase() === code.trim().toLowerCase()

        );

      }

      // Si l'appel serveur a échoué (réseau lent), retomber sur les résultats
      // de recherche déjà chargés — correspondance exacte uniquement.
      if (!found && useServerSearch && searchResults.length > 0) {
        const c = code.trim();
        const lower = c.toLowerCase();
        found = searchResults.find(
          (p) =>
            p.barcode === c ||
            p.sku.toLowerCase() === lower ||
            (p.packBarcode && p.packBarcode === c)
        );
      }



      if (found) {

        addToCart(found);

        if (beepRef.current) {

          beepRef.current.currentTime = 0;

          beepRef.current.play().catch(() => {});

        }

        setScanResult({ code, status: "success" });

        // Garder le scanner ouvert pour scanner plusieurs articles (mode caisse)

      } else {

        // Produit non trouvé

        setScanResult({ code, status: "not_found" });

        if (canCreateProduct) {

          // Managers/stockists ? ouvrir modal création

          setPendingBarcode(code);

          setShowScanner(false);

          setShowNewProductModal(true);

        } else {

          // Cashier ? message simple

          setShowScanner(false);

          toast(t.pos.productNotFoundCashier, "warning");

        }

      }

    },

    [products, searchResults, addToCart, useServerSearch, findProductByCode, canCreateProduct, toast, t]

  );



  // Global barcode scanner  actif sur tout le POS sans cliquer de bouton

  // Désactivé si un modal est ouvert (checkout, new product, history, customer)

  const posModalOpen = !!fixProduct || showNewProductModal || showScanner || showHistoryModal || showCustomerSearch || showCustomerCreateModal || showInvoiceModal || checkoutStep !== "cart";

  useBarcodeScanner(handleBarcodeScan, posModalOpen);



  const saveFixedProduct = useCallback(async () => {
    if (!fixProduct) return;
    const name = fixName.trim().toUpperCase();
    const price = Math.round(Number(fixPrice.replace(/\s/g, "").replace(",", ".")));
    if (!name || isUnnamedProduct(name)) { toast("Type the name written on the product", "warning"); return; }
    if (!(price > 0)) { toast("Type the selling price", "warning"); return; }
    setFixSaving(true);
    try {
      const updated = await productsApi.update(fixProduct.id, { name, price });
      const fixed = { ...fixProduct, ...apiProductToFrontend(updated), name, price };
      setFixProduct(null);
      addToCart(fixed);
      toast(`${name} saved`, "success");
      reload();
      setTimeout(() => searchRef.current?.focus(), 100);
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : "Error", "warning");
    } finally {
      setFixSaving(false);
    }
  }, [fixProduct, fixName, fixPrice, addToCart, reload, toast]);

  // Handler quand un produit est créé depuis le modal (scan checkout)

  const handleProductCreatedInCheckout = useCallback(async (data: Omit<Product, "id">) => {

    try {

      const created = await productsApi.create({

        sku: data.sku || undefined,

        barcode: data.barcode || undefined,

        name: data.name,

        category: data.category,

        price: data.price,

        costPrice: data.costPrice,

        stock: data.stock,

        minStock: data.minStock,

        unit: data.unit,

        supplierId: data.supplierId || undefined,

        expiryDate: data.expiryDate || undefined,

      });

      // Ajouter le produit créé au panier

      const frontendProduct = apiProductToFrontend(created);

      addToCart(frontendProduct);

      if (beepRef.current) {

        beepRef.current.currentTime = 0;

        beepRef.current.play().catch(() => {});

      }

      setScanResult({ code: created.barcode || "", status: "success" });

      setShowNewProductModal(false);

      setPendingBarcode("");

      // Recharger les produits pour inclure le nouveau

      reload();

      // Refocus search bar pour permettre le scan suivant

      setTimeout(() => searchRef.current?.focus(), 100);

    } catch (e: unknown) {

      throw e instanceof Error ? e : new Error("Erreur");

    }

  }, [addToCart, reload]);



  const updateQty = (productId: string, delta: number, sellMode?: string) => {

    setCart((prev) =>

      prev

        .map((i) =>

          i.product.id === productId && (i as any).sellMode === (sellMode || "unit")

            ? { ...i, quantity: Math.max(0, i.quantity + delta) }

            : i

        )

        .filter((i) => i.quantity > 0)

    );

  };



  const removeItem = (productId: string, sellMode?: string) => {

    setCart((prev) => prev.filter((i) => !(i.product.id === productId && (i as any).sellMode === (sellMode || "unit"))));

  };



  const clearCart = () => {

    setCart([]);

    setCashierDiscountAmount(0);

    setCashierDiscountReason("");

    setCheckoutStep("cart");

  };



  // ── Hold / Recall cart ──────────────────────────────────────────

  const holdCart = () => {

    if (cart.length === 0) return;

    const holdNumber = heldCarts.length + 1;

    const held: HeldCart = {

      id: `hold-${Date.now()}`,

      holdNumber,

      timestamp: new Date().toISOString(),

      items: [...cart],

      customer: selectedCustomer,

      discountAmount: cashierDiscountAmount,

      discountReason: cashierDiscountReason,

    };

    // FIX: Limiter à 20 paniers suspendus max
    const updated = [...heldCarts, held].slice(-MAX_HELD_CARTS);

    setHeldCarts(updated);

    try { localStorage.setItem("kabrak_held_carts", JSON.stringify(updated)); } catch { console.warn("localStorage quota exceeded for held_carts"); }

    clearCart();

    setSelectedCustomer(null);

    toast(t.pos.transactionHeld.replace("{n}", String(holdNumber)), "success");

  };



  const recallCart = (held: HeldCart) => {

    if (cart.length > 0) {

      toast(t.pos.clearCartBeforeRecall, "warning");

      return;

    }

    setCart(held.items);

    setSelectedCustomer(held.customer);

    setCashierDiscountAmount(held.discountAmount);

    setCashierDiscountReason(held.discountReason);

    const updated = heldCarts.filter((h) => h.id !== held.id);

    setHeldCarts(updated);

    try { localStorage.setItem("kabrak_held_carts", JSON.stringify(updated)); } catch { console.warn("localStorage quota exceeded for held_carts"); }

    setShowHeldCarts(false);

    toast(t.pos.transactionRecalled.replace("{n}", String(held.holdNumber)), "success");

  };



  // ── USB Customer Display ───────────────────────
  // Dans Electron: utilise serialport via IPC (détection auto COM, ESC/POS)
  // Dans Chrome: utilise Web Serial API (HTTPS ou localhost seulement)

  const isElectron = !!(window as any).kabrakElectron?.isElectron;
  const electronDisplay = (window as any).kabrakElectron?.display;

  const writeToUsbDisplay = async (line1: string, line2: string) => {
    // Mode Electron: utiliser IPC (serialport dans le process principal)
    if (isElectron && electronDisplay) {
      try {
        await electronDisplay.write(line1, line2);
      } catch { /* ignore */ }
      return;
    }
    // Mode Chrome: Web Serial API
    if (!usbPortRef.current) return;
    try {
      const writer = usbPortRef.current.writable?.getWriter();
      if (!writer) return;
      const enc = new TextEncoder();
      const pad = (s: string, n: number) => s.slice(0, n).padEnd(n);
      const msg = '\x0C' + pad(line1, 20) + pad(line2, 20);
      await writer.write(enc.encode(msg));
      writer.releaseLock();
    } catch { /* ignore write errors */ }
  };

  const connectUsbDisplay = async () => {
    // Mode Electron: connexion via IPC (serialport)
    if (isElectron && electronDisplay) {
      try {
        const result = await electronDisplay.connect();
        if (result.success) {
          setUsbDisplayConnected(true);
          toast(locale === "fr"
            ? `Afficheur connecté (${result.port})`
            : `Display connected (${result.port})`, "success");
          const storeName = (storeInfo.name || "KABRAK").slice(0, 20);
          const welcome = locale === "fr" ? "Bienvenue!" : "Welcome!";
          await electronDisplay.message(welcome);
        } else {
          toast(locale === "fr"
            ? `Afficheur: ${result.message}`
            : `Display: ${result.message}`, "warning");
        }
      } catch (e: any) {
        toast(`Display error: ${e.message}`, "warning");
      }
      return;
    }

    // Mode Chrome: Web Serial API
    if (!window.isSecureContext) {
      toast(
        locale === "fr"
          ? "Afficheur USB : utilisez ce PC serveur (localhost:3000) ou l'app Electron. L'écran client WiFi (/pos/display) fonctionne partout."
          : "USB Display: use the server PC (localhost:3000) or Electron app. The WiFi customer screen (/pos/display) works everywhere.",
        "warning"
      );
      return;
    }

    if (!('serial' in navigator)) {
      toast(
        locale === "fr"
          ? "Afficheur USB non supporté — utiliser Chrome, Edge ou l'app Electron"
          : "USB display not supported — use Chrome, Edge or Electron app",
        "warning"
      );
      return;
    }

    try {
      const port = await (navigator as any).serial.requestPort();
      const baudRates = [9600, 19200, 38400, 4800];
      let opened = false;
      for (const baud of baudRates) {
        try {
          await port.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: "none" });
          opened = true;
          console.log(`[USB Display] Connecté à ${baud} baud`);
          break;
        } catch { /* essayer le prochain baud rate */ }
      }
      if (!opened) {
        toast(
          locale === "fr"
            ? "Impossible d'ouvrir le port — vérifier que l'afficheur est branché"
            : "Cannot open port — check display is plugged in",
          "warning"
        );
        return;
      }
      usbPortRef.current = port;
      setUsbDisplayConnected(true);
      toast(t.pos.usbDisplayConnected, "success");
      const storeName = (storeInfo.name || "KABRAK").slice(0, 20).padEnd(20, " ");
      const welcome = (locale === "fr" ? "   Bienvenue!   " : "    Welcome!    ").slice(0, 20).padEnd(20, " ");
      await writeToUsbDisplay(storeName, welcome);
    } catch (e: any) {
      if (e?.name === "NotAllowedError") return;
      const msg = e?.message || "";
      if (msg.includes("already open") || msg.includes("Access denied")) {
        toast(
          locale === "fr"
            ? "Port déjà utilisé — fermer tout autre logiciel utilisant ce port"
            : "Port already in use — close any other app using this port",
          "warning"
        );
      } else {
        toast(`USB display error: ${msg || "connection failed"}`, "warning");
      }
    }
  };

  const disconnectUsbDisplay = async () => {
    // Mode Electron
    if (isElectron && electronDisplay) {
      try { await electronDisplay.disconnect(); } catch {}
      setUsbDisplayConnected(false);
      toast(t.pos.usbDisplayDisconnected, "success");
      return;
    }
    // Mode Chrome
    if (usbPortRef.current) {
      try { await usbPortRef.current.close(); } catch {}
      usbPortRef.current = null;
    }
    setUsbDisplayConnected(false);
    toast(t.pos.usbDisplayDisconnected, "success");
  };



  const subtotal = cart.reduce((s, i) => s + ((i as any).unitPrice || getEffectivePrice(i.product)) * i.quantity, 0);

  const tax = Math.round(subtotal * TAX_RATE);

  const totalBeforeDiscount = subtotal + tax;

  const discount = Math.min(cashierDiscountAmount, totalBeforeDiscount);

  const total = totalBeforeDiscount - discount;

  useEffect(() => {
    const id = selectedCustomer?.id;
    if (!id) return;
    let cancelled = false;
    customersApi.get(id).then((c) => {
      if (!cancelled) setFreshCredit({ id, amount: c?.storeCredit || 0 });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [selectedCustomer?.id]);

  const creditAvailable = selectedCustomer
    ? (freshCredit?.id === selectedCustomer.id ? freshCredit.amount : selectedCustomer.storeCredit || 0)
    : 0;
  // L'avoir paie une partie du total ; le reste est payé normalement (cash, mobile…)
  const creditUsed = selectedCustomer && creditFor === selectedCustomer.id && isOnline
    ? Math.max(0, Math.min(creditAvailable, Math.round(total)))
    : 0;
  const amountDue = total - creditUsed;

  const cashGivenNum = parseFloat(cashGiven.replace(/\s/g, "")) || 0;

  const change = cashGivenNum - amountDue;



  // Vérifier si un article du panier a un stock insuffisant

  const stockIssues: { product: Product; quantity: number }[] = cart

    .filter((item) => {
      const sellMode = (item as any).sellMode || "unit";
      const product = item.product;
      if (sellMode === "carton" && product.packQuantity) {
        const unitsNeeded = item.quantity * product.packQuantity;
        return unitsNeeded > product.stock;
      }
      return item.quantity > product.stock;
    })

    .map((item) => ({ product: item.product, quantity: item.quantity }));

  const hasStockIssues = stockIssues.length > 0;



  // Raccourcis clavier pour le POS (F1-F4 modes de paiement, Enter confirmer, Echap retour)

  useEffect(() => {

    const onKey = (e: KeyboardEvent) => {

      // Ignorer les raccourcis si l'utilisateur tape dans un input (sauf le champ scan)

      const target = e.target as HTMLElement;

      const isInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;

      const isSearchInput = isInput && target === searchRef.current;



      if (checkoutStep === "cart" && !isSearchInput && e.key === "Enter") {

        // Enter dans le panier : aller au paiement

        if (cart.length > 0) {

          e.preventDefault();

          setCheckoutStep("payment");

        }

        return;

      }



      if (checkoutStep === "payment") {

        // F1-F4 : modes de paiement

        if (["F1", "F2", "F3", "F4", "F5"].includes(e.key)) {

          e.preventDefault();

          const map: Record<string, PaymentMethod> = {

            F1: "cash",

            F2: "card",

            F3: "mobile",

            F4: "orange",

            F5: "split",

          };

          setPaymentMethod(map[e.key]);

          return;

        }



        // Echap : retour au panier

        if (e.key === "Escape") {

          e.preventDefault();

          setCheckoutStep("cart");

          return;

        }



        // Enter : confirmer le paiement (sauf si on est dans un input)

        if (e.key === "Enter" && !isInput) {

          e.preventDefault();

          const splitTotal = splitPayment.cash + splitPayment.mobile + splitPayment.card + splitPayment.orange;

          const canConfirmNow =

            paymentMethod === "cash" ? cashGivenNum >= amountDue :

            paymentMethod === "card" ? true :

            paymentMethod === "mobile" ? true :

            paymentMethod === "orange" ? true :

            paymentMethod === "split" ? splitTotal >= amountDue :

            false;

          if (canConfirmNow) {

            handleConfirmPayment();

          }

          return;

        }

      }

    };



    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);

  }, [checkoutStep, cart, paymentMethod, cashGivenNum, total, splitPayment, setPaymentMethod, setCheckoutStep]);



  // Mise à jour de l'écran client via localStorage
  // FIX: Debounce 200ms pour éviter JSON.stringify + localStorage + StorageEvent à chaque scan

  useEffect(() => {

    const timeoutId = setTimeout(() => {

    const state = {

      type: checkoutStep === "receipt" ? "thanks" : checkoutStep,

      items: cart.map((item) => {

        const effPrice = (item as any).unitPrice || getEffectivePrice(item.product);
        const isPackItem = (item as any).sellMode === "pack";

        return {

          name: item.product.name + (isPackItem ? " [PACK]" : ""),

          quantity: item.quantity,

          price: effPrice,

          total: effPrice * item.quantity,

        };

      }),

      subtotal,

      discount,

      total,

      itemCount: cart.reduce((s, i) => s + i.quantity, 0),

      lastUpdate: Date.now(),

      customer: selectedCustomer

        ? {

            name: `${selectedCustomer.firstName} ${selectedCustomer.lastName}`,

            points: selectedCustomer.points,

          }

        : undefined,

    };

    localStorage.setItem("kabrak_pos_display", JSON.stringify(state));

    // Déclencher un événement pour les autres onglets (écran client)

    window.dispatchEvent(new StorageEvent("storage", { key: "kabrak_pos_display" }));

    // USB/Electron display update
    const displayConnected = usbDisplayConnected || (isElectron && electronDisplay);

    if (displayConnected) {

      const itemCount = cart.reduce((s, i) => s + i.quantity, 0);

      if (cart.length === 0) {

        const storeName = (storeInfo.name || "KABRAK").slice(0, 20);
        const welcome = locale === "fr" ? "Bienvenue!" : "Welcome!";

        // Electron: utiliser message(), Chrome: writeToUsbDisplay
        if (isElectron && electronDisplay) {
          electronDisplay.write(storeName, welcome);
        } else {
          writeToUsbDisplay(storeName, welcome);
        }

      } else if (checkoutStep === "receipt") {

        // Merci après paiement
        const thanksMsg = locale === "fr" ? "Merci!" : "Thank you!";
        if (isElectron && electronDisplay) {
          electronDisplay.message(thanksMsg);
        } else {
          writeToUsbDisplay(thanksMsg, "");
        }

      } else {

        // Afficher le dernier article + total
        const lastItem = cart[cart.length - 1];
        const effPrice = (lastItem as any).unitPrice || getEffectivePrice(lastItem.product);
        const totalStr = total.toLocaleString("fr-FR") + " F";

        if (isElectron && electronDisplay) {
          // Ligne 1: nom du dernier article, Ligne 2: total
          const itemName = lastItem.product.name.substring(0, 20);
          electronDisplay.write(itemName, `TOTAL: ${totalStr}`);
        } else {
          const itemCount = cart.reduce((s, i) => s + i.quantity, 0);
          const payMsg = locale === "fr" ? "Paiement..." : "Payment...";
          writeToUsbDisplay(
            `${itemCount} art. ${totalStr}`.slice(0, 20),
            checkoutStep === "payment" ? payMsg : ""
          );
        }

      }

    }

    }, 200);
    return () => clearTimeout(timeoutId);

  }, [cart, checkoutStep, subtotal, discount, total, selectedCustomer, locale, storeInfo.name, usbDisplayConnected, isElectron, electronDisplay]);

  // === Invoice / Customer advance ===
  const handleSearchInvoices = async () => {
    setInvoiceLoading(true);
    try {
      const res = await invoicesApi.list("partial,sent,draft,overdue");
      let invoices = res.invoices || [];
      if (invoiceSearchPhone.trim()) {
        invoices = invoices.filter((inv: any) =>
          inv.clientPhone?.includes(invoiceSearchPhone.trim()) ||
          inv.clientName?.toLowerCase().includes(invoiceSearchPhone.trim().toLowerCase())
        );
      }
      setUnpaidInvoices(invoices);
    } catch (e) {
      toast("Error searching invoices", "warning");
    }
    setInvoiceLoading(false);
  };

  const handlePayInvoice = async () => {
    if (!selectedInvoice) return;
    const amount = parseInt(invoicePaymentAmount) || 0;
    if (amount <= 0) { toast("Invalid amount", "warning"); return; }
    if (amount > selectedInvoice.balance) {
      toast(`Amount > balance due (${selectedInvoice.balance} FCFA)`, "warning");
      return;
    }
    setInvoiceLoading(true);
    try {
      const result = await invoicesApi.addPayment(selectedInvoice.id, {
        amount,
        method: invoicePaymentMethod,
        note: `POS payment - ${user?.firstName || ""} ${user?.lastName || ""}`,
      });
      toast(`Payment of ${formatCurrency(amount)} recorded for ${selectedInvoice.number}`, "success");

      // Store receipt data for printing
      const now = new Date();
      const dateStr = now.toLocaleDateString("en-GB");
      const timeStr = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      const methodLabel = invoicePaymentMethod === "cash" ? "Cash" : invoicePaymentMethod === "mobile" ? "MoMo" : invoicePaymentMethod === "orange" ? "Orange Money" : "Card";
      const newBalance = result.invoice.balance;
      const newPaid = result.invoice.paidAmount;
      setInvoiceReceipt({
        invoiceNumber: selectedInvoice.number,
        clientName: selectedInvoice.clientName,
        clientPhone: selectedInvoice.clientPhone || "",
        amountReceived: amount,
        paymentMethod: methodLabel,
        totalInvoice: selectedInvoice.total,
        totalPaid: newPaid,
        balanceDue: newBalance,
        cashier: `${user?.firstName || ""} ${user?.lastName || ""}`.trim(),
        dateStr,
        timeStr,
        paidInFull: newBalance === 0,
      });

      // Reset selection
      setSelectedInvoice(null);
      setInvoicePaymentAmount("");
      setInvoicePaymentMethod("cash");
      // Refresh list
      handleSearchInvoices();
    } catch (e: any) {
      toast(e?.message || "Error paying invoice", "warning");
    }
    setInvoiceLoading(false);
  };

  const handlePrintInvoiceReceipt = () => {
    if (!invoiceReceipt) return;
    const r = invoiceReceipt;
    const html = `<html><head><style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:monospace;font-size:12px;width:280px;margin:0 auto;padding:8px}.center{text-align:center}.right{text-align:right}.bold{font-weight:bold}.border-top{border-top:1px dashed #000;margin-top:6px;padding-top:6px}.border-bottom{border-bottom:1px dashed #000;margin-bottom:6px;padding-bottom:6px}.row{display:flex;justify-content:space-between;padding:1px 0}.lg{font-size:16px}</style></head><body>
<div class="center bold lg">PAYMENT RECEIPT</div>
<div class="center">${r.dateStr} ${r.timeStr}</div>
<div class="center">Invoice: ${r.invoiceNumber}</div>
<div class="border-top"></div>
<div class="row"><span>Client:</span><span>${r.clientName}</span></div>
<div class="row"><span>Phone:</span><span>${r.clientPhone}</span></div>
<div class="border-bottom"></div>
<div class="row bold"><span>Amount Received:</span><span>${formatCurrency(r.amountReceived)}</span></div>
<div class="row"><span>Payment Method:</span><span>${r.paymentMethod}</span></div>
<div class="row"><span>Total Invoice:</span><span>${formatCurrency(r.totalInvoice)}</span></div>
<div class="row"><span>Total Paid:</span><span>${formatCurrency(r.totalPaid)}</span></div>
<div class="row bold"><span>Balance Due:</span><span>${formatCurrency(r.balanceDue)}</span></div>
<div class="border-top"></div>
<div class="center">Cashier: ${r.cashier}</div>
${r.paidInFull ? '<div class="center bold lg">PAID IN FULL</div>' : ""}
<div class="center" style="margin-top:8px">Thank you!</div>
</body></html>`;
    const printFrame = document.createElement("iframe");
    printFrame.style.position = "fixed";
    printFrame.style.right = "0";
    printFrame.style.bottom = "0";
    printFrame.style.width = "0";
    printFrame.style.height = "0";
    printFrame.style.border = "0";
    document.body.appendChild(printFrame);
    // FIX: Tracker l'iframe pour cleanup
    printFramesRef.current.add(printFrame);
    printFrame.contentDocument?.write(html);
    printFrame.contentDocument?.close();
    printFrame.contentWindow?.focus();
    printFrame.contentWindow?.print();
    // FIX: Force cleanup après 5s + retirer du tracker
    setTimeout(() => { if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame); printFramesRef.current.delete(printFrame); }, 5000);
  };

  const handleCreateInvoiceFromCart = async () => {
    if (cart.length === 0) { toast("Cart is empty", "warning"); return; }
    if (!selectedCustomer) { toast("Select a customer", "warning"); return; }
    setInvoiceLoading(true);
    try {
      const invoice = await invoicesApi.create({
        clientName: `${selectedCustomer.firstName} ${selectedCustomer.lastName}`,
        clientPhone: selectedCustomer.phone,
        customerId: selectedCustomer.id,
        items: cart.map((item) => ({
          description: item.product.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          productId: item.product.id,
        })),
        discount: discount,
      });
      toast(`Invoice ${invoice.number} created`, "success");
      clearCart();
      setSelectedCustomer(null);
      setShowInvoiceModal(false);
    } catch (e: any) {
      toast(e?.message || "Error creating invoice", "warning");
    }
    setInvoiceLoading(false);
  };

  const handleConfirmPayment = async () => {

    // ID caissier depuis l'auth  requis, doit être connecté

    if (!user?.id) {

      return; // not logged in, shouldn't reach POS

    }

    const defaultCashierId = user.id;



    // Trouver la caisse ouverte par cet utilisateur (ou n'importe quelle caisse ouverte)

    // Shift STRICTEMENT lié à cet employé  pas de fallback vers une autre caisse

    const myShift = activeShifts?.find((s) => s.employeeId === user.id && s.status === "open") ?? null;

    let registerId = myShift?.registerId;

    // FIX: Si le shift n'est pas dans l'état React (activeShifts momentanément vide/périmé
    // à cause d'un blip réseau), on fait un fetch LIVE avant de bloquer. Ça évite de refuser
    // une vente alors que la caisse est bien ouverte en base.
    if (!registerId) {
      try {
        const freshShifts = await shiftsApi.active();
        const freshShift = freshShifts?.find((s) => s.employeeId === user.id && s.status === "open");
        registerId = freshShift?.registerId;
      } catch {
        // Réseau réellement coupé — l'enregistrement de la vente échouerait de toute façon.
      }
    }

    // Bloquer la vente uniquement si, même après re-vérification live, aucune caisse n'est ouverte.
    // Sinon registerId=null → transactions orphelines qui faussent le Z-report et le expected cash.
    if (!registerId) {
      toast(t.pos?.noOpenShift || "Ouvrez une caisse avant d'enregistrer une vente.", "warning");
      return;
    }



    // Déterminer le montant payé et la monnaie selon le mode

    const splitTotal = splitPayment.cash + splitPayment.mobile + splitPayment.card + splitPayment.orange;

    const isSplit = paymentMethod === "split";

    const effectiveCashGiven = isSplit ? splitPayment.cash : paymentMethod === "cash" ? cashGivenNum : amountDue;

    const effectiveChange = isSplit ? 0 : paymentMethod === "cash" ? change : 0;



    // Pour le paiement mixte, on enregistre "split" avec breakdown détaillé
    // Pour orange, on enregistre "orange" directement
    const recordedMethod = isSplit ? "split" : paymentMethod;
    const splitBreakdown = isSplit ? JSON.stringify({
      cash: splitPayment.cash || 0,
      card: splitPayment.card || 0,
      mobile: splitPayment.mobile || 0,
      orange: splitPayment.orange || 0,
    }) : undefined;



    // Essayer d'enregistrer la vente dans le backend

    // La remise est stockée au niveau de la transaction uniquement.
    // Les items gardent leur prix plein pour que le Z-report affiche les vrais prix.

    const txPayload = {

      cashierId: defaultCashierId,

      registerId,

      subtotal: Math.round(subtotal),

      discount: Math.round(discount),

      tax: Math.round(tax),

      total: Math.round(total),

      paymentMethod: recordedMethod,

      cashGiven: Math.round(effectiveCashGiven),

      change: Math.round(effectiveChange),

      splitBreakdown,

      customerId: selectedCustomer?.id,

      storeCreditUsed: creditUsed || undefined,

      items: cart.map((item) => {

        const effPrice = (item as any).unitPrice || getEffectivePrice(item.product);
        const isPackItem = (item as any).sellMode === "pack";
        // Pour un pack: quantity = nombre de packs, mais le backend décrémente le stock en unités
        const stockQuantity = isPackItem && item.product.packQuantity ? item.quantity * item.product.packQuantity : item.quantity;

        return {

          productId: item.product.id,

          quantity: stockQuantity,

          unitPrice: Math.round(effPrice),

          discount: 0,

          tax: 0,

          total: Math.round(effPrice * item.quantity),

        };

      }),

    };



    let tx: any = null;

    if (isOnline) {

      try {

        tx = await createTransaction(txPayload);

        // FIX: Recharger la liste des ventes immédiatement après une vente réussie
        reloadRecentTransactions();

        if (creditUsed > 0 && selectedCustomer) {
          setFreshCredit({ id: selectedCustomer.id, amount: creditAvailable - creditUsed });
          setCreditFor(null);
        }

      } catch (err) {

        if (creditUsed > 0) {
          toast(err instanceof Error && err.message ? err.message : "Store credit error", "warning");
        }

        // Vente échouée (réseau) — pas de stockage pending, le caissier doit réessayer
        setSyncMsg("Vente échouée — réessayez");
        setTimeout(() => setSyncMsg(null), 5000);
        return;

      }

    } else {

      // Hors ligne — pas de stockage pending
      setSyncMsg("Hors ligne — reconnectez-vous");
      setTimeout(() => setSyncMsg(null), 5000);
      return;

    }



    // Utiliser l'ID du backend si disponible, sinon générer

    const id = tx?.transactionNumber || `TXN-${Date.now()}`;

    setReceipt({

      id,

      items: [...cart],

      subtotal,

      discount,

      tax,

      total,

      method: paymentMethod,

      cashier: `${user?.firstName || ""} ${user?.lastName || ""}`.trim(),

      discountReason: cashierDiscountReason,

      cashGiven: isSplit ? splitTotal : paymentMethod === "cash" ? cashGivenNum : undefined,

      change: isSplit ? 0 : paymentMethod === "cash" ? change : undefined,

      split: isSplit ? splitPayment : undefined,

      creditUsed: creditUsed || undefined,

    });

    setCheckoutStep("receipt");



    // Son de confirmation de paiement

    if (successSound) {

      successSound.currentTime = 0;

      successSound.play().catch(() => {});

    }



    // Impression automatique si activée

    if (autoPrint) {

      setTimeout(() => {

        handlePrintReceipt();

      }, 400);

    }

  };



  const handleNewSale = () => {

    clearCart();

    setReceipt(null);

    setCheckoutStep("cart");
    setShowMobileCart(false);

    setCashGiven("");

    setSplitPayment({ cash: 0, mobile: 0, card: 0, orange: 0 });

    setCashierDiscountAmount(0);

    setCashierDiscountReason("");

    setTimeout(() => searchRef.current?.focus(), 100);

  };



  // Impression ticket de caisse (80mm)

  const handlePrintReceipt = useCallback(() => {

    if (!receipt) return;

    const now = new Date();

    const dateStr = now.toLocaleDateString("en-GB");

    const timeStr = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });



    const methodLabel =

      receipt.method === "split"

        ? t.pos.split

        : receipt.method === "cash"

        ? t.pos.cash

        : receipt.method === "card"

        ? t.pos.card

        : receipt.method === "orange"

        ? t.pos.orange

        : t.pos.mobile;



    // Format ticket style Retail Plus 50 : barcode + nom / qty @ prix = total
    const printItemsHtml = receipt.items

      .map((item) => {

        const effPrice = (item as any).unitPrice || getEffectivePrice(item.product);
        const isPackItem = (item as any).sellMode === "pack";
        const barcode = item.product.barcode || "";
        const name = item.product.name + (isPackItem ? " [PACK]" : "");
        const total = effPrice * item.quantity;

        return `<tr>
          <td colspan="2" style="font-size:13px;padding-top:3px;font-weight:bold">${barcode} ${name}</td>
        </tr>
        <tr>
          <td style="font-size:13px;padding-left:4px;width:60%">${item.quantity}.00 @ ${effPrice.toLocaleString("fr-CM")}</td>
          <td style="font-size:13px;text-align:right;font-weight:bold;width:40%;white-space:nowrap">${total.toLocaleString("fr-CM")}</td>
        </tr>`;

      })

      .join("");



    // Utiliser un iframe caché au lieu d'un popup (évite les bloqueurs de popup)
    const printFrame = document.createElement("iframe");
    printFrame.style.position = "fixed";
    printFrame.style.right = "0";
    printFrame.style.bottom = "0";
    printFrame.style.width = "0";
    printFrame.style.height = "0";
    printFrame.style.border = "0";
    document.body.appendChild(printFrame);
    // FIX: Tracker l'iframe pour cleanup
    printFramesRef.current.add(printFrame);

    const printDoc = printFrame.contentWindow?.document || printFrame.contentDocument;

    if (!printDoc) {
      document.body.removeChild(printFrame);
      printFramesRef.current.delete(printFrame);
      toast(locale === "fr" ? "Erreur impression — réessayer" : "Print error — retry", "warning");
      return;
    }

    printDoc.write(`

      <html>

      <head>

        <title>${t.pos.receipt} ${receipt.id}</title>

        <style>

          @page { size: 80mm auto; margin: 0; }

          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }

          html, body { width: 70mm; max-width: 70mm; margin: 0; padding: 0; background: #fff; }

          body { padding: 1mm 2mm 3mm; font-family: 'Courier New', monospace; color: #000; font-size: 14px; line-height: 1.3; font-weight: bold; }

          h1 { font-size: 16px; text-align: center; margin: 0 0 2px; font-weight: bold; }

          .center { text-align: center; }

          .dashed { border-top: 1px dashed #000; margin: 3px 0; }

          table { width: 100%; border-collapse: collapse; }

          td { padding: 1px 0; vertical-align: top; font-weight: bold; }

          .total { font-size: 16px; font-weight: bold; }

          .right { text-align: right; white-space: nowrap; }

          .small { font-size: 12px; font-weight: bold; }

          @media print {

            html, body { width: 70mm; max-width: 70mm; padding: 1mm 2mm 3mm; background: #fff; }

            * { page-break-inside: avoid; break-inside: avoid; }

          }

        </style>

      </head>

      <body>

        <h1>${storeInfo.name}</h1>

        <p class="center small">${storeInfo.address}</p>

        <p class="center small">TEL: ${storeInfo.phone.replace(/^Tel:\s*/i, "")}</p>

        <br/>

        <p class="center small">${new Date().toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"}).toUpperCase()}&nbsp;&nbsp;${timeStr}</p>

        <p class="center small">SALE #${receipt.id}&nbsp;&nbsp;S/P-${receipt.cashier}</p>

        <div class="dashed"></div>

        <table>${printItemsHtml}</table>

        <div class="dashed"></div>

        <table>

          <tr><td class="small">SUBTOTAL</td><td class="right small">${formatCurrency(receipt.subtotal)}</td></tr>

          ${receipt.discount > 0 ? `<tr><td class="small">DISCOUNT${receipt.discountReason ? ` (${receipt.discountReason})` : ""}</td><td class="right small">-${formatCurrency(receipt.discount)}</td></tr>` : ""}

        </table>

        <div class="dashed"></div>

        <table>

          <tr><td class="total">TOTAL SALE</td><td class="right total">${formatCurrency(receipt.total)}</td></tr>

          ${receipt.creditUsed ? `<tr><td class="small">STORE CREDIT</td><td class="right small">-${formatCurrency(receipt.creditUsed)}</td></tr>` : ""}

          <tr><td class="small">PAID ${methodLabel.toUpperCase()}</td><td class="right small">${formatCurrency(receipt.cashGiven ?? receipt.total - (receipt.creditUsed || 0))}</td></tr>

          ${receipt.change != null && receipt.change > 0 ? `<tr><td class="small">CHANGE</td><td class="right small">${formatCurrency(receipt.change)}</td></tr>` : ""}

          ${receipt.split ? `<tr><td class="small">- CASH</td><td class="right small">${formatCurrency(receipt.split.cash)}</td></tr><tr><td class="small">- MOBILE</td><td class="right small">${formatCurrency(receipt.split.mobile)}</td></tr><tr><td class="small">- ORANGE</td><td class="right small">${formatCurrency(receipt.split.orange)}</td></tr><tr><td class="small">- CARD</td><td class="right small">${formatCurrency(receipt.split.card)}</td></tr>` : ""}

        </table>

        <div class="dashed"></div>

        <p class="center small" style="margin-top:6px">goods sold are not refundable</p>

        <p class="center small">Thanks for patronizing us</p>

        ${ticketBarcodeHtml(receipt.id)}

        <br/>

      </body>

      </html>

    `);

    printDoc.close();

    // Mode Electron: utiliser l'impression silencieuse native (pas de dialogue)
    const electronPrint = (window as any).kabrakElectron?.print;
    if (electronPrint) {
      // Récupérer le HTML complet du ticket
      const fullHtml = printDoc.documentElement.outerHTML;
      electronPrint.printHtml(fullHtml).then((result: any) => {
        if (!result.success) {
          console.error('[Print] Electron print failed:', result.error);
          // Fallback: méthode iframe normale
          printFrame.contentWindow?.focus();
          setTimeout(() => {
            printFrame.contentWindow?.print();
            setTimeout(() => { if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame); }, 1000);
          }, 500);
        } else {
          // Succès: supprimer l'iframe
          if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame);
        }
      }).catch(() => {
        // Fallback
        printFrame.contentWindow?.focus();
        setTimeout(() => {
          printFrame.contentWindow?.print();
          setTimeout(() => { if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame); }, 1000);
        }, 500);
      });
      return;
    }

    // Mode Chrome: impression via iframe
    printFrame.contentWindow?.focus();

    setTimeout(() => {

      printFrame.contentWindow?.print();

      // Supprimer l'iframe après impression
      setTimeout(() => {
        if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame);
      }, 1000);

    }, 500);

  }, [receipt, user]);



  // Réimprimer un ticket à partir d'une transaction de l'historique

  const handleReprintTransaction = useCallback((tx: ApiTransaction) => {

    // Utiliser un iframe caché (évite les bloqueurs de popup)
    const printFrame = document.createElement("iframe");
    printFrame.style.position = "fixed";
    printFrame.style.right = "0";
    printFrame.style.bottom = "0";
    printFrame.style.width = "0";
    printFrame.style.height = "0";
    printFrame.style.border = "0";
    document.body.appendChild(printFrame);
    // FIX: Tracker l'iframe pour cleanup
    printFramesRef.current.add(printFrame);

    const printDoc = printFrame.contentWindow?.document || printFrame.contentDocument;

    if (!printDoc) {
      document.body.removeChild(printFrame);
      printFramesRef.current.delete(printFrame);
      toast(locale === "fr" ? "Erreur impression — réessayer" : "Print error — retry", "warning");
      return;
    }

    const date = new Date(tx.date);

    const dateStr = date.toLocaleDateString("en-GB");

    const timeStr = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });



    const methodLabel =

      tx.paymentMethod === "cash"

        ? t.pos.cash

        : tx.paymentMethod === "card"

        ? t.pos.card

        : tx.paymentMethod === "mobile"

        ? t.pos.mobile

        : tx.paymentMethod === "orange"

        ? t.pos.orange

        : t.pos.split;



    const printItemsHtml = (tx.items || [])

      .map((item) => {

        const unitPrice = item.unitPrice;

        return `<tr>

          <td style="font-size:14px;vertical-align:top">${item.product?.name || "Product"}</td>

          <td style="text-align:center;font-size:14px;vertical-align:top">${item.quantity}</td>

          <td style="text-align:right;font-size:14px;vertical-align:top">${formatCurrency(unitPrice)}</td>

          <td style="text-align:right;font-size:14px;vertical-align:top">${formatCurrency(unitPrice * item.quantity)}</td>

        </tr>`;

      })

      .join("");



    printDoc.write(`

      <html>

      <head>

        <title>${t.pos.receipt} ${tx.transactionNumber}</title>

        <style>

          @page { size: 80mm auto; margin: 0; }

          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

          html, body { width: 76mm; max-width: 76mm; min-width: 76mm; margin: 0 auto; padding: 0; overflow: hidden; background: #fff; }

          body { padding: 2mm 2mm 4mm; font-family: 'Courier New', monospace; color: #000; font-size: 16px; line-height: 1.5; font-weight: bold; }

          h1 { font-size: 18px; text-align: center; margin: 0 0 2px; font-weight: bold; }

          .center { text-align: center; }

          .dashed { border-top: 1px dashed #000; margin: 4px 0; }

          table { width: 100%; border-collapse: collapse; }

          td { padding: 1px 0; vertical-align: top; font-weight: bold; }

          .total { font-size: 18px; font-weight: bold; }

          .right { text-align: right; }

          .small { font-size: 14px; font-weight: bold; }

          @media print {

            html, body { width: 76mm; max-width: 76mm; min-width: 76mm; padding: 2mm 2mm 4mm; overflow: hidden; background: #fff; }

            * { page-break-inside: avoid; break-inside: avoid; }

          }

        </style>

      </head>

      <body>

        <h1>${storeInfo.name}</h1>

        <p class="center small">${storeInfo.address}</p>

        <p class="center small">TEL: ${storeInfo.phone.replace(/^Tel:\s*/i, "")}</p>

        <br/>

        <p class="center small">${new Date(tx.date).toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"}).toUpperCase()}&nbsp;&nbsp;${new Date(tx.date).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"})}</p>

        <p class="center small">SALE #${tx.transactionNumber}&nbsp;&nbsp;S/P-${user?.firstName || "CASHIER"}</p>

        <div class="dashed"></div>

        <table>${printItemsHtml}</table>

        <div class="dashed"></div>

        <table>

          <tr><td class="small">SUBTOTAL</td><td class="right small">${tx.subtotal.toLocaleString("fr-CM")}</td></tr>

          ${tx.discount > 0 ? `<tr><td class="small">DISCOUNT</td><td class="right small">-${tx.discount.toLocaleString("fr-CM")}</td></tr>` : ""}

        </table>

        <div class="dashed"></div>

        <table>

          <tr><td class="total">TOTAL SALE</td><td class="right total">${tx.total.toLocaleString("fr-CM")}</td></tr>

          ${tx.storeCreditUsed ? `<tr><td class="small">STORE CREDIT</td><td class="right small">-${tx.storeCreditUsed.toLocaleString("fr-CM")}</td></tr>` : ""}

          <tr><td class="small">PAID ${methodLabel.toUpperCase()}</td><td class="right small">${(tx.cashGiven ?? tx.total - (tx.storeCreditUsed || 0)).toLocaleString("fr-CM")}</td></tr>

          ${tx.change != null && tx.change > 0 ? `<tr><td class="small">CHANGE</td><td class="right small">${tx.change.toLocaleString("fr-CM")}</td></tr>` : ""}

        </table>

        <div class="dashed"></div>

        <p class="center small" style="margin-top:6px">goods sold are not refundable</p>

        <p class="center small">Thanks for patronizing us</p>

        <p class="center small">(REPRINT)</p>

        ${ticketBarcodeHtml(tx.transactionNumber)}

      </body>

      </html>

    `);

    printDoc.close();

    // Mode Electron: impression silencieuse
    const electronPrint = (window as any).kabrakElectron?.print;
    if (electronPrint) {
      const fullHtml = printDoc.documentElement.outerHTML;
      electronPrint.printHtml(fullHtml).then((result: any) => {
        if (!result.success) {
          printFrame.contentWindow?.focus();
          setTimeout(() => { printFrame.contentWindow?.print(); }, 500);
        } else {
          if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame);
        }
      }).catch(() => {
        printFrame.contentWindow?.focus();
        setTimeout(() => { printFrame.contentWindow?.print(); }, 500);
      });
      return;
    }

    // Mode Chrome
    printFrame.contentWindow?.focus();

    setTimeout(() => {

      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch (e) {
        console.error('Reprint error:', e);
      }

      setTimeout(() => {
        if (printFrame.parentNode) document.body.removeChild(printFrame); printFramesRef.current.delete(printFrame);
      }, 2000);

    }, 800);

  }, [t]);



  return (

    <div className="flex flex-col h-screen bg-[#f0f2f5] overflow-hidden">



      {/* POS Topbar  plein ecran, pas de sidebar */}

      <div className="h-10 bg-white border-b border-[#e5e7eb] flex items-center px-3 gap-3 shrink-0 shadow-sm">

        <button

          onClick={() => router.push("/dashboard")}

          className="w-6 h-6 flex items-center justify-center rounded-lg text-[#6b7280] hover:bg-[#f3f4f6] hover:text-[#111827] transition-colors shrink-0"

          title={t.nav.dashboard}

        >

          <ChevronLeft className="w-4 h-4" />

        </button>

        <div className="flex items-center gap-2 shrink-0">

          <div className="w-6 h-6 rounded-lg bg-[#16a34a] flex items-center justify-center">

            <span className="text-white text-[11px] font-black">K</span>

          </div>

          <span className="text-[13px] font-bold text-[#111827] tracking-tight hidden sm:block">KABRAK <span className="text-[#16a34a]">POS</span></span>

        </div>

        <div className="w-px h-4 bg-[#e5e7eb] shrink-0" />

        <span className="text-[12px] font-medium text-[#6b7280] truncate hidden md:block">{user?.firstName} {user?.lastName}</span>

        <div className="flex items-center gap-1.5 ml-auto">


          {syncMsg && (

            <span className="text-[10px] bg-[#f0fdf4] text-[#15803d] border border-[#86efac] rounded-md px-1.5 py-0.5 font-medium shrink-0">

              {syncMsg}

            </span>

          )}

          <div className="flex items-center gap-1 shrink-0">

            <span className={`w-2 h-2 rounded-full ${isOnline ? "bg-[#16a34a]" : "bg-amber-400 animate-pulse"}`} />

            <span className="text-[11px] text-[#9ca3af] hidden sm:block">{isOnline ? t.pos.online : t.pos.offline}</span>

          </div>

          <button

            onClick={() => { reloadRecentTransactions(); setShowHistoryModal(true); }}

            className="h-6 px-2 text-[11px] font-medium text-[#6b7280] hover:bg-[#f3f4f6] rounded-lg transition-colors flex items-center gap-1 shrink-0"

          >

            <History className="w-3 h-3" />

            <span className="hidden sm:block">{t.pos.history}</span>

          </button>

        </div>

      </div>



      {/* Alerte: pas de shift ouvert pour ce caissier */}

      {activeShifts !== null && !activeShifts?.find((s) => s.employeeId === user?.id && s.status === "open") && (

        <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 flex items-center gap-3 shrink-0">

          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />

          <p className="text-[13px] font-medium text-amber-800">

            {t.pos.noShiftWarning}{" "}

            <a href="/caisses" className="underline font-bold hover:text-amber-900">{t.pos.openMyRegister}</a>

          </p>

        </div>

      )}



      {/* Main POS  plein ecran */}

      <div className="flex flex-1 overflow-hidden relative">



        {/* LEFT  Panier (55% desktop, full width mobile when visible) */}

        <div className={cn(
          "w-full lg:w-[55%] flex flex-col bg-white border-r border-[#e5e7eb] shrink-0",
          !showMobileCart && checkoutStep === "cart" && "hidden lg:flex"
        )}>



          {checkoutStep === "receipt" && receipt ? (

            <ReceiptPanel

              receipt={receipt}

              onNewSale={handleNewSale}

              onPrint={handlePrintReceipt}

              autoPrint={autoPrint}

              onAutoPrintChange={(v) => {

                setAutoPrint(v);

                localStorage.setItem("kabrak_pos_auto_print", String(v));

              }}

            />

          ) : checkoutStep === "payment" ? (

            <PaymentPanel

              total={amountDue}
              creditBox={selectedCustomer && creditAvailable > 0 ? (
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl border border-emerald-200 bg-emerald-50 cursor-pointer">
                  <span className="text-sm text-emerald-800">
                    <span className="font-semibold block">Use store credit</span>
                    <span className="text-xs">
                      {selectedCustomer.firstName} has {formatCurrency(creditAvailable)}
                      {!isOnline ? " · needs internet" : ""}
                    </span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <input
                      type="checkbox"
                      className="w-5 h-5 accent-emerald-600"
                      disabled={!isOnline}
                      checked={creditUsed > 0}
                      onChange={(e) => setCreditFor(e.target.checked ? selectedCustomer.id : null)}
                    />
                    {creditUsed > 0 && <span className="text-xs font-bold text-emerald-700 tabular-nums">−{formatCurrency(creditUsed)}</span>}
                  </span>
                </label>
              ) : undefined}

              subtotal={subtotal}

              discount={discount}

              tax={tax}

              discountReason={cashierDiscountReason}

              paymentMethod={paymentMethod}

              setPaymentMethod={setPaymentMethod}

              cashGiven={cashGiven}

              setCashGiven={setCashGiven}

              change={change}

              splitPayment={splitPayment}

              setSplitPayment={setSplitPayment}

              onBack={() => { setCheckoutStep("cart"); setShowMobileCart(true); }}

              onConfirm={handleConfirmPayment}

              canConfirm={

                (paymentMethod === "cash" && cashGivenNum >= amountDue) ||

                paymentMethod === "card" ||

                paymentMethod === "mobile" ||

                paymentMethod === "orange" ||

                (paymentMethod === "split" && splitPayment.cash + splitPayment.mobile + splitPayment.card + splitPayment.orange >= amountDue)

              }

              creating={creating}

            />

          ) : (

            <>

              {/* Cart header */}

              <div className="px-3 lg:px-4 py-2.5 border-b border-[#f3f4f6] flex items-center justify-between shrink-0 gap-2">

                <div>

                  <h2 className="text-[14px] font-bold text-[#111827]">{t.pos.currentOrder}</h2>

                  <p className="text-[11px] text-[#9ca3af] tabular-nums">

                    {cart.reduce((s, i) => s + i.quantity, 0)} {t.pos.itemsArticle}

                  </p>

                </div>

                <div className="flex items-center gap-1 lg:gap-1.5 flex-wrap justify-end">

                  <button

                    onClick={() => setShowCustomerSearch(true)}

                    className={cn(

                      "h-7 px-2.5 text-[11px] font-medium rounded-lg flex items-center gap-1 transition-colors border shrink-0",

                      selectedCustomer

                        ? "bg-[#f0fdf4] text-[#15803d] border-[#86efac]"

                        : "text-[#9ca3af] hover:bg-[#f3f4f6] border-[#e5e7eb]"

                    )}

                  >

                    <Users className="w-3 h-3" />

                    {selectedCustomer ? selectedCustomer.firstName : t.pos.customer}

                  </button>

                  <button

                    onClick={() => {
                      setShowInvoiceModal(true);
                      setInvoiceSearchPhone("");
                      setSelectedInvoice(null);
                      setInvoicePaymentAmount("");
                      setUnpaidInvoices([]);
                    }}

                    className="h-7 px-2.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg flex items-center gap-1 transition-colors border border-indigo-200 shrink-0"

                  >

                    <FileText className="w-3 h-3" /> Invoice

                  </button>

                  {cart.length > 0 && (

                    <button

                      onClick={holdCart}

                      className="h-7 px-2.5 text-[11px] font-medium text-amber-600 hover:bg-amber-50 rounded-lg flex items-center gap-1 transition-colors border border-amber-200 shrink-0"

                    >

                      <PauseCircle className="w-3 h-3" /> {t.pos.hold}

                    </button>

                  )}

                  {heldCarts.length > 0 && (

                    <button

                      onClick={() => setShowHeldCarts(true)}

                      className="relative h-7 px-2.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 rounded-lg flex items-center gap-1 transition-colors border border-blue-200 shrink-0"

                    >

                      <ListRestart className="w-3 h-3" /> {t.pos.recall}

                      <span className="absolute -top-1 -right-1 w-4 h-4 bg-blue-600 text-white text-[9px] font-bold rounded-full flex items-center justify-center">

                        {heldCarts.length}

                      </span>

                    </button>

                  )}

                  {cart.length > 0 && (

                    <button

                      onClick={clearCart}

                      className="h-7 px-2.5 text-[11px] font-medium text-red-400 hover:bg-red-50 rounded-lg flex items-center gap-1 transition-colors border border-[#fecaca] shrink-0"

                    >

                      <Trash2 className="w-3 h-3" /> {t.pos.clearCart}

                    </button>

                  )}

                  {/* Menu More pour Returns, Gifts, USB */}

                  <div className="relative shrink-0">

                    <button

                      onClick={() => setShowMoreMenu(!showMoreMenu)}

                      className="h-7 px-2.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 rounded-lg flex items-center gap-1 transition-colors border border-slate-200"

                    >

                      <MoreVertical className="w-3 h-3" />

                    </button>

                    {showMoreMenu && (

                      <>

                        <div className="fixed inset-0 z-40" onClick={() => setShowMoreMenu(false)} />

                        <div className="absolute right-0 top-9 z-50 bg-white rounded-xl shadow-lg border border-[#e5e7eb] py-1 min-w-[140px]">

                          <button

                            onClick={() => { router.push("/returns"); setShowMoreMenu(false); }}

                            className="w-full text-left px-3 py-2 text-[12px] font-medium text-orange-600 hover:bg-orange-50 flex items-center gap-2"

                          >

                            <RotateCcw className="w-3.5 h-3.5" /> Returns

                          </button>

                          <button

                            onClick={() => { router.push("/cadeaux"); setShowMoreMenu(false); }}

                            className="w-full text-left px-3 py-2 text-[12px] font-medium text-purple-600 hover:bg-purple-50 flex items-center gap-2"

                          >

                            <Gift className="w-3.5 h-3.5" /> Gifts

                          </button>

                          <button

                            onClick={() => { usbDisplayConnected ? disconnectUsbDisplay() : connectUsbDisplay(); setShowMoreMenu(false); }}

                            className={cn(

                              "w-full text-left px-3 py-2 text-[12px] font-medium flex items-center gap-2",

                              usbDisplayConnected ? "text-emerald-700 hover:bg-emerald-50" : "text-slate-600 hover:bg-slate-50"

                            )}

                          >

                            <Monitor className="w-3.5 h-3.5" /> {usbDisplayConnected ? `${t.pos.usb} ●` : t.pos.usb}

                          </button>

                        </div>

                      </>

                    )}

                  </div>

                </div>

              </div>



              {/* Cart items  grand et lisible */}

              <div className="flex-1 overflow-y-auto">

                {cart.length === 0 ? (

                  <div className="flex flex-col items-center justify-center h-full">

                    <ShoppingCart className="w-20 h-20 mb-4 text-[#e5e7eb]" />

                    <p className="text-[16px] font-semibold text-[#d1d5db]">{t.pos.emptyCartTitle}</p>

                    <p className="text-[13px] text-[#e5e7eb] mt-1">{t.pos.scanHint}</p>

                  </div>

                ) : (

                  <div className="divide-y divide-[#f9fafb]">

                    {cart.map((item) => {

                      const effPrice = (item as any).unitPrice || getEffectivePrice(item.product);

                      const isPackItem = (item as any).sellMode === "pack";

                      const hasMarkdown = hasActiveMarkdown(item.product);

                      const expiryDays = daysToExpiry(item.product.expiryDate);

                      const isExpired = expiryDays !== null && expiryDays <= 0;

                      return (

                        <div

                          key={item.product.id}

                          className={cn("flex items-center gap-3 px-4 py-2.5", isExpired && "bg-amber-50/40")}

                        >

                          <div className="flex-1 min-w-0">

                            <p className="text-[13px] font-semibold text-[#111827] truncate flex items-center gap-1.5">

                              {item.product.name}

                              {hasMarkdown && <span className="text-[10px] font-bold bg-red-100 text-red-600 px-1.5 py-0.5 rounded shrink-0">{t.pos.promo}</span>}

                              {isPackItem && <span className="text-[10px] font-bold bg-blue-100 text-blue-600 px-1.5 py-0.5 rounded shrink-0">PACK {item.product.packQuantity}</span>}

                              {isExpired && <span className="text-[10px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded shrink-0">{t.pos.expired}</span>}

                            </p>

                            <p className="text-[11px] text-[#9ca3af] tabular-nums mt-0.5">

                              {hasMarkdown ? (

                                <><span className="line-through">{formatCurrency(item.product.price)}</span> <span className="text-red-500 font-medium">{formatCurrency(effPrice)}</span> x {item.quantity}</>

                              ) : (

                                <>{formatCurrency(effPrice)} x {item.quantity}</>

                              )}

                              <span className={cn("ml-2 text-[11px] font-medium", item.product.stock <= 0 ? "text-red-500" : item.product.stock <= (item.product.minStock || 5) ? "text-amber-500" : "text-emerald-500")}>
                                Stock: {item.product.stock}
                              </span>

                            </p>

                          </div>

                          <div className="flex items-center gap-2 shrink-0">

                            <button onClick={() => updateQty(item.product.id, -1, (item as any).sellMode)} className="w-7 h-7 rounded-lg bg-[#f3f4f6] hover:bg-[#e5e7eb] flex items-center justify-center transition-colors">

                              <Minus className="w-3.5 h-3.5 text-[#374151]" />

                            </button>

                            <span className="w-7 text-center text-[14px] font-bold text-[#111827] tabular-nums">{item.quantity}</span>

                            <button onClick={() => updateQty(item.product.id, 1, (item as any).sellMode)} className="w-7 h-7 rounded-lg bg-[#f3f4f6] hover:bg-[#e5e7eb] flex items-center justify-center transition-colors disabled:opacity-30">

                              <Plus className="w-3.5 h-3.5 text-[#374151]" />

                            </button>

                            <button onClick={() => removeItem(item.product.id, (item as any).sellMode)} className="w-7 h-7 rounded-lg hover:bg-red-50 flex items-center justify-center text-[#d1d5db] hover:text-red-500 transition-colors">

                              <Trash2 className="w-3.5 h-3.5" />

                            </button>

                          </div>

                          <p className="text-[14px] font-bold text-[#111827] tabular-nums w-24 text-right shrink-0">

                            {formatCurrency(effPrice * item.quantity)}

                          </p>

                        </div>

                      );

                    })}

                  </div>

                )}

              </div>



              {/* Totals + Remise + Encaisser */}

              <div className="border-t border-[#e5e7eb] bg-[#fafafa] shrink-0">

                <div className="px-4 pt-3 pb-2 flex items-center gap-2">

                  <Tag className="w-4 h-4 text-[#9ca3af] shrink-0" />

                  <input

                    type="number"

                    inputMode="numeric"

                    value={cashierDiscountAmount || ""}

                    onChange={(e) => {

                      const v = parseInt(e.target.value) || 0;

                      setCashierDiscountAmount(Math.max(0, Math.min(subtotal, v)));

                    }}

                    placeholder={t.pos.discountPlaceholder}

                    className="flex-1 border border-[#e5e7eb] rounded-lg px-2 py-1.5 text-[12px] font-semibold text-rose-600 tabular-nums outline-none focus:border-rose-400 bg-white"

                  />

                  {cashierDiscountAmount > 0 && (

                    <button onClick={() => { setCashierDiscountAmount(0); setCashierDiscountReason(""); }} className="text-[#9ca3af] hover:text-red-500 text-lg leading-none">x</button>

                  )}

                </div>

                <div className="px-4 pb-3">

                  <div className="flex justify-between text-[12px] text-[#9ca3af] mb-1">

                    <span>{t.pos.subtotal}</span>

                    <span className="tabular-nums">{formatCurrency(subtotal)}</span>

                  </div>

                  {discount > 0 && (

                    <div className="flex justify-between text-[12px] text-rose-500 mb-1">

                      <span>{t.pos.discount}{cashierDiscountReason ? ` (${cashierDiscountReason})` : ""}</span>

                      <span className="tabular-nums">-{formatCurrency(discount)}</span>

                    </div>

                  )}

                  <div className="flex justify-between items-baseline pt-2 border-t border-[#e5e7eb]">

                    <span className="text-[13px] font-bold text-[#374151] uppercase tracking-wide">{t.pos.total}</span>

                    <span className="text-[28px] font-black text-[#16a34a] tabular-nums leading-none">

                      {formatCurrency(total)}

                    </span>

                  </div>

                </div>

                {hasStockIssues && (

                  <div className="mx-5 mb-3 flex items-center gap-2 text-[12px] text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">

                    <AlertCircle className="w-4 h-4 shrink-0" />

                    {t.pos.outOfStock}: {stockIssues.map(i => i.product.name).join(", ")}

                  </div>

                )}

                <div className="px-4 pb-20 lg:pb-3">

                  <button

                    disabled={cart.length === 0 || hasStockIssues}

                    onClick={() => { setCheckoutStep("payment"); setShowMobileCart(true); }}

                    className="w-full h-12 bg-[#16a34a] hover:bg-[#15803d] active:scale-[0.99] text-white text-[15px] font-bold rounded-xl transition-all disabled:opacity-40 disabled:cursor-not-allowed shadow-[0_4px_14px_rgba(22,163,74,.3)] flex items-center justify-center gap-2"

                  >

                    <ChevronRight className="w-4 h-4" />

                    {t.pos.encaisser}

                  </button>

                </div>

              </div>

            </>

          )}

        </div>



        {/* RIGHT  Recherche & Scan (Retail Mode) */}

        <div className={cn(
          "w-full lg:flex-1 flex flex-col bg-[#f7f8fa]",
          showMobileCart && checkoutStep === "cart" && "hidden lg:flex"
        )}>



          {/* Grande barre de recherche/scanner */}

          <div className="px-3 pt-3 pb-2">

            <div className="flex items-center gap-2 bg-white border-2 border-[#e5e7eb] rounded-xl px-3 py-2 focus-within:border-[#16a34a] focus-within:ring-2 focus-within:ring-[#16a34a]/10 transition-all shadow-sm">

              <Search className="w-5 h-5 text-[#9ca3af] shrink-0" />

              <input

                ref={searchRef}

                type="text"

                value={search}

                onChange={(e) => setSearch(e.target.value)}

                onKeyDown={handleSearchSubmit}

                placeholder={t.pos.scanOrSearch}

                className="flex-1 bg-transparent text-[14px] text-[#111827] placeholder:text-[#9ca3af] outline-none"

                autoFocus

              />

              {search && (

                <button onClick={() => setSearch("")}>

                  <X className="w-5 h-5 text-[#9ca3af] hover:text-[#374151]" />

                </button>

              )}

              <button

                onClick={() => setShowScanner(true)}

                className="ml-1 h-8 px-2 bg-[#f0fdf4] border border-[#86efac] rounded-xl text-[12px] font-semibold text-[#15803d] flex items-center gap-1 hover:bg-[#dcfce7] transition-colors shrink-0"

              >

                <ScanLine className="w-3.5 h-3.5" /> <span className="hidden lg:block">{t.pos.camera}</span>

              </button>

            </div>

          </div>

          {/* Toggle Unit/Pack */}
          <div className="px-3 pb-2 flex items-center gap-2">
            <button
              onClick={() => setSellMode("unit")}
              className={cn(
                "px-3 py-1 rounded-lg text-[11px] font-bold transition-colors",
                sellMode === "unit" ? "bg-[#16a34a] text-white" : "bg-white text-[#6b7280] border border-[#e5e7eb]"
              )}
            >
              UNIT
            </button>
            <button
              onClick={() => setSellMode("pack")}
              className={cn(
                "px-3 py-1 rounded-lg text-[11px] font-bold transition-colors",
                sellMode === "pack" ? "bg-blue-600 text-white" : "bg-white text-[#6b7280] border border-[#e5e7eb]"
              )}
            >
              PACK
            </button>
            {sellMode === "pack" && (
              <span className="text-[10px] text-blue-600 font-medium">Products without pack will sell as unit</span>
            )}
          </div>

          {/* Dropdown résultats de recherche */}

          {search && (

            <div className="flex-1 overflow-y-auto px-5 pb-5">

              {productsLoading ? (

                <div className="flex flex-col items-center justify-center h-40">

                  <div className="w-6 h-6 border-2 border-[#16a34a] border-t-transparent rounded-full animate-spin mb-2" />

                  <p className="text-[13px] text-[#9ca3af]">{t.pos.loading}</p>

                </div>

              ) : (useServerSearch && searchLoading) ? (

                <div className="flex flex-col items-center justify-center h-40">

                  <div className="w-6 h-6 border-2 border-[#16a34a] border-t-transparent rounded-full animate-spin mb-2" />

                  <p className="text-[13px] text-[#9ca3af]">{t.pos.searching}</p>

                </div>

              ) : filtered.length === 0 ? (

                <div className="flex flex-col items-center justify-center h-40 text-[#9ca3af]">

                  <Search className="w-8 h-8 mb-2 opacity-30" />

                  <p className="text-[13px]">{t.common.noResults}</p>

                </div>

              ) : (

                <div className="bg-white rounded-xl border border-[#e5e7eb] overflow-hidden shadow-sm">

                  {filtered.slice(0, 20).map((product) => {

                    const inCart = cart.find((i) => i.product.id === product.id);

                    const outOfStock = product.stock <= 0;

                    return (

                      <button

                        key={product.id}

                        onClick={() => !outOfStock && addToCart(product)}

                        disabled={outOfStock}

                        className={cn(

                          "w-full text-left px-3 py-2 flex items-center gap-2 border-b border-[#f3f4f6] last:border-0 transition-colors",

                          outOfStock

                            ? "opacity-40 cursor-not-allowed"

                            : inCart

                            ? "bg-[#f0fdf4] hover:bg-[#dcfce7]"

                            : "hover:bg-slate-50"

                        )}

                      >

                        <div className="w-8 h-8 bg-[#f3f4f6] rounded-lg flex items-center justify-center text-[12px] font-bold text-[#9ca3af] shrink-0">

                          {product.name?.charAt(0) || "?"}

                        </div>

                        <div className="flex-1 min-w-0">

                          <p className="text-[13px] font-semibold text-[#111827] truncate">

                            {product.name}

                          </p>

                          <p className="text-[11px] text-[#9ca3af]">

                            {product.barcode || product.sku || ""}

                          </p>

                        </div>

                        {inCart && (

                          <span className="w-6 h-6 bg-[#16a34a] text-white text-[11px] font-bold rounded-full flex items-center justify-center tabular-nums shrink-0">

                            {inCart.quantity}

                          </span>

                        )}

                        <span className={cn(

                          "text-[13px] font-bold tabular-nums shrink-0",

                          hasActiveMarkdown(product) ? "text-red-600" : "text-[#16a34a]"

                        )}>

                          {sellMode === "pack" && product.wholesalePrice ? formatCurrency(product.wholesalePrice) : formatCurrency(getEffectivePrice(product))}

                        </span>

                        {sellMode === "pack" && product.wholesalePrice && product.packQuantity && (
                          <span className="text-[9px] text-blue-600 font-medium shrink-0">
                            /{product.packQuantity}pcs
                          </span>
                        )}

                        <span className={cn(

                          "text-[11px] font-medium tabular-nums shrink-0 w-12 text-right",

                          product.stock <= product.minStock / 4 ? "text-red-500"

                          : product.stock <= product.minStock ? "text-amber-500"

                          : "text-[#d1d5db]"

                        )}>

                          {outOfStock ? "0" : product.stock}

                        </span>

                      </button>

                    );

                  })}

                </div>

              )}

            </div>

          )}



          {/* Espace vide quand pas de recherche  guider le caissier */}

          {!search && (

            <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center px-5">

              <div className="w-20 h-20 bg-[#f0fdf4] rounded-2xl flex items-center justify-center">

                <ScanLine className="w-10 h-10 text-[#16a34a]" />

              </div>

              <div>

                <p className="text-[18px] font-bold text-[#374151]">{t.pos.scanHint}</p>

                <p className="text-[14px] text-[#9ca3af] mt-1">{t.pos.scanOrSearch}</p>

              </div>

            </div>

          )}

        </div>

      </div>

      {/* Mobile toggle button - switch between cart and products */}
      {checkoutStep === "cart" && (
        <button
          onClick={() => setShowMobileCart(!showMobileCart)}
          className="lg:hidden fixed bottom-4 right-4 z-[60] h-14 px-5 bg-[#16a34a] text-white rounded-full shadow-lg flex items-center gap-2 font-bold text-sm active:scale-95 transition-transform"
        >
          {showMobileCart ? (
            <>
              <Search className="w-5 h-5" />
              <span>Produits</span>
            </>
          ) : (
            <>
              <ShoppingCart className="w-5 h-5" />
              <span>Panier</span>
              {cart.length > 0 && (
                <span className="bg-white text-[#16a34a] w-6 h-6 rounded-full flex items-center justify-center text-xs font-black">
                  {cart.reduce((s, i) => s + i.quantity, 0)}
                </span>
              )}
            </>
          )}
        </button>
      )}



      {/* Modals */}

      {showScanner && (

        <BarcodeScanner

          onScan={handleBarcodeScan}

          onClose={() => {

            setShowScanner(false);

            setScanResult(null);

          }}

          result={scanResult}

        />

      )}

      {fixProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
            <h3 className="text-lg font-bold text-gray-900">Complete this product</h3>
            <p className="mt-1 text-sm text-gray-500">
              Barcode <span className="font-mono font-semibold">{fixProduct.barcode}</span> · stock {fixProduct.stock}.
              Read the name on the product and type the price. It is saved once and for all.
            </p>
            <label className="mt-4 block text-sm font-medium text-gray-700">Product name</label>
            <input
              autoFocus={!fixName}
              value={fixName}
              onChange={(e) => setFixName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); document.getElementById("fix-price")?.focus(); } }}
              placeholder="e.g. CHOCO BISCUIT 50G"
              className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2.5 text-sm uppercase focus:border-blue-500 focus:outline-none"
            />
            <label className="mt-3 block text-sm font-medium text-gray-700">Selling price (F)</label>
            <input
              id="fix-price"
              autoFocus={!!fixName}
              inputMode="numeric"
              value={fixPrice}
              onChange={(e) => setFixPrice(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveFixedProduct(); } }}
              placeholder="e.g. 500"
              className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-2.5 text-lg font-bold focus:border-blue-500 focus:outline-none"
            />
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => { setFixProduct(null); setTimeout(() => searchRef.current?.focus(), 100); }}
                className="flex-1 rounded-xl border border-gray-300 py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={fixSaving}
                onClick={saveFixedProduct}
                className="flex-1 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {fixSaving ? "…" : "Save and sell"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showNewProductModal && (

        <NewProductModal

          prefillBarcode={pendingBarcode}

          onClose={() => { setShowNewProductModal(false); setPendingBarcode(""); setTimeout(() => searchRef.current?.focus(), 100); }}

          onSave={handleProductCreatedInCheckout}

        />

      )}

      {showCustomerSearch && (

        <CustomerSearchModal

          customers={apiCustomers || []}

          selected={selectedCustomer}

          onClose={() => setShowCustomerSearch(false)}

          onSelect={(c) => {

            setSelectedCustomer(c);

            setShowCustomerSearch(false);

          }}

          onClear={() => {

            setSelectedCustomer(null);

            setShowCustomerSearch(false);

          }}

          onCreate={() => {

            setShowCustomerSearch(false);

            setShowCustomerCreateModal(true);

          }}

        />

      )}

      {showCustomerCreateModal && (

        <CustomerCreateModal

          show={showCustomerCreateModal}

          onClose={() => setShowCustomerCreateModal(false)}

          onSuccess={(c) => {

            setSelectedCustomer(c);

            setShowCustomerCreateModal(false);

          }}

        />

      )}

      {showHistoryModal && (

        <HistoryModal

          transactions={historyTransactions}

          onClose={() => setShowHistoryModal(false)}

          onReprint={(tx) => {

            handleReprintTransaction(tx);

            setShowHistoryModal(false);

          }}

          page={historyPage}

          totalPages={historyTotalPages}

          total={historyTotal}

          startDate={historyStartDate}

          endDate={historyEndDate}

          onPageChange={setHistoryPage}

          onStartDateChange={(d) => { setHistoryStartDate(d); setHistoryPage(1); }}

          onEndDateChange={(d) => { setHistoryEndDate(d); setHistoryPage(1); }}

          loading={historyLoading}

        />

      )}

      {/* Held Carts Modal */}

      {showHeldCarts && (
        <>
          <div className="fixed inset-0 bg-black/30 z-[80]" onClick={() => setShowHeldCarts(false)} />
          <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md pointer-events-auto">
              <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <ListRestart className="w-5 h-5 text-blue-600" />
                  <h2 className="text-base font-bold">{t.pos.pendingTransactions}</h2>
                </div>
                <button onClick={() => setShowHeldCarts(false)} className="w-7 h-7 rounded-lg hover:bg-slate-100 flex items-center justify-center">
                  <X className="w-4 h-4 text-[var(--text-muted)]" />
                </button>
              </div>
              <div className="p-4 space-y-2 max-h-80 overflow-y-auto">
                {heldCarts.length === 0 ? (
                  <p className="text-center text-sm text-[var(--text-muted)] py-6">{t.pos.noPendingTransactions}</p>
                ) : heldCarts.map((held) => (
                  <button
                    key={held.id}
                    onClick={() => recallCart(held)}
                    className="w-full text-left p-3 rounded-xl border border-[var(--border)] hover:border-blue-300 hover:bg-blue-50 transition-colors flex items-center gap-3"
                  >
                    <div className="w-9 h-9 rounded-lg bg-blue-100 flex items-center justify-center text-blue-700 font-bold text-sm shrink-0">
                      #{held.holdNumber}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">
                        {held.items.length} {held.items.length !== 1 ? t.pos.articles : t.pos.article}
                        {held.customer ? ` — ${held.customer.firstName}` : ""}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        {new Date(held.timestamp).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold text-[var(--text-primary)] tabular-nums">
                        {held.items.reduce((s, i) => s + i.quantity * i.product.price, 0).toLocaleString("fr-FR")} F
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Modal Invoice / Customer advance */}
      {showInvoiceModal && (
        <>
          <div className="fixed inset-0 bg-black/30 z-[80]" onClick={() => setShowInvoiceModal(false)} />
          <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg pointer-events-auto max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <FileText className="w-5 h-5 text-indigo-600" />
                  <h2 className="text-base font-bold">Invoice / Customer Advance</h2>
                </div>
                <button onClick={() => setShowInvoiceModal(false)} className="w-7 h-7 rounded-lg hover:bg-slate-100 flex items-center justify-center">
                  <X className="w-4 h-4 text-[var(--text-muted)]" />
                </button>
              </div>

              <div className="p-4 overflow-y-auto flex-1">
                {/* Option 1: Create invoice from cart */}
                {cart.length > 0 && selectedCustomer && (
                  <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 rounded-xl">
                    <p className="text-sm font-semibold text-indigo-900 mb-2">Create invoice from cart</p>
                    <p className="text-xs text-indigo-700 mb-3">
                      {cart.length} item(s) · {formatCurrency(total)} · Customer: {selectedCustomer.firstName} {selectedCustomer.lastName}
                    </p>
                    <button
                      onClick={handleCreateInvoiceFromCart}
                      disabled={invoiceLoading}
                      className="w-full px-3 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" /> Create Invoice
                    </button>
                  </div>
                )}

                {/* Option 2: Search existing invoice for payment */}
                <div className="border-t border-[var(--border)] pt-4">
                  <p className="text-sm font-semibold mb-2">Search unpaid invoice</p>
                  <div className="flex gap-2 mb-3">
                    <input
                      type="text"
                      value={invoiceSearchPhone}
                      onChange={(e) => setInvoiceSearchPhone(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchInvoices()}
                      placeholder="Phone or customer name..."
                      className="flex-1 px-3 py-2 text-sm border border-[var(--border)] rounded-lg outline-none focus:border-indigo-400"
                    />
                    <button
                      onClick={handleSearchInvoices}
                      disabled={invoiceLoading}
                      className="px-3 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {invoiceLoading ? "..." : "Search"}
                    </button>
                  </div>

                  {/* Unpaid invoices list */}
                  {unpaidInvoices.length > 0 && (
                    <div className="space-y-2 max-h-48 overflow-y-auto mb-3">
                      {unpaidInvoices.map((inv) => (
                        <button
                          key={inv.id}
                          onClick={() => {
                            setSelectedInvoice(inv);
                            setInvoicePaymentAmount(String(inv.balance));
                          }}
                          className={cn(
                            "w-full text-left p-3 rounded-xl border transition-colors",
                            selectedInvoice?.id === inv.id
                              ? "border-indigo-400 bg-indigo-50"
                              : "border-[var(--border)] hover:border-indigo-300 hover:bg-indigo-50/50"
                          )}
                        >
                          <div className="flex justify-between items-start">
                            <div>
                              <p className="text-sm font-semibold">{inv.number}</p>
                              <p className="text-xs text-[var(--text-muted)]">{inv.clientName} · {inv.clientPhone}</p>
                            </div>
                            <div className="text-right">
                              <p className="text-sm font-bold tabular-nums">{formatCurrency(inv.balance)}</p>
                              <p className="text-[10px] text-[var(--text-muted)] uppercase">{inv.status}</p>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Payment form */}
                  {selectedInvoice && (
                    <div className="p-3 bg-slate-50 border border-[var(--border)] rounded-xl space-y-3">
                      <div className="flex justify-between text-sm">
                        <span className="text-[var(--text-muted)]">Invoice</span>
                        <span className="font-semibold">{selectedInvoice.number}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-[var(--text-muted)]">Invoice total</span>
                        <span className="font-semibold tabular-nums">{formatCurrency(selectedInvoice.total)}</span>
                      </div>
                      <div className="flex justify-between text-sm">
                        <span className="text-[var(--text-muted)]">Balance due</span>
                        <span className="font-bold tabular-nums text-red-600">{formatCurrency(selectedInvoice.balance)}</span>
                      </div>

                      <div>
                        <label className="text-xs font-medium text-[var(--text-muted)] mb-1 block">Amount received</label>
                        <input
                          type="number"
                          value={invoicePaymentAmount}
                          onChange={(e) => setInvoicePaymentAmount(e.target.value)}
                          placeholder="Amount in FCFA"
                          className="w-full px-3 py-2 text-sm border border-[var(--border)] rounded-lg outline-none focus:border-indigo-400"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-medium text-[var(--text-muted)] mb-1 block">Payment method</label>
                        <div className="grid grid-cols-4 gap-2">
                          {["cash", "mobile", "orange", "card"].map((m) => (
                            <button
                              key={m}
                              onClick={() => setInvoicePaymentMethod(m)}
                              className={cn(
                                "px-2 py-1.5 text-xs font-medium rounded-lg border transition-colors",
                                invoicePaymentMethod === m
                                  ? "bg-indigo-600 text-white border-indigo-600"
                                  : "bg-white text-[var(--text-secondary)] border-[var(--border)] hover:bg-slate-50"
                              )}
                            >
                              {m === "cash" ? "Cash" : m === "mobile" ? "MoMo" : m === "orange" ? "OM" : "Card"}
                            </button>
                          ))}
                        </div>
                      </div>

                      <button
                        onClick={handlePayInvoice}
                        disabled={invoiceLoading}
                        className="w-full px-3 py-2 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {invoiceLoading ? "..." : `Collect ${invoicePaymentAmount ? formatCurrency(parseInt(invoicePaymentAmount) || 0) : ""}`}
                      </button>
                    </div>
                  )}

                  {unpaidInvoices.length === 0 && !invoiceLoading && invoiceSearchPhone && (
                    <p className="text-center text-sm text-[var(--text-muted)] py-4">No invoice found</p>
                  )}
                  {!invoiceSearchPhone && unpaidInvoices.length === 0 && (
                    <p className="text-center text-sm text-[var(--text-muted)] py-4">
                      Enter a phone or name to search unpaid invoices
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Modal: Invoice payment receipt */}
      {invoiceReceipt && (
        <>
          <div className="fixed inset-0 bg-black/40 z-[90]" onClick={() => setInvoiceReceipt(null)} />
          <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm pointer-events-auto">
              <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  {locale === "fr" ? "Reçu de paiement" : "Payment Receipt"}
                </h2>
                <button onClick={() => setInvoiceReceipt(null)} className="w-7 h-7 rounded-lg hover:bg-slate-100 flex items-center justify-center">
                  <X className="w-4 h-4 text-[var(--text-secondary)]" />
                </button>
              </div>
              <div className="p-5 space-y-3">
                <div className="text-center">
                  <p className="text-xs text-[var(--text-muted)]">{invoiceReceipt.dateStr} {invoiceReceipt.timeStr}</p>
                  <p className="text-sm font-semibold mt-1">{invoiceReceipt.invoiceNumber}</p>
                  <p className="text-xs text-[var(--text-muted)]">{invoiceReceipt.clientName}</p>
                </div>
                <div className="border-t border-dashed border-[var(--border)] pt-3 space-y-1.5">
                  <div className="flex justify-between text-sm">
                    <span className="text-[var(--text-muted)]">{locale === "fr" ? "Montant reçu" : "Amount received"}</span>
                    <span className="font-bold tabular-nums">{formatCurrency(invoiceReceipt.amountReceived)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-[var(--text-muted)]">{locale === "fr" ? "Méthode" : "Method"}</span>
                    <span>{invoiceReceipt.paymentMethod}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-[var(--text-muted)]">{locale === "fr" ? "Total payé" : "Total paid"}</span>
                    <span className="tabular-nums">{formatCurrency(invoiceReceipt.totalPaid)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-[var(--text-muted)]">{locale === "fr" ? "Reste à payer" : "Balance due"}</span>
                    <span className="font-bold tabular-nums text-red-600">{formatCurrency(invoiceReceipt.balanceDue)}</span>
                  </div>
                </div>
                {invoiceReceipt.paidInFull && (
                  <div className="text-center py-2 bg-emerald-50 rounded-lg">
                    <p className="text-sm font-bold text-emerald-700">{locale === "fr" ? "PAYÉ EN ENTIER" : "PAID IN FULL"}</p>
                  </div>
                )}
                <div className="flex gap-2 pt-2">
                  <button
                    onClick={() => setInvoiceReceipt(null)}
                    className="flex-1 px-3 py-2 text-sm font-medium border border-[var(--border)] rounded-lg hover:bg-slate-50"
                  >
                    {locale === "fr" ? "Fermer" : "Close"}
                  </button>
                  <button
                    onClick={handlePrintInvoiceReceipt}
                    className="flex-1 px-3 py-2 text-sm font-medium bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 flex items-center justify-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    {locale === "fr" ? "Imprimer" : "Print"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

    </div>

  );

}



// -- Customer Search Modal --------------------------------------------------------------



function HistoryModal({

  transactions,

  onClose,

  onReprint,

  page,

  totalPages,

  total,

  startDate,

  endDate,

  onPageChange,

  onStartDateChange,

  onEndDateChange,

  loading,

}: {

  transactions: ApiTransaction[];

  onClose: () => void;

  onReprint: (tx: ApiTransaction) => void;

  page: number;

  totalPages: number;

  total: number;

  startDate: string;

  endDate: string;

  onPageChange: (p: number) => void;

  onStartDateChange: (d: string) => void;

  onEndDateChange: (d: string) => void;

  loading: boolean;

}) {

  const { t } = useI18n();

  return (

    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">

      <div className="bg-white rounded-2xl shadow-[var(--shadow-lg)] w-full max-w-md p-5 flex flex-col max-h-[80vh]">

        <div className="flex items-center justify-between mb-4">

          <h3 className="text-base font-semibold text-[var(--text-primary)]">{t.pos.salesHistory}</h3>

          <button onClick={onClose} className="p-1 hover:bg-slate-100 rounded-lg transition-colors">

            <X className="w-4 h-4 text-slate-500" />

          </button>

        </div>

        {/* Date filters */}
        <div className="flex items-center gap-2 mb-3">
          <input
            type="date"
            value={startDate}
            onChange={(e) => onStartDateChange(e.target.value)}
            className="px-2 py-1.5 border border-[var(--border)] rounded-lg text-xs outline-none focus:border-[var(--brand)]"
          />
          <span className="text-xs text-[var(--text-muted)]">→</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => onEndDateChange(e.target.value)}
            className="px-2 py-1.5 border border-[var(--border)] rounded-lg text-xs outline-none focus:border-[var(--brand)]"
          />
          <span className="text-xs text-[var(--text-muted)] ml-auto">{total} ventes</span>
        </div>

        <div className="flex-1 overflow-y-auto -mx-2 px-2">

          {loading ? (

            <p className="text-sm text-[var(--text-muted)] text-center py-8">...</p>

          ) : transactions.length === 0 ? (

            <p className="text-sm text-[var(--text-muted)] text-center py-8">{t.pos.noHistory}</p>

          ) : (

            <div className="space-y-2">

              {transactions.map((tx) => (

                <div

                  key={tx.id}

                  className="flex items-center justify-between p-3 rounded-xl border border-[var(--border)] hover:bg-slate-50 transition-colors"

                >

                  <div>

                    <p className="text-sm font-medium text-[var(--text-primary)]">{tx.transactionNumber}</p>

                    <p className="text-xs text-[var(--text-muted)]">

                      {new Date(tx.date).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })} · {tx.paymentMethod}

                    </p>

                  </div>

                  <div className="flex items-center gap-3">

                    <p className="text-sm font-bold text-[var(--text-primary)] tabular-nums">{formatCurrency(tx.total)}</p>

                    <button

                      onClick={() => onReprint(tx)}

                      className="p-2 text-[var(--brand)] hover:bg-[var(--brand-light)] rounded-lg transition-colors"

                      title={t.pos.reprint}

                    >

                      <Printer className="w-4 h-4" />

                    </button>

                  </div>

                </div>

              ))}

            </div>

          )}

        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-3 mt-2 border-t border-[var(--border)]">
            <button
              onClick={() => onPageChange(Math.max(1, page - 1))}
              disabled={page <= 1}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border)] disabled:opacity-40 hover:bg-slate-50"
            >
              ← Précédent
            </button>
            <span className="text-xs text-[var(--text-muted)]">{page} / {totalPages}</span>
            <button
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              disabled={page >= totalPages}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border)] disabled:opacity-40 hover:bg-slate-50"
            >
              Suivant →
            </button>
          </div>
        )}

        <div className="flex gap-3 pt-4 mt-2 border-t border-[var(--border)]">

          <Button variant="secondary" className="w-full" onClick={onClose}>{t.common.close}</Button>

        </div>

      </div>

    </div>

  );

}



// -- Customer Search Modal --------------------------------------------------------------



function CustomerSearchModal({

  customers,

  selected,

  onClose,

  onSelect,

  onClear,

  onCreate,

}: {

  customers: ApiCustomer[];

  selected: ApiCustomer | null;

  onClose: () => void;

  onSelect: (c: ApiCustomer) => void;

  onClear: () => void;

  onCreate: () => void;

}) {

  const { t } = useI18n();

  const [query, setQuery] = useState("");

  const filtered = customers.filter(

    (c) =>

      c.firstName.toLowerCase().includes(query.toLowerCase()) ||

      c.lastName.toLowerCase().includes(query.toLowerCase()) ||

      c.phone.includes(query) ||

      c.customerNumber.toLowerCase().includes(query.toLowerCase())

  );



  return (

    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">

      <div className="bg-white rounded-2xl shadow-[var(--shadow-lg)] w-full max-w-md p-5 flex flex-col max-h-[80vh]">

        <div className="flex items-center justify-between mb-4">

          <h3 className="text-base font-semibold text-[var(--text-primary)]">{t.pos.selectCustomer}</h3>

          <button onClick={onClose} className="p-1 hover:bg-slate-100 rounded-lg transition-colors">

            <X className="w-4 h-4 text-slate-500" />

          </button>

        </div>

        <div className="relative mb-3">

          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />

          <input

            type="text"

            value={query}

            onChange={(e) => setQuery(e.target.value)}

            placeholder={t.pos.searchCustomer}

            className="w-full border border-[var(--border)] rounded-xl pl-9 pr-4 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--brand)] transition-colors bg-white"

            autoFocus

          />

        </div>

        <button

          onClick={onCreate}

          className="w-full mb-3 flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--brand)] text-white rounded-xl text-sm font-medium hover:bg-[var(--brand-dark)] transition-colors"

        >

          <Plus className="w-4 h-4" />

          {t.clients?.add || t.common.add}

        </button>

        <div className="flex-1 overflow-y-auto -mx-2 px-2">

          {selected && (

            <div className="mb-3 p-3 bg-emerald-50 rounded-xl border border-emerald-100">

              <p className="text-sm font-semibold text-emerald-800">

                {selected.firstName} {selected.lastName}

              </p>

              <p className="text-xs text-emerald-600">
                {selected.phone} · {selected.points} points
                {(selected.storeCredit || 0) > 0 && <> · store credit {formatCurrency(selected.storeCredit || 0)}</>}
              </p>

            </div>

          )}

          {filtered.length === 0 ? (

            <p className="text-sm text-[var(--text-muted)] text-center py-8">{t.pos.noCustomerFound}</p>

          ) : (

            <div className="space-y-1">

              {filtered.map((c) => (

                <button

                  key={c.id}

                  onClick={() => onSelect(c)}

                  className={cn(

                    "w-full flex items-center justify-between p-3 rounded-xl text-left transition-colors",

                    selected?.id === c.id

                      ? "bg-[var(--brand-light)] border border-[var(--brand)]"

                      : "hover:bg-slate-50 border border-transparent"

                  )}

                >

                  <div>

                    <p className="text-sm font-medium text-[var(--text-primary)]">

                      {c.firstName} {c.lastName}

                    </p>

                    <p className="text-xs text-[var(--text-muted)]">{c.phone} · {c.customerNumber}</p>

                  </div>

                  <div className="text-right">

                    <p className="text-xs text-[var(--text-muted)]">{t.pos.loyaltyPoints}</p>

                    <p className="text-sm font-bold text-[var(--brand)] tabular-nums">{c.points}</p>

                  </div>

                </button>

              ))}

            </div>

          )}

        </div>

        <div className="flex gap-3 pt-4 mt-2 border-t border-[var(--border)]">

          <Button variant="secondary" className="flex-1" onClick={onClear}>{t.pos.clearCustomer}</Button>

          <Button className="flex-1" onClick={onClose}>{t.common.confirm}</Button>

        </div>

      </div>

    </div>

  );

}



// Customer Create Modal

function CustomerCreateModal({

  show,

  onClose,

  onSuccess,

}: {

  show: boolean;

  onClose: () => void;

  onSuccess: (customer: ApiCustomer) => void;

}) {

  const { t } = useI18n();

  const [firstName, setFirstName] = useState("");

  const [lastName, setLastName] = useState("");

  const [phone, setPhone] = useState("");

  const [loading, setLoading] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);

  const { create: createCustomer } = useCreateCustomer();



  const handleSubmit = async (e: React.FormEvent) => {

    e.preventDefault();

    if (!firstName || !lastName || !phone) return;



    setLoading(true);

    try {

      const newCustomer = await createCustomer({

        firstName,

        lastName,

        phone,

        email: "",

      });

      onSuccess(newCustomer);

      onClose();

      setFirstName("");

      setLastName("");

      setPhone("");

    } catch (err) {

      console.error("Failed to create customer:", err);

      const msg = err instanceof Error ? err.message : t.clients?.createError || "Error creating customer";

      setFormError(msg);

    } finally {

      setLoading(false);

    }

  };



  if (!show) return null;



  return (

    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">

      <div className="bg-white rounded-2xl shadow-[var(--shadow-lg)] w-full max-w-md p-5">

        <div className="flex items-center justify-between mb-4">

          <h3 className="text-base font-semibold text-[var(--text-primary)]">

            {t.clients?.add || t.common.add}

          </h3>

          <button onClick={onClose} className="p-1 hover:bg-slate-100 rounded-lg transition-colors">

            <X className="w-4 h-4 text-slate-500" />

          </button>

        </div>

        <form onSubmit={handleSubmit} className="space-y-3">

          <div>

            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">

              {t.clients?.firstName || "First name"}

            </label>

            <input

              type="text"

              value={firstName}

              onChange={(e) => setFirstName(e.target.value)}

              className="w-full border border-[var(--border)] rounded-xl px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"

              required

            />

          </div>

          <div>

            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">

              {t.clients?.lastName || "Last name"}

            </label>

            <input

              type="text"

              value={lastName}

              onChange={(e) => setLastName(e.target.value)}

              className="w-full border border-[var(--border)] rounded-xl px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"

              required

            />

          </div>

          <div>

            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">

              {t.clients?.phone || "Phone"}

            </label>

            <input

              type="tel"

              value={phone}

              onChange={(e) => setPhone(e.target.value)}

              className="w-full border border-[var(--border)] rounded-xl px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"

              required

            />

          </div>

          {formError && (

            <p className="text-xs text-red-600 mt-2">{formError}</p>

          )}

          <div className="flex gap-3 pt-2">

            <Button variant="secondary" className="flex-1" onClick={onClose}>

              {t.common.cancel}

            </Button>

            <Button className="flex-1" disabled={loading || !firstName || !lastName || !phone}>

              {loading ? "..." : t.common.confirm}

            </Button>

          </div>

        </form>

      </div>

    </div>

  );

}



// -- Payment Panel --------------------------------------------------------------



interface PaymentPanelProps {

  total: number;

  subtotal: number;

  discount: number;

  tax: number;

  discountReason?: string;

  paymentMethod: PaymentMethod;

  setPaymentMethod: (m: PaymentMethod) => void;

  cashGiven: string;

  setCashGiven: (v: string) => void;

  change: number;

  splitPayment: SplitPayment;

  setSplitPayment: (s: SplitPayment) => void;

  onBack: () => void;

  onConfirm: () => void;

  canConfirm: boolean;

  creating: boolean;

  creditBox?: React.ReactNode;

}



function PaymentPanel({

  total,

  subtotal,

  discount,

  tax,

  discountReason,

  paymentMethod,

  setPaymentMethod,

  cashGiven,

  setCashGiven,

  change,

  splitPayment,

  setSplitPayment,

  onBack,

  onConfirm,

  canConfirm,

  creating,

  creditBox,

}: PaymentPanelProps) {

  const { t } = useI18n();

  const cashGivenNum = parseFloat(cashGiven.replace(/\s/g, "")) || 0;

  const quickAmounts = [

    Math.ceil(total / 1000) * 1000,

    Math.ceil(total / 5000) * 5000,

    Math.ceil(total / 10000) * 10000,

  ].filter((v, i, a) => a.indexOf(v) === i);



  const splitTotal = splitPayment.cash + splitPayment.mobile + splitPayment.card + splitPayment.orange;

  const splitRemaining = Math.max(0, total - splitTotal);



  return (

    <div className="flex flex-col h-full">

      <div className="px-4 py-3 border-b border-[var(--border)] flex items-center gap-2 shrink-0">

        <button onClick={onBack} className="p-1 hover:bg-slate-100 rounded-lg transition-colors">

          <X className="w-4 h-4 text-[var(--text-secondary)]" />

        </button>

        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{t.pos.payment}</h2>

      </div>



      <div className="flex-1 overflow-y-auto p-4 space-y-4">

        {/* Amount due */}

        <div className="bg-[var(--brand)] text-white rounded-xl p-4 text-center">

          <p className="text-xs font-medium opacity-80 mb-1">{t.pos.amountDue}</p>

          <p className="text-3xl font-bold tabular-nums">{formatCurrency(total)}</p>

        </div>

        {creditBox}



        {/* Payment methods */}

        <div>

          <p className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide mb-2">

            {t.pos.paymentMethod}

          </p>

          <div className="grid grid-cols-4 gap-2">

            {(["cash", "card", "mobile", "orange", "split"] as PaymentMethod[]).map((m) => {

              const icons: Record<string, any> = {

                cash: Banknote,

                card: CreditCard,

                mobile: Smartphone,

                orange: Smartphone,

                split: Split,

              };

              const labels: Record<string, string> = {

                cash: t.pos.cash,

                card: t.pos.card,

                mobile: t.pos.mobile,

                orange: t.pos.orange,

                split: t.pos.split,

              };

              const Icon = icons[m];

              return (

                <button

                  key={m}

                  onClick={() => setPaymentMethod(m)}

                  className={cn(

                    "flex flex-col items-center gap-1.5 p-2.5 rounded-xl border transition-all text-xs font-medium",

                    paymentMethod === m

                      ? "border-[var(--brand)] bg-[var(--brand-light)] text-[var(--brand)]"

                      : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"

                  )}

                >

                  <Icon className={m === "orange" ? "w-5 h-5 text-orange-500" : "w-5 h-5"} />

                  {labels[m]}

                  <span className="text-[10px] opacity-60 mt-0.5">

                    {m === "cash" ? "F1" : m === "card" ? "F2" : m === "mobile" ? "F3" : m === "orange" ? "F4" : "F5"}

                  </span>

                </button>

              );

            })}

          </div>

        </div>



        {/* Cash input */}

        {paymentMethod === "cash" && (

          <div>

            <p className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide mb-2">

              {t.pos.amountGiven}

            </p>

            <input

              type="number"

              value={cashGiven}

              onChange={(e) => setCashGiven(e.target.value)}

              placeholder="0"

              className="w-full border border-[var(--border)] rounded-xl px-4 py-3 text-lg font-bold text-[var(--text-primary)] tabular-nums text-right outline-none focus:border-[var(--brand)] transition-colors bg-white"

            />

            <div className="flex gap-2 mt-2">

              {quickAmounts.map((a) => (

                <button

                  key={a}

                  onClick={() => setCashGiven(String(a))}

                  className="flex-1 py-2 text-xs font-semibold bg-slate-100 hover:bg-[var(--brand-light)] hover:text-[var(--brand)] rounded-lg transition-colors tabular-nums"

                >

                  {formatCurrency(a)}

                </button>

              ))}

            </div>

            {cashGivenNum > 0 && cashGivenNum >= total && (

              <div className="mt-3 bg-[var(--success-light)] rounded-xl p-3 text-center">

                <p className="text-xs text-emerald-600 font-medium mb-0.5">{t.pos.change}</p>

                <p className="text-xl font-bold text-emerald-700 tabular-nums">

                  {formatCurrency(change)}

                </p>

              </div>

            )}

          </div>

        )}



        {/* Split payment */}

        {paymentMethod === "split" && (

          <div className="space-y-3">

            <p className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide">

              {t.pos.paymentSplit}

            </p>

            {[

              { key: "cash" as const, label: t.pos.cash, icon: Banknote },

              { key: "mobile" as const, label: t.pos.mobile, icon: Smartphone },

              { key: "orange" as const, label: t.pos.orange, icon: Smartphone },

              { key: "card" as const, label: t.pos.card, icon: CreditCard },

            ].map(({ key, label, icon: Icon }) => (

              <div key={key}>

                <label className="text-xs text-[var(--text-secondary)] flex items-center gap-1.5 mb-1">

                  <Icon className="w-3.5 h-3.5" /> {label}

                </label>

                <input

                  type="number"

                  value={splitPayment[key] || ""}

                  onChange={(e) =>

                    setSplitPayment({ ...splitPayment, [key]: parseFloat(e.target.value) || 0 })

                  }

                  placeholder="0"

                  className="w-full border border-[var(--border)] rounded-xl px-3 py-2.5 text-sm font-bold text-[var(--text-primary)] tabular-nums text-right outline-none focus:border-[var(--brand)] transition-colors bg-white"

                />

              </div>

            ))}

            <div className={cn(

              "rounded-xl p-3 text-center",

              splitRemaining === 0 ? "bg-[var(--success-light)]" : "bg-amber-50"

            )}>

              <p className={cn(

                "text-xs font-medium mb-0.5",

                splitRemaining === 0 ? "text-emerald-600" : "text-amber-600"

              )}>

                {splitRemaining === 0 ? t.pos.paymentConfirmed : t.factures.remainingBalance}

              </p>

              <p className={cn(

                "text-xl font-bold tabular-nums",

                splitRemaining === 0 ? "text-emerald-700" : "text-amber-700"

              )}>

                {formatCurrency(splitRemaining)}

              </p>

            </div>

          </div>

        )}



        {/* Summary */}

        <div className="bg-slate-50 rounded-xl p-3 space-y-1.5 text-xs">

          <div className="flex justify-between text-[var(--text-muted)]">

            <span>{t.pos.subtotal}</span>

            <span className="tabular-nums">{formatCurrency(subtotal)}</span>

          </div>

          {discount > 0 && (

            <div className="flex justify-between text-emerald-600">

              <span>{t.pos.discount} {discountReason ? `(${discountReason})` : ""}</span>

              <span className="tabular-nums">-{formatCurrency(discount)}</span>

            </div>

          )}

        </div>

      </div>



      <div className="p-3 border-t border-[var(--border)] shrink-0 space-y-2">

        <Button

          className="w-full h-11 text-sm"

          disabled={!canConfirm || creating}

          onClick={onConfirm}

          icon={creating ? <RotateCcw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}

        >

          {creating ? t.common.processing : t.pos.confirmPayment}

        </Button>

        <div className="flex justify-between text-[10px] text-[var(--text-muted)] px-1">

          <span>{t.pos.kbShortcutsPayment}</span>

          <span>{t.pos.kbShortcutsActions}</span>

        </div>

      </div>

    </div>

  );

}



// -- Receipt Panel --------------------------------------------------------------



function ReceiptPanel({

  receipt,

  onNewSale,

  onPrint,

  autoPrint,

  onAutoPrintChange,

}: {

  receipt: ReceiptData;

  onNewSale: () => void;

  onPrint: () => void;

  autoPrint: boolean;

  onAutoPrintChange: (v: boolean) => void;

}) {

  const { t } = useI18n();

  const { config: licenseConfig } = useLicense();

  const storeInfo = getStoreInfo(licenseConfig);

  const methodLabels: Record<string, string> = { cash: t.pos.cash, card: t.pos.card, mobile: t.pos.mobile, orange: t.pos.orange, split: t.pos.split };

  const now = new Date();

  const dateStr = now.toLocaleDateString("en-GB");

  const timeStr = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });



  return (

    <div className="flex flex-col h-full">

      <div className="flex-1 overflow-y-auto p-4">

        {/* Success header */}

        <div className="text-center mb-5">

          <div className="w-14 h-14 bg-[var(--success-light)] rounded-full flex items-center justify-center mx-auto mb-3">

            <CheckCircle2 className="w-7 h-7 text-emerald-600" />

          </div>

          <h2 className="text-base font-bold text-[var(--text-primary)]">{t.pos.paymentConfirmed}</h2>

          <p className="text-xs text-[var(--text-muted)] mt-1 font-mono">{receipt.id}</p>

        </div>



        {/* Receipt body */}

        <div className="bg-slate-50 rounded-xl p-4 font-mono text-xs space-y-1.5">

          <div className="text-center mb-3">

            <p className="font-bold text-sm">{storeInfo.name}</p>

            <p className="text-[var(--text-muted)]">{storeInfo.address}</p>

            <p className="text-[var(--text-muted)]">{storeInfo.phone}</p>

            <p className="text-[var(--text-muted)] mt-1">

              {dateStr} {timeStr}

            </p>

            <p className="text-[var(--text-muted)]">{t.pos.cashier}: {receipt.cashier}</p>

          </div>

          <div className="border-t border-dashed border-slate-300 my-2" />



          {/* Table header */}

          <div className="flex justify-between text-[var(--text-muted)] text-[10px] uppercase tracking-wider">

            <span className="flex-1">{t.pos.receiptItem}</span>

            <span className="w-10 text-center">{t.pos.receiptQty}</span>

            <span className="w-16 text-right">{t.pos.receiptUnit}</span>

            <span className="w-16 text-right">{t.pos.receiptTotal}</span>

          </div>

          <div className="border-t border-dashed border-slate-300 my-1" />



          {receipt.items.map((item) => {

            const effPrice = (item as any).unitPrice || getEffectivePrice(item.product);
            const isPackItem = (item as any).sellMode === "pack";

            const hasMd = hasActiveMarkdown(item.product);

            return (

            <div key={item.product.id} className="flex justify-between items-start">

              <span className="flex-1 pr-2 leading-tight">

                {item.product.name}

                {hasMd && <span className="text-red-600 font-bold"> {t.pos.promoBadge}</span>}

                {isPackItem && <span className="text-blue-600 font-bold"> PACK</span>}

              </span>

              <span className="w-10 text-center tabular-nums">{item.quantity}</span>

              <span className="w-16 text-right tabular-nums">{formatCurrency(effPrice)}</span>

              <span className="w-16 text-right tabular-nums">{formatCurrency(effPrice * item.quantity)}</span>

            </div>

            );

          })}

          <div className="border-t border-dashed border-slate-300 my-2" />

          <div className="flex justify-between text-[var(--text-muted)]">

            <span>{t.pos.subtotal}</span>

            <span className="tabular-nums">{formatCurrency(receipt.subtotal)}</span>

          </div>

          {receipt.discount > 0 && (

            <div className="flex justify-between text-emerald-600">

              <span>{t.pos.discount} {receipt.discountReason ? `(${receipt.discountReason})` : ""}</span>

              <span className="tabular-nums">-{formatCurrency(receipt.discount)}</span>

            </div>

          )}

          <div className="flex justify-between font-bold text-sm mt-1 pt-1 border-t border-[var(--border)]">

            <span>{t.pos.total}</span>

            <span className="tabular-nums">{formatCurrency(receipt.total)}</span>

          </div>
          {!!receipt.creditUsed && (
            <div className="flex justify-between text-emerald-700">
              <span>Store credit</span>
              <span className="tabular-nums">−{formatCurrency(receipt.creditUsed)}</span>
            </div>
          )}

          <div className="border-t border-dashed border-slate-300 my-2" />

          <div className="flex justify-between text-[var(--text-muted)]">

            <span>{t.pos.paymentMethod}</span>

            <span>{methodLabels[receipt.method]}</span>

          </div>

          {receipt.cashGiven != null && (

            <>

              <div className="flex justify-between">

                <span>{t.pos.amountGiven}</span>

                <span className="tabular-nums">{formatCurrency(receipt.cashGiven)}</span>

              </div>

              <div className="flex justify-between font-bold">

                <span>{t.pos.change}</span>

                <span className="tabular-nums">{formatCurrency(receipt.change ?? 0)}</span>

              </div>

            </>

          )}

          <div className="border-t border-dashed border-slate-300 my-2" />

          <p className="text-center text-[var(--text-muted)] mt-1">{(storeInfo.receiptFooter || t.pos.thankYou).split("\n").map((line, idx) => (

            <span key={idx} className="block">{line}</span>

          ))}</p>

        </div>

      </div>



      <div className="p-3 border-t border-[var(--border)] shrink-0 space-y-3">

        <label className="flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer">

          <input

            type="checkbox"

            checked={autoPrint}

            onChange={(e) => onAutoPrintChange(e.target.checked)}

            className="w-4 h-4 accent-[var(--brand)]"

          />

          {t.pos.enableAutoPrint}

        </label>

        <div className="flex gap-2">

          <Button variant="secondary" size="md" className="flex-1" icon={<Printer className="w-3.5 h-3.5" />} onClick={onPrint}>

            {t.common.print}

          </Button>

          <Button className="flex-1" onClick={onNewSale} icon={<Plus className="w-3.5 h-3.5" />}>

            {t.common.newSale}

          </Button>

        </div>

      </div>

    </div>

  );

}



function getCategoryEmoji(category: string): string {

  // No emojis  clean, professional look

  return "";

}

