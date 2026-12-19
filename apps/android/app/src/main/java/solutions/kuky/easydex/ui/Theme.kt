package solutions.kuky.easydex.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import solutions.kuky.kukylink.R

/** Kukylink's palette. Dark only, on purpose. */
object Ink {
    val Orange = Color(0xFFFF6A00)
    val OnOrange = Color(0xFF140F0A)
    val OrangeLight = Color(0xFFFF8A33)
    val Cream = Color(0xFFF8E6C8)
    val Text = Color(0xFFF5EAD8)
    val Muted = Color(0xFFA79FAE)
    val Background = Color(0xFF121015)
    val Surface = Color(0xFF1B1820)
    val Raised = Color(0xFF24202A)
    val Line = Color(0xFF36303D)
    val Green = Color(0xFF7EE26A)
    val Amber = Color(0xFFFFB020)
    val Red = Color(0xFFFF5B52)
    val Focus = Color(0xFF5FF3FF)
}

/** Kukylink's motion. Compose itself follows the system setting that removes animations. */
object Motion {
    const val QUICK = 120
    const val NORMAL = 200
    const val SLOW = 260
    private val Ease = CubicBezierEasing(.2f, .8f, .2f, 1f)

    fun <T> of(ms: Int) = tween<T>(ms, easing = Ease)
}

@OptIn(ExperimentalTextApi::class)
private fun weight(w: Int) =
    Font(R.font.bricolage, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))

private val Bricolage = FontFamily(weight(400), weight(600), weight(700))

enum class Type(val style: TextStyle) {
    Title(TextStyle(fontFamily = Bricolage, fontSize = 32.sp, lineHeight = 36.sp, fontWeight = FontWeight.Bold)),
    Heading(TextStyle(fontFamily = Bricolage, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold)),
    Body(TextStyle(fontFamily = Bricolage, fontSize = 16.sp, lineHeight = 23.sp)),
    Strong(TextStyle(fontFamily = Bricolage, fontSize = 16.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold)),
    Small(TextStyle(fontFamily = Bricolage, fontSize = 14.sp, lineHeight = 20.sp)),
    Mono(TextStyle(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp)),
    Code(TextStyle(fontFamily = FontFamily.Monospace, fontSize = 32.sp, lineHeight = 40.sp)),
}

@Composable
fun Label(text: String, modifier: Modifier = Modifier, type: Type = Type.Body, color: Color = Ink.Text, align: TextAlign = TextAlign.Start) =
    BasicText(text, modifier, type.style.copy(color = color, textAlign = align))

val Pill = RoundedCornerShape(percent = 50)
private val CardShape = RoundedCornerShape(20.dp)
private val InnerShape = RoundedCornerShape(14.dp)

/** Press and keyboard focus look the same on everything that can be touched. */
@Composable
fun Modifier.touchable(shape: RoundedCornerShape, role: Role = Role.Button, enabled: Boolean = true, onClick: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val scale by animateFloatAsState(if (pressed) .97f else 1f, Motion.of(Motion.QUICK))
    val alpha by animateFloatAsState(if (!enabled) 0.45f else if (pressed) 0.75f else 1f, Motion.of(Motion.QUICK))
    return this
        .graphicsLayer {
            scaleX = scale
            scaleY = scale
            this.alpha = alpha
        }
        .then(if (focused) Modifier.border(2.dp, Ink.Focus, shape) else Modifier)
        .clip(shape)
        .clickable(source, null, enabled, role = role, onClick = onClick)
}

enum class Tone { Main, Outline, Danger }

/** Only one [Tone.Main] per screen. */
@Composable
fun Action(text: String, modifier: Modifier = Modifier, tone: Tone = Tone.Outline, enabled: Boolean = true, onClick: () -> Unit) {
    val (fill, ink, line) = when (tone) {
        Tone.Main -> Triple(Ink.Orange, Ink.OnOrange, Ink.Orange)
        Tone.Outline -> Triple(Color.Transparent, Ink.Text, Ink.Line)
        Tone.Danger -> Triple(Color.Transparent, Ink.Red, Ink.Red)
    }
    Box(
        modifier.defaultMinSize(minHeight = 48.dp).touchable(Pill, enabled = enabled, onClick = onClick)
            .background(fill, Pill).border(BorderStroke(1.dp, line), Pill).padding(horizontal = 22.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) { Label(text, type = Type.Strong, color = ink, align = TextAlign.Center) }
}

@Composable
fun Card(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxWidth().background(Ink.Surface, CardShape).border(1.dp, Ink.Line, CardShape).padding(18.dp),
    Arrangement.spacedBy(12.dp),
    content = content,
)

@Composable
fun Inner(
    modifier: Modifier = Modifier, selected: Boolean = false, role: Role = Role.Button,
    onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit,
) = Column(
    modifier.defaultMinSize(minHeight = 48.dp)
        .then(if (onClick != null) Modifier.touchable(InnerShape, role, onClick = onClick) else Modifier)
        .background(Ink.Raised, InnerShape)
        .border(1.dp, animateColorAsState(if (selected) Ink.Orange else Ink.Line, Motion.of(Motion.NORMAL)).value, InnerShape)
        .padding(14.dp),
    Arrangement.spacedBy(4.dp),
    content = content,
)

@Composable
fun Heading(text: Int) = Label(stringResource(text), Modifier.semantics { heading() }, Type.Heading, Ink.Cream)

/** Drippy breathes slowly, inside a frame that does not move. */
@Composable
fun Drippy(modifier: Modifier) {
    val breath by rememberInfiniteTransition().animateFloat(
        0f, 1f, infiniteRepeatable(tween(3600), RepeatMode.Reverse),
    )
    Image(
        painterResource(R.drawable.drippy), null,
        modifier.clip(CardShape).graphicsLayer {
            scaleX = 1.02f + .03f * breath
            scaleY = scaleX
            translationY = -size.height * .012f * breath
        },
        contentScale = ContentScale.Crop,
    )
}
