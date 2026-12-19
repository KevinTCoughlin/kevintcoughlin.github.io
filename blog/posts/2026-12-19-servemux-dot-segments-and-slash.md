---
published: 2026-12-19T18:00:00Z
description: PathEscape leaves `.` and `..` unchanged, so ServeMux cleaned those IDs out of lazydeck's MCP routes. Fuzzing then found a lone escaped slash still 404s.
tags:
  - golang
  - http
  - tips
---

# Dot IDs and a lone slash never routed

In [lazydeck](https://github.com/KevinTCoughlin/lazydeck), the MCP client built routes such as
`GET /v1/devices/{id}/status` with `url.PathEscape(deviceID)`. RFC 3986 treats `.` as unreserved, so
`url.PathEscape(".")` is `"."` and `url.PathEscape("..")` is `".."`. [`http.ServeMux`](https://pkg.go.dev/net/http#ServeMux)
cleans those segments before it matches a route, and the request never reached the handler. Fuzzing
`FuzzDeviceRoute` then found a second miss: an escaped slash on its own still 404s. The fix is
[lazydeck#193](https://github.com/KevinTCoughlin/lazydeck/pull/193)
([`a258f12`](https://github.com/KevinTCoughlin/lazydeck/commit/a258f12a17c199404eec3b9d77fb94dbf9f4950b)).
The listings are from that commit.

## PathEscape leaves `.` and `..` as they are

`Status` used to put the identifier in the path with `url.PathEscape`:

```go
path := fmt.Sprintf("/v1/devices/%s/status", url.PathEscape(deviceID))
```

[`url.PathEscape`](https://pkg.go.dev/net/url#PathEscape) encodes a string so it can sit in one path
segment. It leaves unreserved characters alone. `.` is unreserved, so a device named `.` produced
`/v1/devices/./status`, and a device named `..` produced `/v1/devices/../status`.

ServeMux sanitizes the request path. A `.` or `..` segment, or a repeated slash, is redirected to a
cleaner URL. `/v1/devices/./status` becomes `/v1/devices/status`. `/v1/devices/../status` becomes
`/v1/status`. Neither path is `GET /v1/devices/{id}/status`. Go's HTTP client follows that redirect,
and the cleaned path 404s.

The same `url.PathEscape` call sat on pair, games, deployments, log sync, launch, stop, and the job
routes. Launch and stop escaped the game ID the same way.

## Encode the whole segment

`escapeID` keeps `.` and `..` as percent-encoded segments. Every other identifier still goes through
`url.PathEscape`:

```go
// escapeID keeps the identifier in one route segment. PathEscape leaves
// literal dot segments alone, so ServeMux would clean them before routing.
func escapeID(id string) string {
	switch id {
	case ".":
		return "%2E"
	case "..":
		return "%2E%2E"
	default:
		return url.PathEscape(id)
	}
}
```

`Status` now builds the path with that helper:

```go
path := fmt.Sprintf("/v1/devices/%s/status", escapeID(deviceID))
```

ServeMux preserves an escaped `%2E`. The handler then sees `PathValue("id")` of `.` or `..`.

`TestStatusDevicePath` sends `Status` through a real `http.ServeMux` for
`[]string{".", "..", "/deck", "deck/", "a//b", "a/../b", "%2E"}`. Each case has to reach the handler
and return the same identifier:

```go
func TestStatusDevicePath(t *testing.T) {
	for _, id := range []string{".", "..", "/deck", "deck/", "a//b", "a/../b", "%2E"} {
		t.Run(id, func(t *testing.T) {
			mux := http.NewServeMux()
			mux.HandleFunc("GET /v1/devices/{id}/status", func(w http.ResponseWriter, r *http.Request) {
				if got := r.PathValue("id"); got != id {
					t.Errorf("got device %q, want %q", got, id)
				}
				writeJSON(t, w, http.StatusOK, map[string]any{"status": map[string]any{"state": "ready"}})
			})
			cli, _ := newTestServer(t, mux.ServeHTTP)
			if _, err := cli.Status(t.Context(), id); err != nil {
				t.Fatal(err)
			}
		})
	}
}
```

`/deck`, `deck/`, `a//b`, and `a/../b` already routed once `url.PathEscape` encoded the slash. `%2E`
as a literal identifier is a different string from `.`, and `PathEscape` encodes the percent.

## Fuzzing found a slash on its own

`FuzzDeviceRoute` in `internal/mcpapi/path_fuzz_test.go` sends every non-empty `id` through
`/v1/devices/` + `escapeID(id)` + `/status` against `http.NewServeMux()`. The seeds are `.`, `..`,
`a//b`, `../deck`, `%2e`, `deck ?#`, and `🎮`:

```go
func FuzzDeviceRoute(f *testing.F) {
	for _, id := range []string{".", "..", "a//b", "../deck", "%2e", "deck ?#", "🎮"} {
		f.Add(id)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/devices/{id}/status", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(r.PathValue("id")))
	})
	f.Fuzz(func(t *testing.T, id string) {
		if id == "" {
			return
		}
		r := httptest.NewRequest(http.MethodGet, "/v1/devices/"+escapeID(id)+"/status", nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		// ServeMux reserves a decoded slash for the end of a subtree.
		if id == "/" {
			if w.Code != http.StatusNotFound {
				t.Fatalf("slash routed to %d", w.Code)
			}
			return
		}
		if w.Code != http.StatusOK || w.Body.String() != id {
			t.Fatalf("device %q routed to %d %q", id, w.Code, w.Body.String())
		}
	})
}
```

Embedded slashes routed. `"/deck"`, `"deck/"`, and `"a//b"` all reached the handler after
`url.PathEscape`. The exact single-character `id == "/"` returned HTTP 404. `url.PathEscape("/")` is
`"%2F"`, so the request path is `/v1/devices/%2F/status`. ServeMux still treats that decoded slash
on its own as a subtree marker.

The saved corpus entry is
[`internal/mcpapi/testdata/fuzz/FuzzDeviceRoute/9cd9b70960b4a733`](https://github.com/KevinTCoughlin/lazydeck/blob/a258f12a17c199404eec3b9d77fb94dbf9f4950b/internal/mcpapi/testdata/fuzz/FuzzDeviceRoute/9cd9b70960b4a733):

```
go test fuzz v1
string("/")
```

The pull request records a 35-second `FuzzDeviceRoute` rerun after the fix, plus `go test ./...`,
`go vet ./...`, race tests, and lint on the changed packages. Both 404s were reproduced locally
with ServeMux.

## Warn when the device name is `/`

`checkDeviceRoute` reports a warning when a device name is exactly `/`. Embedded slashes stay
allowed, because the client escapes the whole identifier:

```go
// ServeMux treats even an escaped slash on its own as a subtree marker.
// Embedded slashes are fine when the client escapes the whole identifier.
func checkDeviceRoute(d Device) []Finding {
	if d.Name != "/" {
		return nil
	}
	return []Finding{{SeverityWarning, `device "/": the API cannot route this name, choose another name to use it with lazydeck serve`}}
}
```

`CheckDevices` runs that check on the local `devices.toml`. `checkRegistry` runs it on the shared
registry. `TestCheckDeviceRoute` loads a file with `name = "/"` and `name = "team//deck"`. Local
and shared findings both have to be the one warning for `"/"`.

## What I would repeat

- **`url.PathEscape` leaves `.` and `..` unchanged.** Those two strings are path segments ServeMux
  cleans before it matches. Encode them as `%2E` and `%2E%2E` when the identifier has to stay one
  segment.
- **Escape the whole identifier, including embedded slashes.** `/deck`, `deck/`, and `a//b` routed
  after `PathEscape`. A slash on its own is the remaining miss.
- **Fuzz the route, with a real `ServeMux`.** The table test covered the dot IDs and the embedded
  slashes. `FuzzDeviceRoute` is what produced `"/"`.
