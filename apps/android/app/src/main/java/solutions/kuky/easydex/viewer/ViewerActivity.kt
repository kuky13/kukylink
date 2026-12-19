package solutions.kuky.easydex.viewer

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.ui.platform.ComposeView
import androidx.core.view.WindowCompat
import androidx.core.view.isVisible
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import solutions.kuky.kukylink.R
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.core.Options
import solutions.kuky.easydex.core.Prefs
import solutions.kuky.easydex.core.Side
import solutions.kuky.easydex.core.Touch
import solutions.kuky.easydex.session.Desk
import solutions.kuky.easydex.session.DeskState
import solutions.kuky.easydex.ui.ViewerOverlay
import kotlin.math.roundToInt

/** Full-screen window onto the desktop. Closing it leaves the desktop running. */
class ViewerActivity : ComponentActivity(), SurfaceHolder.Callback {
    private lateinit var root: FrameLayout
    private lateinit var video: SurfaceView
    private val handler = Handler(Looper.getMainLooper())
    private val tick = Runnable { active?.let { Native.tick(it.handle, SystemClock.uptimeMillis()) } }

    private var active: DeskState.Active? = null
    private var surface: SurfaceHolder? = null
    private var decoder: Decoder? = null
    private var decoding = 0L
    private var failures = 0
    private var failedAt = 0L
    private lateinit var options: Options
    private lateinit var pointer: ImageView
    private lateinit var menu: ComposeView

    /** Held on a physical keyboard, so they can be let go if the window loses it. */
    private val held = linkedSetOf<Int>()
    private var mouseButtons = 0
    private var mouseAt = 0f to 0f

    @SuppressLint("ClickableViewAccessibility") // The desktop inside has its own accessibility tree.
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = Prefs(this)
        options = prefs.options
        if (options.keepScreenOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        video = SurfaceView(this).apply { holder.addCallback(this@ViewerActivity) }
        pointer = ImageView(this).apply {
            setImageResource(R.drawable.pointer)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            isVisible = false
        }
        menu = ComposeView(this)
        root = Root().apply {
            isFocusable = true
            isFocusableInTouchMode = true
            addView(video, FrameLayout.LayoutParams(1, 1, Gravity.CENTER))
            addView(pointer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.START or Gravity.TOP))
            addView(menu)
            addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> post(::fit) }
            setOnTouchListener { v, e ->
                if (e.actionMasked == MotionEvent.ACTION_DOWN) v.requestUnbufferedDispatch(e)
                pointer(e)
                true
            }
            setOnGenericMotionListener { _, e -> generic(e) }
        }
        apply(options)
        menu.setContent {
            ViewerOverlay(
                options,
                onChange = {
                    prefs.options = it
                    apply(it)
                },
                onLeave = ::finish,
            )
        }
        setContentView(root)
        root.requestFocus()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = press(KeyEvent.KEYCODE_BACK)
        })
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                Desk.state.collect { s ->
                    active = s as? DeskState.Active
                    if (s is DeskState.Idle || s is DeskState.Failed) finish()
                    fit()
                    connect()
                }
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) immersive() else letGo()
    }

    override fun finish() {
        super.finish()
        if (Build.VERSION.SDK_INT >= 34) {
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, R.anim.stay, R.anim.desktop_close)
        } else {
            @Suppress("DEPRECATION")
            overridePendingTransition(R.anim.stay, R.anim.desktop_close)
        }
    }

    override fun onStart() {
        super.onStart()
        Desk.watched = true
    }

    override fun onStop() {
        Desk.watched = false
        super.onStop()
    }

    /** Gravity goes on the container: the overlay only takes the room it needs. */
    private fun apply(o: Options) {
        if (o.touch != options.touch && active != null) touch(active!!, 3, 0, longArrayOf(0), FloatArray(2), 0)
        options = o
        val side = if (o.side == Side.LEFT) Gravity.START else Gravity.END
        menu.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT, side)
        movePointer()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        immersive()
    }

    private fun immersive() {
        window.insetsController?.apply {
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsets.Type.systemBars())
        }
    }

    /** Largest size with the video's shape that fits the window. */
    private fun fit() {
        val a = active ?: return
        if (root.width == 0 || root.height == 0) return
        val scale = minOf(root.width.toFloat() / a.width, root.height.toFloat() / a.height)
        val (w, h) = (a.width * scale).roundToInt() to (a.height * scale).roundToInt()
        val p = video.layoutParams
        if (p.width != w || p.height != h) {
            p.width = w
            p.height = h
            video.layoutParams = p
        }
        movePointer()
    }

    // --- Video --------------------------------------------------------------

    override fun surfaceCreated(holder: SurfaceHolder) {
        surface = holder
        connect()
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surface = null
        disconnect()
    }

    private fun connect() {
        val handle = active?.handle ?: 0
        if (decoding == handle && handle != 0L) return
        disconnect()
        val holder = surface ?: return
        if (handle == 0L) return
        val fd = runCatching { Native.attach(handle) }.getOrDefault(-1)
        if (fd < 0) return
        decoding = handle
        val mime = if (active?.h265 == true) MediaFormat.MIMETYPE_VIDEO_HEVC else MediaFormat.MIMETYPE_VIDEO_AVC
        decoder = Decoder(fd, holder.surface, mime) { handler.post { retry(handle) } }.also(Decoder::start)
    }

    /** The decoder gave up, for instance because another app took it. Without this the screen would stay black. */
    private fun retry(handle: Long) {
        if (decoding != handle) return
        disconnect()
        val now = SystemClock.uptimeMillis()
        if (now - failedAt > 30_000) failures = 0
        failedAt = now
        if (++failures > 5) {
            Toast.makeText(this, R.string.viewer_no_video, Toast.LENGTH_LONG).show()
            finish()
        } else {
            handler.postDelayed(::connect, 400L * failures)
        }
    }

    private fun disconnect() {
        handler.removeCallbacks(tick)
        // First, so that it does not take the end of the stream for a failure.
        decoder?.close()
        decoder = null
        if (decoding != 0L) Native.detach(decoding)
        decoding = 0
    }

    // --- Input --------------------------------------------------------------

    private fun x(v: Float, a: DeskState.Active) = (v - video.left) * a.width / video.width.coerceAtLeast(1)
    private fun y(v: Float, a: DeskState.Active) = (v - video.top) * a.height / video.height.coerceAtLeast(1)

    private fun pointer(e: MotionEvent) {
        val a = active ?: return
        if (e.isFromSource(InputDevice.SOURCE_MOUSE)) {
            // Buttons arrive one by one as BUTTON_PRESS and BUTTON_RELEASE, in generic().
            if (e.actionMasked == MotionEvent.ACTION_MOVE) {
                mouseAt = x(e.x, a) to y(e.y, a)
                Native.mouse(a.handle, MotionEvent.ACTION_MOVE, x(e.x, a), y(e.y, a), 0, e.buttonState)
            }
            return
        }
        val cancelled = Build.VERSION.SDK_INT >= 33 && e.flags and MotionEvent.FLAG_CANCELED != 0
        val action = when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> 0
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> if (cancelled) 3 else 1
            MotionEvent.ACTION_MOVE -> 2
            else -> 3
        }
        val ids = LongArray(e.pointerCount) { e.getPointerId(it).toLong() }
        val xy = FloatArray(e.pointerCount * 2) { i -> if (i % 2 == 0) x(e.getX(i / 2), a) else y(e.getY(i / 2), a) }
        touch(a, action, e.getPointerId(e.actionIndex), ids, xy, e.eventTime)
    }

    private fun touch(a: DeskState.Active, action: Int, changed: Int, ids: LongArray, xy: FloatArray, time: Long) {
        val pixels = a.width.toFloat() / video.width.coerceAtLeast(1)
        val slop = ViewConfiguration.get(this).scaledTouchSlop * pixels
        val travel = 64 * resources.displayMetrics.density * pixels / Prefs.factor(options.scrollSpeed)
        val notch = if (options.scrollInverted) -travel else travel
        val speed = if (options.touch == Touch.TRACKPAD) 1.4f * Prefs.factor(options.pointerSpeed) else 0f
        val due = Native.touch(a.handle, action, changed, ids, xy, time, slop, notch, speed)
        movePointer()
        handler.removeCallbacks(tick)
        if (due >= 0) handler.postAtTime(tick, due)
    }

    private fun movePointer() {
        val a = active
        pointer.isVisible = a != null && options.touch == Touch.TRACKPAD
        if (a == null || !pointer.isVisible) return
        val at = Native.cursor(a.handle)
        pointer.translationX = video.left + (at shr 32).toFloat() * video.width / a.width
        pointer.translationY = video.top + (at and 0xffffffffL).toFloat() * video.height / a.height
    }

    /** Keys and buttons released while another window has the focus never reach us. */
    private fun letGo() {
        val a = active
        if (a != null) {
            for (code in held) Native.key(a.handle, KeyEvent.ACTION_UP, code, 0, 0)
            if (mouseButtons != 0) Native.mouse(a.handle, MotionEvent.ACTION_UP, mouseAt.first, mouseAt.second, mouseButtons, 0)
        }
        held.clear()
        mouseButtons = 0
    }

    private fun generic(e: MotionEvent): Boolean {
        val a = active ?: return false
        if (!e.isFromSource(InputDevice.SOURCE_MOUSE)) return false
        val (px, py) = x(e.x, a) to y(e.y, a)
        mouseAt = px to py
        mouseButtons = e.buttonState
        when (e.actionMasked) {
            MotionEvent.ACTION_HOVER_MOVE -> Native.mouse(a.handle, MotionEvent.ACTION_HOVER_MOVE, px, py, 0, 0)
            MotionEvent.ACTION_BUTTON_PRESS -> Native.mouse(a.handle, MotionEvent.ACTION_DOWN, px, py, e.actionButton, e.buttonState)
            MotionEvent.ACTION_BUTTON_RELEASE -> Native.mouse(a.handle, MotionEvent.ACTION_UP, px, py, e.actionButton, e.buttonState)
            MotionEvent.ACTION_SCROLL ->
                Native.wheel(a.handle, px, py, e.getAxisValue(MotionEvent.AXIS_HSCROLL), e.getAxisValue(MotionEvent.AXIS_VSCROLL))
            else -> return false
        }
        return true
    }

    private fun press(code: Int) {
        val a = active ?: return
        Native.key(a.handle, KeyEvent.ACTION_DOWN, code, 0, 0)
        Native.key(a.handle, KeyEvent.ACTION_UP, code, 0, 0)
    }

    /** A physical keyboard types on the desktop. Keys that control the phone stay with the phone. */
    private inner class Root : FrameLayout(this) {
        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
            val a = active
            if (a == null || event.isSystem || event.action !in KeyEvent.ACTION_DOWN..KeyEvent.ACTION_UP) {
                return super.dispatchKeyEvent(event)
            }
            if (event.action == KeyEvent.ACTION_DOWN) held += event.keyCode else held -= event.keyCode
            Native.key(a.handle, event.action, event.keyCode, event.repeatCount, event.metaState)
            return true
        }
    }
}
