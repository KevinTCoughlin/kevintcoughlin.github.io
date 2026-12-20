---
published: 2026-12-20T16:00:00Z
description: best_exp_golomb_k chose k = 0 for [0, 0, 0, u32::MAX]. Encoding 4294967295 then decoded as 4294967294.
tags:
  - gamedev
  - rust
  - tips
---

# The cheapest parameter decoded u32::MAX one low

In Racer, the Rust bit-packing codec in `codec.rs` picks an Exp-Golomb order with
`best_exp_golomb_k`. Given `[0, 0, 0, u32::MAX]`, it selected `k = 0`. Encoding
`u32::MAX` (`4294967295`) with `put_exp_golomb` at `k = 0` decoded back as
`4294967294`: `Some(4294967294)` instead of `Some(4294967295)`.

This is a codec-level round-trip bug, caught by testing and fuzzing. The game's
own share-code layout uses Rice and gamma, not `best_exp_golomb_k`. The codec was carried over
from another project's simulation codec, where share codes only pass bounded
zigzagged values.

## Gamma encodes `v + 1`

`put_gamma` writes the Elias gamma code of `v + 1`. Its doc comment already
records the precondition: `v` below `u32::MAX`.

```rust
let v = v.saturating_add(1);
let n = 32 - v.leading_zeros();
b.put(0, n - 1);
b.put(v, n);
```

`put_exp_golomb(b, v, k)` writes the quotient `v >> k` with `put_gamma`, then the
low `k` bits. Its doc comment noted `v >> k` below `u32::MAX`.

At `k = 0`, `u32::MAX >> 0` is `u32::MAX`. Calling `.saturating_add(1)` clamps
`u32::MAX + 1` back to `u32::MAX` instead of `2^32`. `get_gamma` decodes those
bits and subtracts `1`, so the value comes back as `u32::MAX - 1` (`4294967294`).

At `k >= 1`, `u32::MAX >> k` is at most `2^31 - 1`. `q + 1` never overflows
`u32`, and `u32::MAX` round-trips.

## The length estimator saturated the same way

`exp_golomb_len` mirrored the same saturation:

```rust
let q = (v >> k).saturating_add(1);
2 * (31 - q.leading_zeros()) + 1 + k
```

Because the cost function saturated too, it undercounted `u32::MAX` at `k = 0`
and treated `k = 0` as the cheapest valid choice.

Verified bit totals for `[0, 0, 0, u32::MAX]`:

| `k` | bits |
| --: | ---: |
|   0 |   66 |
|   1 |   70 |
|   2 |   72 |
|   3 |   74 |

At `k = 0` that is `1 + 1 + 1 + 63`. The 63 is the broken count: it saturates
`u32::MAX + 1` to `u32::MAX`. Without saturation, `u32::MAX` at `k = 0` would be
65 bits on its own. `k = 1` is `2 + 2 + 2 + 64`, and that encoding is valid.

`k = 0` looked cheaper than `k = 1` only because the 63-bit count for the max
value was already wrong. The selector then encoded with the parameter that
violated `put_gamma`'s precondition.

## Keep `k` at least 1 when any value is `u32::MAX`

`best_exp_golomb_k` used to try `(0..16)`. The fix starts at `k = 1` when the
slice contains `u32::MAX`:

```rust
// Gamma adds one to the quotient, so u32::MAX needs at least one low bit.
let min_k = u32::from(values.contains(&u32::MAX));
(min_k..16)
```

The same change went into the Rattle verification mirror,
`verify/rattle-codec/src/codec.rt`. `python3 tools/gen_rattle_codec.py --check`
kept that mirror in sync, and the test vector digest is `0xfdc28c1802142251`.

## The regression test

The regression test is named:

```
selected_exp_golomb_parameter_preserves_max_value
```

It calls `(k, _) = best_exp_golomb_k(&[0, 0, 0, u32::MAX])`, writes `u32::MAX`
with `put_exp_golomb`, and asserts `get_exp_golomb(...) == Some(u32::MAX)`.

The existing selector tests still hold:
`best_exp_golomb_k(&[0, 0, 0, 120]).0 == 0` and
`best_exp_golomb_k(&[40, 50, 60, 70]) == (6, 30)`. `[0, 0, 0, 120]` has no
`u32::MAX`, so `k = 0` remains available for that slice.

## What I would repeat

- **A saturating add is not a substitute for the precondition.** `put_gamma`
  already documented `v` below `u32::MAX`. Saturation hid the overflow and
  changed the decoded value.
- **A cost function that copies the encoder's saturation will pick the broken
  parameter.** `exp_golomb_len` undercounted `u32::MAX` at `k = 0`, so
  `best_exp_golomb_k` treated 66 bits as cheaper than the valid 70.
- **When the estimator and the encoder share a defensive clamp, the optimizer
  can select the exact input that violates the encoder.** The quiet saturation
  became silent data corruption: `4294967295` decoded as `4294967294`.
