#pragma once

#include <string>
#include <windows.h>

class BackendLauncher {
 public:
  BackendLauncher() = default;
  ~BackendLauncher();

  BackendLauncher(const BackendLauncher&) = delete;
  BackendLauncher& operator=(const BackendLauncher&) = delete;

  // Starts embedded Node/Express + SQLite backend if not already listening on port 4000.
  bool EnsureBackendRunning(int port = 4000);
  void Stop();

 private:
  static bool IsPortListening(int port);
  static std::wstring FindAppRoot();
  static std::string GenerateShutdownToken();
  static bool SendShutdownRequest(int port, const std::string& token);

  HANDLE jobHandle_ = nullptr;
  HANDLE processHandle_ = nullptr;
  int port_ = 4000;
  std::string shutdownToken_;
};
