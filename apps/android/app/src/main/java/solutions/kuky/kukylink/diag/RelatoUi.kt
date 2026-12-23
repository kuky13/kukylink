package solutions.kuky.kukylink.diag

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import solutions.kuky.kukylink.Btn
import solutions.kuky.kukylink.Card
import solutions.kuky.kukylink.K
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.sqrt

/** Shake detection while the app is on screen: two strong jolts within 0.8 s. */
class Chacoalho(private val ctx: Context, private val aoChacoalhar: () -> Unit) : SensorEventListener {
    private val sm = ctx.getSystemService(SensorManager::class.java)
    private var primeiro = 0L
    private var ultimo = 0L

    fun ligar() { sm?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_UI) } }
    fun desligar() { sm?.unregisterListener(this) }

    override fun onSensorChanged(e: SensorEvent) {
        val g = sqrt(e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]) / SensorManager.GRAVITY_EARTH
        if (g < 2.6f || !ativo(ctx)) return
        val agora = System.currentTimeMillis()
        if (agora - ultimo < 3000) return
        if (primeiro == 0L || agora - primeiro > 800) { primeiro = agora; return }
        if (agora - primeiro > 120) { primeiro = 0; ultimo = agora; aoChacoalhar() }
    }

    override fun onAccuracyChanged(s: Sensor?, a: Int) = Unit

    companion object {
        fun ativo(ctx: Context) = ctx.getSharedPreferences("diario", 0).getBoolean("chacoalhar", true)
        fun ativar(ctx: Context, v: Boolean) = ctx.getSharedPreferences("diario", 0).edit().putBoolean("chacoalhar", v).apply()
    }
}

/** What the shake sheet shows: null = closed. */
object Aviso {
    var aberto by mutableStateOf<String?>(null)
    /** The screen as it was when the phone was shaken (taken before the sheet opens). */
    @Volatile var captura: Bitmap? = null

    fun chacoalhou(a: Activity) {
        if (aberto != null) return
        capturar(a) { captura = it; aberto = "chacoalho" }
    }

    fun capturar(a: Activity, pronto: (Bitmap?) -> Unit) {
        val v = a.window.decorView
        if (v.width <= 0 || v.height <= 0) return pronto(null)
        val bmp = runCatching { Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888) }.getOrNull() ?: return pronto(null)
        runCatching {
            PixelCopy.request(a.window, bmp, { r -> pronto(if (r == PixelCopy.SUCCESS) bmp else null) }, Handler(Looper.getMainLooper()))
        }.onFailure { pronto(null) }
    }

    fun abrirRelato(ctx: Context, comCaptura: Boolean, categoria: String = "") {
        Rascunho.novo(if (comCaptura) captura else null, categoria)
        captura = null
        ctx.startActivity(Intent(ctx, BugActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** The bottom sheet after a shake, or at start after a crash. Put it over the whole screen. */
@Composable
fun AvisoRelato() {
    val ctx = LocalContext.current
    LaunchedEffect(Unit) { if (Diario.falhaPendente != null && Aviso.aberto == null) Aviso.aberto = "falha" }
    val tipo = Aviso.aberto ?: return
    val falha = tipo == "falha"
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)).clickable(role = Role.Button) { Aviso.aberto = null; Aviso.captura = null }) {
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().clip16().background(K.side).pointerInput(Unit) { detectTapGestures { } }
            .navigationBarsPadding().padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.align(Alignment.CenterHorizontally).size(40.dp, 4.dp).background(K.fill2, RoundedCornerShape(4.dp)))
            Text(if (falha) "O app fechou da última vez" else "Algo deu errado?", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = K.text, modifier = Modifier.semantics { heading() })
            Text(if (falha) "O erro ficou registrado no celular. Mandar para a equipe ajuda a corrigir." else "Você chacoalhou o celular. Quer contar o que aconteceu? A tela de agora já vai junto, e você pode marcar nela.", color = K.text2, fontSize = 14.sp)
            Btn("Relatar um problema", true, Modifier.fillMaxWidth()) {
                Aviso.aberto = null
                if (falha) Diario.limparPendente()
                Aviso.abrirRelato(ctx, !falha, if (falha) "fechou" else "")
            }
            Btn(if (falha) "Dispensar" else "Agora não", modifier = Modifier.fillMaxWidth()) { Aviso.aberto = null; Aviso.captura = null; if (falha) Diario.limparPendente() }
            if (!falha) Text("Não abrir mais ao chacoalhar", color = K.accentText, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
                modifier = Modifier.align(Alignment.CenterHorizontally).heightIn(min = 44.dp).clickable(role = Role.Button) {
                    Chacoalho.ativar(ctx, false); Aviso.aberto = null; Aviso.captura = null
                    Toast.makeText(ctx, "Desligado. Dá para ligar de novo em Ajustes.", Toast.LENGTH_LONG).show()
                }.wrapContentHeight())
        }
    }
}

private fun Modifier.clip16() = this.clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp))

/** Settings: the crash notice, the shake switch, the log and the person's reports. */
@Composable
fun ProblemasCard() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var chacoalhar by remember { mutableStateOf(Chacoalho.ativo(ctx)) }
    var registros by remember { mutableStateOf<String?>(null) }
    var lista by remember { mutableStateOf(Relatos.lista(ctx)) }
    var escolhido by remember { mutableStateOf<Relatos.Relato?>(null) }
    var msg by remember { mutableStateOf("") }
    var falha by remember { mutableStateOf(Diario.falhaPendente) }
    LaunchedEffect(Aviso.aberto) { lista = withContext(Dispatchers.IO) { Relatos.lista(ctx) } }
    falha?.let {
        Card {
            Column(Modifier.fillMaxWidth().background(K.tint, RoundedCornerShape(4.dp)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("O app fechou da última vez", color = K.accentText, fontWeight = FontWeight.Bold)
                Text("O erro ficou registrado. Mandar para a equipe ajuda a corrigir.", color = K.text, fontSize = 14.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Btn("Relatar", true, Modifier.weight(1f)) { Diario.limparPendente(); falha = null; Aviso.abrirRelato(ctx, false, "fechou") }
                    Btn("Dispensar", modifier = Modifier.weight(1f)) { Diario.limparPendente(); falha = null }
                }
            }
        }
    }
    Card {
        Text("Problemas e sugestões", color = K.text, fontWeight = FontWeight.Bold, modifier = Modifier.semantics { heading() })
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Switch) { chacoalhar = !chacoalhar; Chacoalho.ativar(ctx, chacoalhar) },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text("Chacoalhar para relatar", color = K.text, fontSize = 15.sp)
                Text("Abre o relato quando você chacoalha o celular", color = K.text2, fontSize = 13.sp)
            }
            Switch(chacoalhar, null, colors = SwitchDefaults.colors(checkedTrackColor = K.press, checkedThumbColor = Color.White))
        }
        Btn("Relatar um problema", modifier = Modifier.fillMaxWidth()) { Aviso.abrirRelato(ctx, false) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Btn("Ver registros", modifier = Modifier.weight(1f)) { scope.launch { registros = withContext(Dispatchers.IO) { Diario.coletar(ctx) } } }
            Btn("Exportar registros", modifier = Modifier.weight(1f)) {
                scope.launch {
                    runCatching {
                        val f = withContext(Dispatchers.IO) { File(File(ctx.cacheDir, "relatos").apply { mkdirs() }, "registros-kukylink.txt").apply { writeText(Diario.coletar(ctx)) } }
                        val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
                        ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Exportar registros").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }.onFailure { msg = Diario.erro("exportar registros", it) }
                }
            }
        }
        if (lista.isNotEmpty()) {
            Text("Meus relatos", color = K.text, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 4.dp))
            lista.forEach { r ->
                Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable { escolhido = r }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(r.titulo.ifEmpty { r.descricao.take(50) }.ifEmpty { "Sem título" }, color = K.text, fontSize = 15.sp, maxLines = 1)
                        Text("${quando(r.ts)} · ${Relatos.CATEGORIAS.firstOrNull { it.first == r.categoria }?.second ?: "Outro"}", color = K.text2, fontSize = 13.sp)
                        Text(if (r.enviado) "Enviado" else "Só no celular · toque para enviar", color = if (r.enviado) K.ok else K.text3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(K.edge))
            }
        }
        if (msg.isNotEmpty()) Text(msg, color = K.text, fontSize = 14.sp)
    }
    registros?.let { txt ->
        AlertDialog(onDismissRequest = { registros = null }, confirmButton = { TextButton({ registros = null }) { Text("Fechar") } },
            title = { Text("Registros de erro") }, text = {
                SelectionContainer { Text(txt.takeLast(30_000), fontFamily = FontFamily.Monospace, fontSize = 12.sp, modifier = Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState())) }
            })
    }
    escolhido?.let { r ->
        AlertDialog(onDismissRequest = { escolhido = null }, title = { Text(r.titulo.ifEmpty { "Relato" }) },
            text = { Text("${quando(r.ts)}\n\n${r.descricao}".take(1200)) },
            confirmButton = {
                if (!r.enviado) TextButton({
                    escolhido = null; msg = "Enviando…"
                    scope.launch { msg = withContext(Dispatchers.IO) { Relatos.enviar(ctx, r) }.ifEmpty { "Relato enviado. Obrigado!" }; lista = withContext(Dispatchers.IO) { Relatos.lista(ctx) } }
                }) { Text("Enviar") }
                else TextButton({ escolhido = null }) { Text("Fechar") }
            },
            dismissButton = {
                Row {
                    TextButton({ escolhido = null; runCatching { Relatos.compartilhar(ctx, r) }.onFailure { msg = Diario.erro("compartilhar relato", it) } }) { Text("Compartilhar") }
                    TextButton({ escolhido = null; Relatos.apagar(r); lista = Relatos.lista(ctx) }) { Text("Apagar", color = K.danger) }
                }
            })
    }
}

private fun quando(ts: Long) = SimpleDateFormat("dd/MM HH:mm", Locale("pt", "BR")).format(Date(ts))
