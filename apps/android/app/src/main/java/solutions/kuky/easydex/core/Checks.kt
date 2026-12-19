package solutions.kuky.easydex.core

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import solutions.kuky.kukylink.R

enum class Level { OK, WARN, BAD }

data class Check(val level: Level, val title: Int, val detail: Int)

object Checks {
    /** What does not change while the app is open. */
    fun phone(c: Context) = Phone(
        galaxy = Build.MANUFACTURER.equals("samsung", ignoreCase = true),
        model = Build.MODEL,
        sdk = Build.VERSION.SDK_INT,
        oneUi = oneUi(),
        dex = hasDex(c),
        secondScreen = c.packageManager.hasSystemFeature(PackageManager.FEATURE_ACTIVITIES_ON_SECONDARY_DISPLAYS),
    )

    fun of(phone: Phone): Check = when (phone.support) {
        Support.TESTED -> Check(Level.OK, R.string.support_tested, R.string.support_tested_detail)
        Support.LIKELY -> Check(Level.WARN, R.string.support_likely, R.string.support_likely_detail)
        Support.NO_DEX_FOUND -> Check(Level.WARN, R.string.support_no_dex, R.string.support_no_dex_detail)
        Support.OLD_SYSTEM -> Check(Level.WARN, R.string.support_old, R.string.support_old_detail)
        Support.NOT_GALAXY -> Check(Level.BAD, R.string.support_not_galaxy, R.string.support_not_galaxy_detail)
        Support.NO_SECOND_SCREEN -> Check(Level.BAD, R.string.support_no_screen, R.string.support_no_screen_detail)
    }

    /** Samsung's platform number is the One UI version plus 9, so One UI 8.0 is 170000. */
    private fun oneUi(): Int? =
        runCatching { Build.VERSION::class.java.getField("SEM_PLATFORM_INT").getInt(null) - 90000 }.getOrNull()?.takeIf { it > 0 }

    /**
     * DeX's own app is the only sign trusted here. Neither Samsung's
     * `SEM_DESKTOP_MODE_ENABLED` nor Android's own desktop setting proves DeX: both
     * may exist on Galaxy phones without it.
     */
    private fun hasDex(c: Context): Boolean =
        runCatching { c.packageManager.getPackageInfo("com.sec.android.app.desktoplauncher", 0) }.isSuccess

    /** Whether this app is also installed under the name it had until 0.2. */
    fun oldApp(c: Context) = runCatching { c.packageManager.getPackageInfo("solutions.kuky.desk", 0) }.isSuccess

    fun notifications(c: Context) =
        c.getSystemService(NotificationManager::class.java).areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < 33 ||
                c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)

    fun developer(c: Context) = SystemSettings.read(c, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED) != 0

    fun wifi(c: Context): Boolean {
        val cm = c.getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION") // Wi-Fi may be connected without being the active network.
        return cm.allNetworks.any {
            cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        }
    }

    /** Null when the system does not say. */
    fun wirelessDebugging(c: Context): Boolean? = SystemSettings.read(c, SystemSettings.ADB_WIFI)?.let { it == 1 }

    fun openAbout(c: Context) = open(c, Intent(Settings.ACTION_DEVICE_INFO_SETTINGS))

    fun openWifi(c: Context) = open(c, Intent(Settings.ACTION_WIFI_SETTINGS))

    fun openDeveloper(c: Context) {
        // Settings scrolls to and highlights this row when it knows the key.
        val key = "toggle_adb_wireless"
        open(
            c,
            Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
                .putExtra(":settings:fragment_args_key", key)
                .putExtra(":settings:show_fragment_args", Bundle().apply { putString(":settings:fragment_args_key", key) }),
        )
    }

    fun openNotifications(c: Context) =
        open(c, Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.packageName))

    fun openLink(c: Context, url: Uri) = open(c, Intent(Intent.ACTION_VIEW, url))

    private fun open(c: Context, i: Intent) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { c.startActivity(i) }
            .onFailure { runCatching { c.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
    }
}
