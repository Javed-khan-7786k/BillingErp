#include "billing_app.h"

#include "include/wrapper/cef_helpers.h"

namespace {

class NativeBridgeV8Handler : public CefV8Handler {
 public:
  NativeBridgeV8Handler(BillingApp* app, CefRefPtr<CefFrame> frame)
      : app_(app), frame_(frame) {}

  bool Execute(const CefString& name,
               CefRefPtr<CefV8Value> object,
               const CefV8ValueList& arguments,
               CefRefPtr<CefV8Value>& retval,
               CefString& exception) override {
    CefRefPtr<CefV8Context> context = CefV8Context::GetCurrentContext();
    if (!context || !frame_) {
      exception = "Invalid V8 context";
      return true;
    }

    CefRefPtr<CefV8Value> deferred;
    CefRefPtr<CefV8Exception> evalException;
    const std::string helperScript =
        "(function(){var r,j;var p=new Promise(function(res,rej){r=res;j=rej;});return{p:p,r:r,j:j};})()";
    if (!context->Eval(helperScript, "", 0, deferred, evalException) || !deferred || !deferred->IsObject()) {
      exception = "Failed to allocate Promise";
      return true;
    }

    CefRefPtr<CefV8Value> promise = deferred->GetValue("p");
    CefRefPtr<CefV8Value> resolveFn = deferred->GetValue("r");
    CefRefPtr<CefV8Value> rejectFn = deferred->GetValue("j");

    int requestId = app_->RegisterPendingCall(context, resolveFn, rejectFn);

    CefRefPtr<CefProcessMessage> msg = CefProcessMessage::Create("balaji:rpc");
    CefRefPtr<CefListValue> args = msg->GetArgumentList();
    args->SetInt(0, requestId);
    args->SetString(1, name);

    if (name == "printRawEscp") {
      if (arguments.size() < 2 || !arguments[0]->IsString() || !arguments[1]->IsString()) {
        exception = "printRawEscp(printerName, base64Data) expects two strings";
        return true;
      }
      args->SetString(2, arguments[0]->GetStringValue());
      args->SetString(3, arguments[1]->GetStringValue());
    }

    frame_->SendProcessMessage(PID_BROWSER, msg);
    retval = promise;
    return true;
  }

 private:
  BillingApp* app_;
  CefRefPtr<CefFrame> frame_;

  IMPLEMENT_REFCOUNTING(NativeBridgeV8Handler);
};

}  // namespace

int BillingApp::RegisterPendingCall(CefRefPtr<CefV8Context> context,
                                    CefRefPtr<CefV8Value> resolveFunc,
                                    CefRefPtr<CefV8Value> rejectFunc) {
  int id = nextRequestId_++;
  pendingCalls_[id] = PendingV8Call{context, resolveFunc, rejectFunc};
  return id;
}

void BillingApp::OnContextCreated(CefRefPtr<CefBrowser> browser,
                                  CefRefPtr<CefFrame> frame,
                                  CefRefPtr<CefV8Context> context) {
  CEF_REQUIRE_RENDERER_THREAD();

  CefRefPtr<CefV8Value> global = context->GetGlobal();
  CefRefPtr<CefV8Value> bridge = CefV8Value::CreateObject(nullptr, nullptr);
  bridge->SetValue("isNativeHost", CefV8Value::CreateBool(true), V8_PROPERTY_ATTRIBUTE_READONLY);

  CefRefPtr<CefV8Handler> handler = new NativeBridgeV8Handler(this, frame);
  bridge->SetValue("listPrinters",
                   CefV8Value::CreateFunction("listPrinters", handler),
                   V8_PROPERTY_ATTRIBUTE_READONLY);
  bridge->SetValue("printRawEscp",
                   CefV8Value::CreateFunction("printRawEscp", handler),
                   V8_PROPERTY_ATTRIBUTE_READONLY);
  bridge->SetValue("printCurrentWindow",
                   CefV8Value::CreateFunction("printCurrentWindow", handler),
                   V8_PROPERTY_ATTRIBUTE_READONLY);

  global->SetValue("balajiNative", bridge, V8_PROPERTY_ATTRIBUTE_READONLY);
}

void BillingApp::OnContextReleased(CefRefPtr<CefBrowser> browser,
                                   CefRefPtr<CefFrame> frame,
                                   CefRefPtr<CefV8Context> context) {
  CEF_REQUIRE_RENDERER_THREAD();
  for (auto it = pendingCalls_.begin(); it != pendingCalls_.end();) {
    if (it->second.context->IsSame(context)) {
      it = pendingCalls_.erase(it);
    } else {
      ++it;
    }
  }
}

bool BillingApp::OnProcessMessageReceived(CefRefPtr<CefBrowser> browser,
                                          CefRefPtr<CefFrame> frame,
                                          CefProcessId source_process,
                                          CefRefPtr<CefProcessMessage> message) {
  CEF_REQUIRE_RENDERER_THREAD();

  if (message->GetName() != "balaji:rpc_result") {
    return false;
  }

  CefRefPtr<CefListValue> args = message->GetArgumentList();
  int requestId = args->GetInt(0);
  bool ok = args->GetBool(1);
  std::string payload = args->GetString(2).ToString();

  auto it = pendingCalls_.find(requestId);
  if (it == pendingCalls_.end()) {
    return true;
  }

  PendingV8Call call = std::move(it->second);
  pendingCalls_.erase(it);

  if (call.context->Enter()) {
    if (ok) {
      CefRefPtr<CefV8Value> jsonObj = call.context->GetGlobal()->GetValue("JSON");
      CefRefPtr<CefV8Value> parseFn = jsonObj ? jsonObj->GetValue("parse") : nullptr;
      CefRefPtr<CefV8Value> parsed;
      if (parseFn && parseFn->IsFunction()) {
        parsed = parseFn->ExecuteFunction(jsonObj, {CefV8Value::CreateString(payload)});
      }
      if (!parsed) {
        parsed = CefV8Value::CreateString(payload);
      }
      call.resolveFunc->ExecuteFunction(nullptr, {parsed});
    } else {
      call.rejectFunc->ExecuteFunction(nullptr, {CefV8Value::CreateString(payload)});
    }
    call.context->Exit();
  }

  return true;
}
