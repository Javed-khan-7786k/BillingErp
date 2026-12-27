export interface PrinterInfo {
  name: string;
  displayName?: string;
  isDefault?: boolean;
}

export interface DesktopBridge {
  isNativeHost: boolean;
  listPrinters: () => Promise<PrinterInfo[]>;
  printRawEscp: (
    printerName: string,
    base64Data: string
  ) => Promise<{ ok: boolean; error?: string }>;
  printCurrentWindow: () => Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    balajiNative?: DesktopBridge;
  }
}

export function getDesktopBridge(): DesktopBridge | null {
  return window.balajiNative ?? null;
}
