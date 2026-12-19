package solutions.kuky.easydex.core

import android.content.Context
import android.hardware.display.DisplayManager
import androidx.core.content.edit
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** What the virtual display looks like. */
data class Display(val width: Int, val height: Int, val dpi: Int, val fps: Int, val bitrate: Int)

/** Order matches `Preset::ALL` in `rust/core/src/profile.rs`. [CUSTOM] stands for one of [Prefs.saved]. */
enum class Preset { PHONE, BALANCED, MONITOR, PERFORMANCE, CUSTOM }

data class Saved(val name: String, val display: Display)

enum class Touch { DIRECT, TRACKPAD }

enum class Side { LEFT, RIGHT }

/** Everything under "Mais opções". The defaults are what "Restaurar padrão" brings back. */
data class Options(
    val touch: Touch = Touch.DIRECT,
    val pointerSpeed: Int = 2,
    val scrollSpeed: Int = 2,
    val scrollInverted: Boolean = false,
    val stats: Boolean = false,
    val side: Side = Side.LEFT,
    /** Percent. */
    val handleOpacity: Int = 50,
    val keepScreenOn: Boolean = true,
    /** Minutes without anyone looking at the desktop before it stops. 0 is never. */
    val idleStop: Int = 0,
    val h265: Boolean = false,
)

class Prefs(private val c: Context) {
    private val p = c.getSharedPreferences("app", Context.MODE_PRIVATE)

    var paired: Boolean
        get() = p.getBoolean("paired", false)
        set(v) = p.edit { putBoolean("paired", v) }

    var preset: Preset
        get() = Preset.entries.getOrElse(p.getInt("preset", 1)) { Preset.BALANCED }
        set(v) = p.edit { putInt("preset", v.ordinal) }

    /** Which of [saved] is in use while [preset] is [Preset.CUSTOM]. */
    var selected: Int
        get() = p.getInt("selected", 0)
        set(v) = p.edit { putInt("selected", v) }

    var saved: List<Saved>
        get() = decode(p.getString("saved", null)) ?: listOfNotNull(fromFirstVersion())
        set(v) = p.edit { putString("saved", encode(v)) }

    /** 0.1.0 kept a single unnamed one. */
    private fun fromFirstVersion(): Saved? {
        if (!p.contains("width")) return null
        val b = of(Preset.BALANCED)
        return Saved(
            "1",
            Display(
                p.getInt("width", b.width), p.getInt("height", b.height), p.getInt("dpi", b.dpi),
                p.getInt("fps", b.fps), p.getInt("bitrate", b.bitrate),
            ),
        )
    }

    var options: Options
        get() = Options().let { d ->
            Options(
                touch = Touch.entries.getOrElse(p.getInt("touch", d.touch.ordinal)) { d.touch },
                pointerSpeed = p.getInt("pointerSpeed", d.pointerSpeed).coerceIn(SPEEDS),
                scrollSpeed = p.getInt("scrollSpeed", d.scrollSpeed).coerceIn(SPEEDS),
                scrollInverted = p.getBoolean("scrollInverted", d.scrollInverted),
                stats = p.getBoolean("stats", d.stats),
                side = Side.entries.getOrElse(p.getInt("side", d.side.ordinal)) { d.side },
                handleOpacity = p.getInt("handleOpacity", d.handleOpacity).coerceIn(10, 100),
                keepScreenOn = p.getBoolean("keepScreenOn", d.keepScreenOn),
                idleStop = p.getInt("idleStop", d.idleStop).coerceAtLeast(0),
                h265 = p.getBoolean("h265", d.h265),
            )
        }
        set(v) = p.edit {
            putInt("touch", v.touch.ordinal)
            putInt("pointerSpeed", v.pointerSpeed)
            putInt("scrollSpeed", v.scrollSpeed)
            putBoolean("scrollInverted", v.scrollInverted)
            putBoolean("stats", v.stats)
            putInt("side", v.side.ordinal)
            putInt("handleOpacity", v.handleOpacity)
            putBoolean("keepScreenOn", v.keepScreenOn)
            putInt("idleStop", v.idleStop)
            putBoolean("h265", v.h265)
        }

    fun display(): Display =
        (if (preset == Preset.CUSTOM) saved.getOrNull(selected)?.display else of(preset)) ?: of(Preset.BALANCED)

    /** Made for the screen in use right now, so foldables get the right shape open and closed. */
    fun of(preset: Preset): Display {
        // The panel itself: window metrics leave out the system bars.
        val screen = c.getSystemService(DisplayManager::class.java).getDisplay(android.view.Display.DEFAULT_DISPLAY).mode
        val d = Native.preset(preset.ordinal, screen.physicalWidth, screen.physicalHeight)
        return Display(d[0], d[1], d[2], d[3], d[4])
    }

    companion object {
        val SPEEDS = 1..3

        /** For [Options.pointerSpeed] and [Options.scrollSpeed]: slow, normal, fast. */
        fun factor(speed: Int) = when (speed) {
            1 -> 0.6f
            3 -> 1.7f
            else -> 1f
        }

        internal fun encode(list: List<Saved>): String = JSONArray().apply {
            for ((name, d) in list) {
                put(
                    JSONObject().put("name", name).put("width", d.width).put("height", d.height)
                        .put("dpi", d.dpi).put("fps", d.fps).put("bitrate", d.bitrate),
                )
            }
        }.toString()

        /** Null when there is nothing usable. */
        internal fun decode(text: String?): List<Saved>? = try {
            text?.let(::JSONArray)?.let { a ->
                List(a.length()) { i ->
                    val o = a.getJSONObject(i)
                    Saved(
                        o.getString("name"),
                        Display(o.getInt("width"), o.getInt("height"), o.getInt("dpi"), o.getInt("fps"), o.getInt("bitrate")),
                    )
                }
            }
        } catch (_: JSONException) {
            null
        }
    }
}
