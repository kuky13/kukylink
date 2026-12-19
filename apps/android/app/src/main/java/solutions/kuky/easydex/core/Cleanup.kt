package solutions.kuky.easydex.core

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import solutions.kuky.easydex.session.Desk

/**
 * Runs after a restart of the phone or an update of the app, both of which can end
 * a desktop midway. `App` already does this when the process starts, so it is usually done by now.
 */
class Cleanup : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            // A desktop opened meanwhile still needs what it changed.
            if (!Desk.running) SystemSettings.restore(context)
        }
    }
}
