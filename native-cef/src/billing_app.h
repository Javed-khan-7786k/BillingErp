#pragma once

#include <map>
#include "include/cef_app.h"

struct PendingV8Call {
  CefRefPtr<CefV8Context> context;
  CefRefPtr<CefV8Value> resolveFunc;
  CefRefPtr<CefV8Value> rejectFunc;
};

class BillingApp : public CefApp,
                   public CefBrowserProcessHandler,
                   public CefRenderProcessHandler {
 public:
  BillingApp() = default;

  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }
  CefRefPtr<CefRenderProcessHandler> GetRenderProcessHandler() override { return this; }

  // CefRenderProcessHandler
  void OnContextCreated(CefRefPtr<CefBrowser> browser,
                        CefRefPtr<CefFrame> frame,
                        CefRefPtr<CefV8Context> context) override;
  void OnContextReleased(CefRefPtr<CefBrowser> browser,
                         CefRefPtr<CefFrame> frame,
                         CefRefPtr<CefV8Context> context) override;
  bool OnProcessMessageReceived(CefRefPtr<CefBrowser> browser,
                                CefRefPtr<CefFrame> frame,
                                CefProcessId source_process,
                                CefRefPtr<CefProcessMessage> message) override;

  int RegisterPendingCall(CefRefPtr<CefV8Context> context,
                          CefRefPtr<CefV8Value> resolveFunc,
                          CefRefPtr<CefV8Value> rejectFunc);

 private:
  int nextRequestId_ = 1;
  std::map<int, PendingV8Call> pendingCalls_;

  IMPLEMENT_REFCOUNTING(BillingApp);
};
