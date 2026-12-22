"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { RotateCcw, Search, ArrowLeft, Trash2, Plus, Minus, ScanLine, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth/context";
import { useToast } from "@/components/ui/Toast";
import { returnsApi, transactionsApi, productsApi, shiftsApi, customersApi, getEffectivePrice } from "@/lib/api";
import type { ApiTransaction, ApiProduct, ApiCustomer } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { useBarcodeScanner } from "@/lib/hooks/useBarcodeScanner";
import { reprintTicket } from "@/lib/utils/printReceipt";

// Une ligne par produit de la vente : vendu, déjà rendu, prix réellement payé par unité
interface ReturnLine {
  productId: string;
  productName: string;
  sold: number;
  returned: number;
  unitRefund: number;
  quantity: number;
}

interface NewItem {
  product: ApiProduct;
  quantity: number;
}

const TICKET_RE = /^TXN-\d{8}-\d+$/i;

export default function ReturnsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { toast } = useToast();

  const [search, setSearch] = useState("");
  const [date, setDate] = useState("");
  const [transactions, setTransactions] = useState<ApiTransaction[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedTx, setSelectedTx] = useState<ApiTransaction | null>(null);
  const [lines, setLines] = useState<ReturnLine[]>([]);
  const [reason, setReason] = useState("");
  const [resolution, setResolution] = useState<"refund" | "exchange" | "store_credit">("refund");
  const [refundMethod, setRefundMethod] = useState("cash");
  const [clientName, setClientName] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [newItems, setNewItems] = useState<NewItem[]>([]);
  const [productQuery, setProductQuery] = useState("");
  const [productResults, setProductResults] = useState<ApiProduct[]>([]);
  const requestId = useRef(0);
  // Avoir : la cliente qui reçoit le crédit (celle de la vente, ou cherchée / créée ici)
  const [creditCustomer, setCreditCustomer] = useState<ApiCustomer | null>(null);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<ApiCustomer[]>([]);
  const [newCustomer, setNewCustomer] = useState({ firstName: "", lastName: "", phone: "" });

  const selectTransaction = useCallback(async (tx: ApiTransaction) => {
    setSelectedTx(tx);
    setNewItems([]);
    setClientName(tx.customer ? `${tx.customer.firstName} ${tx.customer.lastName}` : "");
    setCreditCustomer(tx.customer || null);
    const byProduct = new Map<string, ReturnLine & { value: number }>();
    for (const item of tx.items || []) {
      const line = byProduct.get(item.productId) || {
        productId: item.productId,
        productName: item.product?.name || "Product",
        sold: 0,
        returned: 0,
        unitRefund: 0,
        quantity: 0,
        value: 0,
      };
      line.sold += item.quantity;
      line.value += item.total;
      byProduct.set(item.productId, line);
    }
    const itemsValue = (tx.items || []).reduce((s, i) => s + i.total, 0);
    const ratio = itemsValue > 0 ? tx.total / itemsValue : 1;
    let returned: Record<string, number> = {};
    try {
      returned = await returnsApi.returned(tx.id);
    } catch {
      toast("Could not check items already returned", "warning");
    }
    setLines(
      Array.from(byProduct.values()).map(({ value, ...l }) => ({
        ...l,
        returned: returned[l.productId] || 0,
        unitRefund: l.sold > 0 ? (value / l.sold) * ratio : 0,
      }))
    );
  }, [toast]);

  const loadTransactions = useCallback(async (term: string, day: string, autoOpenTicket = false) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const res = await transactionsApi.list(1, term || day ? 50 : 20, undefined, day || undefined, day || undefined, term || undefined);
      if (id !== requestId.current) return;
      const list = res.data || [];
      setTransactions(list);
      if (autoOpenTicket && TICKET_RE.test(term)) {
        const exact = list.find((t) => t.transactionNumber?.toUpperCase() === term.toUpperCase());
        if (exact) selectTransaction(exact);
      }
    } catch {
      if (id === requestId.current) toast("Error loading transactions", "warning");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [toast, selectTransaction]);

  // Recherche serveur (debounce) : n° de ticket, code-barres ou nom de produit, client — toutes caissières
  useEffect(() => {
    const q = search.trim();
    if (q.length === 1) return;
    const timer = setTimeout(() => loadTransactions(q, date), 400);
    return () => clearTimeout(timer);
  }, [search, date, loadTransactions]);

  const addNewItem = useCallback((product: ApiProduct) => {
    setNewItems((items) => {
      const found = items.find((i) => i.product.id === product.id);
      if (found) return items.map((i) => (i.product.id === product.id ? { ...i, quantity: i.quantity + 1 } : i));
      return [...items, { product, quantity: 1 }];
    });
    setProductQuery("");
    setProductResults([]);
  }, []);

  const findProduct = useCallback(async (code: string, addIfFound: boolean) => {
    const q = code.trim();
    if (!q) return;
    if (addIfFound) {
      try {
        const p = await productsApi.findByBarcode(q);
        if (p?.id) {
          addNewItem(p);
          return;
        }
      } catch {
        // pas un code-barres connu → recherche par nom
      }
    }
    try {
      const res = await productsApi.search({ q, limit: 10 });
      setProductResults(res.data || []);
    } catch {
      setProductResults([]);
    }
  }, [addNewItem]);

  useEffect(() => {
    const q = productQuery.trim();
    if (q.length < 2) return;
    const timer = setTimeout(() => findProduct(q, false), 400);
    return () => clearTimeout(timer);
  }, [productQuery, findProduct]);

  useEffect(() => {
    const q = customerQuery.trim();
    if (q.length < 2) return;
    const timer = setTimeout(() => {
      customersApi.list(q).then((list) => setCustomerResults(list.slice(0, 8))).catch(() => setCustomerResults([]));
    }, 400);
    return () => clearTimeout(timer);
  }, [customerQuery]);

  const createCreditCustomer = async () => {
    const { firstName, lastName, phone } = newCustomer;
    if (!firstName.trim() || !phone.trim()) {
      toast("Enter at least the first name and phone", "warning");
      return;
    }
    try {
      const c = await customersApi.create({ firstName: firstName.trim(), lastName: lastName.trim() || "-", phone: phone.trim() });
      setCreditCustomer(c);
      setNewCustomer({ firstName: "", lastName: "", phone: "" });
    } catch (e: unknown) {
      toast(e instanceof Error && e.message ? e.message : "Could not create the customer", "warning");
    }
  };

  // Scanner sans champ actif : en échange → nouvel article ; sinon → retrouver la vente
  useBarcodeScanner((code) => {
    if (selectedTx && resolution === "exchange" && !TICKET_RE.test(code)) {
      findProduct(code, true);
      return;
    }
    setSearch(code);
    loadTransactions(code, date, true);
  });

  const setLineQty = (idx: number, qty: number) => {
    setLines((ls) => ls.map((l, i) => (i === idx ? { ...l, quantity: Math.max(0, Math.min(qty, l.sold - l.returned)) } : l)));
  };

  const totalRefund = lines.reduce((s, l) => s + Math.round(l.unitRefund * l.quantity), 0);
  const newTotal = newItems.reduce((s, i) => s + getEffectivePrice(i.product) * i.quantity, 0);
  const isExchange = resolution === "exchange";
  const difference = newTotal - totalRefund;
  const isCredit = resolution === "store_credit";
  const canSubmit = totalRefund > 0 && !!reason && (!isExchange || newItems.length > 0) && (!isCredit || !!creditCustomer);

  const resetForm = () => {
    setSelectedTx(null);
    setLines([]);
    setReason("");
    setClientName("");
    setNote("");
    setNewItems([]);
    setCreditCustomer(null);
    setCustomerQuery("");
    setCustomerResults([]);
  };

  const handleSubmit = async () => {
    if (!selectedTx || !canSubmit) return;
    setSubmitting(true);
    try {
      let registerId: string | undefined;
      if (isExchange) {
        const shifts = await shiftsApi.active().catch(() => []);
        registerId = shifts?.find((s) => s.employeeId === user?.id && s.status === "open")?.registerId;
        if (!registerId) {
          toast("Open your till before doing an exchange", "warning");
          return;
        }
      }
      const res = await returnsApi.create({
        originalTransactionId: selectedTx.id,
        clientName: clientName || undefined,
        reason,
        resolution,
        note: note || undefined,
        createdBy: user?.id,
        customerId: isCredit ? creditCustomer?.id : undefined,
        refundMethod: resolution === "refund" ? refundMethod : undefined,
        items: lines.filter((l) => l.quantity > 0).map((l) => ({
          productId: l.productId,
          productName: l.productName,
          quantity: l.quantity,
          unitPrice: Math.round(l.unitRefund),
          total: Math.round(l.unitRefund * l.quantity),
        })),
        exchange: isExchange
          ? {
              items: newItems.map((i) => ({ productId: i.product.id, quantity: i.quantity })),
              paymentMethod: refundMethod,
              registerId,
            }
          : undefined,
      });
      if (res.exchangeTransaction) {
        reprintTicket(res.exchangeTransaction, { cashierName: `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim(), label: "(EXCHANGE)" });
        toast(
          difference > 0
            ? `Exchange saved · collect ${formatCurrency(difference)} from the customer`
            : difference < 0
              ? `Exchange saved · give back ${formatCurrency(-difference)} to the customer`
              : "Exchange saved · nothing to pay",
          "success"
        );
      } else {
        toast(
          resolution === "refund"
            ? `Return saved · give back ${formatCurrency(totalRefund)}`
            : isCredit && creditCustomer
              ? `Store credit of ${formatCurrency(totalRefund)} added to ${creditCustomer.firstName} ${creditCustomer.lastName}`
              : "Return saved successfully",
          "success"
        );
      }
      resetForm();
      loadTransactions(search.trim(), date);
    } catch (e: unknown) {
      toast(e instanceof Error && e.message ? e.message : "Error saving return", "warning");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-[#f0f2f5] overflow-hidden">
      {/* Topbar */}
      <div className="h-11 bg-white border-b border-[#e5e7eb] flex items-center px-5 gap-4 shrink-0 shadow-sm">
        <button
          onClick={() => router.push("/pos")}
          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#6b7280] hover:bg-[#f3f4f6] hover:text-[#111827] transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-orange-500 flex items-center justify-center">
            <RotateCcw className="w-4 h-4 text-white" />
          </div>
          <span className="text-[14px] font-bold text-[#111827]">Product Returns</span>
        </div>
        <span className="text-[13px] font-medium text-[#6b7280] ml-2">{user?.firstName} {user?.lastName}</span>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Left: find the sale */}
        <div className="w-[40%] flex flex-col bg-white border-r border-[#e5e7eb] shrink-0">
          <div className="p-4 border-b border-[#e5e7eb] space-y-2">
            <h2 className="text-sm font-bold text-[#111827]">1. Find the sale</h2>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") loadTransactions(search.trim(), date, true);
                }}
                placeholder="Scan the ticket or the item, or type ticket no., product, customer..."
                className="w-full pl-10 pr-4 py-2.5 border border-[#e5e7eb] rounded-xl text-sm outline-none focus:border-[#f97316]"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-[#6b7280]">Sale date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="flex-1 px-3 py-1.5 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316]"
              />
              {date && (
                <button onClick={() => setDate("")} className="text-[#9ca3af] hover:text-[#111827]" title="Clear date">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <p className="text-[11px] text-[#9ca3af] flex items-center gap-1">
              <ScanLine className="w-3.5 h-3.5" /> Sales of all cashiers. Scanning an item lists every sale that contains it.
            </p>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-4 text-center text-sm text-[#9ca3af]">Loading...</div>
            ) : transactions.length === 0 ? (
              <div className="p-4 text-center text-sm text-[#9ca3af]">No sales found</div>
            ) : (
              transactions.map((tx) => (
                <button
                  key={tx.id}
                  onClick={() => selectTransaction(tx)}
                  className={`w-full text-left p-3 border-b border-[#f3f4f6] hover:bg-[#f9fafb] transition-colors ${
                    selectedTx?.id === tx.id ? "bg-orange-50 border-l-4 border-l-orange-500" : ""
                  }`}
                >
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#111827]">
                        #{tx.transactionNumber || tx.id.slice(-6)}
                        {tx.status === "refunded" && <span className="ml-2 text-[10px] font-bold text-red-600 uppercase">Refunded</span>}
                      </p>
                      <p className="text-xs text-[#9ca3af]">
                        {new Date(tx.date).toLocaleString("en-GB")}
                        {tx.cashier ? ` · ${tx.cashier.firstName} ${tx.cashier.lastName}` : ""}
                      </p>
                      <p className="text-xs text-[#6b7280] mt-0.5 truncate">
                        {tx.items?.length || 0} item(s)
                        {tx.customer ? ` · ${tx.customer.firstName} ${tx.customer.lastName}` : ""}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-bold text-[#111827]">{formatCurrency(tx.total)}</p>
                      <p className="text-xs text-[#9ca3af] capitalize">{tx.paymentMethod}</p>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Right: Return form */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {!selectedTx ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center">
                <RotateCcw className="w-16 h-16 text-[#d1d5db] mx-auto mb-4" />
                <p className="text-sm text-[#9ca3af]">Select a sale on the left</p>
              </div>
            </div>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {/* Transaction info */}
                <div className="bg-white rounded-xl p-4 border border-[#e5e7eb]">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="text-xs text-[#9ca3af]">Sale</p>
                      <p className="text-sm font-bold text-[#111827]">#{selectedTx.transactionNumber || selectedTx.id.slice(-6)}</p>
                      <p className="text-xs text-[#9ca3af]">
                        {new Date(selectedTx.date).toLocaleString("en-GB")}
                        {selectedTx.cashier ? ` · ${selectedTx.cashier.firstName} ${selectedTx.cashier.lastName}` : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-[#9ca3af]">Original total</p>
                      <p className="text-sm font-bold text-[#111827]">{formatCurrency(selectedTx.total)}</p>
                    </div>
                  </div>
                </div>

                {/* Items to return */}
                <div className="bg-white rounded-xl p-4 border border-[#e5e7eb]">
                  <h3 className="text-sm font-bold text-[#111827] mb-3">2. Items to return</h3>
                  {selectedTx.status === "refunded" ? (
                    <p className="text-sm text-red-600">This sale was already fully refunded.</p>
                  ) : lines.length === 0 ? (
                    <p className="text-sm text-[#9ca3af]">No items in this sale</p>
                  ) : (
                    <div className="space-y-2">
                      {lines.map((line, idx) => {
                        const left = line.sold - line.returned;
                        return (
                          <div key={line.productId} className="flex items-center gap-3 p-2 rounded-lg bg-[#f9fafb]">
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-[#111827] truncate">{line.productName}</p>
                              <p className="text-xs text-[#9ca3af]">
                                {formatCurrency(Math.round(line.unitRefund))} / unit · sold {line.sold}
                                {line.returned > 0 && <span className="text-amber-600 font-medium"> · already returned {line.returned}</span>}
                              </p>
                            </div>
                            {left > 0 ? (
                              <div className="flex items-center gap-2">
                                <span className="text-xs text-[#9ca3af]">Max {left}</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={left}
                                  value={line.quantity || ""}
                                  onChange={(e) => setLineQty(idx, parseInt(e.target.value) || 0)}
                                  placeholder="0"
                                  className="w-20 px-2 py-1.5 border border-[#e5e7eb] rounded-lg text-sm text-center outline-none focus:border-[#f97316]"
                                />
                              </div>
                            ) : (
                              <span className="text-xs font-semibold text-[#9ca3af]">All returned</span>
                            )}
                            <div className="w-24 text-right">
                              <p className="text-sm font-bold text-[#111827]">{formatCurrency(Math.round(line.unitRefund * line.quantity))}</p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {totalRefund > 0 && (
                    <div className="mt-3 pt-3 border-t border-[#e5e7eb] flex justify-between">
                      <span className="text-sm font-bold text-[#111827]">Value returned</span>
                      <span className="text-lg font-bold text-orange-600">{formatCurrency(totalRefund)}</span>
                    </div>
                  )}
                </div>

                {/* Return details */}
                <div className="bg-white rounded-xl p-4 border border-[#e5e7eb] space-y-3">
                  <h3 className="text-sm font-bold text-[#111827]">3. Return details</h3>

                  <div>
                    <label className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">Resolution</label>
                    <div className="grid grid-cols-3 gap-2 mt-1">
                      {(["refund", "exchange", "store_credit"] as const).map((r) => (
                        <button
                          key={r}
                          onClick={() => setResolution(r)}
                          className={`py-2 rounded-lg text-xs font-medium border transition-all ${
                            resolution === r
                              ? "border-orange-500 bg-orange-50 text-orange-600"
                              : "border-[#e5e7eb] text-[#6b7280] hover:bg-[#f9fafb]"
                          }`}
                        >
                          {r === "refund" ? "Refund" : r === "exchange" ? "Exchange" : "Store Credit"}
                        </button>
                      ))}
                    </div>
                  </div>

                  {isExchange && (
                    <div className="rounded-lg border border-orange-200 bg-orange-50/40 p-3 space-y-2">
                      <p className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">New items the customer takes</p>
                      <div className="relative">
                        <ScanLine className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
                        <input
                          type="text"
                          value={productQuery}
                          onChange={(e) => {
                            setProductQuery(e.target.value);
                            if (e.target.value.trim().length < 2) setProductResults([]);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") findProduct(productQuery, true);
                          }}
                          placeholder="Scan or type the new item..."
                          className="w-full pl-10 pr-4 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316] bg-white"
                        />
                      </div>
                      {productResults.length > 0 && (
                        <div className="max-h-40 overflow-y-auto rounded-lg border border-[#e5e7eb] bg-white">
                          {productResults.map((p) => (
                            <button
                              key={p.id}
                              onClick={() => addNewItem(p)}
                              className="w-full flex justify-between px-3 py-2 text-left text-sm hover:bg-[#f9fafb] border-b border-[#f3f4f6]"
                            >
                              <span className="truncate">{p.name}</span>
                              <span className="font-semibold shrink-0 ml-2">{formatCurrency(getEffectivePrice(p))}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {newItems.map((item) => (
                        <div key={item.product.id} className="flex items-center gap-2 p-2 rounded-lg bg-white">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-[#111827] truncate">{item.product.name}</p>
                            <p className="text-xs text-[#9ca3af]">{formatCurrency(getEffectivePrice(item.product))} / unit</p>
                          </div>
                          <button
                            onClick={() => setNewItems((items) => items.map((i) => (i.product.id === item.product.id ? { ...i, quantity: Math.max(1, i.quantity - 1) } : i)))}
                            className="w-7 h-7 flex items-center justify-center rounded border border-[#e5e7eb]"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-6 text-center text-sm font-semibold">{item.quantity}</span>
                          <button
                            onClick={() => setNewItems((items) => items.map((i) => (i.product.id === item.product.id ? { ...i, quantity: i.quantity + 1 } : i)))}
                            className="w-7 h-7 flex items-center justify-center rounded border border-[#e5e7eb]"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-24 text-right text-sm font-bold">{formatCurrency(getEffectivePrice(item.product) * item.quantity)}</span>
                          <button
                            onClick={() => setNewItems((items) => items.filter((i) => i.product.id !== item.product.id))}
                            className="text-[#9ca3af] hover:text-red-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                      {newItems.length > 0 && (
                        <div className="pt-2 border-t border-orange-200 space-y-1 text-sm">
                          <div className="flex justify-between"><span>New items</span><span className="font-semibold">{formatCurrency(newTotal)}</span></div>
                          <div className="flex justify-between"><span>Returned items</span><span className="font-semibold">−{formatCurrency(totalRefund)}</span></div>
                          <div className={`flex justify-between text-base font-bold ${difference > 0 ? "text-amber-700" : difference < 0 ? "text-emerald-700" : "text-[#111827]"}`}>
                            <span>{difference > 0 ? "Customer pays" : difference < 0 ? "Give back to customer" : "Nothing to pay"}</span>
                            <span>{formatCurrency(Math.abs(difference))}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {isCredit && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 space-y-2">
                      <p className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">Store credit goes to</p>
                      {creditCustomer ? (
                        <div className="flex items-center justify-between p-2 rounded-lg bg-white">
                          <div>
                            <p className="text-sm font-semibold text-[#111827]">{creditCustomer.firstName} {creditCustomer.lastName}</p>
                            <p className="text-xs text-[#9ca3af]">
                              {creditCustomer.phone} · current credit {formatCurrency(creditCustomer.storeCredit || 0)} → {formatCurrency((creditCustomer.storeCredit || 0) + totalRefund)}
                            </p>
                          </div>
                          <button onClick={() => setCreditCustomer(null)} className="text-xs font-medium text-orange-600 hover:underline">Change</button>
                        </div>
                      ) : (
                        <>
                          <input
                            type="text"
                            value={customerQuery}
                            onChange={(e) => {
                              setCustomerQuery(e.target.value);
                              if (e.target.value.trim().length < 2) setCustomerResults([]);
                            }}
                            placeholder="Search customer by name or phone..."
                            className="w-full px-3 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316] bg-white"
                          />
                          {customerResults.map((c) => (
                            <button
                              key={c.id}
                              onClick={() => { setCreditCustomer(c); setCustomerQuery(""); setCustomerResults([]); }}
                              className="w-full flex justify-between px-3 py-2 text-left text-sm rounded-lg bg-white hover:bg-[#f9fafb]"
                            >
                              <span className="truncate">{c.firstName} {c.lastName}</span>
                              <span className="text-xs text-[#9ca3af] shrink-0 ml-2">{c.phone}</span>
                            </button>
                          ))}
                          <p className="text-xs text-[#6b7280] pt-1">Or new customer:</p>
                          <div className="grid grid-cols-3 gap-2">
                            <input value={newCustomer.firstName} onChange={(e) => setNewCustomer({ ...newCustomer, firstName: e.target.value })} placeholder="First name" className="px-2 py-1.5 border border-[#e5e7eb] rounded-lg text-sm bg-white outline-none focus:border-[#f97316]" />
                            <input value={newCustomer.lastName} onChange={(e) => setNewCustomer({ ...newCustomer, lastName: e.target.value })} placeholder="Last name" className="px-2 py-1.5 border border-[#e5e7eb] rounded-lg text-sm bg-white outline-none focus:border-[#f97316]" />
                            <input value={newCustomer.phone} onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })} placeholder="Phone" className="px-2 py-1.5 border border-[#e5e7eb] rounded-lg text-sm bg-white outline-none focus:border-[#f97316]" />
                          </div>
                          <button onClick={createCreditCustomer} className="text-xs font-semibold text-emerald-700 hover:underline">+ Create customer</button>
                        </>
                      )}
                      <p className="text-[11px] text-[#6b7280]">No money is given back. The customer uses this credit at the till on her next purchase.</p>
                    </div>
                  )}

                  {(resolution === "refund" || (isExchange && difference !== 0)) && (
                    <div>
                      <label className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">
                        {isExchange ? (difference > 0 ? "Customer pays with" : "Give back with") : "Refund method"}
                      </label>
                      <select
                        value={refundMethod}
                        onChange={(e) => setRefundMethod(e.target.value)}
                        className="w-full mt-1 px-3 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316] bg-white"
                      >
                        <option value="cash">Cash</option>
                        <option value="mobile">Mobile Money</option>
                        <option value="orange">Orange Money</option>
                        <option value="card">Card</option>
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">Customer (optional)</label>
                    <input
                      type="text"
                      value={clientName}
                      onChange={(e) => setClientName(e.target.value)}
                      placeholder="Customer name"
                      className="w-full mt-1 px-3 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316]"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">Return reason</label>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. Defective product, wrong size..."
                      className="w-full mt-1 px-3 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316]"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-[#6b7280] uppercase tracking-wide">Note (optional)</label>
                    <textarea
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Additional notes..."
                      rows={2}
                      className="w-full mt-1 px-3 py-2 border border-[#e5e7eb] rounded-lg text-sm outline-none focus:border-[#f97316] resize-none"
                    />
                  </div>
                </div>
              </div>

              {/* Submit */}
              <div className="p-4 border-t border-[#e5e7eb] bg-white">
                {!canSubmit && (
                  <p className="text-xs text-amber-600 mb-2 text-center">
                    {totalRefund === 0
                      ? "Select at least one item to return"
                      : !reason
                        ? "Enter a return reason to enable validation"
                        : isCredit
                          ? "Choose the customer who gets the store credit"
                          : "Add the new items the customer takes"}
                  </p>
                )}
                <Button
                  className="w-full h-11 bg-orange-500 hover:bg-orange-600 text-white"
                  disabled={!canSubmit || submitting}
                  onClick={handleSubmit}
                  icon={<RotateCcw className={`w-4 h-4 ${submitting ? "animate-spin" : ""}`} />}
                >
                  {submitting
                    ? "Saving..."
                    : isExchange
                      ? difference > 0
                        ? `Validate exchange (customer pays ${formatCurrency(difference)})`
                        : difference < 0
                          ? `Validate exchange (give back ${formatCurrency(-difference)})`
                          : "Validate exchange"
                      : isCredit
                        ? `Validate store credit (${formatCurrency(totalRefund)})`
                        : `Validate return (${formatCurrency(totalRefund)})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
