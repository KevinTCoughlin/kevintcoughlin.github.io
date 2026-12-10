---
published: 2026-12-09T18:00:00Z
tags:
  - gamedev
  - rust
  - tips
---

# A save that could not be read is not a missing save

In [Salt Line](https://github.com/cascadiacollections/saltline), a file `save::read` could not read came back as `None`, the same as a file that was not there. The next write replaced it.

The change is [saltline#232](https://github.com/cascadiacollections/saltline/pull/232) ([`b748fa7`](https://github.com/cascadiacollections/saltline/commit/b748fa7bc637158043a24246e54aa703523c0c9a)), on `cursor/unreadable-save-a967`. It is open. The listings are from that commit.

## `None` was missing and unreadable

`save::read` is still `Option<String>`. On a real path it is `std::fs::read_to_string(p).ok()`, so a missing file, an I/O error, and bytes that are not UTF-8 all become `None`. Where `user://` has no real path, a failed `FileAccess::open` is `None` too.

```rust
/// A `user://` file's text. `None` if it is missing or unreadable.
pub fn read(user_path: &str) -> Option<String> {
    match on_disk(user_path) {
        Some(p) => std::fs::read_to_string(p).ok(),
        None => FileAccess::open(user_path, ModeFlags::READ).map(|f| f.get_as_text().to_string()),
    }
}
```

`load` asked `durable::pick` which copy to trust. `Pick::Empty` is documented as both cases:

```rust
    /// Neither: a first launch, or nothing readable. An empty board.
    Empty,
```

The empty arm built a default board:

```rust
    let save = match durable::pick(main.as_deref(), temp.as_deref()) {
        Pick::Main => Save::parse(main.as_deref().unwrap_or_default()),
        Pick::Temp => {
            godot_warn!("salt-line: {SAVE_PATH} missing or damaged; recovered {TEMP_PATH}");
            Save::parse(temp.as_deref().unwrap_or_default())
        }
        Pick::Empty => Save::default(),
    };
```

`Save::default()` has `from_the_future: false`. `store` refused a newer build's file, and a write after a panic. It wrote this board. The next settings change or score replaced `user://salt_line.txt`. The replay list and the maps file did the same with `pick_by`: no text meant an empty file, and the next write was allowed.

The run file already asked whether the path was there. `resume::holds_only` counts a read of `None` as holding only the wanted text when the path is gone, and as holding something else when `exists` is true. `discard` then returns false, so the file stays. That is `a_run_file_that_is_there_but_unreadable_is_not_cleared`.

## Keep the file

`durable::guard` calls `pick` whenever either copy yielded text. It returns `Keep` when both reads are `None` and at least one path is there. `there` is `save::exists`: on a real path, `symlink_metadata` is false only for `NotFound`, and any other stat error counts as there.

```rust
pub enum Guard {
    /// Read this copy. [`Pick::Empty`] is a first launch, so writing is safe.
    Use(Pick),
    /// A file is present and could not be read, and neither copy yielded
    /// text. Do not replace it. `read` reports an I/O error and a byte that
    /// is not UTF-8 the same way it reports a missing file; treating that as
    /// missing lets the next settings change or score overwrite the board.
    Keep,
}

pub fn guard(main: Option<&str>, main_there: bool, temp: Option<&str>, temp_there: bool) -> Guard {
    if main.is_none() && temp.is_none() && (main_there || temp_there) {
        Guard::Keep
    } else {
        Guard::Use(pick(main, temp))
    }
}
```

`load` on `Keep` returns a default board with `unreadable: true`. `store` refuses that flag the way it refuses `from_the_future`:

```rust
    if save.from_the_future || save.unreadable {
        // Refusing to write is the whole point of either flag: do not
        // overwrite a newer file, or one this launch could not read, with an
        // empty board.
        return false;
    }
```

On the title, the status line is `SAVE COULD NOT BE READ - LEFT UNCHANGED`. `unreadable_noted` makes that the one save note of the session: a settings write that fails while the flag is still clear says the same line, and the next failure says nothing. The replay list goes through `guard_by` and notes `REPLAYS COULD NOT BE READ - LEFT UNCHANGED`. `History::written` returns `None` while `unreadable` is set, so `push` produces no text to write and the bytes on disk stay. The maps file notes `MAPS COULD NOT BE READ - LEFT UNCHANGED` and sets `Slots::damaged`, which already refused every slot write. A later save says `MAPS FILE IS DAMAGED - NOT WRITTEN`. A second launch note is appended after a space, a hyphen, and a space.

A persisted run reaches the board through `score_unscored`. When the save is unreadable that calls `keep_unscored`: the run's line goes back to the run file as `RunFile::Write`, and the effect list has no `Store::Score`. A later launch that can read the save parses the file `store` left in place. `from_the_future` already worked this way for a newer build's board.

NUL bytes are UTF-8, so `read_to_string` returns `Some` and `guard` calls `pick`. `the_right_copy_is_loaded` already sends a zero-filled main to a sound temporary file (`zero_filled`), and two copies that are only NULs are `Pick::Empty` (`all_zeros_everywhere`). `guard` returns `Keep` only when both reads are `None` and a path is there, so that empty result is unchanged.

`a_file_that_is_there_but_unreadable_is_not_replaced` is the split:

```rust
fn a_file_that_is_there_but_unreadable_is_not_replaced() {
    assert_eq!(guard(None, true, None, false), Guard::Keep);
    assert_eq!(guard(None, false, None, true), Guard::Keep);
    assert_eq!(guard(None, true, None, true), Guard::Keep);
    // Nothing on disk: a first launch, and writing is safe.
    assert_eq!(guard(None, false, None, false), Guard::Use(Pick::Empty));
    // The other copy could be read, so it is the recovery, as `pick`.
    assert_eq!(
        guard(None, true, Some("version 2\n"), false),
        Guard::Use(Pick::Temp)
    );
    assert_eq!(
        guard(Some("version 2\n"), true, None, true),
        Guard::Use(Pick::Main)
    );
}
```

A readable temporary copy still wins when the main file's read is `None`. `an_unreadable_save_is_not_written_over` checks the launch note, a finished run that stays in the run file, one settings note a session, and the maps and replay flags. `an_unreadable_history_is_not_rewritten` checks that `written()` is `None`.

## What I would repeat

- **`Option::None` is one answer.** A missing file and a file this launch could not read have to stay different if the missing case is allowed to write.
- **Ask whether the path is there.** `read` can stay `Option<String>`. `exists` is the other bit, and `Guard::Keep` is what stops the write.
- **A torn file that still reads is `pick`'s problem.** NUL-padded text is `Some`. The temporary copy and the `version` line still decide it.
- **Copy the check the run file already had.** `holds_only` would not treat an unreadable run file as gone. The settings board, the replay list, and the maps file needed that question before they wrote.
