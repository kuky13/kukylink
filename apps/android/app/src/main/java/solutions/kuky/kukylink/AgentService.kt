package solutions.kuky.kukylink

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * "Sempre ligado": a foreground service keeps the process (and the agent threads of the Rust core) alive with the
 * screen off. It also turns approval requests into notifications with Aprovar / Recusar.
 */
class AgentService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val shown = mutableSetOf<String>()

    private val tick = object : Runnable {
        override fun run() {
            checkApprovals()
            updateOngoing()
            handler.postDelayed(this, 1500)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val n = ongoing("Conectando…")
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID_ONGOING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID_ONGOING, n)
        Core.call("start")
        solutions.kuky.kukylink.tela.Tela.start(this)
        handler.removeCallbacks(tick)
        handler.post(tick)
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(tick)
        super.onDestroy()
    }

    private fun openApp() = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE)

    private fun ongoing(text: String): Notification = Notification.Builder(this, KukylinkApp.CH_SERVICE)
        .setSmallIcon(R.drawable.ic_notify).setContentTitle("Kukylink ligado").setContentText(text)
        .setContentIntent(openApp()).setOngoing(true).build()

    private var lastText = ""
    private fun updateOngoing() {
        val s = Core.call("status")
        val text = when {
            s.optLong("paused_until") > 0 -> "Pausado"
            s.optBoolean("connected") -> "IA conectada à pasta ${s.optString("workspace").substringAfterLast('/')}"
            !s.optBoolean("paired") -> "Abra o app para conectar à sua conta"
            else -> "Sem conexão, tentando de novo"
        }
        if (text != lastText) {
            lastText = text
            getSystemService(NotificationManager::class.java).notify(ID_ONGOING, ongoing(text))
        }
    }

    private fun checkApprovals() {
        val nm = getSystemService(NotificationManager::class.java)
        val list = Core.call("approvals").optJSONArray("approvals").objects()
        val ids = list.map { it.optString("id") }.toSet()
        for (a in list) {
            val id = a.optString("id")
            if (id in shown) continue
            shown += id
            fun action(label: String, approve: Boolean) = Notification.Action.Builder(null, label,
                PendingIntent.getBroadcast(this, (id + approve).hashCode(), Intent(this, ApprovalReceiver::class.java)
                    .putExtra("id", id).putExtra("approve", approve), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)).build()
            val n = Notification.Builder(this, KukylinkApp.CH_APPROVAL)
                .setSmallIcon(R.drawable.ic_notify).setContentTitle("A IA quer rodar um comando")
                .setContentText(a.optString("command")).setStyle(Notification.BigTextStyle().bigText(a.optString("command")))
                .setContentIntent(openApp()).setAutoCancel(true)
                .addAction(action("Recusar", false)).addAction(action("Aprovar", true)).build()
            nm.notify(id.hashCode(), n)
        }
        // Requests answered in the app or expired: remove their notification.
        for (old in shown.filter { it !in ids }) {
            nm.cancel(old.hashCode())
            shown -= old
        }
    }

    companion object {
        const val ID_ONGOING = 1
        fun start(c: Context) {
            c.startForegroundService(Intent(c, AgentService::class.java))
        }
        fun stop(c: Context) {
            c.stopService(Intent(c, AgentService::class.java))
        }
    }
}

class ApprovalReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val id = i.getStringExtra("id") ?: return
        Core.call("decide", mapOf("id" to id, "approve" to i.getBooleanExtra("approve", false)))
        c.getSystemService(NotificationManager::class.java).cancel(id.hashCode())
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action == Intent.ACTION_BOOT_COMPLETED && Prefs.alwaysOn(c)) AgentService.start(c)
    }
}
