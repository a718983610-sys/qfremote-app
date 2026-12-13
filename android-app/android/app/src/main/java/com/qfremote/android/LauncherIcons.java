package com.qfremote.android;

import android.content.ComponentName;
import android.content.pm.PackageManager;

/** Only switch the two identically labelled launcher entries, never the host. */
final class LauncherIcons {
    private LauncherIcons() {}

    static boolean select(PackageManager pm, String packageName, boolean pro) {
        ComponentName standard = new ComponentName(
                packageName, "com.qfremote.android.MainActivityStandard");
        ComponentName premium = new ComponentName(
                packageName, "com.qfremote.android.MainActivityPro");
        ComponentName next = pro ? premium : standard;
        ComponentName previous = pro ? standard : premium;
        try {
            // Make the requested launcher available *before* touching the old
            // one, also on expiry. Partial failure must leave a usable entry.
            if (!enabled(pm, next, !pro)) {
                pm.setComponentEnabledSetting(next,
                        PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                        PackageManager.DONT_KILL_APP);
            }
            if (!enabled(pm, next, !pro)) return false;
            if (enabled(pm, previous, pro)) {
                pm.setComponentEnabledSetting(previous,
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                        PackageManager.DONT_KILL_APP);
            }
            return enabled(pm, next, !pro) && !enabled(pm, previous, pro);
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    private static boolean enabled(PackageManager pm, ComponentName name, boolean defaultOn) {
        int state = pm.getComponentEnabledSetting(name);
        return state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
                ? defaultOn : state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
    }
}
