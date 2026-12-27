#include "win32_printer.h"

#include <windows.h>
#include <winspool.h>
#include <wincrypt.h>

std::string WideToUtf8(const std::wstring& wide) {
  if (wide.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()),
                                nullptr, 0, nullptr, nullptr);
  if (len <= 0) return {};
  std::string out(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()),
                      out.data(), len, nullptr, nullptr);
  return out;
}

std::wstring Utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return {};
  int len = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()),
                                nullptr, 0);
  if (len <= 0) return {};
  std::wstring out(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()),
                      out.data(), len);
  return out;
}

std::vector<WinPrinterInfo> ListWindowsPrinters() {
  std::vector<WinPrinterInfo> result;

  DWORD defaultLen = 0;
  GetDefaultPrinterW(nullptr, &defaultLen);
  std::wstring defaultPrinter;
  if (defaultLen > 0) {
    defaultPrinter.resize(defaultLen);
    if (GetDefaultPrinterW(defaultPrinter.data(), &defaultLen)) {
      if (!defaultPrinter.empty() && defaultPrinter.back() == L'\0') {
        defaultPrinter.pop_back();
      }
    } else {
      defaultPrinter.clear();
    }
  }

  DWORD needed = 0;
  DWORD returned = 0;
  const DWORD flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
  EnumPrintersW(flags, nullptr, 2, nullptr, 0, &needed, &returned);
  if (needed == 0) return result;

  std::vector<BYTE> buffer(needed);
  if (!EnumPrintersW(flags, nullptr, 2, buffer.data(), needed, &needed, &returned)) {
    return result;
  }

  const auto* infos = reinterpret_cast<const PRINTER_INFO_2W*>(buffer.data());
  for (DWORD i = 0; i < returned; ++i) {
    if (!infos[i].pPrinterName) continue;
    WinPrinterInfo p;
    p.name = infos[i].pPrinterName;
    p.displayName = infos[i].pPrinterName;
    p.isDefault = (!defaultPrinter.empty() && _wcsicmp(p.name.c_str(), defaultPrinter.c_str()) == 0);
    result.push_back(std::move(p));
  }
  return result;
}

bool SendRawEscpBase64ToPrinter(const std::wstring& printerName,
                                const std::string& base64Data,
                                std::string& errorOut) {
  if (printerName.empty()) {
    errorOut = "Printer name is required.";
    return false;
  }

  DWORD binLen = 0;
  if (!CryptStringToBinaryA(base64Data.c_str(),
                            static_cast<DWORD>(base64Data.size()),
                            CRYPT_STRING_BASE64, nullptr, &binLen, nullptr, nullptr) ||
      binLen == 0) {
    errorOut = "Invalid base64 ESC/P payload.";
    return false;
  }

  std::vector<BYTE> rawBytes(binLen);
  if (!CryptStringToBinaryA(base64Data.c_str(),
                            static_cast<DWORD>(base64Data.size()),
                            CRYPT_STRING_BASE64, rawBytes.data(), &binLen, nullptr, nullptr)) {
    errorOut = "Failed to decode base64 ESC/P payload.";
    return false;
  }

  HANDLE hPrinter = nullptr;
  if (!OpenPrinterW(const_cast<LPWSTR>(printerName.c_str()), &hPrinter, nullptr)) {
    errorOut = "OpenPrinterW failed with Win32 error " + std::to_string(GetLastError());
    return false;
  }

  bool ok = false;
  DOC_INFO_1W docInfo{};
  wchar_t docName[] = L"Shri Balaji Challan (ESC/P)";
  wchar_t dataType[] = L"RAW";
  docInfo.pDocName = docName;
  docInfo.pOutputFile = nullptr;
  docInfo.pDatatype = dataType;

  DWORD jobId = StartDocPrinterW(hPrinter, 1, reinterpret_cast<LPBYTE>(&docInfo));
  if (jobId == 0) {
    errorOut = "StartDocPrinterW failed with Win32 error " + std::to_string(GetLastError());
    ClosePrinter(hPrinter);
    return false;
  }

  if (StartPagePrinter(hPrinter)) {
    DWORD written = 0;
    if (WritePrinter(hPrinter, rawBytes.data(), binLen, &written) && written == binLen) {
      ok = true;
    } else {
      errorOut = "WritePrinter failed with Win32 error " + std::to_string(GetLastError());
    }
    EndPagePrinter(hPrinter);
  } else {
    errorOut = "StartPagePrinter failed with Win32 error " + std::to_string(GetLastError());
  }

  EndDocPrinter(hPrinter);
  ClosePrinter(hPrinter);
  return ok;
}
