cmake_minimum_required(VERSION 3.22.1)
project("whisper_escronet" LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(WHISPER_SRC ${CMAKE_SOURCE_DIR}/whisper.cpp)

# Read version string from whisper.cpp's own CMakeLists
file(READ "${WHISPER_SRC}/CMakeLists.txt" _WHISPER_CMAKE)
string(REGEX MATCH "project\\(\"whisper\\.cpp\" VERSION ([0-9]+\\.[0-9]+\\.[0-9]+)\\)" _ "${_WHISPER_CMAKE}")
set(WHISPER_VERSION "${CMAKE_MATCH_1}")
message(STATUS "whisper.cpp version: ${WHISPER_VERSION}")

# Force all ggml sub-libraries (ggml-base, ggml-cpu, ggml-alloc, etc.) to build as
# STATIC and link into whisper_jni.so. This avoids a runtime crash where libggml-cpu.so
# is loaded as a separate shared lib and its backend registration fails on x86_64.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

# Disable -march=native — under NDK cross-compilation this uses BUILD MACHINE features
# (e.g. AVX-512 on the dev box) but runs on the device/emulator which may not have them.
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)

# Always optimise inference code, even in debug APKs. AGP builds native code with
# CMAKE_BUILD_TYPE=Debug (-O0) for debug variants, which makes whisper.cpp 10-50x slower:
# a 6 s clip took >2 min on a Snapdragon 636. Must come before ggml is added below.
add_compile_options(-O3 -DNDEBUG)

include(FetchContent)
FetchContent_Declare(ggml SOURCE_DIR ${WHISPER_SRC}/ggml)
FetchContent_MakeAvailable(ggml)

find_library(LOG_LIB log)

add_library(whisper_jni SHARED
    ${WHISPER_SRC}/src/whisper.cpp
    whisper_jni.cpp
)

target_compile_definitions(whisper_jni PUBLIC  GGML_USE_CPU)
target_compile_definitions(whisper_jni PRIVATE WHISPER_VERSION="${WHISPER_VERSION}")

target_include_directories(whisper_jni PRIVATE
    ${WHISPER_SRC}/include
    ${WHISPER_SRC}/src
    ${WHISPER_SRC}/ggml/include
    ${WHISPER_SRC}/ggml/src
    ${WHISPER_SRC}/ggml/src/ggml-cpu
)

# arm64-v8a: baseline ARMv8.0 (NEON is always present). Do NOT add -march=armv8.2-a+fp16
# (as the whisper.android example does): many supported phones are ARMv8.0 — e.g. Snapdragon
# 625/636/660 (Cortex-A53/A73) report no fphp/asimdhp — and fp16 instructions SIGILL there.
# A faster fp16 build would need runtime CPU dispatch (GGML_CPU_ALL_VARIANTS + dynamic
# backends), which we avoid because of the static-link setup above.
# armeabi-v7a: NEON-VFPv4. x86_64 (emulator): no special flags — scalar fallback only.
if(${ANDROID_ABI} STREQUAL "armeabi-v7a")
    target_compile_options(whisper_jni PRIVATE -mfpu=neon-vfpv4)
    target_compile_options(ggml        PRIVATE -mfpu=neon-vfpv4)
endif()

target_link_libraries(whisper_jni ${LOG_LIB} android ggml)
