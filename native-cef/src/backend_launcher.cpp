#include "backend_launcher.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <filesystem>
#include <iomanip>
#include <random>
#include <sstream>
#include <vector>

namespace fs = std::filesystem;

BackendLauncher::~BackendLauncher() {
  Stop();
}

std::string BackendLauncher::GenerateShutdownToken() {
  std::random_device rd;
  std::ostringstream oss;
  oss << std::hex << std::setfill('0');
  for (int i = 0; i < 8; ++i) {
    oss << std::setw(8) << rd();
  }
  return oss.str();
}

bool BackendLauncher::SendShutdownRequest(int port, const std::string& token) {
  if (token.empty()) return false;

  WSADATA wsa{};
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;

  SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) {
    WSACleanup();
    return false;
  }

  DWORD timeoutMs = 2000;
  setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeoutMs), sizeof(timeoutMs));
  setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&timeoutMs), sizeof(timeoutMs));

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<u_short>(port));
  inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

  bool sent = false;
  if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
    std::ostringstream req;
    req << "POST /api/internal/shutdown HTTP/1.1\r\n"
        << "Host: 127.0.0.1:" << port << "\r\n"
        << "X-Internal-Shutdown-Token: " << token << "\r\n"
        << "Content-Length: 0\r\n"
        << "Connection: close\r\n\r\n";
    const std::string reqStr = req.str();
    int totalSent = 0;
    const int len = static_cast<int>(reqStr.size());
    while (totalSent < len) {
      int n = send(sock, reqStr.data() + totalSent, len - totalSent, 0);
      if (n <= 0) break;
      totalSent += n;
    }
    sent = (totalSent == len);
    if (sent) {
      char buf[256];
      recv(sock, buf, sizeof(buf), 0);
    }
  }

  closesocket(sock);
  WSACleanup();
  return sent;
}

bool BackendLauncher::IsPortListening(int port) {
  WSADATA wsa{};
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;

  SOCKET sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) {
    WSACleanup();
    return false;
  }

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<u_short>(port));
  inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

  bool connected = (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
  closesocket(sock);
  WSACleanup();
  return connected;
}

std::wstring BackendLauncher::FindAppRoot() {
  wchar_t exePath[MAX_PATH]{};
  GetModuleFileNameW(nullptr, exePath, MAX_PATH);
  fs::path p = fs::path(exePath).parent_path();

  // Walk upward (supports running from native-cef/build/Release or packaged app folder)
  for (int i = 0; i < 6; ++i) {
    if (fs::exists(p / L"backend" / L"dist" / L"index.js")) {
      return p.wstring();
    }
    if (!p.has_parent_path()) break;
    p = p.parent_path();
  }
  return {};
}

bool BackendLauncher::EnsureBackendRunning(int port) {
  port_ = port;
  if (IsPortListening(port)) {
    return true;  // External dev backend already running
  }

  shutdownToken_ = GenerateShutdownToken();

  std::wstring root = FindAppRoot();
  if (root.empty()) {
    return false;
  }

  fs::path rootPath(root);
  fs::path backendEntry = rootPath / L"backend" / L"dist" / L"index.js";
  fs::path frontendDist = rootPath / L"frontend" / L"dist";

  // Store live SQLite DB in %LOCALAPPDATA%\ShriBalajiBilling\balaji-billing.db
  wchar_t localAppData[MAX_PATH]{};
  SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, 0, localAppData);
  fs::path dataDir = fs::path(localAppData) / L"ShriBalajiBilling";
  std::error_code ec;
  fs::create_directories(dataDir, ec);
  fs::path liveDb = dataDir / L"balaji-billing.db";

  // Create Win32 Job Object so backend terminates automatically when host exits
  jobHandle_ = CreateJobObjectW(nullptr, nullptr);
  if (jobHandle_) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(jobHandle_, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
  }

  std::wstring wToken(shutdownToken_.begin(), shutdownToken_.end());
  SetEnvironmentVariableW(L"PORT", std::to_wstring(port).c_str());
  SetEnvironmentVariableW(L"HOST", L"127.0.0.1");
  SetEnvironmentVariableW(L"INTERNAL_SHUTDOWN_TOKEN", wToken.c_str());
  SetEnvironmentVariableW(L"FRONTEND_DIST_DIR", frontendDist.wstring().c_str());
  SetEnvironmentVariableW(L"DATABASE_URL", (L"file:" + liveDb.wstring()).c_str());

  // Prefer bundled node.exe next to app, fallback to system PATH node.exe
  fs::path bundledNode = rootPath / L"node.exe";
  std::wstring nodeExe = fs::exists(bundledNode) ? bundledNode.wstring() : L"node.exe";
  std::wstring cmdLine = L"\"" + nodeExe + L"\" \"" + backendEntry.wstring() + L"\"";

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  PROCESS_INFORMATION pi{};

  std::vector<wchar_t> cmdBuf(cmdLine.begin(), cmdLine.end());
  cmdBuf.push_back(L'\0');

  BOOL created = CreateProcessW(
      nullptr,
      cmdBuf.data(),
      nullptr,
      nullptr,
      FALSE,
      CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB,
      nullptr,
      (rootPath / L"backend").wstring().c_str(),
      &si,
      &pi);

  if (!created) {
    // Retry without CREATE_BREAKAWAY_FROM_JOB if nested in another job
    created = CreateProcessW(
        nullptr,
        cmdBuf.data(),
        nullptr,
        nullptr,
        FALSE,
        CREATE_NO_WINDOW,
        nullptr,
        (rootPath / L"backend").wstring().c_str(),
        &si,
        &pi);
  }

  if (!created) {
    return false;
  }

  if (jobHandle_) {
    AssignProcessToJobObject(jobHandle_, pi.hProcess);
  }
  CloseHandle(pi.hThread);
  processHandle_ = pi.hProcess;

  for (int i = 0; i < 40; ++i) {
    if (IsPortListening(port)) return true;
    Sleep(150);
  }
  return IsPortListening(port);
}

void BackendLauncher::Stop() {
  if (processHandle_) {
    bool exitedGracefully = false;
    if (!shutdownToken_.empty() && SendShutdownRequest(port_, shutdownToken_)) {
      exitedGracefully = (WaitForSingleObject(processHandle_, 5000) == WAIT_OBJECT_0);
    }
    if (!exitedGracefully) {
      TerminateProcess(processHandle_, 0);
    }
    CloseHandle(processHandle_);
    processHandle_ = nullptr;
  }
  shutdownToken_.clear();
  if (jobHandle_) {
    CloseHandle(jobHandle_);
    jobHandle_ = nullptr;
  }
}
