cmake_minimum_required(VERSION 3.16)
project(hghub_remote LANGUAGES C CXX)

set(REMOTE_ASR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../src-tauri/remote-ios/platform/Sources/RemoteAsr")
add_library(hghub_remote SHARED remote.cpp signing.cpp speech.cpp "${REMOTE_ASR}/RemoteAsr.c")
target_compile_features(hghub_remote PRIVATE cxx_std_17)
target_include_directories(hghub_remote PRIVATE "${REMOTE_ASR}/include" "${CMAKE_CURRENT_SOURCE_DIR}/lib/include")
target_link_libraries(hghub_remote PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/lib/libhghub_remote_harmony.a"
    "${CMAKE_CURRENT_SOURCE_DIR}/../../../libs/arm64-v8a/libsherpa-onnx-c-api.so"
    "${CMAKE_CURRENT_SOURCE_DIR}/../../../libs/arm64-v8a/libonnxruntime.so"
    ace_napi.z huks_ndk.z rawfile.z)
