#include <windows.h>
#include <string>

#include "include/cef_app.h"
#include "include/cef_browser.h"
#include "include/cef_command_line.h"
#include "backend_launcher.h"
#include "billing_app.h"
#include "billing_handler.h"

namespace {

const wchar_t kWindowClassName[] = L"ShriBalajiBillingWin32Host";

LRESULT CALLBACK MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_SIZE:
      if (auto* handler = BillingHandler::GetInstance()) {
        handler->ResizeBrowser(LOWORD(lParam), HIWORD(lParam));
      }
      return 0;

    case WM_SETFOCUS:
      if (auto* handler = BillingHandler::GetInstance()) {
        handler->FocusBrowser();
      }
      return 0;

    case WM_CLOSE:
      if (auto* handler = BillingHandler::GetInstance()) {
        if (!handler->IsClosing()) {
          handler->CloseAllBrowsers(false);
          return 0;
        }
      }
      DestroyWindow(hwnd);
      return 0;

    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

HWND CreateHostWindow(HINSTANCE hInstance) {
  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = MainWndProc;
  wc.hInstance = hInstance;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
  wc.lpszClassName = kWindowClassName;
  RegisterClassExW(&wc);

  return CreateWindowExW(
      0,
      kWindowClassName,
      L"SHRI BALAJI \u2014 Challan & Billing Software",
      WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
      CW_USEDEFAULT,
      CW_USEDEFAULT,
      1366,
      840,
      nullptr,
      nullptr,
      hInstance,
      nullptr);
}

}  // namespace

int APIENTRY wWinMain(HINSTANCE hInstance,
                      HINSTANCE hPrevInstance,
                      LPWSTR lpCmdLine,
                      int nCmdShow) {
  UNREFERENCED_PARAMETER(hPrevInstance);
  UNREFERENCED_PARAMETER(lpCmdLine);

  CefMainArgs mainArgs(hInstance);
  CefRefPtr<BillingApp> app = new BillingApp();

  // Handle CEF sub-processes (renderer, GPU, utility)
  int exitCode = CefExecuteProcess(mainArgs, app, nullptr);
  if (exitCode >= 0) {
    return exitCode;
  }

  // Browser process: ensure local Express + SQLite backend is running
  BackendLauncher backendLauncher;
  const int port = 4000;
  backendLauncher.EnsureBackendRunning(port);

  CefSettings settings;
  settings.no_sandbox = true;
  settings.multi_threaded_message_loop = false;

  wchar_t localAppData[MAX_PATH]{};
  if (GetEnvironmentVariableW(L"LOCALAPPDATA", localAppData, MAX_PATH) > 0) {
    std::wstring cachePath = std::wstring(localAppData) + L"\\ShriBalajiBilling\\cef_cache";
    CefString(&settings.cache_path).FromWString(cachePath);
  }

  if (!CefInitialize(mainArgs, settings, app, nullptr)) {
    MessageBoxW(nullptr, L"Failed to initialize CEF runtime.", L"SHRI BALAJI Billing", MB_ICONERROR);
    return 1;
  }

  HWND hwnd = CreateHostWindow(hInstance);
  if (!hwnd) {
    CefShutdown();
    return 1;
  }

  ShowWindow(hwnd, nCmdShow);
  UpdateWindow(hwnd);

  RECT clientRect{};
  GetClientRect(hwnd, &clientRect);

  CefWindowInfo windowInfo;
  CefRect cefRect(0, 0, clientRect.right - clientRect.left, clientRect.bottom - clientRect.top);
  windowInfo.SetAsChild(hwnd, cefRect);

  CefBrowserSettings browserSettings;
  CefRefPtr<BillingHandler> handler = new BillingHandler(hwnd);

  // If Vite dev server flag --dev is passed, load :5173; otherwise load embedded server on :4000
  CefRefPtr<CefCommandLine> cmdLine = CefCommandLine::GetGlobalCommandLine();
  std::string startUrl = cmdLine->HasSwitch("dev")
                             ? "http://localhost:5173"
                             : "http://127.0.0.1:4000";

  CefBrowserHost::CreateBrowser(windowInfo, handler, startUrl, browserSettings, nullptr, nullptr);

  CefRunMessageLoop();

  CefShutdown();
  backendLauncher.Stop();
  return 0;
}
