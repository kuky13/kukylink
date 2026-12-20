package solutions.kuky.kukylink.tela

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import solutions.kuky.kukylink.Core
import solutions.kuky.kukylink.priv.Priv
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.max

/**
 * Screen control on Android (phase 3). The Rust core only queues screen requests after the server checked an approved
 * session and the person turned "Controle de tela" on in this app. Here:
 * - with the Kukylink accessibility service on: screenshots (takeScreenshot), taps and swipes (gestures), typing into
 *   the focused field (never a password field) and a red square on top of everything that stops it at once;
 * - without it, the built-in ADB helper (priv) as fallback: screencap, `input`, and uiautomator to refuse password
 *   fields; the stop button is then a notification.
 */
object Tela {
    private const val CH = "tela"
    private const val NOTE = 7401
    @Volatile private var started = false
    @Volatile var controlar = false
    @Volatile private var scale = 1f
    private var nodes: List<AccessibilityNodeInfo> = emptyList()
    private const val MAX_SIDE = 1280

    /** Starts the loop that answers the core's screen requests (once per process). */
    fun start(ctx: Context) {
        if (started) return
        started = true
        val app = ctx.applicationContext
        Core.call("tela_registrar")
        Thread({
            while (true) {
                val r = Core.call("tela_proximo", mapOf("wait_ms" to 20000)).optJSONObject("pedido") ?: continue
                val id = r.optLong("id")
                val answer = try { handle(app, r) } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: "erro") }
                if (r.optString("op") != "parar") Core.call("tela_responder", mapOf("id" to id, "resposta" to answer))
            }
        }, "kl-tela").apply { isDaemon = true; start() }
    }

    private fun ok() = JSONObject().put("ok", true)

    private fun handle(ctx: Context, r: JSONObject): JSONObject {
        val svc = TelaService.instance
        return when (r.optString("op")) {
            "iniciar" -> {
                if (svc == null && !Priv.ping(ctx)) error("Ligue o Kukylink em Configurações > Acessibilidade (ou o acesso ADB do Kukylink).")
                controlar = r.optBoolean("controlar")
                if (svc != null) svc.showStop(controlar) else notifyStop(ctx)
                ok()
            }
            "ver" -> {
                val bmp = if (svc != null) svc.screenshot() else Priv.screencap(ctx).let { BitmapFactory.decodeByteArray(it, 0, it.size) ?: error("sem imagem da tela") }
                scale = minOf(1f, MAX_SIDE.toFloat() / max(bmp.width, bmp.height))
                val small = if (scale < 1f) Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt(), (bmp.height * scale).toInt(), true) else bmp
                val out = ByteArrayOutputStream()
                small.compress(Bitmap.CompressFormat.JPEG, 70, out)
                val info = JSONObject().put("largura", small.width).put("altura", small.height)
                    .put("dica", "Coordenadas em pixels desta imagem. Teclas: back, home, recents, enter, notifications.")
                if (svc != null) info.put("controles", svc.elements(scale).also { nodes = svc.lastNodes })
                ok().put("jpeg", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)).put("info", info)
            }
            "agir" -> {
                if (!controlar) error("a sessão de tela é só para ver")
                val lines = r.optJSONArray("lines") ?: JSONArray()
                val results = JSONArray()
                for (i in 0 until lines.length()) {
                    val line = lines.getString(i)
                    val res = try { if (svc != null) svc.act(line, scale, nodes) else privAct(ctx, line) } catch (e: Exception) { "erro: ${e.message}" }
                    results.put(JSONObject().put("linha", line).put("resultado", res))
                    if (res.startsWith("erro")) break
                }
                ok().put("result", results)
            }
            "parar" -> { svc?.hideStop(); cancelStop(ctx); controlar = false; ok() }
            else -> error("pedido desconhecido")
        }
    }

    // ---------- fallback through the built-in ADB helper ----------

    private val NUM = Regex("-?\\d+")
    private fun nums(s: String) = NUM.findAll(s).map { (it.value.toFloat() / scale).toInt().toString() }.toList()
    private fun quoted(line: String) = line.substringAfter('"', "").substringBeforeLast('"', "")

    private fun privAct(ctx: Context, line: String): String {
        val w = line.trim().split(Regex("\\s+"), limit = 2)
        val cmd = w[0].lowercase()
        val rest = w.getOrElse(1) { "" }
        val n = nums(rest)
        val err = when (cmd) {
            "click", "tap" -> if (rest.contains("x2")) { Priv.input(ctx, "tap", n[0], n[1]); Priv.input(ctx, "tap", n[0], n[1]) } else Priv.input(ctx, "tap", n[0], n[1])
            "double" -> { Priv.input(ctx, "tap", n[0], n[1]); Priv.input(ctx, "tap", n[0], n[1]) }
            "long" -> Priv.input(ctx, "swipe", n[0], n[1], n[0], n[1], "800")
            "drag", "swipe" -> Priv.input(ctx, "swipe", n[0], n[1], n[2], n[3], "400")
            "scroll" -> Priv.input(ctx, "swipe", n[0], n[1], (n[0].toInt() - n[2].toInt()).toString(), (n[1].toInt() - n[3].toInt()).toString(), "300")
            "type" -> {
                if (Regex("password=\"true\"[^>]*focused=\"true\"|focused=\"true\"[^>]*password=\"true\"").containsMatchIn(Priv.uidump(ctx)))
                    return "erro: o campo selecionado é de senha; o Kukylink não digita senhas"
                Priv.input(ctx, "text", quoted(line).replace(" ", "%s"))
            }
            "press" -> Priv.input(ctx, "keyevent", when (rest.trim().lowercase()) {
                "back", "esc", "escape" -> "KEYCODE_BACK"; "home" -> "KEYCODE_HOME"; "recents" -> "KEYCODE_APP_SWITCH"
                "enter", "return" -> "KEYCODE_ENTER"; "tab" -> "KEYCODE_TAB"; "backspace", "delete" -> "KEYCODE_DEL"
                else -> return "erro: tecla não suportada: $rest"
            })
            "wait" -> { Thread.sleep((rest.trim().toDoubleOrNull() ?: 1.0).coerceIn(0.0, 5.0).times(1000).toLong()); "" }
            else -> return "erro: comando não suportado sem o serviço de acessibilidade: $cmd"
        }
        return if (err.isEmpty()) "feito" else "erro: $err"
    }

    private fun notifyStop(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH, "Controle de tela", NotificationManager.IMPORTANCE_HIGH))
        val stop = PendingIntent.getBroadcast(ctx, 2, Intent(ctx, StopReceiver::class.java), PendingIntent.FLAG_IMMUTABLE)
        nm.notify(NOTE, Notification.Builder(ctx, CH).setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(if (controlar) "A IA está controlando a tela" else "A IA está vendo a tela")
            .setContentText("Toque em Parar para encerrar na hora.").setOngoing(true).setColor(Color.RED)
            .addAction(Notification.Action.Builder(null, "Parar", stop).build()).build())
    }

    fun cancelStop(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).cancel(NOTE)

    /** The person stopped it (red square or notification). */
    fun userStop(ctx: Context) {
        TelaService.instance?.hideStop()
        cancelStop(ctx)
        controlar = false
        Core.call("tela_parar")
    }
}

class StopReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) = Tela.userStop(ctx)
}

class TelaService : AccessibilityService() {
    companion object { @Volatile var instance: TelaService? = null }
    private var stopView: LinearLayout? = null
    var lastNodes: List<AccessibilityNodeInfo> = emptyList()

    override fun onServiceConnected() { instance = this; Tela.start(this) }
    override fun onDestroy() { hideStop(); instance = null; super.onDestroy() }
    override fun onUnbind(intent: Intent?): Boolean { hideStop(); instance = null; return super.onUnbind(intent) }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    private fun main(block: () -> Unit) { val l = CountDownLatch(1); android.os.Handler(mainLooper).post { try { block() } finally { l.countDown() } }; l.await(3, TimeUnit.SECONDS) }

    fun showStop(controlar: Boolean) = main {
        val wm = getSystemService(WindowManager::class.java)
        stopView?.let { runCatching { wm.removeView(it) } }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; setBackgroundColor(Color.parseColor("#D93025")); setPadding(24, 16, 24, 16)
            addView(TextView(context).apply { text = if (controlar) "■  IA controlando · toque para parar" else "■  IA vendo a tela · toque para parar"; setTextColor(Color.WHITE); textSize = 14f })
            setOnClickListener { Tela.userStop(this@TelaService) }
        }
        val lp = WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL; y = 80 }
        wm.addView(box, lp)
        stopView = box
    }

    fun hideStop() = main { stopView?.let { runCatching { getSystemService(WindowManager::class.java).removeView(it) } }; stopView = null }

    fun screenshot(): Bitmap {
        var out: Bitmap? = null
        var err = "sem imagem da tela"
        val l = CountDownLatch(1)
        takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
            override fun onSuccess(s: ScreenshotResult) {
                val hw = Bitmap.wrapHardwareBuffer(s.hardwareBuffer, s.colorSpace)
                out = hw?.copy(Bitmap.Config.ARGB_8888, false)
                s.hardwareBuffer.close(); l.countDown()
            }
            override fun onFailure(code: Int) { err = "o Android recusou o print ($code); tente de novo em 1 s"; l.countDown() }
        })
        l.await(5, TimeUnit.SECONDS)
        return out ?: error(err)
    }

    /** Numbered controls of the active window, in screenshot pixels. Password fields: listed without text, never typed. */
    fun elements(scale: Float): JSONArray {
        val list = mutableListOf<AccessibilityNodeInfo>()
        val arr = JSONArray()
        fun walk(n: AccessibilityNodeInfo?, depth: Int) {
            if (n == null || depth > 40 || list.size >= 150) return
            if (n.isVisibleToUser && (n.isClickable || n.isEditable || n.isCheckable || n.isScrollable)) {
                val r = Rect(); n.getBoundsInScreen(r)
                list += n
                arr.put(JSONObject().put("n", list.size).put("tipo", when { n.isPassword -> "senha"; n.isEditable -> "campo"; n.isCheckable -> "opção"; n.isScrollable -> "lista"; else -> "botão" })
                    .put("texto", if (n.isPassword) "" else (n.text ?: n.contentDescription ?: n.hintText ?: "").toString().take(80))
                    .put("x", (r.centerX() * scale).toInt()).put("y", (r.centerY() * scale).toInt()))
            }
            for (i in 0 until n.childCount) walk(n.getChild(i), depth + 1)
        }
        walk(rootInActiveWindow, 0)
        lastNodes = list
        return arr
    }

    private fun gesture(path: Path, ms: Long): String {
        val l = CountDownLatch(1); var ok = false
        dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, ms)).build(), object : GestureResultCallback() {
            override fun onCompleted(g: GestureDescription?) { ok = true; l.countDown() }
            override fun onCancelled(g: GestureDescription?) { l.countDown() }
        }, null)
        l.await(ms + 3000, TimeUnit.MILLISECONDS)
        return if (ok) "feito" else "erro: o gesto foi cancelado"
    }

    private fun tap(x: Float, y: Float, ms: Long = 60) = gesture(Path().apply { moveTo(x, y) }, ms)
    private fun line(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long) = gesture(Path().apply { moveTo(x1, y1); lineTo(max(0f, x2), max(0f, y2)) }, ms)

    fun act(lineText: String, scale: Float, nodes: List<AccessibilityNodeInfo>): String {
        val t = lineText.trim()
        val cmd = t.substringBefore(' ').lowercase()
        val rest = t.substringAfter(' ', "")
        val ref = Regex("#(\\d+)").find(rest)?.groupValues?.get(1)?.toIntOrNull()
        val n = Regex("-?\\d+(\\.\\d+)?").findAll(rest.replace(Regex("#\\d+"), "")).map { it.value.toFloat() / scale }.toList()
        fun node() = nodes.getOrNull((ref ?: 0) - 1) ?: error("controle #$ref não existe; veja a tela de novo")
        if (ref != null && cmd in setOf("click", "tap", "press"))
            return if (node().performAction(AccessibilityNodeInfo.ACTION_CLICK)) "feito" else "erro: o controle não aceitou o toque"
        return when (cmd) {
            "focus" -> if (node().performAction(AccessibilityNodeInfo.ACTION_FOCUS)) "feito" else "erro: não deu para focar"
            "click", "tap" -> if (rest.contains("x2")) { tap(n[0], n[1]); tap(n[0], n[1]) } else tap(n[0], n[1])
            "double" -> { tap(n[0], n[1]); tap(n[0], n[1]) }
            "long" -> tap(n[0], n[1], 800)
            "drag", "swipe" -> line(n[0], n[1], n[2], n[3], 400)
            "scroll" -> line(n[0], n[1], n[0] - n[2], n[1] - n[3], 300)
            "type" -> {
                val f = findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return "erro: nenhum campo de texto selecionado; toque nele antes"
                if (f.isPassword) return "erro: o campo selecionado é de senha; o Kukylink não digita senhas. Peça para a pessoa digitar."
                val before = if (f.isShowingHintText) "" else (f.text ?: "").toString()
                val text = t.substringAfter('"', "").substringBeforeLast('"', "")
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, before + text) }
                if (f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) "feito" else "erro: o campo não aceitou o texto"
            }
            "press" -> when (rest.trim().lowercase()) {
                "back", "esc", "escape" -> if (performGlobalAction(GLOBAL_ACTION_BACK)) "feito" else "erro"
                "home" -> if (performGlobalAction(GLOBAL_ACTION_HOME)) "feito" else "erro"
                "recents" -> if (performGlobalAction(GLOBAL_ACTION_RECENTS)) "feito" else "erro"
                "notifications" -> if (performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)) "feito" else "erro"
                "enter", "return" -> findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)?.let { if (it) "feito" else "erro" } ?: "erro: nenhum campo selecionado"
                else -> "erro: tecla não suportada no Android: $rest"
            }
            "wait" -> { Thread.sleep((rest.trim().toDoubleOrNull() ?: 1.0).coerceIn(0.0, 5.0).times(1000).toLong()); "feito" }
            "open" -> {
                val name = t.substringAfter('"', "").substringBeforeLast('"', "").ifBlank { rest }.lowercase()
                val pm = packageManager
                val hit = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                    .firstOrNull { it.loadLabel(pm).toString().lowercase() == name } ?: pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                    .firstOrNull { it.loadLabel(pm).toString().lowercase().contains(name) } ?: return "erro: app não encontrado: $name"
                startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClassName(hit.activityInfo.packageName, hit.activityInfo.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                "feito"
            }
            else -> "erro: comando não suportado: $cmd"
        }
    }
}
