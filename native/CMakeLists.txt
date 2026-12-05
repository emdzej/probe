cmake_minimum_required(VERSION 3.20)

# PROBE native: the single, canonical C source tree for the BEST/2 (ediabas) and IPO (inpa) VMs.
# Every target builds from here: POSIX, OS-9 (platform/os9), ESP-IDF (component dir = native/ediabas),
# WASM (platform/wasm, planned) and Apple (SwiftPM C target pointing at these sources).
# There must be no second copy of this code anywhere; consumers point at this directory.
project(probe-native C)

enable_testing()
add_subdirectory(ediabas)
add_subdirectory(inpa)
