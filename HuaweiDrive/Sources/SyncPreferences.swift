import Foundation

enum SyncStartupAction: Equatable {
    case none
    case sync
    case watch
}

final class SyncPreferences {
    private enum Keys {
        static let syncOnLaunch = "syncOnLaunch"
        static let watchOnLaunch = "watchOnLaunch"
    }

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var syncOnLaunch: Bool {
        get { defaults.bool(forKey: Keys.syncOnLaunch) }
        set { defaults.set(newValue, forKey: Keys.syncOnLaunch) }
    }

    var watchOnLaunch: Bool {
        get {
            if defaults.object(forKey: Keys.watchOnLaunch) == nil {
                return true
            }
            return defaults.bool(forKey: Keys.watchOnLaunch)
        }
        set { defaults.set(newValue, forKey: Keys.watchOnLaunch) }
    }

    func startupAction() -> SyncStartupAction {
        if watchOnLaunch { return .watch }
        if syncOnLaunch { return .sync }
        return .none
    }

    func snapshot(configuration: SyncConfiguration, versionText: String) -> SyncSettingsSnapshot {
        SyncSettingsSnapshot(
            configuration: configuration,
            syncOnLaunch: syncOnLaunch,
            watchOnLaunch: watchOnLaunch,
            versionText: versionText
        )
    }

    func update(syncOnLaunch: Bool, watchOnLaunch: Bool) {
        self.syncOnLaunch = syncOnLaunch
        self.watchOnLaunch = watchOnLaunch
    }
}
