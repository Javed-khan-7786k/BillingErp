#pragma once

#include <string>
#include <vector>

struct WinPrinterInfo {
  std::wstring name;
  std::wstring displayName;
  bool isDefault = false;
};

// Enumerates local and connected Windows printers using winspool.drv.
std::vector<WinPrinterInfo> ListWindowsPrinters();

// Decodes base64 ESC/P payload via Crypt32 and writes RAW bytes directly to the Windows print spooler.
bool SendRawEscpBase64ToPrinter(const std::wstring& printerName,
                                const std::string& base64Data,
                                std::string& errorOut);

// UTF-8 <-> UTF-16 helpers
std::string WideToUtf8(const std::wstring& wide);
std::wstring Utf8ToWide(const std::string& utf8);
