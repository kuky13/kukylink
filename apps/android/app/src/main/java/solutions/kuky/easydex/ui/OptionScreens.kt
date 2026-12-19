package solutions.kuky.easydex.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import solutions.kuky.kukylink.R
import solutions.kuky.easydex.core.Codecs
import solutions.kuky.easydex.core.Display
import solutions.kuky.easydex.core.Options
import solutions.kuky.easydex.core.Prefs
import solutions.kuky.easydex.core.Preset
import solutions.kuky.easydex.core.Saved
import solutions.kuky.easydex.core.Side
import solutions.kuky.easydex.core.Touch

// --- Options ----------------------------------------------------------------

@Composable
fun ColumnScope.OptionsScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { Prefs(context) }
    var o by remember { mutableStateOf(prefs.options) }
    fun set(v: Options) {
        o = v
        prefs.options = v
    }
    val yesNo = listOf(false to R.string.no, true to R.string.yes)
    val speeds = listOf(1 to R.string.slow, 2 to R.string.normal, 3 to R.string.fast)

    Title(stringResource(R.string.options), stringResource(R.string.options_sub))
    Card {
        Heading(R.string.options_touch)
        Choice(R.string.opt_touch, R.string.opt_touch_detail, listOf(Touch.DIRECT to R.string.opt_touch_direct, Touch.TRACKPAD to R.string.opt_touch_pad), o.touch) { set(o.copy(touch = it)) }
        if (o.touch == Touch.TRACKPAD) {
            Choice(R.string.opt_pointer, R.string.opt_pointer_detail, speeds, o.pointerSpeed) { set(o.copy(pointerSpeed = it)) }
        }
        Choice(R.string.opt_scroll, R.string.opt_scroll_detail, speeds, o.scrollSpeed) { set(o.copy(scrollSpeed = it)) }
        Choice(R.string.opt_invert, R.string.opt_invert_detail, yesNo, o.scrollInverted) { set(o.copy(scrollInverted = it)) }
    }
    Card {
        Heading(R.string.options_screen)
        Choice(R.string.opt_side, R.string.opt_side_detail, listOf(Side.LEFT to R.string.left, Side.RIGHT to R.string.right), o.side) { set(o.copy(side = it)) }
        Choice(R.string.opt_opacity, R.string.opt_opacity_detail, listOf(20 to R.string.faint, 50 to R.string.normal, 100 to R.string.strong), o.handleOpacity) { set(o.copy(handleOpacity = it)) }
        Choice(R.string.opt_stats, R.string.opt_stats_detail, yesNo, o.stats) { set(o.copy(stats = it)) }
        Choice(R.string.opt_awake, R.string.opt_awake_detail, yesNo, o.keepScreenOn) { set(o.copy(keepScreenOn = it)) }
    }
    Card {
        Heading(R.string.options_system)
        Choice(R.string.opt_idle, R.string.opt_idle_detail, listOf(0 to R.string.never, 10 to R.string.minutes_10, 30 to R.string.minutes_30), o.idleStop) { set(o.copy(idleStop = it)) }
        if (Codecs.h265) Choice(R.string.opt_h265, R.string.opt_h265_detail, yesNo, o.h265) { set(o.copy(h265 = it)) }
    }
    Action(stringResource(R.string.back), Modifier.fillMaxWidth(), Tone.Main, onClick = onBack)
    Action(stringResource(R.string.restore_defaults), Modifier.fillMaxWidth(), enabled = o != Options()) { set(Options()) }
}

@Composable
private fun <T> Choice(title: Int, detail: Int, options: List<Pair<T, Int>>, value: T, onChange: (T) -> Unit) {
    Column(Modifier.padding(top = 4.dp), Arrangement.spacedBy(6.dp)) {
        Label(stringResource(title), type = Type.Strong)
        Label(stringResource(detail), type = Type.Small, color = Ink.Muted)
        // One height for all, also when a label wraps with large fonts.
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), Arrangement.spacedBy(8.dp)) {
            for ((v, name) in options) {
                Pick(stringResource(name), v == value, Modifier.weight(1f).fillMaxHeight()) { onChange(v) }
            }
        }
    }
}

@Composable
private fun Pick(text: String, chosen: Boolean, modifier: Modifier, onClick: () -> Unit) =
    Inner(modifier.semantics { selected = chosen }, chosen, Role.RadioButton, onClick) {
        Label(text, Modifier.fillMaxWidth(), Type.Small, if (chosen) Ink.OrangeLight else Ink.Text, TextAlign.Center)
    }

// --- Own presets ------------------------------------------------------------

/** Edits the saved preset at [index], or makes a new one if there is none there. */
@Composable
fun ColumnScope.CustomScreen(index: Int, onDone: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { Prefs(context) }
    val all = remember { prefs.saved }
    val old = all.getOrNull(index)
    val start = remember { old?.display ?: prefs.display() }
    val suggested = stringResource(R.string.custom_name_default, all.size + 1)
    var name by rememberSaveable { mutableStateOf(old?.name ?: suggested) }
    var width by rememberSaveable { mutableStateOf(start.width.toString()) }
    var height by rememberSaveable { mutableStateOf(start.height.toString()) }
    var dpi by rememberSaveable { mutableStateOf(start.dpi.toString()) }
    var fps by rememberSaveable { mutableIntStateOf(start.fps) }
    var rate by rememberSaveable { mutableIntStateOf(start.bitrate / 1_000_000) }

    Title(stringResource(if (old == null) R.string.custom_new else R.string.custom_edit), stringResource(R.string.custom_sub))
    Card {
        Field(R.string.custom_name, name, 190) { name = it.take(24) }
        Field(R.string.custom_width, width, number = true) { width = it }
        Field(R.string.custom_height, height, number = true) { height = it }
        Field(R.string.custom_dpi, dpi, number = true) { dpi = it }
        Action(stringResource(R.string.custom_fit), Modifier.fillMaxWidth()) {
            val d = prefs.of(Preset.BALANCED)
            width = d.width.toString()
            height = d.height.toString()
            dpi = d.dpi.toString()
        }
        Numbers(R.string.custom_fps, listOf(30, 60), fps) { fps = it }
        Numbers(R.string.custom_rate, listOf(6, 12, 20), rate) { rate = it }
    }
    // Limits match `Display::sanitized` in Rust.
    val (w, h, d) = listOf(width, height, dpi).map { it.toIntOrNull() ?: 0 }
    val valid = w in 480..4096 && h in 480..4096 && d in 100..640
    if (!valid) Label(stringResource(R.string.custom_invalid), type = Type.Small, color = Ink.Amber)
    Action(stringResource(R.string.save), Modifier.fillMaxWidth(), Tone.Main, valid && name.isNotBlank()) {
        val new = Saved(name.trim(), Display(w, h, d, fps, rate * 1_000_000))
        prefs.saved = if (old == null) all + new else all.mapIndexed { i, s -> if (i == index) new else s }
        prefs.selected = if (old == null) all.size else index
        prefs.preset = Preset.CUSTOM
        onDone()
    }
    if (old != null) {
        Action(stringResource(R.string.delete), Modifier.fillMaxWidth(), Tone.Danger) {
            prefs.saved = all.filterIndexed { i, _ -> i != index }
            prefs.selected = 0
            if (prefs.preset == Preset.CUSTOM) prefs.preset = Preset.BALANCED
            onDone()
        }
    }
    Action(stringResource(R.string.back), Modifier.fillMaxWidth(), onClick = onDone)
}

@Composable
private fun Field(label: Int, value: String, width: Int = 120, number: Boolean = false, onChange: (String) -> Unit) {
    val name = stringResource(label)
    val shape = RoundedCornerShape(14.dp)
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Label(name, Modifier.weight(1f))
        BasicTextField(
            value, { v -> onChange(if (number) v.filter(Char::isDigit).take(4) else v) },
            Modifier.widthIn(max = width.dp).background(Ink.Raised, shape).border(1.dp, Ink.Line, shape).padding(14.dp)
                .semantics { contentDescription = name },
            textStyle = (if (number) Type.Mono else Type.Body).style.copy(color = Ink.Text, textAlign = TextAlign.End),
            cursorBrush = SolidColor(Ink.Orange), singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = if (number) KeyboardType.Number else KeyboardType.Text),
        )
    }
}

@Composable
private fun Numbers(label: Int, options: List<Int>, value: Int, onChange: (Int) -> Unit) {
    Label(stringResource(label))
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        for (o in options) Pick(o.toString(), o == value, Modifier.weight(1f)) { onChange(o) }
    }
}
