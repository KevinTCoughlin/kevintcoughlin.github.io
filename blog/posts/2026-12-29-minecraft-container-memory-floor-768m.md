---
published: 2026-12-29T16:00:00Z
description: Auto container memory used to floor at 512M. At 75% that is a 384 MiB heap, and Paper 26.3 OOMed. The floor is now 768M, sized from the startup peak.
tags:
  - containers
  - minecraft
  - performance
---

# A 75% heap still ran out under 512M

In [mc-dad-server](https://github.com/KevinTCoughlin/mc-dad-server), `setup-container` and `generate-compose` with `--memory auto` size the container limit from host RAM. The JVM inside takes 75% of that limit (`MEMORY=75%`, `-XX:InitialRAMPercentage=75` and `-XX:MaxRAMPercentage=75`). On the smallest hosts the old container limit floored at `512M`, so the heap was 384 MiB. Paper 26.3 with the bundled plugins (`Multiverse-Core`, `Floodgate`, `Parkour`, `Geyser-Spigot`) hit `java.lang.OutOfMemoryError: Java heap space` (`ExitCode=3`). The floor is now `768M`. The fix is [mc-dad-server#177](https://github.com/KevinTCoughlin/mc-dad-server/pull/177) ([`9693811`](https://github.com/KevinTCoughlin/mc-dad-server/commit/969381133160e6aec1adcc7dfd538a9d2c4aa3a2)). The listings are from that commit, in `internal/config/container_memory.go` and `internal/config/container_memory_test.go`. Validation is on [mc-dad-server#86](https://github.com/KevinTCoughlin/mc-dad-server/issues/86#issuecomment-8170242976).

## The same formula became the container limit

Bare-metal `install --memory auto` sizes the JVM heap from host RAM. Below 2 GiB, `HeapFromRAM` takes half of RAM, rounds down to 128 MiB, and never goes below 512 MiB (`minSmallHeap`). On a 1 GiB host that is `512M`, and the test name is "1 GiB keeps 512M for the OS".

`AutoContainerPlan` used that same result as the **container** limit. The heap inside the container is then 75% of the limit, leaving about a quarter of the cgroup for metaspace, threads, and native allocations. 75% of 512M is 384 MiB, which is below the 512 MiB heap `install` uses on the same machine. Issue #86 asked whether Paper 26.3 still boots on that budget.

A percentage heap looks safe while the container is large. At a 512M floor, 75% is a smaller heap than the bare-metal installer already treats as the minimum.

## What the real host showed

The boots ran Paper 26.3 with those four plugins, on Fedora 46 with cgroups v2:

- `512m` / `75%` (`384 MiB` heap): OOM (`ExitCode=3`, `java.lang.OutOfMemoryError: Java heap space` at ~70s loading `Geyser-Spigot`).
- `684m` / `75%` (`513 MiB` heap): Booted (`Done (32.945s)!`) but peaked at `710.6MB / 717.2MB` cgroup usage (6.6 MB below hard OOM).
- `768m` / `75%` (`576 MiB` heap): Booted cleanly (`Done (30.406s)!`, Geyser done, graceful stop).

`684m` is the limit that puts 75% just above the 512 MiB bare-metal floor. The server started, and the cgroup sat 6.6 MB from the hard limit. That peak is why the floor is sized from a measured startup, and why 768M is the number that shipped.

## 768M is the floor that fits the rest of the policy

`minContainerLimit` is that floor:

```go
// minContainerLimit is the smallest cgroup limit AutoContainerPlan emits.
// Bare-metal installs floor at 512 MiB (minSmallHeap), and Paper 26.3 with
// bundled plugins hits OutOfMemoryError on a 512M container's 384 MiB (75%)
// heap. 768M is the smallest 128 MiB-aligned limit whose 75% heap (576 MiB,
// 72 x 8 MiB G1 regions) stays above 512 MiB while still leaving 256 MiB
// (smallReserve) for the OS on a 1 GiB host.
const minContainerLimit = 768 * byteMiB
```

The numbers:

- `768M` aligns to `smallStep` (`128 MiB`).
- 75% of 768 MiB is 576 MiB, which is 72 × 8 MiB G1 regions. The shipped flags use `-XX:G1HeapRegionSize=8M`.
- 576 MiB sits above the 512 MiB bare-metal floor.
- On a 1 GiB host, 768 MiB leaves 256 MiB (`smallReserve`) for the OS.
- The PR records ~95 MB of cgroup headroom above the observed 710.6 MB startup peak at `684m`.

`AutoContainerPlan` still starts from `HeapFromRAM`. On a host under 2 GiB, if that result is below `minContainerLimit`, the limit becomes `768M`:

```go
func AutoContainerPlan(total uint64) (ContainerPlan, bool, error) {
	limit, tight, err := HeapFromRAM(total)
	if err != nil {
		return ContainerPlan{}, false, err
	}
	if total < smallRAM && smallMachineHeap(total) < minContainerLimit {
		limit = formatHeap(minContainerLimit)
	}
	return ContainerPlan{
		Limit:   limit,
		Percent: ContainerHeapPercent,
	}, tight, nil
}
```

A 1 GiB host still gets `512M` from `HeapFromRAM`, so the new floor raises the container to `768M`. A 1.5 GiB host already gets `768M` from half of RAM, aligned. Hosts at 2 GiB and above are unchanged: 2 GiB still reserves 1 GiB and the container limit is `1G`.

## The test expects 768M below 1536 MiB

`TestAutoContainerPlanUsesHeapFromRAM` used to take `HeapFromRAM` as the expected container limit at every size. Hosts under 1536 MiB now expect `768M`:

```go
	for _, total := range []uint64{512 * mib, gib, 1536 * mib, 2 * gib, 4 * gib, 8 * gib, 16 * gib, 64 * gib} {
		want, tight, err := HeapFromRAM(total)
		if err != nil {
			t.Fatalf("HeapFromRAM(%d) error = %v", total, err)
		}
		if total < 1536*mib {
			want = "768M"
		}
		plan, gotTight, err := AutoContainerPlan(total)
		if err != nil {
			t.Fatalf("AutoContainerPlan(%d) error = %v", total, err)
		}
		if plan.Limit != want || plan.Heap != "" || plan.Percent != ContainerHeapPercent || gotTight != tight {
			t.Fatalf("AutoContainerPlan(%d) = %+v tight=%v, want limit %s percent %d tight=%v",
				total, plan, gotTight, want, ContainerHeapPercent, tight)
		}
	}
```

The CLI test for a 1 GiB host now expects `plan.Limit` to be `"768M"`, and still expects the "under 2 GiB" warning. `tests/container_memory_test.sh` checks HotSpot's heap under a cgroup: `check_heap 768m 75% 576`. That script starts `java -version` and never starts Minecraft. The README used to say a 512 MiB container gives a 384 MiB heap, and that the check alone cannot establish whether Paper will boot. The boot evidence is the real-host run on #86.

`tests/container_memory_test.sh --full` on that host passed all 6 tiers, including `768m` / `75%` → `576 MiB` heap. Explicit `--memory 4G` still sets a `4G` heap and a `5G` container limit.

## What I would repeat

- **A percentage heap is only as safe as the container floor.** 75% of a large limit leaves room for metaspace and native memory. 75% of 512M was 384 MiB, and Paper 26.3 with the bundled plugins ran out of heap.
- **Size the floor from a measured startup peak.** `684m` booted with a 513 MiB heap and peaked at 710.6 MB of a 717.2 MB cgroup. 768M is the 128 MiB-aligned limit that clears that peak, keeps the 75% heap above 512 MiB, and still leaves `smallReserve` on a 1 GiB host.
- **Keep the heap check and the boot check separate.** Reading `MaxHeapSize` under a cgroup confirms 75% of 768M is 576 MiB. Whether Paper boots is a real start, with the plugins the server actually loads.
