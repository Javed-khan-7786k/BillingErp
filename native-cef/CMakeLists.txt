cmake_minimum_required(VERSION 3.21)
project(ShriBalajiBilling LANGUAGES CXX RC)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT WIN32)
  message(FATAL_ERROR "native-cef targets Windows Win32 + CEF.")
endif()

# Point CEF_ROOT to extracted CEF binary distribution (run `npm run cef:fetch` first)
set(CEF_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/third_party/cef" CACHE PATH "Path to CEF binary distribution")
if(NOT EXISTS "${CEF_ROOT}/CMakeLists.txt")
  message(FATAL_ERROR "CEF binary distribution not found at ${CEF_ROOT}. Run `npm run cef:fetch` first.")
endif()

set(CMAKE_MODULE_PATH ${CMAKE_MODULE_PATH} "${CEF_ROOT}/cmake")
find_package(CEF REQUIRED)

# Build libcef_dll_wrapper using dynamic CRT (/MD) matching modern MSVC defaults
set(CEF_RUNTIME_LIBRARY_FLAG "/MD" CACHE STRING "" FORCE)
add_subdirectory("${CEF_ROOT}/libcef_dll" libcef_dll_wrapper)

set(APP_SOURCES
  src/main_win.cpp
  src/billing_app.h
  src/billing_app.cpp
  src/billing_handler.h
  src/billing_handler.cpp
  src/win32_printer.h
  src/win32_printer.cpp
  src/backend_launcher.h
  src/backend_launcher.cpp
  resources/app.rc
)

add_executable(ShriBalajiBilling WIN32 ${APP_SOURCES})
add_dependencies(ShriBalajiBilling libcef_dll_wrapper)

target_include_directories(ShriBalajiBilling PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/src"
  "${CEF_ROOT}"
)

target_compile_definitions(ShriBalajiBilling PRIVATE
  UNICODE
  _UNICODE
  NOMINMAX
  WIN32_LEAN_AND_MEAN
)

target_link_libraries(ShriBalajiBilling PRIVATE
  libcef_lib
  libcef_dll_wrapper
  winspool.lib
  crypt32.lib
  shlwapi.lib
  ws2_32.lib
  user32.lib
  gdi32.lib
)

# Attach Win32 Per-Monitor DPI manifest
set_target_properties(ShriBalajiBilling PROPERTIES
  VS_DPI_AWARENESS "PerMonitor"
)
add_custom_command(TARGET ShriBalajiBilling POST_BUILD
  COMMAND mt.exe -nologo -manifest "${CMAKE_CURRENT_SOURCE_DIR}/resources/app.manifest" -outputresource:"$<TARGET_FILE:ShriBalajiBilling>"\;1
  COMMENT "Embedding Win32 DPI manifest"
)

# Copy CEF runtime binaries and resources alongside executable
COPY_FILES(ShriBalajiBilling "${CEF_BINARY_FILES}" "${CEF_BINARY_DIR}" "$<TARGET_FILE_DIR:ShriBalajiBilling>")
COPY_FILES(ShriBalajiBilling "${CEF_RESOURCE_FILES}" "${CEF_RESOURCE_DIR}" "$<TARGET_FILE_DIR:ShriBalajiBilling>")
