---
published: 2026-12-16T16:00:00Z
description: Minecraft 26.3 removed swing_animation. rpe-paintball sent it in one item string with the marker's trigger, so Paper refused the item and the gun couldn't fire.
tags:
  - minecraft
  - gamedev
  - tips
---

# One removed component took the trigger with it

On Paper 26.3 the paintball marker would not fire. Bots, the arena and auto-join worked. Holding fire did nothing. [rpe-paintball](https://github.com/resourcepack-ai/rpe-paintball) put `minecraft:swing_animation` in one item string with the consumable that is the trigger. 26.3 removed that component, so `createItemStack` refused the whole string and the gun could not fire. The fix parses the hands and the trigger separately. The upstream pull request is open: [rpe-paintball#23](https://github.com/resourcepack-ai/rpe-paintball/pull/23) ([`7eaf381`](https://github.com/resourcepack-ai/rpe-paintball/commit/7eaf3811828de0b693074b824beb6b13c681bd53)).

RPE Paintball 0.5.2 is public and GPL-3.0, on Hangar, used with RP Engine 0.3.6. I first guessed Bedrock: the marker is `PAPER`, and a Geyser touch client might not right-click air. The carrot-on-a-stick workaround was dropped once `Loadout` showed the real cause.

## One string, one refusal

Bukkit has no API for these 1.21.11+ item components, so `Loadout` in `ai.resourcepack.addons.paintball.game` writes them as the string `/give` takes. The server parses that with `Bukkit.getItemFactory().createItemStack(spec)`, from `meta.getAsComponentString()` plus the extra components.

A firing marker joined the two strings:

```java
return withComponents(item, fires ? MARKER_HANDS + "," + MARKER_TRIGGER : MARKER_HANDS);
```

`MARKER_HANDS` was the swing and the reach:

```java
private static final String MARKER_HANDS = "minecraft:swing_animation={type:\"none\"},"
        + "minecraft:attack_range={min_reach:0f,max_reach:0f,min_creative_reach:0f,max_creative_reach:0f,hitbox_margin:0f}";
```

`MARKER_TRIGGER` is the consumable and the use effects:

```text
minecraft:consumable={consume_seconds:3600f,animation:"none",sound:"minecraft:intentionally_empty",has_consume_particles:false}
minecraft:use_effects={can_sprint:true,speed_multiplier:1.0f,interact_vibrations:false}
```

Holding use "eats" it for an hour and never finishes, so the hand stays raised. Reach at 0 makes a left click aim.

On Paper 26.3 build 273, `createItemStack` threw `IllegalArgumentException`. Steve recorded it as `Unknown item component 'minecraft:swing_animation'`. The old catch returned the item unchanged, and the one-time warning said the marker still fires:

```java
} catch (IllegalArgumentException e) {
    if (!warnedComponents) {
        warnedComponents = true;
        Bukkit.getLogger().warning("[RPEPaintball] The server would not take the marker's components ("
                + e.getMessage() + "). It still fires, but a left click swings instead of aiming.");
    }
    return item;
}
```

That warning was false here. The consumable was in the same string, so it never landed. Combat fires only while the hand is raised on the marker:

```java
boolean held = p.isHandRaised() && Loadout.isMarker(content, p.getItemInUse());
```

With no consumable, the hand never raises, and the marker never fires.

## What 26.3 changed

26.3 removed `minecraft:swing_animation` and split it into `minecraft:attack_animation` and `minecraft:interact_animation`. The left click is the attack, so 26.3 is asked for `attack_animation` with `duration:0`. There, duration is a non-negative int, and 0 means no swing. A 1.21.11 through 26.2 server still has `swing_animation`.

## Ask for each piece on its own

`MARKER_REACH` is that `attack_range` at 0. `MARKER_HANDS` tries three strings, newest first, and the trigger is in none of them.

```java
private static final String MARKER_ATTACK_ANIMATION = "minecraft:attack_animation={type:\"none\",duration:0}";

private static final String MARKER_SWING_ANIMATION = "minecraft:swing_animation={type:\"none\"}";

private static final List<String> MARKER_HANDS = List.of(
        MARKER_ATTACK_ANIMATION + "," + MARKER_REACH,
        MARKER_SWING_ANIMATION + "," + MARKER_REACH,
        MARKER_REACH);
```

`markerComponentPlan` takes the first hands string the server accepts. The trigger is never passed to that predicate and never joined onto a hands string:

```java
static List<String> markerComponentPlan(boolean fires, Predicate<String> handsAccepted) {
    String hands = null;
    for (String attempt : MARKER_HANDS) {
        if (handsAccepted.test(attempt)) {
            hands = attempt;
            break;
        }
    }
    if (hands == null) return fires ? List.of(MARKER_TRIGGER) : List.of();
    return fires ? List.of(hands, MARKER_TRIGGER) : List.of(hands);
}
```

`withComponents(item, fires)` probes once and caches the accepted hands string (`acceptedHands`, `probedHands`). If that string is later refused, it probes again. `parseComponents` throws, and the trigger is parsed on its own afterwards.

## Warnings that say what was lost

Three warnings, each said once. Only `triggerWarning` says the marker will not fire.

`swingWarning` is a refused animation with the reach kept. With the trigger in place: "It still fires, but a left click swings instead of aiming." Without it: "A left click swings instead of aiming." `handsWarning` is the reach refused too: a left click swings and can hit somebody, and "It still fires" is included only when the trigger landed. `triggerWarning` says "The server would not take the marker's trigger (…). The marker will not fire."

## Tested on 26.3, not on older servers

`LoadoutTest` has seven tests: the attempt order, the 26.3 plan, the 1.21.11 through 26.2 plan, the reach-only fallback, a refused animation not dropping the trigger, a non-firing marker having no trigger, and the warning wording. `build.gradle` adds `testImplementation 'org.spigotmc:spigot-api:1.21.4-R0.1-SNAPSHOT'`, because `Loadout` touches Bukkit when the class loads. All 12 tests pass.

The patched jar booted cleanly on mc-dev, Paper 26.3. I fired the marker from an iPhone, Bedrock through Geyser, and it fired. The log showed zero `[RPEPaintball]` warnings, so `attack_animation` was accepted.

Steve's report says it hits Java and Bedrock alike. I did not live-test a Java client or a 1.21.11 through 26.2 server. Those paths are the unit tests only.

On Bedrock touch, hold-to-fire can stay latched until a hit or a slot change. Combat fires every tick while `isHandRaised()`, and Geyser can leave use set. That is upstream, and it is not part of this patch.

The change is three files, +257/-26, one commit. The upstream pull request is open. It had no reviews, no comments, and no CI checks.

## What I would repeat

- **Keep an optional component out of the parse the feature needs.** The swing only changes the animation. The consumable is the trigger, and one refusal took both.
- **Ask for each piece on its own, newest first,** so a refused animation cannot drop the trigger.
- **Say what was lost.** "It still fires" only when the trigger landed.
