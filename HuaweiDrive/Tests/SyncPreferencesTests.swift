import Foundation
import Testing
@testable import HuaweiDrive

struct SyncPreferencesTests {
    @Test("watchOnLaunch 优先于 syncOnLaunch")
    func watchLaunchTakesPriorityOverSyncLaunch() {
        let suiteName = "SyncPreferencesTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let preferences = SyncPreferences(defaults: defaults)
        preferences.update(syncOnLaunch: true, watchOnLaunch: true)

        #expect(preferences.startupAction() == .watch)
    }

    @Test("关闭 watchOnLaunch 时，syncOnLaunch 会触发单次同步")
    func syncLaunchRunsWhenWatchLaunchDisabled() {
        let suiteName = "SyncPreferencesTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let preferences = SyncPreferences(defaults: defaults)
        preferences.update(syncOnLaunch: true, watchOnLaunch: false)

        #expect(preferences.startupAction() == .sync)
    }
}
