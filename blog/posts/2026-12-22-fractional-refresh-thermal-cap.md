---
published: 2026-12-22T16:00:00Z
description: At 120.75 Hz a 60 fps thermal cap became 40. paced_cap_down took half a frame off the refresh rate before dividing, then rounded the divided rate.
tags:
  - gamedev
  - tips
---

# A 120.75 Hz panel paced a 60 cap at 40

[godot-device-power](https://github.com/KevinTCoughlin/godot-device-power) paces a thermal frame cap
down to a rate the display can show evenly. At 120.75 Hz a 60 fps cap should stay 60: half refresh
is 60.375, and that rounds to 60. `paced_cap_down` returned 40. The fix is
[godot-device-power#79](https://github.com/KevinTCoughlin/godot-device-power/pull/79)
([`18333f9`](https://github.com/KevinTCoughlin/godot-device-power/commit/18333f9433bbc2fb1188880bc44f333d0c95a253)).

## Thermal caps round down

`paced_cap` is the power and game-mode path. It rounds a cap the panel cannot pace up, so a 60 cap
on 144 Hz becomes 72. The slack is on the divided rate:

```gdscript
		# Allow half a frame on the divided rate: 144 / 5 rounds to 29 fps.
		var divisor := maxi(1, floori(rate / (cap - 0.5)))
		var paced := rate / divisor
		if paced >= cap - 0.5 and (best == 0 or roundi(paced) < best):
			best = roundi(paced)
```

`paced_cap_down` is the thermal path. Heat wins, so the paced rate must stay at or below the cap.
The function keeps the highest such rate the panel can show evenly:

```gdscript
static func paced_cap_down(cap: int, refresh_rates: PackedFloat32Array) -> int:
	if cap <= 0 or refresh_rates.is_empty():
		return cap
	var best := 0
	for rate in refresh_rates:
		if not is_finite(rate) or rate <= 0.0:
			continue
		# Half a frame of slack, as in paced_cap(): 59.94 Hz paces a 60 cap.
		var divisor := maxi(1, ceili((rate - 0.5) / cap))
		var paced := roundi(rate / divisor)
		if paced >= 1 and paced <= cap and paced > best:
			best = paced
	return best if best > 0 else cap
```

That listing is the function before the fix. The comment copies `paced_cap`'s half frame, then
subtracts it from the undivided refresh rate.

## The old divisor treated 120.75 as past half refresh

At 120.75 Hz and a 60 cap the old formula is:

```
ceili((120.75 - 0.5) / 60) = ceili(120.25 / 60) = ceili(2.004166…) = 3
roundi(120.75 / 3) = roundi(40.25) = 40
```

Divisor 2 was available. `120.75 / 2` is `60.375`, and `roundi(60.375)` is 60, which is at the cap.
The old test `ceili((rate - 0.5) / cap)` only kept divisor 2 while `rate` stayed at or below 120.5.
120.75 is past that line, so the function jumped to a third of the panel rate.

59.94 Hz still paced a 60 cap under the old formula: `ceili((59.94 - 0.5) / 60)` is 1, and
`roundi(59.94)` is 60. Subtracting `0.5` from the refresh rate is half a frame of that undivided
rate. After a divide by 2, the same `0.5` is only a quarter hertz on the paced rate. The rounding
that decides whether 60.375 becomes 60 happens on the paced rate, so the bound has to be applied
there.

## Round after the divide, and a .5 tie goes up

`roundi` sends a halfway value away from zero, so a positive `.5` rounds up. For the rounded rate
to stay at or below the cap, the divided rate has to sit strictly below `cap + 0.5`. At a 60 cap
that bound is 60.5. The smallest whole divisor is then one more than the floor of
`rate / (cap + 0.5)`:

```gdscript
		# The divided rate must be strictly below cap + 0.5: a tie rounds up.
		var divisor := maxi(1, floori(rate / (cap + 0.5)) + 1)
		var paced := roundi(rate / divisor)
```

At 120.75 Hz:

```
120.75 / 60.5 = 1.995867…
floori(1.995867…) + 1 = 2
roundi(120.75 / 2) = roundi(60.375) = 60
```

At 121 Hz the half rate is exactly 60.5:

```
121 / 2 = 60.5
roundi(60.5) = 61
```

61 is above the cap, so 121 Hz still needs the next divisor. `121 / 60.5` is 2, the floor plus one
is 3, and `roundi(121 / 3)` is `roundi(40.333…)` which is 40. The old formula already returned 40
there. The gap was the rates above 120.5 and below 121, where half refresh still rounds to 60.

## The regression is those two rates

The test added in `tests/test_policy.gd` is the pair:

```gdscript
func test_paced_cap_down_uses_the_rounding_boundary_after_division() -> void:
	assert_eq(Facade.paced_cap_down(60, PackedFloat32Array([120.75])), 60, "60.375 rounds to 60")
	assert_eq(Facade.paced_cap_down(60, PackedFloat32Array([121.0])), 40, "60.5 rounds above 60")
```

The pull request records the regression first: expected 60 fps at 120.75 Hz, got 40 without the
fix. After the fix, `./scripts/run_tests.sh` reported 176 passed under Godot 4.8.

## What I would repeat

- **Apply the half-frame slack after the divide.** `paced_cap` already does that on the way up.
  Subtracting `0.5` from the refresh rate first is a different bound once the rate is halved.
- **A `.5` tie rounds up.** The divided rate has to stay strictly below `cap + 0.5`, or the
  rounded cap exceeds the thermal limit.
- **120.75 Hz and 121 Hz are the pair that splits the bound.** Half of 120.75 rounds to 60. Half
  of 121 rounds to 61, so 40 is the paced cap that stays at or below 60.
