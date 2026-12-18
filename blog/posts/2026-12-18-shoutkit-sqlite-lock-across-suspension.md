---
published: 2026-12-18T16:00:00Z
description: ShoutKit 0.5.1 (86) was killed with 0xdead10cc while Core Data held SQLite. One shared background task covers the lock. A refused save waits until foreground.
tags:
  - ios
  - swift
  - tips
---

# The library save held SQLite across suspension

In [ShoutKit](https://github.com/cascadiacollections/shoutkit), TestFlight build 0.5.1 (86) was killed
once with `EXC_CRASH (SIGKILL)`, `RUNNINGBOARD 0xdead10cc`, on an iPhone 19,4 running iOS 27.3. The
process had been alive for about 76 minutes. Thread 0 was idle in the run loop. Thread 8 was inside
`libsqlite3` via Core Data, on a dispatch queue. The fix is
[shoutkit#326](https://github.com/cascadiacollections/shoutkit/pull/326)
([`94e41a56`](https://github.com/cascadiacollections/shoutkit/commit/94e41a56de9cc6f276af550c32776e0ecd8ee124)).
The listings are from that commit.

## What 0xdead10cc means

iOS suspended the process while it held a file lock or a SQLite lock. Apple's note on this code is to
call `beginBackgroundTask` before the write, and to end the task only after the lock is released. A
task per query is the other failure: enough overlapping power assertions that SpringBoard gets
killed. If a task cannot start because the process is already suspending, the write does not start.

The symbol names elsewhere in the log are scrambled (ogg symbols attributed to the kernel). The
library names are the part that can be trusted.

## The library store stays in the app sandbox

The library store lives in the app sandbox. The widget reads favorites from a JSON file in
`group.com.cascadiacollections.holmdel`. The crashing thread is Core Data, which is the library
store.

## The lock outlived context.save()

The main thread was idle. It was not inside `context.save()`. The lock outlived the call that started
it.

Two writes run outside the foreground. `PlaybackController.onTrackHeard` saves listening history,
including during background audio, and `LibraryStore.save` commits it. `BackgroundRefreshController`
then saves a refreshed stream URL.

iCloud sync is on by default. With it on, `save()` returning is not the end of the lock.
`NSPersistentCloudKitContainer` keeps using the store on its own queue for export and import.

SwiftData autosaves by default. That can start a write as the scene goes to the background, outside
either of those calls. The diagnostics store already turns autosave off. The library context did
not.

## One task, shared by ticket

The phone installs one `StoreLockCoordinator`. It is `@MainActor` and `public`, in
`Packages/Persistence/Sources/Persistence/StoreLockCoordinator.swift`. A private
`CoalescedBackgroundAssertion` hands out tickets. Nested or overlapping saves share one
`UIApplication.beginBackgroundTask(withName: "shoutkit.store-lock")`. A second `begin` while that
task is live does not create another.

```swift
    func acquire() -> Hold? {
        if refused {
            return nil
        }
        if outstanding.isEmpty {
            guard begin() else {
                refused = true
                return nil
            }
        }
        nextID += 1
        outstanding.insert(nextID)
        return Hold(generation: generation, id: nextID)
    }
```

`release` ends the task when the last ticket for this generation is gone:

```swift
    func release(_ hold: Hold) {
        guard hold.generation == generation,
              outstanding.remove(hold.id) != nil
        else { return }
        if outstanding.isEmpty {
            end()
        }
    }
```

When the system expires the task, `invalidate` bumps the generation and drops every ticket. A later
`release` from a stale ticket cannot end the replacement task, and it does not end the expired one a
second time:

```swift
    func invalidate() {
        generation += 1
        outstanding.removeAll()
    }
```

A foreground save takes no ticket. `performLocked` acquires only while the phase is background. A
refusal marks the save deferred and does not run the body. Later saves stay skipped until the app is
foreground again, because `acquire` returns nil while `refused` is set:

```swift
        if background {
            guard let hold = assertion.acquire() else {
                deferred = true
                return .deferred
            }
            saveHold = hold
        } else {
            saveHold = nil
        }
```

Fetches are not wrapped.

## Inactive is the way into suspension

`HolmdelApp/Holmdel/StoreBackgroundAssertion.swift` is the phone's end of the coordinator. It treats
`.inactive` and `.background` as background. `.inactive` is the transition into suspension, including
the one that produced this crash:

```swift
    private static func phase() -> StoreExecutionPhase {
        switch UIApplication.shared.applicationState {
        case .active:
            .foreground
        case .inactive, .background:
            // Inactive is the transition into suspension, including the one
            // that produced 0xdead10cc. A lock taken here still needs the task.
            .background
        @unknown default:
            .background
        }
    }
```

`UIKitBackgroundTask.begin` asks for the task by name. The expiration handler can run before
`beginBackgroundTask` returns, on another queue. `ExpireGate` records that. A token ties the handler
to this `begin`, so a handler that already ran cannot end the next task. If the gate is already
expired, or the identifier is `.invalid`, `begin` returns false:

```swift
        let id = UIApplication.shared.beginBackgroundTask(withName: "shoutkit.store-lock") { [weak self] in
            gate.markExpired()
            Task { @MainActor in
                self?.finishExpiration(token: token)
            }
        }
        if gate.isExpired || id == .invalid {
            expirationToken = nil
            if id != .invalid {
                UIApplication.shared.endBackgroundTask(id)
            }
            return false
        }
```

A false return is that refusal. The save does not run, and neither does the next one, until the app
is foreground again.

## Autosave stays off

`LibraryStore` turns autosave off in `init`, coordinator or not. An automatic save at suspension
would be a SQLite lock nothing gets to bracket:

```swift
    public init(context: ModelContext, lockCoordinator: StoreLockCoordinator? = nil) {
        self.context = context
        self.lockCoordinator = lockCoordinator
        context.autosaveEnabled = false
```

`save(operation:)` goes through `commit()` in
`Packages/Persistence/Sources/Persistence/LibraryStore+Lock.swift`. A skipped lock is not a failed
save. The edits stay in the context. Nothing is rolled back:

```swift
            // Deferred, not failed: the edits stay in the context and nothing
            // is rolled back. The next foreground flushes them.
            guard try commit() else { return false }
```

With a coordinator, `commit` runs `context.save()` inside the lock:

```swift
        return try lockCoordinator.performLocked {
            try self.context.save()
        } == .performed
```

Without one, it saves directly. Watch and TV take that path:

```swift
        guard let lockCoordinator else {
            try context.save()
            return true
        }
```

The next foreground calls `noteScenePhaseForLock()`. It turns autosave off again, in case a view
reset it, and flushes when the coordinator says a save is waiting:

```swift
    func noteScenePhaseForLock() {
        context.autosaveEnabled = false
        guard let lockCoordinator, lockCoordinator.refreshForCurrentPhase() else { return }
        flushDeferredSave()
    }
```

`flushDeferredSave` writes only when the context still has changes. A clean context clears the
deferred flag and returns:

```swift
    func flushDeferredSave() {
        guard context.hasChanges else {
            lockCoordinator?.clearDeferred()
            return
        }
        save(operation: "flush deferred library save")
    }
```

`HolmdelApp` calls `noteScenePhaseForLock()` on every scene-phase change. Launch calls it too. A
background launch never gets a later phase change to cover a mirror event that started while the
container was opening. The foreground flush takes no background task. The phase is foreground, so
`performLocked` does not acquire one.

## CloudKit keeps the store after save() returns

The coordinator observes `NSPersistentCloudKitContainer.eventChangedNotification`. The closure copies
the event id, and whether the event is still running, before the hop to the main actor. `Notification`
is not `Sendable`:

```swift
        mirrorObserver = center.addObserver(
            forName: NSPersistentCloudKitContainer.eventChangedNotification,
            object: nil,
            queue: .main,
        ) { [weak self] notification in
            // Pull the Sendable fields out before the main-actor hop.
            // `Notification` itself is not safe to send across.
            let key = NSPersistentCloudKitContainer.eventNotificationUserInfoKey
            let event = notification.userInfo?[key] as? NSPersistentCloudKitContainer.Event
            let identifier = event?.identifier
            let stillRunning = event.map { $0.endDate == nil }
            MainActor.assumeIsolated {
```

A running event acquires a ticket while the phase is background. Setup, import, and export are that
event. The end notification releases the ticket. An event that started in the foreground gets its
ticket when the app backgrounds. `AppDependencies` creates the coordinator and starts observing before the
container opens, so a setup event is not missed. After the container opens it sets
`coversMirrorFollowUp` from `ShoutKitModelContainer.isCloudSyncActive`:

```swift
        // Before the container opens, so a CloudKit setup event is observed
        // rather than missed. The phone is the process the 0xdead10cc crash
        // was recorded on; watch and TV keep the unbracketed save.
        let storeLock = StoreBackgroundAssertion.makeCoordinator()
        storeLock.observeMirrorEvents()
        let container = makeLibraryContainer(settings: settings)
```

When sync is on, a background save also holds the task for one second after `save()` returns. That
is the gap before the export's own event arrives. It is one follow-up for the save, not a task per
query:

```swift
    /// How long a save keeps the task after it returns, when iCloud mirroring
    /// is on. The export starts on another queue once `save()` has returned,
    /// and its event notification is what extends the task for the real lock.
    /// One second is the gap between those two, not a per-query assertion.
    static let mirrorFollowUp: Duration = .seconds(1)
```

Returning to the foreground drops that follow-up and bumps its token. A callback that was already
scheduled sees the new token and does not release a task acquired for a later backgrounding.

## What reaches disk

The commit adds 15 Swift Testing cases, in `LibraryStoreSuspensionTests.swift` and
`StoreLockCoordinatorTests.swift`.

One case checks that the library context has autosave off. The other two use a file-backed store and
a second context, which reads what reached disk. The writing context also sees unsaved rows. An
allowed background save of `"Heard"` is on disk. A refused save leaves `["Kept"]` on disk, holds the
waiting edit in memory, and flushes `["Waiting", "Kept"]` on the next foreground:

```swift
        #expect(store.lastErrorMessage == nil)
        #expect(try titles(in: container) == ["Kept"])
        #expect(try titles(in: store.context) == ["Waiting", "Kept"])

        counters.phase = .foreground
        store.noteScenePhaseForLock()

        #expect(try titles(in: container) == ["Waiting", "Kept"])
```

The coordinator tests stub `begin` and `end`. A foreground save begins nothing and ends nothing.
Nested background saves share the task, one begin and one end:

```swift
        coordinator.performLocked {
            #expect(coordinator.performLocked {} == .performed)
        }

        #expect(counters.begins == 1)
        #expect(counters.ends == 1)
```

A refused `begin` skips that save and the next one. The body does not run, `begins` stays 1, and
`ends` stays 0. A foreground refresh clears the refusal, and the next background save runs. A thrown
save still ends the task. Expiration inside the save does not end it a second time: `begins` is 1
and `ends` is 0.

A mirror event in the background holds the task until it ends. Starting the event in the foreground
and then backgrounding starts the task. The one-second follow-up keeps the task after the save
returns, and a mirror event that is still running outlives that follow-up. Foregrounding ends the
follow-up's task. The late callback does not end it again:

```swift
        counters.phase = .foreground
        #expect(coordinator.refreshForCurrentPhase() == false)
        #expect(counters.ends == 1)

        finish()
        #expect(counters.ends == 1)
```

## Not done

I have not reproduced this on a device. A simulator cannot show that iOS no longer sends
`0xdead10cc`.

The diagnostics store is still unprotected. Sharing defaults to off, its autosave was already off,
and its persist runs off the main actor. A listener who turned diagnostics on can still hit this
with that file.

Watch and TV build `LibraryStore` without a coordinator. They get autosave off, the same explicit
saves as before, and no background task. The crash was the phone.
