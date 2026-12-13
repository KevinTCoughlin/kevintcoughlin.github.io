---
published: 2026-12-08T16:00:00Z
description: A Scanner that has reached EOF never reads again, so a map vote saw no lines and picked a random map. The console offset was where the buffer stopped.
tags:
  - golang
  - minecraft
  - tips
---

# A Scanner that reached EOF never reads again

In [mc-dad-server](https://github.com/KevinTCoughlin/mc-dad-server), the map vote and the console both tail `logs/latest.log`. `vote.TailLog` called `Seek` to the end and polled a [`bufio.Scanner`](https://pkg.go.dev/bufio#Scanner). [Scanning stops unrecoverably at EOF](https://pkg.go.dev/bufio#Scanner), so no line written during the vote was seen. Every vote ended with no votes and a random map. The console saved the file position after `Scan` as the next offset, so of several lines written together only the first was shown, and a half-written line could be returned. The fix is [mc-dad-server#92](https://github.com/KevinTCoughlin/mc-dad-server/pull/92) ([`1e7d811`](https://github.com/KevinTCoughlin/mc-dad-server/commit/1e7d811a92a8c9309136956025de38d7a3ba5c0b)).

## The vote scanner had already finished

`TailLog` seeks to the end, then scans. The retry calls `Scan` again on that same scanner:

```go
		scanner := bufio.NewScanner(f)
		for {
			for scanner.Scan() {
				select {
				case ch <- scanner.Text():
				case <-ctx.Done():
					return
				}
			}
			// No more data — wait and retry.
			select {
			case <-ctx.Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
		}
```

The file is already at EOF, so the first `Scan` returns false. [`Scanner.Err`](https://pkg.go.dev/bufio#Scanner.Err) is nil for EOF, and every later `Scan` returns false too. `RunVote` reads that channel until the vote window ends. Nothing arrives. An empty tally is no votes, and `pickWinner` then chooses a random candidate:

```go
// pickWinner returns the map with the most votes. Ties are broken randomly.
// If no votes were cast, a random candidate is chosen.
func pickWinner(candidates []string, tally map[string]int) string {
	if len(tally) == 0 {
		return candidates[rand.IntN(len(candidates))]
	}
```

The replacement is one [`bufio.Reader`](https://pkg.go.dev/bufio#Reader) on the open file. `ReadBytes('\n')` returns `io.EOF` when the newline is not there yet, and those bytes stay in `pending` until a later read finishes the line:

```go
		// Not a bufio.Scanner: once a Scanner reaches EOF it never reads
		// again, and this starts at EOF. A bufio.Reader reads on from the
		// file each time it is asked, so lines written later are seen.
		r := bufio.NewReader(f)
		var pending []byte
		for {
			chunk, err := r.ReadBytes('\n')
			pending = append(pending, chunk...)
			if err == nil {
				line := strings.TrimRight(string(pending), "\r\n")
				pending = pending[:0]
				select {
				case ch <- line:
				case <-ctx.Done():
					return
				}
				continue
			}
			if !errors.Is(err, io.EOF) {
				return
			}
			// At the end of what has been written so far. A line without
			// its newline yet stays in pending until the rest arrives.
			select {
			case <-ctx.Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
		}
```

`TestTailLogReadsLinesWrittenAfterItStarts` lets the tail reach the end, then appends two chat lines and expects both. It also writes one line in two parts, `[12:00:02] [Server thread/INFO]: <Ste` and then `ve> 3\n`, and expects `[12:00:02] [Server thread/INFO]: <Steve> 3`.

## The next offset was where the buffer stopped

Each console poll opens the log, seeks to the saved offset, and used to take one line from a new scanner. The offset it kept was the file position after that `Scan`:

```go
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, scanBufInitial), scanBufMax)
		if scanner.Scan() {
			line := scanner.Text()
			newOffset, err := f.Seek(0, io.SeekCurrent)
			if err != nil {
				_ = f.Close()
				time.Sleep(100 * time.Millisecond)
				continue
			}
			_ = f.Close()
			return logReadMsg{line: line, offset: newOffset}
		}
```

The [Scanner docs](https://pkg.go.dev/bufio#Scanner) say that when a scan stops, the reader may have advanced arbitrarily far past the last token. `Seek` reports that position. Lines that shared the read are skipped on the next poll. [`ScanLines`](https://pkg.go.dev/bufio#ScanLines) also returns the last non-empty line at EOF even when it has no newline, so a line still being written could come back as finished.

The next offset is the saved offset plus the length of that chunk. A chunk with no newline is left for the next poll:

```go
		// Read one line and count its bytes. The file position after a
		// bufio read is wherever its buffer stopped, often several lines
		// on, so it cannot be the next offset. A line with no newline yet
		// is still being written: leave it for a later poll.
		chunk, err := bufio.NewReaderSize(f, scanBufInitial).ReadBytes('\n')
		if err == nil {
			_ = f.Close()
			return logReadMsg{
				line:   strings.TrimRight(string(chunk), "\r\n"),
				offset: offset + int64(len(chunk)),
			}
		}
		if !errors.Is(err, io.EOF) {
			_ = f.Close()
			time.Sleep(100 * time.Millisecond)
			continue
		}
		if len(chunk) >= scanBufMax {
			// Over-long line: pass it on in pieces rather than wait forever.
			_ = f.Close()
			return logReadMsg{line: string(chunk), offset: offset + int64(len(chunk))}
		}
```

`scanBufMax` is 1 MiB. An unfinished line that long is passed on as it stands. A shorter one waits.

## A burst, and a line that is not finished

`TestReadFromOffsetReturnsEveryLineOfABurst` writes `old\none\ntwo\nthree\npart` and starts at `len("old\n")`. Three reads return the finished lines. `part` has no newline, and the next read returns nil:

```go
	if want := []string{"one", "two", "three"}; !equal(got, want) {
		t.Fatalf("lines = %q, want %q", got, want)
	}

	// "part" has no newline yet: it is not a line until one is written.
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if msg := readFromOffset(ctx, path, offset); msg != nil {
		t.Fatalf("unfinished line returned early: %#v", msg)
	}
```

## What I would repeat

- **A `bufio.Scanner` that has reached EOF is finished.** Scanning stops unrecoverably there, and a later `Scan` stays false. A file that is still growing wants a `bufio.Reader`, which reads again the next time it is asked.
- **Advance the offset by the line's own bytes.** After a buffered read, the file position is where the buffer stopped.
- **Wait for the newline.** `ScanLines` returns the last non-empty line at EOF even when it has no newline. Hold those bytes until `\n` is written. The console passes a line on once it has reached `scanBufMax`.
