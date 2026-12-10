---
published: 2026-12-08T16:00:00Z
description: Godot's Perfetto template records the engine. A GDExtension adds the game's own slices, instants and counters from GDScript on a stock Android or Linux export.
tags:
  - android
  - gamedev
  - performance
  - tips
---

# Game-side Perfetto traces from GDScript

[godot-perfetto](https://github.com/KevinTCoughlin/godot-perfetto) is a GDExtension on the Perfetto SDK. From GDScript, a Godot 4 game writes its own slices, instants and counters into a Perfetto trace, on a stock export template, on Android and Linux. The first commit is [`35bf3ba`](https://github.com/KevinTCoughlin/godot-perfetto/commit/35bf3ba72b498e437b7a09b9f7321f78934c2665). Prebuilt Linux and Android libraries ship as a zip on the [releases page](https://github.com/KevinTCoughlin/godot-perfetto/releases), or you can build the library yourself.

## The engine records the engine

Godot can be [built with Perfetto](https://docs.godotengine.org/en/stable/engine_details/development/profiling/perfetto.html). From 4.7, Perfetto export templates are published with each stable release. Those record the engine's own `godot` category and, in a slower `godot_scripting` category, script execution. They need that template, they are documented for Android, and a script cannot add its own named slice, argument or counter.

I exported the demo on Godot's own Perfetto template (4.7.2, debug) and recorded it on a Pixel 10. The trace held the engine's `godot` slices, 9,686 in six seconds, and the game's. With `godot_scripting` enabled as well, it held 573,597 script-call slices. Those are the engine, and every script call.

This addon marks the events the game chooses. A system trace on Android puts them on the game's thread beside the scheduler, CPU frequency and the frame timeline, so a slow slice and what the phone was doing are on one screen at [ui.perfetto.dev](https://ui.perfetto.dev). On a Perfetto template the two combine: `configs/android.pbtxt` enables `game` and `godot`.

## A few lines of GDScript

The extension registers an engine singleton, `PerfettoTrace`. There is no plugin to enable and no autoload.

```gdscript
PerfettoTrace.begin("spawn_wave", {"enemies": 40})
spawn_wave()
PerfettoTrace.end()

PerfettoTrace.counter("enemies", enemies.size())
PerfettoTrace.instant("checkpoint", {"gate": 3})


func plan_route() -> void:
	var _scope = PerfettoTrace.scope("plan_route")  # ends when the function returns
	...
```

[godot-perfetto#1](https://github.com/KevinTCoughlin/godot-perfetto/pull/1) ([`3310bd3`](https://github.com/KevinTCoughlin/godot-perfetto/commit/3310bd3d627aff58839145682073173cbcefa318)) makes `scope()` return a `PerfettoScope` that ends the slice when the local is released, early returns included. While no session is recording it returns null and allocates nothing:

```cpp
Ref<PerfettoScope> PerfettoTrace::scope(const String &p_name, const Dictionary &p_args) {
	if (!TRACE_EVENT_CATEGORY_ENABLED("game")) {
		return Ref<PerfettoScope>();
	}
	GP_BEGIN("game", p_name, p_args);
	PerfettoScope *opened = memnew(PerfettoScope);
	opened->open = true;
	return Ref<PerfettoScope>(opened);
}
```

The same change adds `begin_on()`, `end_on()` and `instant_on()`, a slice on a named track instead of the calling thread: a level load, a request, a match. `PerfettoMonitors` samples Godot's performance monitors into `godot.*` counter tracks while a session is recording.

`PerfettoTrace.category(name)` returns a `PerfettoCategory` with the same methods, in a category a session can record or leave out. That is [godot-perfetto#2](https://github.com/KevinTCoughlin/godot-perfetto/pull/2) ([`952b57b`](https://github.com/KevinTCoughlin/godot-perfetto/commit/952b57b967a67f35acac6093dafeafdd4ae6fadb)). A recording still running when the game quits is written then.

Windows, macOS, iOS and the web have no library, and a script that names `PerfettoTrace` does not compile there. [godot-perfetto#3](https://github.com/KevinTCoughlin/godot-perfetto/pull/3) ([`10d7829`](https://github.com/KevinTCoughlin/godot-perfetto/commit/10d7829a4e4dd208d3d035237380700c6c0df3fd)) adds an autoload, `Trace`, with the same methods. They call the library where it loaded and do nothing where it did not. That costs one more GDScript call per event.

## What an event costs

Measured from GDScript calling the singleton on Godot 4.7.2, in nanoseconds per `begin()` + `end()` pair unless the row says otherwise. Desktop is a Ryzen AI 7 PRO 350 (`tests/bench.gd`, the range of three runs). The phone is a Pixel 10 (the demo's BENCH button, two runs that agreed within 3%).

|                                      |     Desktop | Pixel 10 |
| ------------------------------------ | ----------: | -------: |
| No session recording                 |  200 to 400 |      320 |
| No session, as one `scope()`         |  150 to 350 |      190 |
| Recording                            |  400 to 850 |      710 |
| Recording, with two arguments        | 900 to 1650 |     2050 |
| Recording, as one `scope()`          | 750 to 1100 |     1360 |
| Recording, `begin_on()` + `end_on()` |  600 to 900 |     1280 |
| Recording, in a named category       |  450 to 700 |      780 |

Most of the no-session cost is the GDScript calls themselves. Tens or hundreds of slices a frame are fine; one per entity in a loop of thousands is not.

## Clang rejects the reference

The SDK's event macros tell a string literal from a `DynamicCategory` by evaluating the category argument in a constant expression. clang (the NDK) accepts neither a reference nor a member there, so `PerfettoCategory` hands the macro a copy. From `src/perfetto_trace.cpp`:

```cpp
// Each method hands the SDK's macros a copy of the category. They evaluate
// their argument in a constant expression to tell a literal from a
// DynamicCategory, and clang accepts neither a reference nor a member there.

void PerfettoCategory::begin(const String &p_name, const Dictionary &p_args) {
	if (!is_enabled()) {
		return;
	}
	const perfetto::DynamicCategory named = *category;
	GP_BEGIN(named, p_name, p_args);
}
```

A named category's events cost about what `game`'s do. On the Pixel 10 that row is 780 ns, against 710 ns for `game`.

## `godot_*` matched the slow category

`configs/android.pbtxt` enabled `godot_*` so a Perfetto template's engine events would share the system trace. The pattern matched only `godot_scripting`, the slow one, and missed `godot`. I found it by exporting the demo on Godot's Perfetto template and recording on a Pixel 10. [#3](https://github.com/KevinTCoughlin/godot-perfetto/pull/3) enables the category the pattern skipped, and leaves `godot_scripting` for a hunt through one function:

```
      # On a Perfetto engine template, the engine's own events. Its
      # "godot_scripting" category traces every script call and is slow:
      # add it only to hunt one function.
      enabled_categories: "godot"
```

The 9,686 slices are `godot`. The 573,597 are `godot_scripting`.

## What I would repeat

- **Name the slice.** The engine's `godot` category on that Pixel 10 recording was 9,686 slices in six seconds, and `godot_scripting` was 573,597 script calls. A slice the game names, such as `spawn_wave`, is the one that sits on the game thread beside the scheduler.
- **Tens or hundreds of slices a frame.** On the Pixel 10 a recorded `begin()` + `end()` was 710 ns, 2050 ns with two arguments, and 320 ns with no session. A loop of thousands is a different budget.
- **Enable the category by the name it has.** `godot_*` matched `godot_scripting` and missed `godot`.
- **Copy a `DynamicCategory` into a local before the macro.** clang (the NDK) rejects a reference in the constant expression the Perfetto SDK macros evaluate.
