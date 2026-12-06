cmake_minimum_required(VERSION 3.20)

# PROBE native: builds the two C VMs from their canonical repos, checked out here as git submodules
# (native/ediabas = ediabasx-embedded, native/inpa = inpax-embedded). Change C code there, never here.
# `git submodule update --init` after cloning probe.
project(probe-native C)

enable_testing()
add_subdirectory(ediabas)
# inpax's probe_inpa handle shares probe/status.h and probe/results.h with ediabasx-embedded.
set(EDIABASX_DIR "${CMAKE_CURRENT_SOURCE_DIR}/ediabas" CACHE PATH "ediabasx-embedded checkout" FORCE)
add_subdirectory(inpa)

# Both VMs through the probe_* API (the cross-VM test needs both libraries).
add_executable(test_probe_inpa test/test_probe_inpa.c)
target_link_libraries(test_probe_inpa ediabasx inpax)
add_test(NAME probe_inpa_lane COMMAND test_probe_inpa)
