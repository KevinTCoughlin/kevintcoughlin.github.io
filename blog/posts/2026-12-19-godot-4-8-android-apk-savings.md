---
published: 2026-12-19T16:00:00Z
description: Two Godot 4.8 arm64 APKs are 32.5% and 42.5% smaller with brotli after gdslim. Safe flags and the profile split the engine saving.
tags:
  - android
  - gamedev
  - performance
---

# Where the bytes go in a Godot 4.8 Android APK

I measured two Godot 4.8 Compatibility games with [gdslim](https://github.com/KevinTCoughlin/gdslim):
[Salt Line](https://github.com/cascadiacollections/saltline) and racer. Each has a Rust GDExtension
and a Kotlin plugin, and each was exported for Android with Godot's Gradle build template. Against
the official template, Salt Line's slim arm64-v8a APK is 32.5% smaller with brotli and about 44%
smaller raw. Racer's is 42.5% and about 50%.

The rows are in
[benchmarks/README.md](https://github.com/KevinTCoughlin/gdslim/blob/main/benchmarks/README.md#android-with-a-gdextension),
measured on 2026-12-18. The benchmark is
[gdslim#45](https://github.com/KevinTCoughlin/gdslim/pull/45)
([`a78ff19`](https://github.com/KevinTCoughlin/gdslim/commit/a78ff191d7f17a7d3a4ab8a4d7cc683963023aae)).
The tables below are that day's update in
[gdslim#52](https://github.com/KevinTCoughlin/gdslim/pull/52) and
[gdslim#54](https://github.com/KevinTCoughlin/gdslim/pull/54).

## What was measured

Godot 4.8-stable, NDK 29.0.14206865, preset `safe`, arm64-v8a, debug-signed. Sizes are in MB
(10^6 bytes).

Godot's Gradle template stores native `.so` libraries uncompressed in the APK. Raw is the APK and
the installed size. `brotli -q 11` is the better guide to a download.

Official is Godot's export template. Baseline is that engine rebuilt with gdslim's `safe` flags and
no profile. Slim adds the project's build profile.

## The APKs

| Project  | Official raw | brotli | Baseline raw | brotli | Slim raw | brotli | Slim vs official (brotli) |
| -------- | -----------: | -----: | -----------: | -----: | -------: | -----: | ------------------------: |
| saltline |        85.02 |  24.72 |        68.82 |  21.88 |    47.42 |  16.70 |             32.5% smaller |
| racer    |        74.76 |  18.91 |        58.56 |  16.08 |    37.24 |  10.88 |             42.5% smaller |

Salt Line's brotli APK goes from 24.72 MB to 16.70 MB. Racer's goes from 18.91 MB to 10.88 MB.
Raw, those are 85.02 MB to 47.42 MB and 74.76 MB to 37.24 MB.

## The engine library

`lib/arm64-v8a/libgodot_android.so` is most of each APK. `build.json` splits each brotli saving
into toolchain and flags, the profile, and the rest.

| Project  | Official engine | Baseline engine | Slim engine | Saved (brotli) | Toolchain & flags | Profile |  Rest |
| -------- | --------------: | --------------: | ----------: | -------------: | ----------------: | ------: | ----: |
| saltline |           65.17 |           48.96 |       27.57 |           8.03 |              2.84 |    5.21 | -0.02 |
| racer    |           65.17 |           48.96 |       27.64 |           8.04 |              2.84 |    5.19 |  0.01 |

The official library is 65.17 MB in both APKs, and the baseline is 48.96 MB in both. Rebuilding
with the `safe` flags and no profile cuts it from 65.17 MB to 48.96 MB raw, 2.84 MB with brotli.
The profile then cuts another ~21.3 MB raw, ~5.2 MB brotli, to 27.57 MB for Salt Line and 27.64 MB
for racer. Rest is the part of the brotli saving outside the engine library: -0.02 MB and 0.01 MB.

## One option at a time

The next table is the engine library alone. The reference, everything on, is the baseline library:
48.96 MB raw and 12.93 MB brotli. Each row turns one option off against an empty profile:

```bash
go run ./internal/godotdata/gensavings -platform android
```

The figures are
[`savings_android.json`](https://github.com/KevinTCoughlin/gdslim/blob/04feb38a27627c837ce4fbbdefef92956834cddb/internal/godotdata/4.8/savings_android.json),
from [gdslim#52](https://github.com/KevinTCoughlin/gdslim/pull/52)
([`04feb38`](https://github.com/KevinTCoughlin/gdslim/commit/04feb38a27627c837ce4fbbdefef92956834cddb)).
The Web column is the same option on a Web template.

| Option                                         | Android raw (MB) | Android brotli (MB) | Web raw / brotli (MB) |
| ---------------------------------------------- | ---------------: | ------------------: | --------------------: |
| `disable_3d`                                   |             9.82 |                2.44 |           5.79 / 1.20 |
| `rendering_device`                             |             5.06 |                1.72 |             not built |
| `disable_physics_3d` (csg off)                 |             3.66 |                0.98 |           2.89 / 0.59 |
| `disable_2d`                                   |             3.00 |                0.60 |           1.72 / 0.28 |
| `disable_advanced_gui`                         |             2.67 |                0.61 |           1.53 / 0.33 |
| `disable_xr`                                   |             1.95 |                0.41 |           0.23 / 0.05 |
| `module_text_server_adv_enabled` (fallback on) |             1.83 |                0.61 |           1.57 / 0.45 |
| `module_openxr_enabled`                        |             1.57 |                0.33 |             not built |
| `module_jolt_physics_enabled`                  |             1.24 |                0.40 |           1.35 / 0.28 |
| `module_raycast_enabled`                       |             1.05 |                0.27 |             not built |
| `opengl3`                                      |             0.79 |                0.26 |          not measured |
| `forward_plus_renderer`                        |             0.77 |                0.40 |             not built |
| `forward_mobile_renderer`                      |             0.18 |                0.08 |             not built |
| `module_camera_enabled`                        |             0.02 |                0.01 |             not built |

`accesskit`, `sdl`, `wayland`, `x11`, `pulseaudio`, `alsa`, `d3d12` and `metal` measured 0 MB on
Android. Those options are desktop-only.

## Two options the compiler still needs

[gdslim#53](https://github.com/KevinTCoughlin/gdslim/pull/53)
([`a9e83c6`](https://github.com/KevinTCoughlin/gdslim/commit/a9e83c60b431bf4aecc0217961ac7b0748ad4f58))
keeps a small
[`option_needs.json`](https://github.com/KevinTCoughlin/gdslim/blob/a9e83c60b431bf4aecc0217961ac7b0748ad4f58/internal/godotdata/4.8/option_needs.json)
so `gdslim analyze` keeps a build option Godot 4.8 does not compile without, and reports it under
`needed`.

Godot's `SConstruct` checks one direction: turning `vulkan` off without `rendering_device`, and
turning 3D physics off without 3D. It does not check the reverse. Two profiles that take the
reverse fail in the compiler.

### CSG without 3D physics

On Web and on Android, a `Node3D` scene that calls `GLTFDocument.new()` and names no physics class
keeps `gltf`, which keeps `csg`, while the profile sets `"disable_physics_3d": true`. The build
fails:

```
modules/csg/csg_shape.cpp:2693: error: use of undeclared identifier 'is_using_collision'
```

### RenderingDevice without Vulkan

On Android, a project that sets `rendering/rendering_device/driver` to `d3d12` with
`fallback_to_vulkan=false` leaves `rendering_device` on and turns `"vulkan": false`. The build
fails after 5 s:

```
platform/android/display_server_android.cpp:883: error: use of undeclared identifier 'free_vulkan_global_context'
```

## What I would repeat

- **Separate the flags from the profile.** The `safe` flags, with no profile, take
  `libgodot_android.so` from 65.17 MB to 48.96 MB raw, 2.84 MB with brotli. The profile takes
  another ~21.3 MB raw and ~5.2 MB brotli, down to ~27.6 MB raw.
- **Count raw and brotli separately.** The `.so` is stored uncompressed, so raw is the APK and the
  install, and brotli is the download. Salt Line is 32.5% smaller on that download and about 44%
  smaller raw. Racer is 42.5% and about 50%.
- **Check the combination the build system skips.** A profile can leave `csg` on with
  `"disable_physics_3d": true`, or leave `rendering_device` on with `"vulkan": false`. Both fail
  in the compiler. `option_needs.json` is the list of those, and `gdslim analyze` keeps them.
