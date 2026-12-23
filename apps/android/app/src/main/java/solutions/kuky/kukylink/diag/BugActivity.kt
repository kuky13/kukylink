package solutions.kuky.kukylink.diag

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import solutions.kuky.kukylink.Btn
import solutions.kuky.kukylink.K
import java.io.File
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/** The report being written. Lives in memory so turning the phone or opening the gallery does not lose it. */
object Rascunho {
    val fotos = mutableStateListOf<Bitmap>()
    var categoria by mutableStateOf("")
    var titulo by mutableStateOf("")
    var descricao by mutableStateOf("")
    var anexar by mutableStateOf(true)

    fun novo(captura: Bitmap?, cat: String) {
        fotos.clear(); captura?.let { fotos.add(Relatos.reduzir(it)) }
        categoria = cat; titulo = ""; descricao = ""; anexar = true
    }
}

class BugActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val palette = if (K.dark) darkColorScheme(primary = K.accentText, background = K.bg, surface = K.side)
                else lightColorScheme(primary = K.accentText, background = K.bg, surface = K.side)
            MaterialTheme(colorScheme = palette) { TelaRelato { finish() } }
        }
    }
}

@Composable
private fun TelaRelato(fechar: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var editando by remember { mutableStateOf<Int?>(null) }
    var ocupado by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    val camFile = remember { File(File(ctx.cacheDir, "relatos").apply { mkdirs() }, "camera.jpg") }
    val galeria = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(Relatos.MAX_FOTOS)) { uris: List<Uri> ->
        scope.launch {
            val novas = withContext(Dispatchers.IO) { uris.mapNotNull { Relatos.abrirImagem(ctx, it) } }
            novas.take(Relatos.MAX_FOTOS - Rascunho.fotos.size).forEach { Rascunho.fotos.add(it) }
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        if (ok) scope.launch { withContext(Dispatchers.IO) { Relatos.abrirImagem(ctx, Uri.fromFile(camFile)) }?.let { if (Rascunho.fotos.size < Relatos.MAX_FOTOS) Rascunho.fotos.add(it) } }
    }

    val i = editando
    if (i != null && i < Rascunho.fotos.size) {
        BackHandler { editando = null }
        Editor(Rascunho.fotos[i], cancelar = { editando = null }) { Rascunho.fotos[i] = it; editando = null }
        return
    }

    fun salvar(enviar: Boolean) {
        if (Rascunho.descricao.trim().length < 3 && Rascunho.fotos.isEmpty()) { msg = "Conte em poucas palavras o que aconteceu, ou junte uma foto."; return }
        ocupado = true; msg = if (enviar) "Enviando…" else "Salvando…"
        scope.launch {
            val r = try {
                withContext(Dispatchers.IO) {
                    val rel = Relatos.salvar(ctx, Rascunho.categoria.ifEmpty { "outro" }, Rascunho.titulo, Rascunho.descricao, Rascunho.fotos.toList(), Rascunho.anexar)
                    rel to if (enviar) Relatos.enviar(ctx, rel) else ""
                }
            } catch (t: Throwable) { ocupado = false; msg = Diario.erro("salvar relato", t); return@launch }
            ocupado = false
            val (rel, erro) = r
            when {
                !enviar -> { Toast.makeText(ctx, "Relato salvo no celular.", Toast.LENGTH_SHORT).show(); Rascunho.novo(null, ""); fechar() }
                erro.isEmpty() -> { Toast.makeText(ctx, "Relato enviado. Obrigado!", Toast.LENGTH_LONG).show(); Rascunho.novo(null, ""); fechar() }
                else -> { Diario.i("relato ${rel.id.take(8)} não enviado: $erro"); Rascunho.novo(null, ""); Toast.makeText(ctx, "Ficou salvo no celular, mas não foi enviado: $erro Envie depois em Ajustes, Meus relatos.", Toast.LENGTH_LONG).show(); fechar() }
            }
        }
    }

    Column(Modifier.fillMaxSize().background(K.bg).windowInsetsPadding(WindowInsets.safeDrawing).imePadding().verticalScroll(rememberScrollState()).padding(bottom = 20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 4.dp, top = 4.dp)) {
            Box(Modifier.size(48.dp).clickable(role = Role.Button) { fechar() }.semantics { contentDescription = "Voltar" }, contentAlignment = Alignment.Center) { Text("←", fontSize = 24.sp, color = K.text) }
            Text("Relatar um problema", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = K.text, modifier = Modifier.semantics { heading() })
        }
        Text("Fica salvo no celular e vai para a equipe do Kukylink.", color = K.text2, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 20.dp))

        Text("Fotos (até ${Relatos.MAX_FOTOS}) · toque para marcar", color = K.text, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 20.dp, top = 16.dp, bottom = 8.dp))
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Rascunho.fotos.forEachIndexed { n, b ->
                Box(Modifier.size(92.dp, 150.dp).clip(RoundedCornerShape(6.dp)).border(1.dp, K.edge, RoundedCornerShape(6.dp)).clickable { editando = n }
                    .semantics { contentDescription = "Foto ${n + 1}, toque para marcar" }) {
                    Image(b.asImageBitmap(), null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    Box(Modifier.align(Alignment.TopEnd).size(44.dp).clickable(role = Role.Button) { Rascunho.fotos.removeAt(n) }.semantics { contentDescription = "Tirar foto ${n + 1}" }, contentAlignment = Alignment.Center) {
                        Box(Modifier.size(26.dp).background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) { Text("✕", color = Color.White, fontSize = 13.sp) }
                    }
                }
            }
            if (Rascunho.fotos.size < Relatos.MAX_FOTOS) {
                Adicionar("+", "Galeria") { runCatching { galeria.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }.onFailure { msg = "Não abriu a galeria neste aparelho." } }
                Adicionar("⌖", "Câmera") {
                    runCatching { camera.launch(FileProvider.getUriForFile(ctx, ctx.packageName + ".files", camFile)) }.onFailure { msg = "Não abriu a câmera neste aparelho." }
                }
            }
        }

        Text("O que aconteceu?", color = K.text, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 20.dp, top = 16.dp, bottom = 8.dp))
        @OptIn(ExperimentalLayoutApi::class)
        FlowRow(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Relatos.CATEGORIAS.forEach { (id, nome) ->
                val on = Rascunho.categoria == id
                Box(Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(if (on) K.tint else Color.Transparent)
                    .border(1.dp, if (on) K.accent else K.edge, RoundedCornerShape(22.dp)).clickable(role = Role.RadioButton) { Rascunho.categoria = id }
                    .padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                    Text(nome, color = if (on) K.accentText else K.text2, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }

        Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(Rascunho.titulo, { Rascunho.titulo = it.take(120) }, label = { Text("Título (opcional)") }, singleLine = true,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
            OutlinedTextField(Rascunho.descricao, { Rascunho.descricao = it.take(4000) }, label = { Text("Conte com suas palavras") }, minLines = 3,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(4.dp))
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Switch) { Rascunho.anexar = !Rascunho.anexar },
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text("Anexar registros de erro e dados do aparelho", color = K.text, fontSize = 15.sp)
                    Text("Modelo, versão do Android e do app, erros recentes. Nada dos seus arquivos.", color = K.text2, fontSize = 13.sp)
                }
                Switch(Rascunho.anexar, null, colors = SwitchDefaults.colors(checkedTrackColor = K.press, checkedThumbColor = Color.White))
            }
            Btn(if (ocupado) "Aguarde…" else "Enviar para a equipe", true, Modifier.fillMaxWidth(), enabled = !ocupado) { salvar(true) }
            Btn("Só salvar no celular", modifier = Modifier.fillMaxWidth(), enabled = !ocupado) { salvar(false) }
            Text("Para compartilhar um relato como .zip (e-mail, WhatsApp), abra Ajustes, Meus relatos.", color = K.text3, fontSize = 13.sp)
            if (msg.isNotEmpty()) Text(msg, color = K.text, fontSize = 14.sp)
        }
    }
}

@Composable
private fun Adicionar(glifo: String, nome: String, onClick: () -> Unit) {
    Column(Modifier.size(92.dp, 150.dp).clip(RoundedCornerShape(6.dp)).background(K.fill).border(1.dp, K.edge, RoundedCornerShape(6.dp)).clickable(role = Role.Button) { onClick() },
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(glifo, color = K.accentText, fontSize = 26.sp)
        Text(nome, color = K.text2, fontSize = 13.sp)
    }
}

// ---------- marking on a picture ----------

private enum class Ferramenta(val nome: String, val glifo: String) { CANETA("Caneta", "✎"), CIRCULO("Círculo", "◯"), SETA("Seta", "↗"), TEXTO("Texto", "T") }

/** One mark, in the picture's own pixels. */
private class Marca(val tipo: Ferramenta, val cor: Int, val pontos: MutableList<Offset> = mutableListOf(), var texto: String = "")

private val CORES = listOf(0xFFFF4D3D, 0xFFFFD23D, 0xFF3DD5FF, 0xFFFFFFFF, 0xFF111111).map { it.toInt() }

/** Draws the marks on [c], where one picture pixel is [escala] canvas pixels, starting at ([dx], [dy]). */
private fun desenhar(c: android.graphics.Canvas, marcas: List<Marca>, base: Bitmap, escala: Float, dx: Float, dy: Float) {
    val grossura = maxOf(base.width, base.height) * 0.007f * escala
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = grossura; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    fun x(o: Offset) = dx + o.x * escala
    fun y(o: Offset) = dy + o.y * escala
    for (m in marcas) {
        p.color = m.cor; p.style = Paint.Style.STROKE
        val pts = m.pontos
        if (pts.isEmpty()) continue
        when (m.tipo) {
            Ferramenta.CANETA -> {
                val path = android.graphics.Path().apply { moveTo(x(pts[0]), y(pts[0])); pts.drop(1).forEach { lineTo(x(it), y(it)) } }
                c.drawPath(path, p)
            }
            Ferramenta.CIRCULO -> if (pts.size >= 2) c.drawOval(RectF(minOf(x(pts[0]), x(pts.last())), minOf(y(pts[0]), y(pts.last())), maxOf(x(pts[0]), x(pts.last())), maxOf(y(pts[0]), y(pts.last()))), p)
            Ferramenta.SETA -> if (pts.size >= 2) {
                val (ax, ay, bx, by) = listOf(x(pts[0]), y(pts[0]), x(pts.last()), y(pts.last()))
                c.drawLine(ax, ay, bx, by, p)
                val ang = atan2(by - ay, bx - ax); val ponta = grossura * 5
                for (d in listOf(2.6, -2.6)) c.drawLine(bx, by, bx + ponta * cos(ang + d).toFloat(), by + ponta * sin(ang + d).toFloat(), p)
            }
            Ferramenta.TEXTO -> {
                p.style = Paint.Style.FILL; p.textSize = grossura * 6; p.typeface = Typeface.DEFAULT_BOLD
                val sombra = Paint(p).apply { color = if (m.cor == CORES[4]) 0xFFFFFFFF.toInt() else 0xFF000000.toInt(); style = Paint.Style.STROKE; strokeWidth = grossura * 0.8f }
                c.drawText(m.texto, x(pts[0]), y(pts[0]), sombra); c.drawText(m.texto, x(pts[0]), y(pts[0]), p)
            }
        }
    }
}

@Composable
private fun Editor(base: Bitmap, cancelar: () -> Unit, pronto: (Bitmap) -> Unit) {
    val marcas = remember { mutableStateListOf<Marca>() }
    var ferramenta by remember { mutableStateOf(Ferramenta.CIRCULO) }
    var cor by remember { mutableStateOf(CORES[0]) }
    var versao by remember { mutableStateOf(0) } // redraw while a mark grows
    var textoEm by remember { mutableStateOf<Offset?>(null) }
    var texto by remember { mutableStateOf("") }
    val geo = remember { floatArrayOf(1f, 0f, 0f) } // scale, dx, dy of the picture on screen (not state: written while drawing)
    fun naFoto(o: Offset) = Offset(((o.x - geo[1]) / geo[0]).coerceIn(0f, base.width.toFloat()), ((o.y - geo[2]) / geo[0]).coerceIn(0f, base.height.toFloat()))

    Column(Modifier.fillMaxSize().background(Color.Black).windowInsetsPadding(WindowInsets.safeDrawing)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.heightIn(min = 44.dp).clickable(role = Role.Button) { cancelar() }.padding(horizontal = 16.dp), contentAlignment = Alignment.Center) { Text("Cancelar", color = Color.White, fontWeight = FontWeight.SemiBold) }
            Btn("Pronto", true) {
                val out = base.copy(Bitmap.Config.ARGB_8888, true)
                desenhar(android.graphics.Canvas(out), marcas, base, 1f, 0f, 0f)
                pronto(out)
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            Canvas(Modifier.fillMaxSize()
                .pointerInput(ferramenta, cor) {
                    if (ferramenta == Ferramenta.TEXTO) detectTapGestures { textoEm = naFoto(it); texto = "" }
                    else detectDragGestures(
                        onDragStart = { marcas.add(Marca(ferramenta, cor, mutableListOf(naFoto(it), naFoto(it)))); versao++ },
                        onDrag = { ch, _ ->
                            val m = marcas.lastOrNull() ?: return@detectDragGestures
                            if (m.tipo == Ferramenta.CANETA) m.pontos.add(naFoto(ch.position)) else m.pontos[1] = naFoto(ch.position)
                            versao++
                        })
                }
                .semantics { contentDescription = "Foto para marcar. Arraste para desenhar." }) {
                versao.let { }
                val esc = min(size.width / base.width, size.height / base.height)
                val dx = (size.width - base.width * esc) / 2; val dy = (size.height - base.height * esc) / 2
                geo[0] = esc; geo[1] = dx; geo[2] = dy
                drawIntoCanvas { c ->
                    c.nativeCanvas.drawBitmap(base, null, RectF(dx, dy, dx + base.width * esc, dy + base.height * esc), Paint(Paint.FILTER_BITMAP_FLAG))
                    desenhar(c.nativeCanvas, marcas, base, esc, dx, dy)
                }
            }
        }
        Column(Modifier.fillMaxWidth().background(K.side).padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Ferramenta.entries.forEach { f ->
                    val on = f == ferramenta
                    Column(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(4.dp)).background(if (on) K.tint else K.fill)
                        .border(if (on) 1.dp else 0.dp, if (on) K.accent else Color.Transparent, RoundedCornerShape(4.dp)).clickable(role = Role.RadioButton) { ferramenta = f },
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        Text(f.glifo, color = if (on) K.accentText else K.text2, fontSize = 17.sp)
                        Text(f.nome, color = if (on) K.accentText else K.text2, fontSize = 12.sp, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal)
                    }
                }
                Column(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(4.dp)).background(K.fill).clickable(enabled = marcas.isNotEmpty(), role = Role.Button) { marcas.removeAt(marcas.lastIndex); versao++ },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Text("↶", color = if (marcas.isEmpty()) K.text3 else K.text2, fontSize = 17.sp)
                    Text("Desfazer", color = if (marcas.isEmpty()) K.text3 else K.text2, fontSize = 12.sp)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Cor", color = K.text3, fontSize = 13.sp)
                CORES.forEachIndexed { n, c ->
                    Box(Modifier.size(44.dp).clickable(role = Role.RadioButton) { cor = c }.semantics { contentDescription = listOf("vermelho", "amarelo", "azul", "branco", "preto")[n] }, contentAlignment = Alignment.Center) {
                        Box(Modifier.size(30.dp).border(if (cor == c) 3.dp else 1.dp, if (cor == c) K.text else K.edge, RoundedCornerShape(15.dp)).padding(if (cor == c) 4.dp else 0.dp)
                            .background(Color(c), RoundedCornerShape(15.dp)))
                    }
                }
            }
        }
    }
    textoEm?.let { onde ->
        AlertDialog(onDismissRequest = { textoEm = null }, title = { Text("Texto na foto") },
            text = { OutlinedTextField(texto, { texto = it.take(60) }, singleLine = true, modifier = Modifier.fillMaxWidth()) },
            confirmButton = { TextButton({ if (texto.isNotBlank()) { marcas.add(Marca(Ferramenta.TEXTO, cor, mutableListOf(onde), texto.trim())); versao++ }; textoEm = null }) { Text("Colocar") } },
            dismissButton = { TextButton({ textoEm = null }) { Text("Cancelar") } })
    }
}

