---
published: 2026-12-15T16:00:00Z
description: Device, log, and network text reached two Go TUIs. An escape sequence could move the cursor, clear the screen, retitle the window, or write the clipboard.
tags:
  - golang
  - tips
---

# Device text was driving the terminal

In [lazyadb](https://github.com/KevinTCoughlin/lazyadb) and [lazydeck](https://github.com/KevinTCoughlin/lazydeck), the TUIs drew text they don't control straight into the terminal. A control character in that text was obeyed. An escape sequence could move the cursor, clear the screen, retitle the window or, with OSC 52 on a terminal that allows it, write the clipboard.

lazyadb's text is adb's output. Log lines come from any app on a connected device, and from web content through the browser's console. Process and model names come from `ps` and `adb devices -l`. Install errors come from `adb install`. mDNS service names come from anything on the local network that advertises an adb service, and they show in the pairing panel.

lazydeck's is the names devkits announce over mDNS, which anything on the LAN can announce, plus status and error text from a device, custom command output, and the names of deployed games. Multi-line command output also broke the rows of the activity panel. The add-device wizard saved the announced name to `devices.toml` unchanged, so the same bytes reached every later command.

I found both by reading the render path, and confirmed lazyadb with a fake adb. On `main` the new tests fail. lazyadb's end-to-end test prints:

```
Tag  = "Ev\x1b[2Jil", still holds a control character
Text = "copy\x1b]52;c;aGk=\a this\rgone", still holds a control character
Proc = "com.evil\x1b[2J.app", still holds a control character
```

lazydeck records the same class of failure, for example:

```
wizard view carries a control sequence
saved device name = "evil\x1b]52;c;aGk=\a\x1b[2J\rdeck", want it cleaned
custom command output in the log = "dev: dump: line one\nline two\x1b[2J\n…", want one clean line
```

All eight assertions in the wizard and panel tests fail on `main`.

The fixes are [lazyadb#27](https://github.com/KevinTCoughlin/lazyadb/pull/27) ([`0119470`](https://github.com/KevinTCoughlin/lazyadb/commit/01194706de7365873dd8880551c8d3eec403c5de)) and [lazydeck#165](https://github.com/KevinTCoughlin/lazydeck/pull/165) ([`c75a4a2`](https://github.com/KevinTCoughlin/lazydeck/commit/c75a4a2dbf38fdffb68d6d1e9f4e781274bfdad2)).

## Clean it where it enters

A control character becomes its Unicode control picture, so ESC shows as ␛ and stays visible. DEL is ␡. The C1 controls (`U+0080`–`U+009F`) and bytes that are not valid UTF-8 become `U+FFFD`. `U+009B` is CSI and `U+009D` is OSC on terminals that honour 8-bit controls. Plain ASCII is returned without copying.

Line breaks and tabs are the part that differs, because the two UIs use the text differently.

### lazyadb, inside `internal/adb`

All adb output is cleaned before it leaves the package. Three places output enters, and each is covered.

The logcat stream cleans each scanned line:

```go
	for scanner.Scan() {
		fn(cleanLine(scanner.Text()))
	}
```

`adb install` cleans the combined output:

```go
	output := strings.TrimSpace(cleanOutput(string(raw)))
```

Every other command goes through `output()`, stderr and stdout both:

```go
	if err != nil {
		if msg := strings.TrimSpace(cleanOutput(stderr.String())); msg != "" {
			return "", fmt.Errorf("%w: %s", err, msg)
		}
		return "", err
	}
	return cleanOutput(string(out)), nil
```

`cleanLine` is one line. `cleanOutput` is a whole block. Tabs are kept: logcat indents stack frames with them, and adb separates columns with them. A carriage return would let text overwrite the start of its row. In a block it becomes a newline, which also splits progress output into lines. Inside a single line it is dropped, which covers a Windows line ending. A newline inside a log line becomes ␊.

```go
func cleanLine(s string) string { return clean(s, false) }

// cleanOutput does the same for a whole block of output. It keeps the line
// breaks and turns each carriage return into one.
func cleanOutput(s string) string { return clean(s, true) }
```

```go
		case r == '\r':
			// A carriage return would let text overwrite the start of its
			// row. In a block it ends the line, which also splits progress
			// output into lines; in a single line it is dropped, which
			// covers Windows line endings.
			if keepNewlines {
				b.WriteByte('\n')
			}
		case r < 0x20 && keptControl(byte(r), keepNewlines):
			b.WriteRune(r)
		case r < 0x20:
			b.WriteRune(0x2400 + r) // control pictures: ␀ … ␟
		case r == 0x7f:
			b.WriteRune(0x2421) // ␡
		case r >= 0x80 && r <= 0x9f:
			// C1 controls. U+009B is CSI and U+009D is OSC on terminals
			// that honour 8-bit controls.
			b.WriteRune(utf8.RuneError)
```

`keptControl` is a tab, or a newline when the block keeps them. The block test is this input and this result:

```go
	in := "List of devices attached\r\nabc\tdevice model:Pixel\x1b[31m\n[ 50%] app.apk\rFailure [INSTALL_FAILED]"
	want := "List of devices attached\n\nabc\tdevice model:Pixel␛[31m\n[ 50%] app.apk\nFailure [INSTALL_FAILED]"
```

`\r\n` becomes two newlines: the carriage return becomes a newline, and the newline is kept. The carriage return before `Failure` splits the progress text from the failure, and `failureReason` then finds `Failure [INSTALL_FAILED]`.

A single line turns the OSC 52 payload into control pictures. The table test expects `a\x1b]52;c;aGk=\x07b` to come back with ESC shown as ␛ and BEL as ␇, and a clear-screen, `\x1b[2J\x1b[H`, as ␛ in front of each `[`.

A second fix is at draw time. lipgloss counts a tab as zero columns, so a log row holding one ran past the panel edge. `renderLine` expands each tab to four spaces:

```go
	// A tab has no fixed width, so lipgloss counts it as zero columns and a
	// row holding one would run past the panel edge.
	text := strings.ReplaceAll(line.Text, "\t", "    ")
```

`TestRenderLineKeepsTabbedTextInsideTheWidth` draws a tabbed row at width 40 and checks that the row no longer holds a tab and that `lipgloss.Width` stays within 40.

### lazydeck: `clean()`, then the save

`clean()` in `internal/tui/sanitize.go` is for one row. Line breaks and tabs become a space, so multi-line output stays on its row. Other control characters become the same pictures, and C1 controls and invalid UTF-8 become `U+FFFD`.

```go
		case r == '\n' || r == '\r' || r == '\t':
			b.WriteByte(' ')
		case r < 0x20:
			b.WriteRune(0x2400 + r) // control pictures: ␀ … ␟
		case r == 0x7f:
			b.WriteRune(0x2421) // ␡
		case r >= 0x80 && r <= 0x9f:
			// U+009B is CSI and U+009D is OSC on terminals that honour
			// 8-bit controls.
			b.WriteRune(utf8.RuneError)
```

The table test expects `one\ntwo\r\nthree\tfour` to come back as `one two  three four`: each line break and the tab is a space, so the `\r\n` is two of them.

`truncate()`, which every panel uses for outside text, cleans before it cuts:

```go
func truncate(s string, n int) string {
	r := []rune(clean(s))
	if len(r) <= n {
		return string(r)
	}
	return string(r[:n]) + "…"
}
```

The wizard cleans the name, the address, and the error it draws. It also cleans the name before saving. That name is written to `devices.toml` and shown by every other command:

```go
		// The name is saved to devices.toml and shown by every other
		// command, so it is cleaned here and not only when drawn.
		dev := config.Device{Name: clean(found.Name), Machine: found.Address}
```

The detail panel adds the spinner after truncating the status, so the spinner's own styling is never treated as text.

## What the tests pin down

lazyadb's `TestCleanLineMakesControlCharactersVisible` covers OSC 52, CSI, C1 as a code point and as a raw byte, truncated UTF-8, NUL, DEL, a dropped carriage return, and a newline inside a line. `TestParsedOutputIsClean` checks a device model and an mDNS service name after parsing. `TestLogLinesCarryNoControlCharacters` is the fake adb: the model, the process name, the tag, and the message that reach the UI. After the fix the message is the clipboard sequence made visible, with the carriage return dropped, so `this` and `gone` are joined.

lazydeck drives the model. `TestWizardDrawsAndSavesACleanedDiscoveredName` announces a hostile mDNS name, checks the wizard view, a discover error, the name stored on the device, and the main view after the add. `TestPanelsDrawDeviceTextCleaned` checks status text, an error, custom command output, and a game name. The hostile string is `evil`, then OSC 52, a clear-screen, a carriage return, and `deck`. Saved, the name is that string with the pictures in place of the controls and a space in place of the carriage return.

Both packages have `FuzzClean`. The output has to be valid UTF-8, hold no control character except the ones that function keeps, stay the same when cleaned twice, and leave clean input unchanged. lazyadb's two local runs were 40 s (1.65 million runs) and 20 s. lazydeck's was 30 s. None failed. The seeds run in CI as ordinary tests.

## Not covered

Neither change was tested on a real device, a real devkit, or in a real terminal.

lazyadb does not cover Unicode bidirectional overrides or zero-width characters. They can make text misleading. They cannot drive the terminal.

lazydeck changes only the TUI. The HTTP API and the MCP server return this text inside JSON, which escapes control characters. What their clients do with it is up to them. Devices already saved in `devices.toml` keep their stored names. They are cleaned when drawn.

## What I would repeat

- **Clean at the boundary.** lazyadb cleans inside `internal/adb`, at the logcat stream, `adb install`, and `output()`, before the text can be drawn. lazydeck cleans in `truncate`, which every panel uses, and cleans the announced name again before it is saved.
- **Show the character.** A control picture stays in the log, so a line that tried to clear the screen still shows that it did.
- **Any TUI that renders text from a device, the network, or a log is in this spot.** The terminal obeys what you print. Sanitize where that text enters.
