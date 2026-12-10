---
published: 2026-12-10T16:00:00Z
tags:
  - android
  - kotlin
  - tips
---

# The daily job ran before the artwork existed

In [bauhaus-android](https://github.com/cascadiacollections/bauhaus-android) the daily wallpaper kept showing yesterday. The service publishes at about 04:00–04:15 UTC, and the periodic job was landing before that.

[bauhaus-android#194](https://github.com/cascadiacollections/bauhaus-android/pull/194) ([`5a4106b`](https://github.com/cascadiacollections/bauhaus-android/commit/5a4106b1151a7ca23516d998e1fa7a47a2384259)) delays the first run to 04:30 UTC and re-enqueues an existing install once. [bauhaus-android#195](https://github.com/cascadiacollections/bauhaus-android/pull/195) ([`4c913fb`](https://github.com/cascadiacollections/bauhaus-android/commit/4c913fbf3bcc8030848ac41e4460ffb1e368cee4)) catches a later run that has drifted back before the publish, and re-phases from that catch-up. The app is on WorkManager 2.12.0. The same pull request also adds a page when a refresh finds a newer day, and leaves the visible day where it is.

## Delay the first run until 04:30 UTC

A periodic job runs roughly 24 hours after the previous one, so the first run's time of day is the one later runs keep. A job first enqueued between midnight and the publish fetched yesterday's artwork on every run.

`delayUntilNextDailyRun` is the wait from now until the next 04:30 UTC, in `[0, 24h)`. The clock is an injectable `java.time.Clock`, UTC by default. UTC has no daylight saving, so the device's zone does not move the answer.

```kotlin
internal fun delayUntilNextDailyRun(now: Instant, runAt: LocalTime = DAILY_RUN_TIME_UTC): Duration {
    val today = now.atOffset(ZoneOffset.UTC).toLocalDate()
    val todayRun = today.atTime(runAt).toInstant(ZoneOffset.UTC)
    val next = if (todayRun.isBefore(now)) todayRun.plus(Duration.ofDays(1)) else todayRun
    return Duration.between(now, next)
}
```

`DAILY_RUN_TIME_UTC` is 04:30. Exactly at 04:30 the delay is zero. One second later it is just under a day. The tests walk every minute of a UTC day, a year end, and 2028-02-28, the day before the leap day. The 2026 US and EU daylight-saving dates, checked at 01:00 UTC, return the same 210 minutes as any other day.

## A one-hour flex lands an hour early

The request I replaced had a 24 hour interval and a one hour flex:

```kotlin
val workRequest = PeriodicWorkRequestBuilder<WallpaperWorker>(
    repeatInterval = 24.hours.toJavaDuration(),
    flexTimeInterval = 1.hours.toJavaDuration()
)
```

In WorkManager 2.12, `WorkSpec.calculateNextRunTime` applies that flex only to the first run, and only when the flex differs from the interval. `periodCount == 0` starts from `lastEnqueueTime + initialDelay`, then adds `interval - flex`. Keeping the flex next to a delay aimed at 04:30 makes the first run eligible at 03:30 UTC, before the publish. #194 calls that window 03:30–04:30. Later runs use `lastEnqueueTime + interval` and ignore the flex, so it does not hold them to a time of day.

The request is now a 24 hour period and the initial delay, with no flex argument. The test expects `flexIntervalMillis` to equal `repeatIntervalMillis`, which is the case where that offset is not applied.

## UPDATE leaves the old time of day

`KEEP` would leave an already-enqueued job at its old time of day. `UPDATE` does not fix it either. It keeps the existing work's enqueue time and period count, and the initial delay is added only while `periodCount == 0`. A job that has run once keeps its old time of day.

The first `scheduleDaily()` after the upgrade reads `schedule_version` from the `wallpaper_schedule` preferences. Below `SCHEDULE_VERSION` (1) it uses `CANCEL_AND_REENQUEUE`, then stores the version. Later calls use `KEEP`, so opening the app does not restart the delay. Replacing the work on every start would, and a phone opened daily would never reach the run. The unique name is `daily_wallpaper`.

```kotlin
override fun scheduleDaily() {
    val migrate = prefs.getInt(KEY_SCHEDULE_VERSION, 0) < SCHEDULE_VERSION
    WorkManager.getInstance(context).enqueueUniquePeriodicWork(
        WallpaperWorker.WORK_NAME,
        if (migrate) ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE else ExistingPeriodicWorkPolicy.KEEP,
        dailyRequest()
    )
    if (migrate) {
        prefs.edit { putInt(KEY_SCHEDULE_VERSION, SCHEDULE_VERSION) }
    }
}

private fun dailyRequest(): PeriodicWorkRequest = PeriodicWorkRequestBuilder<WallpaperWorker>(Duration.ofDays(1))
    .setInitialDelay(delayUntilNextDailyRun(clock.instant()))
    .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
    .addTag(WallpaperWorker.TAG)
    .build()
```

A legacy job with no delay is replaced once, and the version is recorded. Later starts keep the same work id. Cancel, then schedule again, leaves one job.

## The phase drifts, so catch up from outside the run

Each later run is scheduled about 24 hours after the previous one finished. Doze and constraints delay it further, so over weeks the time of day creeps later and can wrap back into 00:00–04:30 UTC. A run before the publish fetches yesterday again. #194 left that as a known limit. #195 is the follow-up.

A daily run that finds the newest published day older than today's UTC date enqueues one catch-up. The unique name is `catch_up_wallpaper`, and the policy is `REPLACE`, so a second request replaces the one already pending. A catch-up never enqueues another catch-up.

```kotlin
override fun scheduleCatchUp(delay: Duration, rephase: Boolean) {
    val workRequest = OneTimeWorkRequestBuilder<WallpaperWorker>()
        .setInitialDelay(delay)
        .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, CATCH_UP_BACKOFF)
        .setInputData(
            workDataOf(
                WallpaperWorker.KEY_CATCH_UP to true,
                WallpaperWorker.KEY_REPHASE to rephase
            )
        )
        .addTag(WallpaperWorker.TAG)
        .build()

    WorkManager.getInstance(context).enqueueUniqueWork(
        WallpaperWorker.CATCH_UP_WORK_NAME,
        ExistingWorkPolicy.REPLACE,
        workRequest
    )
}
```

Before 04:30 the catch-up waits until 04:30. At or after 04:30 the publish is late, and the wait is 30 minutes. Today's artwork means no catch-up.

```kotlin
internal fun catchUpDelay(now: Instant, newestPublished: LocalDate): Duration? {
    val today = now.atOffset(ZoneOffset.UTC).toLocalDate()
    return when {
        !newestPublished.isBefore(today) -> null
        isBeforeDailyRun(now) -> delayUntilNextDailyRun(now)
        else -> CATCH_UP_BACKOFF
    }
}
```

If the catch-up still finds the day unpublished, it retries while `runAttemptCount + 1 < MAX_RETRIES`. `MAX_RETRIES` is 3, so attempts 0 and 1 return `Result.retry()` and attempt 2 returns `Result.success()`, and the day waits for the next daily run. The request's backoff is exponential from 30 minutes, then 60. The same cap stops a connectivity failure, which returns `Result.failure()` once `runAttemptCount >= MAX_RETRIES`, before another fetch. The catch-up ends in success instead.

```kotlin
private fun retryCatchUp(publishedDate: LocalDate?): Result = if (runAttemptCount + 1 < MAX_RETRIES) {
    Result.retry()
} else {
    AppLogger.info(
        TAG,
        AppLogger.Event("worker_catch_up_give_up", mapOf("date" to "$publishedDate")),
        "Today's artwork is still not published; waiting for the next daily run"
    )
    Result.success()
}
```

Re-phase only when that daily run came before 04:30. That is drift into the window before the publish, not a late publish. The catch-up does it, on attempt 0 only, and only while daily updates are on. Doing it inside the periodic run would cancel that run, because `CANCEL_AND_REENQUEUE` replaces the work that is executing.

```kotlin
private suspend fun rephaseIfAsked() {
    val asked = runAttemptCount == 0 && inputData.getBoolean(KEY_REPHASE, false)
    if (asked && dependencies.settings.schedulingEnabled.first()) {
        dependencies.scheduler.rephaseDaily()
        AppLogger.info(TAG, AppLogger.Event("worker_rephase"), "Re-phased the daily job after drift")
    }
}
```

`rephaseDaily()` enqueues `daily_wallpaper` again with `CANCEL_AND_REENQUEUE` and a fresh delay to the next 04:30. The worker's "now" is its own injectable `Clock`. The delay is computed on the scheduler's clock. Both default to UTC.

A tile tap or the first launch is user-initiated and schedules no catch-up. With daily updates off, nothing is scheduled and nothing is re-phased. `cancelDaily()` cancels a pending catch-up along with the periodic job.

A daily run at 02:00 UTC, with yesterday already applied, schedules one catch-up at 150 minutes with re-phase set, and does not re-phase itself. The catch-up at 04:30 applies the new day and re-phases once. A catch-up that still sees yesterday retries, retries, then succeeds, with no further catch-up and the re-phase only on attempt 0. A run at 05:00 that finds a late publish waits 30 minutes and does not re-phase. A run at 04:35 that gets today's artwork schedules nothing. Two catch-up requests leave one pending. Re-phasing at 04:31 replaces the daily job with one whose delay is 23 hours 59 minutes.

## What I would repeat

- **`initialDelay` applies to the first period only.** In 2.12 that is `periodCount == 0`. A flex is added in that same case, as `initialDelay + (interval - flex)`, so an hour of flex lands an hour early.
- **`UPDATE` will not move a periodic job that has already run.** It keeps the enqueue time and the period count. Cancel and re-enqueue once, record that, then `KEEP`.
- **The next period is about 24 hours after the last run finished.** Doze and constraints add more. The time of day drifts later, and it can wrap.
- **Re-enqueue periodic work from a different job.** Doing it inside the run cancels that run. One unique one-time name, `REPLACE`, a bounded retry, and no further catch-up chained off the catch-up.
