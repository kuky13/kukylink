package solutions.kuky.easydex.core

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Settings

/**
 * Changes to the phone's own settings. The previous value is on disk before
 * anything changes, so it can be put back even if the app is killed.
 */
object SystemSettings {
    const val ADB_WIFI = "adb_wifi_enabled"

    private fun journal(c: Context) = c.getSharedPreferences("journal", Context.MODE_PRIVATE)

    fun canWrite(c: Context) =
        c.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    /** Null when the system does not let us see it. */
    fun read(c: Context, name: String): Int? =
        runCatching { Settings.Global.getInt(c.contentResolver, name, 0) }.getOrNull()

    /** Returns whether the setting now has [value]. */
    @Synchronized
    @SuppressLint("ApplySharedPref", "UseKtx") // It must be on disk before the change.
    fun change(c: Context, name: String, value: Int): Boolean {
        val old = read(c, name) ?: return false
        if (old == value) return true
        if (!canWrite(c)) return false
        val j = journal(c)
        if (!j.contains(name) && !j.edit().putInt(name, old).commit()) return false
        return runCatching { Settings.Global.putInt(c.contentResolver, name, value) }.getOrDefault(false)
    }

    /** Puts back every recorded value. What fails stays recorded for next time. */
    @Synchronized
    @SuppressLint("ApplySharedPref", "UseKtx")
    fun restore(c: Context) {
        val j = journal(c)
        for ((name, old) in j.all) {
            val ok = runCatching { Settings.Global.putInt(c.contentResolver, name, old as Int) }.getOrDefault(false)
            if (ok) j.edit().remove(name).commit()
        }
    }

    fun pending(c: Context): Boolean = journal(c).all.isNotEmpty()
}
