#include "billing_handler.h"

#include <sstream>
#include "include/base/cef_callback.h"
#include "include/cef_app.h"
#include "include/wrapper/cef_closure_task.h"
#include "include/wrapper/cef_helpers.h"
#include "win32_printer.h"

namespace {

BillingHandler* g_instance = nullptr;

std::string EscapeJsonString(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char c : input) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

}  // namespace

BillingHandler::BillingHandler(HWND parentHwnd) : parentHwnd_(parentHwnd) {
  g_instance = this;
}

BillingHandler* BillingHandler::GetInstance() {
  return g_instance;
}

bool BillingHandler::OnProcessMessageReceived(
    CefRefPtr<CefBrowser> browser,
    CefRefPtr<CefFrame> frame,
    CefProcessId source_process,
    CefRefPtr<CefProcessMessage> message) {
  CEF_REQUIRE_UI_THREAD();

  if (message->GetName() != "balaji:rpc") {
    return false;
  }

  CefRefPtr<CefListValue> args = message->GetArgumentList();
  int requestId = args->GetInt(0);
  std::string method = args->GetString(1).ToString();

  CefRefPtr<CefProcessMessage> reply = CefProcessMessage::Create("balaji:rpc_result");
  CefRefPtr<CefListValue> replyArgs = reply->GetArgumentList();
  replyArgs->SetInt(0, requestId);

  if (method == "listPrinters") {
    auto printers = ListWindowsPrinters();
    std::ostringstream json;
    json << "[";
    for (size_t i = 0; i < printers.size(); ++i) {
      if (i > 0) json << ",";
      json << "{\"name\":\"" << EscapeJsonString(WideToUtf8(printers[i].name)) << "\","
           << "\"displayName\":\"" << EscapeJsonString(WideToUtf8(printers[i].displayName)) << "\","
           << "\"isDefault\":" << (printers[i].isDefault ? "true" : "false") << "}";
    }
    json << "]";
    replyArgs->SetBool(1, true);
    replyArgs->SetString(2, json.str());
  } else if (method == "printRawEscp") {
    std::wstring printerName = args->GetString(2).ToWString();
    std::string base64Data = args->GetString(3).ToString();
    std::string err;
    bool ok = SendRawEscpBase64ToPrinter(printerName, base64Data, err);
    if (ok) {
      replyArgs->SetBool(1, true);
      replyArgs->SetString(2, "{\"ok\":true}");
    } else {
      replyArgs->SetBool(1, true);
      replyArgs->SetString(2, "{\"ok\":false,\"error\":\"" + EscapeJsonString(err) + "\"}");
    }
  } else if (method == "printCurrentWindow") {
    browser->GetHost()->Print();
    replyArgs->SetBool(1, true);
    replyArgs->SetString(2, "{\"ok\":true}");
  } else {
    replyArgs->SetBool(1, false);
    replyArgs->SetString(2, "Unknown native RPC method: " + method);
  }

  frame->SendProcessMessage(PID_RENDERER, reply);
  return true;
}

void BillingHandler::OnTitleChange(CefRefPtr<CefBrowser> browser, const CefString& title) {
  CEF_REQUIRE_UI_THREAD();
  if (parentHwnd_) {
    SetWindowTextW(parentHwnd_, title.ToWString().c_str());
  }
}

void BillingHandler::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  browserList_.push_back(browser);
  if (parentHwnd_) {
    RECT rc{};
    GetClientRect(parentHwnd_, &rc);
    ResizeBrowser(rc.right - rc.left, rc.bottom - rc.top);
  }
}

bool BillingHandler::DoClose(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  if (browserList_.size() == 1) {
    isClosing_ = true;
  }
  return false;
}

void BillingHandler::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  CEF_REQUIRE_UI_THREAD();
  for (auto it = browserList_.begin(); it != browserList_.end(); ++it) {
    if ((*it)->IsSame(browser)) {
      browserList_.erase(it);
      break;
    }
  }
  if (browserList_.empty()) {
    CefQuitMessageLoop();
  }
}

void BillingHandler::OnLoadError(CefRefPtr<CefBrowser> browser,
                                 CefRefPtr<CefFrame> frame,
                                 ErrorCode errorCode,
                                 const CefString& errorText,
                                 const CefString& failedUrl) {
  CEF_REQUIRE_UI_THREAD();
  if (errorCode == ERR_ABORTED) return;

  std::ostringstream ss;
  ss << "<html><body style='font-family:sans-serif;padding:40px;background:#0f172a;color:#f8fafc;'>"
     << "<h2>Unable to connect to local Billing Server</h2>"
     << "<p>URL: " << failedUrl.ToString() << "</p>"
     << "<p>Error: " << errorText.ToString() << " (" << errorCode << ")</p>"
     << "<p>Ensure Node.js and <code>backend/dist/index.js</code> are built and available.</p>"
     << "</body></html>";

  frame->LoadURL("data:text/html;charset=utf-8," + ss.str());
}

bool BillingHandler::OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                                   const CefKeyEvent& event,
                                   CefEventHandle os_event,
                                   bool* is_keyboard_shortcut) {
  if (event.type == KEYEVENT_RAWKEYDOWN && event.windows_key_code == VK_F12) {
    CefWindowInfo devToolsInfo;
    devToolsInfo.SetAsPopup(parentHwnd_, L"DevTools");
    browser->GetHost()->ShowDevTools(devToolsInfo, this, CefBrowserSettings(), CefPoint());
    return true;
  }
  return false;
}

void BillingHandler::CloseAllBrowsers(bool forceClose) {
  if (!CefCurrentlyOn(TID_UI)) {
    CefPostTask(TID_UI, base::BindOnce(&BillingHandler::CloseAllBrowsers, this, forceClose));
    return;
  }
  for (auto& b : browserList_) {
    b->GetHost()->CloseBrowser(forceClose);
  }
}

void BillingHandler::ResizeBrowser(int width, int height) {
  if (browserList_.empty()) return;
  HWND browserHwnd = browserList_.front()->GetHost()->GetWindowHandle();
  if (browserHwnd) {
    MoveWindow(browserHwnd, 0, 0, width, height, TRUE);
  }
}

void BillingHandler::FocusBrowser() {
  if (browserList_.empty()) return;
  browserList_.front()->GetHost()->SetFocus(true);
}
