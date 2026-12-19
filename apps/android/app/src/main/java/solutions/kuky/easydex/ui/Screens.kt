package solutions.kuky.easydex.ui

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.scaleIn
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.BasicText
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import solutions.kuky.kukylink.BuildConfig
import solutions.kuky.kukylink.R
import solutions.kuky.easydex.core.Checks
import solutions.kuky.easydex.core.Keys
import solutions.kuky.easydex.core.Level
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.core.Phone
import solutions.kuky.easydex.core.Prefs
import solutions.kuky.easydex.core.Preset
import solutions.kuky.easydex.core.SystemSettings
import solutions.kuky.easydex.session.Desk
import solutions.kuky.easydex.session.DeskService
import solutions.kuky.easydex.session.DeskState
import solutions.kuky.easydex.session.PairState

private enum class Screen(val depth: Int) {
    HOME(0), SETUP(1), CUSTOM(1), MORE(1), OPTIONS(2), HELP(2), PHONES(2), PRIVACY(2), TERMS(2), DIAGNOSTICS(2), LICENCES(2)
}

@Composable
fun Root(onOpen: () -> Unit) {
    val context = LocalContext.current
    var screen by rememberSaveable { mutableStateOf(if (Prefs(context).paired) Screen.HOME else Screen.SETUP) }
    var editing by rememberSaveable { mutableIntStateOf(0) }
    val more = { screen = Screen.MORE }
    val back = when (screen) {
        Screen.HOME -> null
        Screen.SETUP -> if (Prefs(context).paired) Screen.HOME else null
        Screen.CUSTOM, Screen.MORE -> Screen.HOME
        else -> Screen.MORE
    }
    BackHandler(back != null) { back?.let { screen = it } }
    val state by Desk.state.collectAsStateWithLifecycle()
    val open = screen == Screen.HOME && state !is DeskState.Idle && state !is DeskState.Failed
    Box(Modifier.fillMaxSize().background(Ink.Background).safeDrawingPadding()) {
        // Each screen also gets its own scroll position this way.
        AnimatedContent(
            screen to open, Modifier.fillMaxSize(),
            transitionSpec = {
                // Going deeper comes from the right, coming back from the left.
                val side = if (targetState.first.depth >= initialState.first.depth) 1 else -1
                (fadeIn(Motion.of(Motion.NORMAL)) + slideInHorizontally(Motion.of(Motion.SLOW)) { side * it / 12 }) togetherWith
                    (fadeOut(Motion.of(Motion.QUICK)) + slideOutHorizontally(Motion.of(Motion.NORMAL)) { -side * it / 24 })
            },
            contentAlignment = Alignment.TopCenter,
        ) { (shown, open) ->
            Column(
                Modifier.fillMaxSize().wrapContentWidth().widthIn(max = 560.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
                Arrangement.spacedBy(16.dp),
            ) {
                when (shown) {
                    Screen.HOME -> if (open) Running(state, onOpen) else Home(onOpen, onCustom = { editing = it; screen = Screen.CUSTOM }, onMore = { screen = Screen.MORE }, onPair = { screen = Screen.SETUP })
                    Screen.SETUP -> Setup(onDone = { screen = Screen.HOME })
                    Screen.CUSTOM -> CustomScreen(editing, onDone = { screen = Screen.HOME })
                    Screen.MORE -> More(
                        onPair = { screen = Screen.SETUP },
                        onOpen = { screen = it },
                        onBack = { screen = Screen.HOME },
                    )
                    Screen.OPTIONS -> OptionsScreen(more)
                    Screen.HELP -> Document(R.raw.help, more)
                    Screen.PHONES -> Phones(more)
                    Screen.PRIVACY -> Document(R.raw.privacy, more)
                    Screen.TERMS -> Document(R.raw.terms, more)
                    Screen.DIAGNOSTICS -> Diagnostics(more)
                    Screen.LICENCES -> Licences(more)
                }
            }
        }
    }
}

@Composable
private fun Wordmark() {
    val text: AnnotatedString = buildAnnotatedString {
        withStyle(SpanStyle(Ink.Cream)) { append("easy") }
        withStyle(SpanStyle(Ink.Orange)) { append("dex") }
    }
    BasicText(text, style = Type.Mono.style.copy(fontSize = Type.Heading.style.fontSize))
}

@Composable
fun Title(text: String, sub: String? = null) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Label(text, Modifier.semantics { heading() }, Type.Title)
        sub?.let { Label(it, color = Ink.Muted) }
    }
}

@Composable
private fun Status(level: Level?, title: String, detail: String?) {
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
        val (color, mark, said) = when (level) {
            Level.OK -> Triple(Ink.Green, "✓", R.string.level_ok)
            Level.WARN -> Triple(Ink.Amber, "!", R.string.level_warn)
            Level.BAD -> Triple(Ink.Red, "✕", R.string.level_bad)
            null -> Triple(Ink.Muted, "·", R.string.level_pending)
        }
        val description = stringResource(said)
        val tint by animateColorAsState(color, Motion.of(Motion.SLOW))
        Box(
            Modifier.size(26.dp).border(1.dp, tint, CircleShape).semantics { contentDescription = description },
            Alignment.Center,
        ) {
            AnimatedContent(mark, transitionSpec = { (fadeIn(Motion.of(Motion.NORMAL)) + scaleIn(Motion.of(Motion.SLOW), .4f)) togetherWith fadeOut(Motion.of(Motion.QUICK)) }) {
                Label(it, type = Type.Small, color = tint)
            }
        }
        Column(Modifier.weight(1f)) {
            Label(title, type = Type.Strong)
            // Kept while it folds away.
            var last by remember { mutableStateOf(detail.orEmpty()) }
            if (detail != null) last = detail
            AnimatedVisibility(
                detail != null,
                enter = fadeIn(Motion.of(Motion.NORMAL)) + expandVertically(Motion.of(Motion.SLOW)),
                exit = fadeOut(Motion.of(Motion.QUICK)) + shrinkVertically(Motion.of(Motion.NORMAL)),
            ) { Label(detail ?: last, type = Type.Small, color = Ink.Muted) }
        }
    }
}

// --- Home -------------------------------------------------------------------

@Composable
private fun ColumnScope.Home(onOpen: () -> Unit, onCustom: (Int) -> Unit, onMore: () -> Unit, onPair: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { Prefs(context) }
    val state by Desk.state.collectAsStateWithLifecycle()
    var preset by remember { mutableStateOf(prefs.preset) }
    val failed = state as? DeskState.Failed

    Wordmark()
    Drippy(Modifier.fillMaxWidth().height(130.dp))
    Title(stringResource(R.string.home_title), stringResource(R.string.home_sub))
    if (failed != null) {
        Card {
            Status(Level.BAD, stringResource(R.string.failed_title), stringResource(failureText(failed.code)))
            if (failed.code == "not_authorized") Action(stringResource(R.string.pair_again), onClick = onPair)
            if (failed.code == "no_port") Action(stringResource(R.string.open_settings)) { Checks.openDeveloper(context) }
            if (failed.code == "no_wifi") Action(stringResource(R.string.open_wifi)) { Checks.openWifi(context) }
        }
    }
    val options = listOf(
        Triple(Preset.PHONE, R.string.preset_phone, R.string.preset_phone_detail),
        Triple(Preset.BALANCED, R.string.preset_balanced, R.string.preset_balanced_detail),
        Triple(Preset.MONITOR, R.string.preset_monitor, R.string.preset_monitor_detail),
        Triple(Preset.PERFORMANCE, R.string.preset_performance, R.string.preset_performance_detail),
    )
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for ((p, name, detail) in options) {
            Inner(Modifier.fillMaxWidth().semantics { selected = preset == p }, preset == p, Role.RadioButton, { preset = p; prefs.preset = p }) {
                Label(stringResource(name), type = Type.Strong)
                Label(stringResource(detail), type = Type.Small, color = Ink.Muted)
            }
        }
        val saved = remember { prefs.saved }
        var chosen by remember { mutableIntStateOf(prefs.selected) }
        saved.forEachIndexed { i, (name, d) ->
            val on = preset == Preset.CUSTOM && chosen == i
            Inner(
                Modifier.fillMaxWidth().semantics { selected = on }, on, Role.RadioButton,
                {
                    if (on) onCustom(i)
                    preset = Preset.CUSTOM
                    chosen = i
                    prefs.preset = preset
                    prefs.selected = i
                },
            ) {
                Label(name, type = Type.Strong)
                Label("${d.width}×${d.height} · ${d.dpi} dpi · ${d.fps} fps", type = Type.Mono, color = Ink.Muted)
                if (on) Label(stringResource(R.string.preset_edit), type = Type.Small, color = Ink.OrangeLight)
            }
        }
        Inner(Modifier.fillMaxWidth(), onClick = { onCustom(saved.size) }) {
            Label(stringResource(R.string.preset_custom), type = Type.Strong)
            Label(stringResource(R.string.preset_custom_detail), type = Type.Small, color = Ink.Muted)
        }
    }
    Action(stringResource(R.string.home_open), Modifier.fillMaxWidth(), Tone.Main, onClick = onOpen)
    Action(stringResource(R.string.more), modifier = Modifier.fillMaxWidth(), onClick = onMore)
}

@Composable
private fun ColumnScope.Running(state: DeskState, onOpen: () -> Unit) {
    val context = LocalContext.current
    Wordmark()
    AnimatedContent(stateText(state), transitionSpec = { fadeIn(Motion.of(Motion.NORMAL)) togetherWith fadeOut(Motion.of(Motion.QUICK)) }) {
        Title(stringResource(R.string.home_running), stringResource(it))
    }
    AnimatedVisibility(state !is DeskState.Active) { Busy() }
    Drippy(Modifier.fillMaxWidth().aspectRatio(16f / 9))
    Action(stringResource(R.string.home_show), Modifier.fillMaxWidth(), Tone.Main, state is DeskState.Active, onOpen)
    Action(stringResource(R.string.stop), Modifier.fillMaxWidth(), Tone.Danger, state != DeskState.Stopping) { DeskService.stop(context) }
}

/** A light that runs along a line while there is something to wait for. */
@Composable
private fun Busy() {
    val at by rememberInfiniteTransition().animateFloat(0f, 1f, infiniteRepeatable(tween(1100)))
    Box(
        Modifier.fillMaxWidth().height(4.dp).background(Ink.Raised, Pill).drawBehind {
            val long = size.width * .3f
            val x = -long + (size.width + long) * at
            val from = x.coerceAtLeast(0f)
            val to = (x + long).coerceAtMost(size.width)
            if (to > from) drawRoundRect(Ink.Orange, Offset(from, 0f), Size(to - from, size.height), CornerRadius(size.height / 2))
        },
    )
}

private fun stateText(s: DeskState) = when (s) {
    DeskState.Starting -> R.string.state_starting
    DeskState.Reconnecting -> R.string.state_reconnecting
    DeskState.Stopping -> R.string.state_stopping
    is DeskState.Active -> R.string.state_active
    else -> R.string.state_connecting
}

private fun failureText(code: String) = when (code) {
    "not_authorized" -> R.string.error_not_authorized
    "no_port" -> R.string.error_no_port
    "no_wifi" -> R.string.error_no_wifi
    "old_app" -> R.string.error_old_app
    "pair_timeout" -> R.string.error_pair_timeout
    "wrong_code" -> R.string.error_wrong_code
    "heat" -> R.string.error_heat
    "lost", "unreachable", "timeout", "io" -> R.string.error_lost
    "protocol", "refused" -> R.string.error_protocol
    else -> R.string.error_internal
}

// --- Setup ------------------------------------------------------------------

/** What the wizard can see by itself. The user never has to say "done". */
private data class Progress(val notifications: Boolean, val developer: Boolean, val wifi: Boolean, val debugging: Boolean?)

@Composable
private fun ColumnScope.Setup(onDone: () -> Unit) {
    val context = LocalContext.current
    val phone = remember { Checks.phone(context) }
    val pairing by Desk.pairing.collectAsStateWithLifecycle()
    fun look() = Progress(Checks.notifications(context), Checks.developer(context), Checks.wifi(context), Checks.wirelessDebugging(context))
    var now by remember { mutableStateOf(look()) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = look()
                delay(1000)
            }
        }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) Checks.openNotifications(context)
    }
    val done = pairing == PairState.Done

    Wordmark()
    Drippy(Modifier.fillMaxWidth().height(150.dp))
    if (done) {
        Title(stringResource(R.string.pair_done), stringResource(R.string.setup_done_sub))
        Action(stringResource(R.string.next), Modifier.fillMaxWidth(), Tone.Main) {
            Desk.pairing.value = PairState.Idle
            onDone()
        }
        return
    }
    Title(stringResource(R.string.setup_title), stringResource(R.string.setup_sub))
    Label(stringResource(R.string.independent), type = Type.Small, color = Ink.Muted)
    PhoneCard(phone)
    if (!phone.support.possible) return
    if (remember { Checks.oldApp(context) }) {
        Card { Status(Level.WARN, stringResource(R.string.old_app_title), stringResource(R.string.old_app_detail)) }
    }

    // The first step that is not finished is the only one with a button.
    val step = when {
        !now.notifications -> 0
        !now.developer -> 1
        !now.wifi -> 2
        now.debugging == false -> 3
        else -> 4
    }
    Card {
        Step(0, step, R.string.step_notify, R.string.step_notify_detail)
        Step(1, step, R.string.step_developer, R.string.step_developer_detail)
        Step(2, step, R.string.step_wifi, R.string.step_wifi_detail)
        Step(3, step, R.string.step_debug, R.string.step_debug_detail)
        Step(4, step, R.string.step_pair, R.string.step_pair_detail)
    }
    val wide = Modifier.fillMaxWidth()
    when (step) {
        0 -> Action(stringResource(R.string.step_notify_do), wide, Tone.Main) {
            if (android.os.Build.VERSION.SDK_INT >= 33) ask.launch(android.Manifest.permission.POST_NOTIFICATIONS) else Checks.openNotifications(context)
        }
        1 -> Action(stringResource(R.string.step_developer_do), wide, Tone.Main) { Checks.openAbout(context) }
        2 -> Action(stringResource(R.string.open_wifi), wide, Tone.Main) { Checks.openWifi(context) }
        3 -> Action(stringResource(R.string.step_debug_do), wide, Tone.Main) { Checks.openDeveloper(context) }
        else -> Pairing(pairing)
    }
}

@Composable
private fun Step(index: Int, current: Int, title: Int, detail: Int) =
    Status(
        when {
            index < current -> Level.OK
            index == current -> Level.WARN
            else -> null
        },
        stringResource(title), if (index == current) stringResource(detail) else null,
    )

@Composable
private fun ColumnScope.Pairing(state: PairState) {
    val context = LocalContext.current
    val wide = Modifier.fillMaxWidth()
    if (state == PairState.Idle) {
        Action(stringResource(R.string.step_pair_do), wide, Tone.Main) {
            DeskService.pair(context)
            Checks.openDeveloper(context)
        }
        return
    }
    Card {
        when (state) {
            PairState.Searching -> Status(Level.WARN, stringResource(R.string.pair_title), stringResource(R.string.pair_search))
            PairState.Working -> Status(Level.WARN, stringResource(R.string.pair_title), stringResource(R.string.pair_working))
            is PairState.Failed -> Status(Level.BAD, stringResource(R.string.pair_failed_title), stringResource(failureText(state.code)))
            else -> {
                // For split screen. The notification is the usual way.
                var code by remember { mutableStateOf("") }
                Label(stringResource(R.string.pair_code))
                val hint = stringResource(R.string.pair_hint)
                BasicTextField(
                    code, { v -> code = v.filter(Char::isDigit).take(6) },
                    wide.background(Ink.Raised, RoundedCornerShape(14.dp)).border(1.dp, Ink.Line, RoundedCornerShape(14.dp))
                        .padding(14.dp).semantics { contentDescription = hint },
                    textStyle = Type.Code.style.copy(color = Ink.Text, textAlign = TextAlign.Center),
                    cursorBrush = SolidColor(Ink.Orange), singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                )
                Action(stringResource(R.string.pair_reply), wide, Tone.Main, code.length == 6) { DeskService.pairCode(context, code) }
            }
        }
        Action(stringResource(R.string.open_settings), modifier = wide) { Checks.openDeveloper(context) }
        Action(stringResource(R.string.cancel), modifier = wide) {
            DeskService.cancelPairing(context)
            if (state is PairState.Failed) Desk.pairing.value = PairState.Idle
        }
    }
}

// --- More -------------------------------------------------------------------

@Composable
private fun ColumnScope.More(onPair: () -> Unit, onOpen: (Screen) -> Unit, onBack: () -> Unit) {
    val context = LocalContext.current
    var confirm by remember { mutableStateOf(false) }
    val wide = Modifier.fillMaxWidth()
    Title(stringResource(R.string.more))
    val pages = listOf(
        Triple(Screen.OPTIONS, R.string.options, R.string.options_detail),
        Triple(Screen.HELP, R.string.help, R.string.help_detail),
        Triple(Screen.PHONES, R.string.phones, R.string.phones_detail),
        Triple(Screen.PRIVACY, R.string.privacy, R.string.privacy_detail),
        Triple(Screen.TERMS, R.string.terms, R.string.terms_detail),
        Triple(Screen.DIAGNOSTICS, R.string.diagnostics, R.string.diagnostics_detail),
        Triple(Screen.LICENCES, R.string.licences, R.string.licences_detail),
    )
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for ((to, name, detail) in pages) {
            Inner(wide, onClick = { onOpen(to) }) {
                Label(stringResource(name), type = Type.Strong)
                Label(stringResource(detail), type = Type.Small, color = Ink.Muted)
            }
        }
    }
    if (remember { SystemSettings.pending(context) }) {
        Card { Status(Level.WARN, stringResource(R.string.pending_title), stringResource(R.string.pending_detail)) }
    }
    Card {
        Label(stringResource(R.string.forget_title), type = Type.Strong)
        Label(stringResource(R.string.forget_detail), type = Type.Small, color = Ink.Muted)
        if (confirm) {
            Action(stringResource(R.string.forget_confirm), wide, Tone.Danger) {
                Keys.forget(context)
                onPair()
            }
            Action(stringResource(R.string.cancel), modifier = wide) { confirm = false }
        } else {
            Action(stringResource(R.string.forget), wide, Tone.Danger, !Desk.running) { confirm = true }
        }
    }
    Action(stringResource(R.string.back), wide, Tone.Main, onClick = onBack)
    Label("EasyDex no Kukylink ${BuildConfig.VERSION_NAME}", type = Type.Mono, color = Ink.Muted)
}

@Composable
private fun PhoneCard(phone: Phone) {
    val c = Checks.of(phone)
    Card { Status(c.level, stringResource(c.title), stringResource(c.detail)) }
}

@Composable
private fun ColumnScope.Phones(onBack: () -> Unit) {
    val context = LocalContext.current
    val phone = remember { Checks.phone(context) }
    Title(stringResource(R.string.phones), stringResource(R.string.phones_this))
    PhoneCard(phone)
    val version = phone.oneUi?.let { "One UI ${it / 10000}.${it / 100 % 100} · " }.orEmpty()
    Label("${phone.model} · ${version}Android ${android.os.Build.VERSION.RELEASE}", type = Type.Mono, color = Ink.Muted)
    Markdown(R.raw.phones)
    Action(stringResource(R.string.back), Modifier.fillMaxWidth(), Tone.Main, onClick = onBack)
}

@Composable
private fun ColumnScope.Document(text: Int, onBack: () -> Unit) {
    Markdown(text)
    Action(stringResource(R.string.back), Modifier.fillMaxWidth(), Tone.Main, onClick = onBack)
}

/** The little of Markdown that our own texts use: titles, lists and paragraphs, one per line. */
@Composable
private fun Markdown(text: Int) {
    val resources = androidx.compose.ui.platform.LocalContext.current.resources
    val lines = remember(text, resources) { resources.openRawResource(text).bufferedReader().use { it.readLines() }.filter(String::isNotBlank) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for (l in lines) {
            when {
                l.startsWith("# ") -> Label(l.drop(2), Modifier.semantics { heading() }, Type.Title)
                l.startsWith("## ") -> Label(l.drop(3), Modifier.padding(top = 10.dp).semantics { heading() }, Type.Heading, Ink.Cream)
                l.startsWith("- ") -> Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
                    Label("•", color = Ink.Orange)
                    Label(l.drop(2), Modifier.weight(1f))
                }
                else -> Label(l)
            }
        }
    }
}

@Composable
private fun ColumnScope.Diagnostics(onBack: () -> Unit) {
    val context = LocalContext.current
    val text = remember {
        val d = Prefs(context).display()
        val o = Prefs(context).options
        val phone = Checks.phone(context)
        buildString {
            appendLine("EasyDex no Kukylink ${BuildConfig.VERSION_NAME}")
            appendLine("${android.os.Build.MODEL}, Android ${android.os.Build.VERSION.RELEASE}, SDK ${android.os.Build.VERSION.SDK_INT}")
            appendLine("display ${d.width}x${d.height}/${d.dpi} ${d.fps} fps, ${d.bitrate / 1_000_000} Mbps")
            appendLine("can turn debugging on: ${SystemSettings.canWrite(context)}")
            appendLine("options: $o")
            appendLine("phone: $phone, ${phone.support}")
            append(Native.log())
        }
    }
    val wide = Modifier.fillMaxWidth()
    Title(stringResource(R.string.diagnostics), stringResource(R.string.diagnostics_sub))
    Action(stringResource(R.string.share), wide, Tone.Main) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        context.startActivity(Intent.createChooser(send, null))
    }
    Action(stringResource(R.string.back), modifier = wide, onClick = onBack)
    Card { Label(text, type = Type.Mono, color = Ink.Muted) }
}

@Composable
private fun ColumnScope.Licences(onBack: () -> Unit) {
    val context = LocalContext.current
    // Long texts are laid out in pieces to keep the screen responsive.
    var parts by remember { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(Unit) {
        parts = withContext(Dispatchers.IO) {
            context.assets.open("licences.txt").bufferedReader().use { it.readText() }.split("\n\n")
        }
    }
    Title(stringResource(R.string.licences), stringResource(R.string.licences_sub))
    Label(stringResource(R.string.independent), type = Type.Small, color = Ink.Muted)
    Label(stringResource(R.string.credit), type = Type.Small, color = Ink.Muted)
    Action(stringResource(R.string.back), Modifier.fillMaxWidth(), Tone.Main, onClick = onBack)
    for (p in parts) Label(p, type = Type.Small, color = Ink.Muted)
    Spacer(Modifier.height(8.dp))
}
