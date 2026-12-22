import JsBarcode from "jsbarcode";

// Code-barres du n° de vente en bas du ticket : scanné dans Retours, il ouvre la vente
export function ticketBarcodeHtml(transactionNumber?: string | null): string {
  if (!transactionNumber || !/^TXN-\d{8}-\d+$/.test(transactionNumber) || typeof document === "undefined") return "";
  try {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    JsBarcode(svg, transactionNumber, { format: "CODE128", width: 1.2, height: 40, displayValue: false, margin: 0 });
    return `<div style="text-align:center;margin-top:4px">${svg.outerHTML}</div>`;
  } catch {
    return "";
  }
}
