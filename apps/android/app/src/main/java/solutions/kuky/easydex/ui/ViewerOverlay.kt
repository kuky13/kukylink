package solutions.kuky.easydex.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import solutions.kuky.kukylink.R
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.core.Options
import solutions.kuky.easydex.core.Side
import solutions.kuky.easydex.core.Touch
import solutions.kuky.easydex.session.Desk
import solutions.kuky.easydex.session.DeskService
import solutions.kuky.easydex.session.DeskState

/**
 * A thin handle in the middle of one edge, far from window buttons, which sit at
 * the top right, and from the taskbar at the bottom.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun ViewerOverlay(initial: Options, onChange: (Options) -> Unit, onLeave: () -> Unit) {
    val context = LocalContext.current
    val state by Desk.state.collectAsStateWithLifecycle()
    val stats by Desk.stats.collectAsStateWithLifecycle()
    val hot by Desk.hot.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf(false) }
    var options by remember { mutableStateOf(initial) }
    fun change(o: Options) {
        options = o
        onChange(o)
    }
    BackHandler(open) { open = false }
    val numbers = stats?.let {
        if (it.fps == 0) stringResource(R.string.viewer_still) else stringResource(R.string.viewer_stats, it.latencyMs, it.fps)
    }
    val edge = if (options.side == Side.LEFT) AbsoluteAlignment.Left else AbsoluteAlignment.Right

    Box(Modifier.fillMaxHeight(), if (options.side == Side.LEFT) AbsoluteAlignment.CenterLeft else AbsoluteAlignment.CenterRight) {
        if (!open) {
            val label = stringResource(R.string.viewer_menu)
            Column(horizontalAlignment = edge) {
                Box(
                    Modifier.size(width = 24.dp, height = 72.dp).touchable(RoundedCornerShape(12.dp)) { open = true }
                        .semantics { contentDescription = label },
                    if (options.side == Side.LEFT) AbsoluteAlignment.CenterLeft else AbsoluteAlignment.CenterRight,
                ) {
                    Box(
                        Modifier.padding(horizontal = 5.dp).size(5.dp, 48.dp).alpha(if (hot) 1f else options.handleOpacity / 100f)
                            .background(if (hot) Ink.Amber else Ink.Cream, Pill),
                    )
                }
                if (options.stats && numbers != null) {
                    Label(
                        numbers,
                        Modifier.padding(4.dp).alpha(0.85f).background(Ink.Background, Pill).padding(horizontal = 10.dp, vertical = 2.dp),
                        Type.Mono, Ink.Cream,
                    )
                }
            }
        }
        val out = if (options.side == Side.LEFT) -1 else 1
        AnimatedVisibility(
            open,
            enter = fadeIn(Motion.of(Motion.QUICK)) + slideInHorizontally(Motion.of(Motion.NORMAL)) { out * it / 3 },
            exit = fadeOut(Motion.of(Motion.QUICK)) + slideOutHorizontally(Motion.of(Motion.QUICK)) { out * it / 3 },
        ) {
            val shape = RoundedCornerShape(20.dp)
            Column(
                Modifier.padding(12.dp).width(430.dp).background(Ink.Surface, shape).border(1.dp, Ink.Line, shape)
                    .verticalScroll(rememberScrollState()).padding(16.dp),
                Arrangement.spacedBy(10.dp),
                Alignment.Start,
            ) {
                val text = when (state) {
                    is DeskState.Active -> R.string.state_active
                    DeskState.Reconnecting -> R.string.state_reconnecting
                    DeskState.Stopping -> R.string.state_stopping
                    else -> R.string.state_connecting
                }
                Label(stringResource(text), type = Type.Strong)
                numbers?.let { Label(it, type = Type.Mono, color = Ink.Muted) }
                if (hot) {
                    Label(stringResource(R.string.heat_text), type = Type.Small, color = Ink.Amber)
                    Action(stringResource(R.string.heat_action)) { DeskService.performance(context); open = false }
                }
                // Side by side, so that everything fits on a phone held sideways.
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Action(stringResource(R.string.viewer_back), tone = Tone.Main) { open = false }
                    val pad = options.touch == Touch.TRACKPAD
                    Action(stringResource(if (pad) R.string.viewer_to_direct else R.string.viewer_to_trackpad)) {
                        change(options.copy(touch = if (pad) Touch.DIRECT else Touch.TRACKPAD))
                        open = false
                    }
                    (state as? DeskState.Active)?.let {
                        Action(stringResource(R.string.viewer_close_recents)) { Native.closeRecents(it.handle); open = false }
                    }
                    Action(stringResource(R.string.viewer_other_side)) {
                        change(options.copy(side = if (options.side == Side.LEFT) Side.RIGHT else Side.LEFT))
                    }
                    Action(stringResource(R.string.viewer_leave), onClick = onLeave)
                    Action(stringResource(R.string.stop), tone = Tone.Danger) { DeskService.stop(context) }
                }
            }
        }
    }
}
