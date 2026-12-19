package solutions.kuky.easydex.session

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import solutions.kuky.easydex.DexActivity
import solutions.kuky.kukylink.R
import solutions.kuky.easydex.core.Checks
import solutions.kuky.easydex.core.Codecs
import solutions.kuky.easydex.core.Keys
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.core.NativeException
import solutions.kuky.easydex.core.Ports
import solutions.kuky.easydex.core.Prefs
import solutions.kuky.easydex.core.Preset
import solutions.kuky.easydex.core.SystemSettings
import solutions.kuky.easydex.viewer.ViewerActivity
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Owns the desktop and the pairing, so both survive the user leaving the app. */
class DeskService : Service() {
    /** Desktop and pairing each get a thread: an abandoned pairing must not hold the desktop back. */
    private val workers = Executors.newCachedThreadPool()
    private val desk = AtomicBoolean()
    private val pairing = AtomicBoolean()

    @Volatile private var stopRequested = false
    @Volatile private var restart = false

    /** Asked to open while the previous one was still closing. Main thread only. */
    private var startAgain = false
    @Volatile private var pairingCancelled = false
    @Volatile private var handle = 0L
    private val codes = ArrayBlockingQueue<String>(1)

    private val notifications get() = getSystemService(NotificationManager::class.java)
    private val heat = PowerManager.OnThermalStatusChangedListener(::onHeat)

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        notifications.createNotificationChannels(
            listOf(
                NotificationChannel(DESK, getString(R.string.channel_desk), NotificationManager.IMPORTANCE_LOW),
                NotificationChannel(PAIR, getString(R.string.channel_pair), NotificationManager.IMPORTANCE_HIGH),
                NotificationChannel(ALERT, getString(R.string.channel_alert), NotificationManager.IMPORTANCE_HIGH),
            ),
        )
        getSystemService(PowerManager::class.java).addThermalStatusListener(mainExecutor, heat)
    }

    override fun onDestroy() {
        getSystemService(PowerManager::class.java).removeThermalStatusListener(heat)
        stopRequested = true
        pairingCancelled = true
        if (handle != 0L) Native.stop(handle)
        workers.shutdown()
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            START -> {
                foreground(deskNotification(getString(R.string.state_connecting)))
                pairingCancelled = true
                if (desk.compareAndSet(false, true)) launchDesk() else if (stopRequested) startAgain = true
            }
            STOP -> {
                stopRequested = true
                startAgain = false
                if (handle != 0L) Native.stop(handle) else if (!desk.get()) finish()
            }
            PERFORMANCE -> {
                Prefs(this).preset = Preset.PERFORMANCE
                notifications.cancel(ID_ALERT)
                if (handle != 0L) {
                    restart = true
                    Native.stop(handle)
                } else {
                    finish()
                }
            }
            PAIR_START -> {
                foreground(pairNotification(getString(R.string.pair_search), askCode = false))
                if (pairing.compareAndSet(false, true)) {
                    pairingCancelled = false
                    workers.execute(::runPairing)
                }
            }
            PAIR_CODE -> {
                val code = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_CODE)?.toString()
                    ?: intent.getStringExtra(KEY_CODE).orEmpty()
                codes.offer(code.filter(Char::isDigit))
                finish()
            }
            PAIR_CANCEL -> {
                pairingCancelled = true
                if (!pairing.get()) finish()
            }
            else -> finish()
        }
        return START_NOT_STICKY
    }

    private fun finish() {
        if (desk.get() || pairing.get()) return
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    // --- Desktop ------------------------------------------------------------

    private fun launchDesk() {
        stopRequested = false
        Desk.state.value = DeskState.Connecting
        workers.execute(::runDesk)
    }

    private fun runDesk() {
        var failure: String? = null
        try {
            var retries = 0
            while (!stopRequested) {
                if (retries > 0) awaitWifi()
                val began = System.nanoTime()
                val end = runCatching { session() }.getOrElse { (it as? NativeException)?.code ?: "internal" }
                if (restart && !stopRequested) {
                    restart = false
                    continue
                }
                if (stopRequested || end == null) break
                // A long session that drops deserves a fresh set of attempts.
                if (System.nanoTime() - began > 60_000_000_000) retries = 0
                if (end !in RETRY || retries++ >= 3) {
                    failure = end
                    break
                }
                status(DeskState.Reconnecting, R.string.state_reconnecting)
                Thread.sleep(1000L * retries)
            }
        } finally {
            status(DeskState.Stopping, R.string.state_stopping)
            SystemSettings.restore(this)
            Desk.stats.value = null
            Desk.hot.value = false
            val shown = failure ?: if (stoppedByHeat) "heat" else null
            stoppedByHeat = false
            restart = false
            // Where requests to open arrive too, so none can fall between these lines.
            mainExecutor.execute {
                if (startAgain) {
                    startAgain = false
                    launchDesk()
                } else {
                    desk.set(false)
                    Desk.state.value = shown?.let(DeskState::Failed) ?: DeskState.Idle
                    finish()
                }
            }
        }
    }

    /** Changing networks takes a few seconds, and Android turns wireless debugging off meanwhile. */
    private fun awaitWifi() {
        val limit = SystemClock.elapsedRealtime() + 30_000
        while (!Checks.wifi(this) && !stopRequested && SystemClock.elapsedRealtime() < limit) Thread.sleep(500)
    }

    /** Runs one desktop until it ends. Returns null after a requested stop, or why it ended. */
    private fun session(): String? {
        if (!Checks.wifi(this)) return "no_wifi"
        SystemSettings.change(this, SystemSettings.ADB_WIFI, 1)
        val port = Ports.find(this, Ports.CONNECT, 12_000) { stopRequested } ?: return "no_port"
        if (stopRequested) return null
        if (Checks.oldApp(this)) {
            // The brackets keep the search from finding itself.
            val other = Native.shell(port, Keys.load(this), "pgrep -f '/[k]ukydesk-[0-9a-f]*[.]jar' || true")
            if (other.isNotBlank()) return "old_app"
        }
        val d = Prefs(this).display()
        val server = assets.open("scrcpy-server.bin").use { it.readBytes() }
        val h265 = Prefs(this).options.h265 && Codecs.h265
        val h = Native.start(port, Keys.load(this), server, d.width, d.height, d.dpi, d.fps, d.bitrate, h265)
        handle = h
        try {
            // A stop between the check above and here would otherwise be lost.
            if (stopRequested) Native.stop(h)
            var seen = SystemClock.elapsedRealtime()
            while (true) {
                val now = SystemClock.elapsedRealtime()
                val idle = Prefs(this).options.idleStop
                if (Desk.watched || idle == 0) {
                    seen = now
                } else if (now - seen >= idle * 60_000L && !stopRequested) {
                    Native.note("nobody watching for $idle min")
                    stopRequested = true
                    Native.stop(h)
                }
                val event = (Native.poll(h, 1000) ?: continue).split(' ')
                when (event[0]) {
                    "state" -> when (event[1]) {
                        "Starting" -> status(DeskState.Starting, R.string.state_starting)
                        "Stopping" -> status(DeskState.Stopping, R.string.state_stopping)
                    }
                    "size" -> status(DeskState.Active(h, event[1].toInt(), event[2].toInt(), h265), R.string.state_active)
                    "ended" -> return event.getOrNull(1)
                }
            }
        } finally {
            handle = 0
            Native.free(h)
        }
    }

    private fun status(s: DeskState, text: Int) {
        Desk.state.value = s
        notifications.notify(ID, deskNotification(getString(text)))
    }

    @Volatile private var stoppedByHeat = false

    private fun onHeat(level: Int) {
        if (!desk.get()) return
        Native.note("thermal status $level")
        Desk.hot.value = level >= PowerManager.THERMAL_STATUS_SEVERE
        if (level >= PowerManager.THERMAL_STATUS_CRITICAL) {
            stoppedByHeat = true
            stopRequested = true
            if (handle != 0L) Native.stop(handle)
        } else if (Desk.hot.value && Prefs(this).preset != Preset.PERFORMANCE) {
            val n = Notification.Builder(this, ALERT)
                .setSmallIcon(R.drawable.ic_desk)
                .setColor(getColor(R.color.orange))
                .setContentTitle(getString(R.string.heat_title))
                .setContentText(getString(R.string.heat_text))
                .setAutoCancel(true)
                .addAction(action(R.string.heat_action, PERFORMANCE))
                .build()
            notifications.notify(ID_ALERT, n)
        }
    }

    // --- Pairing ------------------------------------------------------------

    private fun runPairing() {
        try {
            val limit = SystemClock.elapsedRealtime() + PAIR_LIMIT
            while (!pairingCancelled) {
                if (SystemClock.elapsedRealtime() > limit) {
                    Desk.pairing.value = PairState.Failed("pair_timeout")
                    return
                }
                pairStatus(PairState.Searching, R.string.pair_search, askCode = false)
                val port = Ports.find(this, Ports.PAIRING, 10_000) { pairingCancelled } ?: continue
                pairStatus(PairState.CodeNeeded, R.string.pair_code, askCode = true)
                codes.clear()
                var code: String? = null
                val patience = SystemClock.elapsedRealtime() + 120_000
                while (code == null && !pairingCancelled && SystemClock.elapsedRealtime() < patience) {
                    code = codes.poll(500, TimeUnit.MILLISECONDS)
                }
                if (code == null) continue
                pairStatus(PairState.Working, R.string.pair_working, askCode = false)
                val key = Keys.load(this)
                try {
                    Native.pair(port, code, key)
                } catch (e: NativeException) {
                    Desk.pairing.value = PairState.Failed(e.code)
                    notifications.notify(ID, pairNotification(getString(R.string.pair_failed), askCode = false))
                    // Long enough to read. The dialog shows a new code and port afterwards.
                    Thread.sleep(3500)
                    continue
                }
                Prefs(this).paired = true
                authorise(key)
                Desk.pairing.value = PairState.Done
                notifications.notify(ID_ALERT, doneNotification())
                return
            }
            Desk.pairing.value = PairState.Idle
        } catch (e: Exception) {
            Desk.pairing.value = PairState.Failed((e as? NativeException)?.code ?: "internal")
        } finally {
            pairing.set(false)
            mainExecutor.execute(::finish)
        }
    }

    /** Lets the app turn wireless debugging on later. Everything works without it, with one more step. */
    private fun authorise(key: ByteArray) {
        val port = Ports.find(this, Ports.CONNECT, 8_000) { pairingCancelled } ?: return
        runCatching { Native.shell(port, key, "pm grant $packageName android.permission.WRITE_SECURE_SETTINGS") }
            .onFailure { Native.note("grant failed: ${(it as? NativeException)?.code}") }
    }

    private fun pairStatus(s: PairState, text: Int, askCode: Boolean) {
        Desk.pairing.value = s
        notifications.notify(ID, pairNotification(getString(text), askCode))
    }

    // --- Notifications ------------------------------------------------------

    private fun foreground(n: Notification) {
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID, n)
    }

    private fun service(name: String, mutable: Boolean = false) = PendingIntent.getService(
        this, name.hashCode(), Intent(this, DeskService::class.java).setAction(name),
        PendingIntent.FLAG_UPDATE_CURRENT or
            // Android fills the typed code into the intent, which needs a mutable one. It names our own class.
            if (!mutable) PendingIntent.FLAG_IMMUTABLE else if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0,
    )

    private fun action(text: Int, name: String) =
        Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_desk), getString(text), service(name)).build()

    private fun screen(to: Class<*>) = PendingIntent.getActivity(
        this, 1, Intent(this, to).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
    )

    private fun base(channel: String, text: String) = Notification.Builder(this, channel)
        .setSmallIcon(R.drawable.ic_desk)
        .setColor(getColor(R.color.orange))
        .setContentText(text)
        .setOnlyAlertOnce(true)

    private fun deskNotification(text: String): Notification = base(DESK, text)
        .setContentTitle(getString(R.string.app_name))
        .setContentIntent(screen(if (Desk.state.value is DeskState.Active) ViewerActivity::class.java else DexActivity::class.java))
        .setOngoing(true)
        .addAction(action(R.string.stop, STOP))
        .apply { if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
        .build()

    private fun pairNotification(text: String, askCode: Boolean): Notification = base(PAIR, text)
        .setContentTitle(getString(R.string.pair_title))
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setContentIntent(screen(DexActivity::class.java))
        // Alerts again at the moment the user has to act.
        .setOnlyAlertOnce(!askCode)
        .setOngoing(true)
        .apply {
            if (askCode) {
                val input = RemoteInput.Builder(KEY_CODE).setLabel(getString(R.string.pair_hint)).build()
                addAction(
                    Notification.Action.Builder(
                        Icon.createWithResource(this@DeskService, R.drawable.ic_desk),
                        getString(R.string.pair_reply), service(PAIR_CODE, mutable = true),
                    ).addRemoteInput(input).build(),
                )
            }
            if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        }
        .addAction(action(R.string.cancel, PAIR_CANCEL))
        .build()

    private fun doneNotification(): Notification = base(PAIR, getString(R.string.pair_done_text))
        .setContentTitle(getString(R.string.pair_done))
        .setContentIntent(screen(DexActivity::class.java))
        .setAutoCancel(true)
        .build()

    companion object {
        private const val ID = 1
        private const val ID_ALERT = 2
        private const val DESK = "desk"
        private const val PAIR = "pair"
        private const val ALERT = "alert"
        private const val KEY_CODE = "code"
        private const val START = "start"
        private const val STOP = "stop"
        private const val PERFORMANCE = "performance"
        private const val PAIR_START = "pair-start"
        private const val PAIR_CODE = "pair-code"
        private const val PAIR_CANCEL = "pair-cancel"

        private const val PAIR_LIMIT = 10 * 60_000L

        /** Worth trying again: the phone or its port may be back in a moment. */
        private val RETRY = setOf("lost", "unreachable", "timeout", "io", "no_port")

        private fun send(c: Context, action: String, code: String? = null) {
            val i = Intent(c, DeskService::class.java).setAction(action).putExtra(KEY_CODE, code)
            if (action == START || action == PAIR_START) c.startForegroundService(i) else runCatching { c.startService(i) }
        }

        fun start(c: Context) = send(c, START)
        fun stop(c: Context) = send(c, STOP)
        fun performance(c: Context) = send(c, PERFORMANCE)
        fun pair(c: Context) = send(c, PAIR_START)
        fun pairCode(c: Context, code: String) = send(c, PAIR_CODE, code)
        fun cancelPairing(c: Context) = send(c, PAIR_CANCEL)
    }
}
