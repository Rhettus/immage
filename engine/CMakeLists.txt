# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

include_directories(${DARKTABLE_BINDIR})

find_package(PkgConfig REQUIRED)
find_package(JPEG REQUIRED)
find_package(ZLIB REQUIRED)
pkg_check_modules(JSON_GLIB REQUIRED json-glib-1.0)

add_executable(darktable-engine main.c session.c match.c masks.c liquify.c library.c export.c ai.c facemask.c clip.c faces.c subject.c device.c looks.c film.c upright.c hdrmerge.c print.c strip.cc dng.c lenses.cc wb.c files.c drives.c cmapping.c checker.c roundtrip_test.c lama_remove.c lama_baseline.c removal_finish.c removals.c ort_lama.c recipe.cc enhance.c)

# Keep the compatibility repair buildable before moving the darktable pin.
file(STRINGS "${CMAKE_SOURCE_DIR}/src/develop/blend.h" IMMAGE_STYLE_BLEND_READER
     REGEX "^gboolean dt_develop_blend_params_read\\(")
if(IMMAGE_STYLE_BLEND_READER)
  target_compile_definitions(darktable-engine PRIVATE IMMAGE_STYLE_BLEND_READER)
endif()

file(STRINGS "${CMAKE_SOURCE_DIR}/src/develop/pixelpipe_hb.h" IMMAGE_PIPE_LINEAR_EXPOSURE
     REGEX "dt_dev_pixelpipe_linear_t linear;")
if(IMMAGE_PIPE_LINEAR_EXPOSURE)
  target_compile_definitions(darktable-engine PRIVATE IMMAGE_PIPE_LINEAR_EXPOSURE)
endif()

# strip.cc calls exiv2, darktable's own (src/CMakeLists.txt finds it), so
# the engine links it and the C++ runtime. dng.c uses darktable's libtiff.
set_target_properties(darktable-engine PROPERTIES LINKER_LANGUAGE CXX)

target_include_directories(darktable-engine PRIVATE ${JSON_GLIB_INCLUDE_DIRS})
target_link_directories(darktable-engine PRIVATE ${JSON_GLIB_LIBRARY_DIRS})
target_link_libraries(darktable-engine lib_darktable ${LensFun_LIBRARIES} ${JSON_GLIB_LIBRARIES} ${Exiv2_LIBRARIES} ${TIFF_LIBRARIES} ${JPEG_LIBRARIES} ZLIB::ZLIB)

# ort_lama.c uses the same ORT headers, library discovery and linked instance as
# darktable_ai. Linux remains lazy-loaded; Apple/Windows link transitively just
# like the pinned AI backend.
if(USE_AI)
  target_include_directories(darktable-engine PRIVATE ${ONNXRuntime_INCLUDE_DIRS})
  if(UNIX AND NOT APPLE)
    get_filename_component(_ORT_LIB_NAME "${ONNXRuntime_LIBRARIES}" NAME)
    target_compile_definitions(darktable-engine PRIVATE
      ORT_LAZY_LOAD=1
      ORT_LIBRARY_PATH="${_ORT_LIB_NAME}")
  else()
    target_link_libraries(darktable-engine onnxruntime::onnxruntime)
  endif()
endif()

# Panorama Merge (pano.cc) stitches with OpenCV's stitching module, which
# darktable does not link (src/CMakeLists.txt, DT_OPENCV4_MODULES): built
# when darktable found OpenCV 4 and app/scripts/build_opencv.sh built the
# module too.
option(IMMAGE_REQUIRE_PANO "Fail configuration if Panorama Merge is unavailable" OFF)
if(OpenCV_FOUND AND OpenCV_VERSION VERSION_GREATER_EQUAL 4 AND OpenCV_VERSION VERSION_LESS 5)
  find_package(OpenCV 4 QUIET COMPONENTS stitching)
endif()
if(TARGET opencv_stitching)
  target_sources(darktable-engine PRIVATE pano.cc)
  target_compile_definitions(darktable-engine PRIVATE HAVE_PANO)
  target_link_libraries(darktable-engine opencv_stitching)
  # LLVM's linker (CLANGARM64) has no --exclude-libs, and needs none: OpenCV
  # is built with hidden visibility, which Clang's objects pass on to it.
  if(MINGW AND NOT CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    # MinGW auto-exports symbols from static archives in libdarktable.dll.
    # The engine also links OpenCV for stitching; importing those symbols
    # from darktable first causes duplicate definitions when core is linked.
    foreach(module core imgproc features2d flann calib3d)
      if(TARGET opencv_${module})
        get_target_property(opencv_type opencv_${module} TYPE)
        if(opencv_type STREQUAL "STATIC_LIBRARY")
          target_link_options(lib_darktable PRIVATE
            "LINKER:--exclude-libs,$<TARGET_FILE_NAME:opencv_${module}>")
        endif()
      endif()
    endforeach()
  endif()
  message(STATUS "OpenCV stitching found: Panorama Merge enabled")
else()
  if(IMMAGE_REQUIRE_PANO)
    message(FATAL_ERROR "OpenCV stitching is required for this build. Check OpenCV_ROOT and OpenCV_STATIC.")
  endif()
  message(STATUS "OpenCV stitching not found: Panorama Merge disabled")
endif()

set_target_properties(darktable-engine
                      PROPERTIES
                      INSTALL_RPATH ${RPATH_ORIGIN}/${REL_BIN_TO_LIBDIR}
                      RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

# a console program: the app talks to it over stdin and stdout, and starts
# it without a window
if(WIN32)
  set_target_properties(darktable-engine PROPERTIES LINK_FLAGS "-mconsole")
endif()

install(TARGETS darktable-engine DESTINATION ${CMAKE_INSTALL_BINDIR} COMPONENT DTApplication)

# focused metadata and embedded-preview checks, built only when requested
add_executable(immage-thumbnail-check EXCLUDE_FROM_ALL
  "${CMAKE_CURRENT_SOURCE_DIR}/../verify/thumbnail-io.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/strip.cc")
target_link_libraries(immage-thumbnail-check lib_darktable ${Exiv2_LIBRARIES})
set_target_properties(immage-thumbnail-check PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

add_executable(immage-checkpoint-check EXCLUDE_FROM_ALL "${CMAKE_CURRENT_SOURCE_DIR}/../verify/checkpoint-cache.c")
target_link_libraries(immage-checkpoint-check lib_darktable)
set_target_properties(immage-checkpoint-check PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

# focused headless tests for the generative-remove native baseline slice
add_executable(immage-lama-baseline-check EXCLUDE_FROM_ALL
  "${CMAKE_CURRENT_SOURCE_DIR}/../verify/lama-baseline.c"
  "${CMAKE_CURRENT_SOURCE_DIR}/lama_baseline.c"
  "${CMAKE_CURRENT_SOURCE_DIR}/removal_finish.c")
target_include_directories(immage-lama-baseline-check PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}"
  $<TARGET_PROPERTY:darktable-engine,INCLUDE_DIRECTORIES>)
target_compile_definitions(immage-lama-baseline-check PRIVATE
  $<TARGET_PROPERTY:darktable-engine,COMPILE_DEFINITIONS>)
target_link_directories(immage-lama-baseline-check PRIVATE ${JSON_GLIB_LIBRARY_DIRS})
target_link_libraries(immage-lama-baseline-check PRIVATE
  lib_darktable ${LensFun_LIBRARIES} ${JSON_GLIB_LIBRARIES} ${Exiv2_LIBRARIES} ${TIFF_LIBRARIES} ${JPEG_LIBRARIES})
set_target_properties(immage-lama-baseline-check PROPERTIES
  LINKER_LANGUAGE CXX
  RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

# writes a raw mosaic as a DNG and reopens it, for verify/xtrans-dng.py
add_executable(immage-xtrans-dng-check EXCLUDE_FROM_ALL
  "${CMAKE_CURRENT_SOURCE_DIR}/../verify/xtrans-dng.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/strip.cc")
target_include_directories(immage-xtrans-dng-check PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}")
target_link_libraries(immage-xtrans-dng-check lib_darktable ${Exiv2_LIBRARIES})
set_target_properties(immage-xtrans-dng-check PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

# reads and writes a DNG's recipe for verify/enhance-recipe.py
add_executable(immage-recipe-check EXCLUDE_FROM_ALL
  "${CMAKE_CURRENT_SOURCE_DIR}/../verify/enhance-recipe.cc"
  "${CMAKE_CURRENT_SOURCE_DIR}/recipe.cc")
target_include_directories(immage-recipe-check PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}" ${JSON_GLIB_INCLUDE_DIRS})
target_link_directories(immage-recipe-check PRIVATE ${JSON_GLIB_LIBRARY_DIRS})
target_link_libraries(immage-recipe-check PRIVATE lib_darktable ${JSON_GLIB_LIBRARIES} ${Exiv2_LIBRARIES})
set_target_properties(immage-recipe-check PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})

if(IMMAGE_STYLE_BLEND_READER)
  get_target_property(IMMAGE_LOOK_CHECK_SOURCES darktable-engine SOURCES)
  list(REMOVE_ITEM IMMAGE_LOOK_CHECK_SOURCES main.c)
  add_executable(immage-look-check EXCLUDE_FROM_ALL
                 "${CMAKE_CURRENT_SOURCE_DIR}/../verify/look-compat.c" ${IMMAGE_LOOK_CHECK_SOURCES})
  target_include_directories(immage-look-check PRIVATE
                             $<TARGET_PROPERTY:darktable-engine,INCLUDE_DIRECTORIES>)
  target_compile_definitions(immage-look-check PRIVATE
                              $<TARGET_PROPERTY:darktable-engine,COMPILE_DEFINITIONS>)
  target_link_directories(immage-look-check PRIVATE ${JSON_GLIB_LIBRARY_DIRS})
  get_target_property(IMMAGE_LOOK_CHECK_LIBRARIES darktable-engine LINK_LIBRARIES)
  target_link_libraries(immage-look-check PRIVATE ${IMMAGE_LOOK_CHECK_LIBRARIES})
  set_target_properties(immage-look-check PROPERTIES LINKER_LANGUAGE CXX
                         RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})
endif()

# Immage's own darktable modules, plugins rather than a change to darktable:
# AI Denoise in place (aidenoise) and generative removals in place (airemove).
# built as darktable builds its modules (src/iop/CMakeLists.txt, add_iop),
# with darktable's introspection
foreach(_plugin aidenoise airemove)
  set(_src "${CMAKE_CURRENT_SOURCE_DIR}/${_plugin}/${_plugin}.c")
  set(_intro "${CMAKE_CURRENT_BINARY_DIR}/introspection_${_plugin}.c")
  add_custom_command(
    DEPENDS ${_src} ${CMAKE_SOURCE_DIR}/src/common/introspection.h ${CMAKE_SOURCE_DIR}/tools/introspection/ast.pm
    OUTPUT ${_intro}
    WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}/tools/introspection/
    COMMAND ${perl_BIN} ${CMAKE_SOURCE_DIR}/tools/introspection/parser.pl ${CMAKE_SOURCE_DIR}/src/ ${_src} ${_intro})
  set_source_files_properties(${_src} PROPERTIES LANGUAGE "")
  add_library(${_plugin} MODULE ${_intro} ${_src})
  target_include_directories(${_plugin} PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/${_plugin}" "${DARKTABLE_BINDIR}")
  target_compile_options(${_plugin} PRIVATE "SHELL:-include common/module_api.h" "SHELL:-include iop/iop_api.h")
  target_link_libraries(${_plugin} lib_darktable)
  # in a folder of its own: darktable stops at startup on a module in its
  # plugins folder that its order tables do not place, so the engine loads
  # these itself once darktable runs (session.c, session_plugin_load)
  set_target_properties(${_plugin} PROPERTIES
    LIBRARY_OUTPUT_DIRECTORY $<TARGET_FILE_DIR:rawprepare>/immage
    INSTALL_RPATH ${RPATH_ORIGIN}/../..)
  install(TARGETS ${_plugin} DESTINATION ${CMAKE_INSTALL_LIBDIR}/darktable/plugins/immage COMPONENT DTApplication)
  add_dependencies(darktable-engine ${_plugin})
endforeach()

# calls ai_denoise_cfa on a raw and writes the result as a DNG, for
# verify/xtrans-denoise.py. the engine's own sources, with its main() renamed
if(USE_AI)
  get_target_property(IMMAGE_DENOISE_CHECK_SOURCES darktable-engine SOURCES)
  list(REMOVE_ITEM IMMAGE_DENOISE_CHECK_SOURCES main.c)
  add_library(immage-engine-nomain OBJECT EXCLUDE_FROM_ALL main.c)
  target_compile_definitions(immage-engine-nomain PRIVATE main=immage_engine_main)
  add_executable(immage-xtrans-denoise-check EXCLUDE_FROM_ALL
    "${CMAKE_CURRENT_SOURCE_DIR}/../verify/xtrans-denoise.c"
    $<TARGET_OBJECTS:immage-engine-nomain> ${IMMAGE_DENOISE_CHECK_SOURCES})
  get_target_property(IMMAGE_DENOISE_CHECK_LIBRARIES darktable-engine LINK_LIBRARIES)
  foreach(target immage-engine-nomain immage-xtrans-denoise-check)
    target_include_directories(${target} PRIVATE
      "${CMAKE_CURRENT_SOURCE_DIR}" $<TARGET_PROPERTY:darktable-engine,INCLUDE_DIRECTORIES>)
    target_compile_definitions(${target} PRIVATE $<TARGET_PROPERTY:darktable-engine,COMPILE_DEFINITIONS>)
    target_link_libraries(${target} PRIVATE ${IMMAGE_DENOISE_CHECK_LIBRARIES})
  endforeach()
  target_link_directories(immage-xtrans-denoise-check PRIVATE ${JSON_GLIB_LIBRARY_DIRS})
  set_target_properties(immage-xtrans-denoise-check PROPERTIES LINKER_LANGUAGE CXX
                        RUNTIME_OUTPUT_DIRECTORY ${DARKTABLE_BINDIR})
endif()
