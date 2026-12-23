package solutions.kuky.kukylink

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import org.json.JSONObject

@Composable
fun NavGlyph(i: Int, active: Boolean) {
    val ink = if (active) K.accentText else K.text2
    Canvas(Modifier.size(24.dp)) {
        val u = size.width / 24
        val stroke = Stroke(1.8f*u)
        fun line(a:Int,b:Int,c:Int,d:Int) = drawLine(ink,Offset(a*u,b*u),Offset(c*u,d*u),stroke.width,StrokeCap.Round)
        fun box(x:Int,y:Int,w:Int,h:Int) = drawRoundRect(ink,Offset(x*u,y*u),Size(w*u,h*u),CornerRadius(3*u),style=stroke)
        when (i) {
            0 -> { box(2,7,20,13); line(3,8,4,4);line(4,4,10,4);line(10,4,13,7) }
            1 -> { box(3,6,18,14);line(12,3,12,6);line(8,12,8,14);line(16,12,16,14) }
            2 -> { box(6,6,12,15);line(4,6,20,6);line(10,3,14,3);line(12,10,12,17) }
            3 -> { line(10,4,13,11);line(13,11,20,14);line(20,14,13,17);line(13,17,10,22);line(10,22,7,17);line(7,17,2,14);line(2,14,7,11);line(7,11,10,4);line(19,2,19,8);line(16,5,22,5) }
            else -> { line(3,7,21,7);line(3,17,21,17);drawCircle(ink,3*u,Offset(8*u,7*u));drawCircle(ink,3*u,Offset(16*u,17*u)) }
        }
    }
}

private val scopes = listOf("todos" to "Tudo", "imagens" to "Fotos", "videos" to "Vídeos", "documentos" to "Documentos")
@Composable
fun ScopeBar() {
    val ctx = LocalContext.current
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for ((id,name) in scopes) FilterChip(selected = K.scope == id, onClick = {
            K.scope = id
            ctx.getSharedPreferences("kukylink",0).edit().putString("scope",id).apply()
        }, label = { Text(name) })
    }
}

@Composable
fun SettingsScreen(openTerminal:()->Unit) {
    val ctx = LocalContext.current
    Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 20.dp)) {
        Title("Configurações", "Kukylink ${BuildConfig.VERSION_NAME}")
        Card {
            PermRow("Tema escuro", "Aplicar em todas as abas", K.dark) {
                K.dark = it
                ctx.getSharedPreferences("kukylink",0).edit().putBoolean("dark",it).apply()
            }
        }
        UpdatePanel()
        solutions.kuky.kukylink.diag.ProblemasCard()
        DexCard()
        AdvancedSettings(openTerminal)
        Card {
            Text("Próxima análise", color = K.text, fontWeight = FontWeight.Bold)
            ScopeBar()
            Text("A busca compara arquivos idênticos no armazenamento compartilhado. Pastas ocultas e de sistema ficam de fora.", color = K.text2)
        }
        Card {
            Text("Créditos e licenças", color = K.text, fontWeight = FontWeight.Bold)
            Text("O Kukylink usa trabalho de outras pessoas: scrcpy-server (Apache-2.0), AndroidX e Compose (Apache-2.0), a fonte Bricolage Grotesque (OFL) e o EasyDex (MIT). A lista completa, com cada licença, está no site.", color = K.text2)
            TextButton(onClick = { runCatching { ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("https://mcp.kuky.solutions/apps#creditos"))) } }) { Text("Ver créditos e licenças") }
        }
        Card {
            Text("Privacidade", color = K.text, fontWeight = FontWeight.Bold)
            Text("O scanner funciona sem internet. Só ao perguntar à Drippy enviamos sua pergunta e totais por categoria. O agente pareado tem permissões próprias na aba IA.", color = K.text2)
        }
    }
}

@Composable
fun CleanScreen() {
    val ctx = LocalContext.current
    var report by remember { mutableStateOf(JSONObject()) }
    var question by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    fun act(action:String,index:Int = -1) {
        val r = Core.call("clean",mapOf("action" to action,"scope" to K.scope,"index" to index,"rev" to report.optLong("rev",-1),"question" to question))
        if (!r.ok()) error = r.err() else if (!r.optBoolean("same")) { report = r; error = "" }
    }
    LaunchedEffect(Unit) { while(true) { act("status"); delay(650) } }
    val review = report.optBoolean("review")
    val busy = report.optBoolean("busy")
    val rows = remember(report) { report.optJSONArray("rows").objects() }
    val count = report.optInt("count")
    val size = report.optString("size")
    androidx.activity.compose.BackHandler(review) { act("back") }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f)) {
            item {
                Spacer(Modifier.height(12.dp))
                Title(if (review) "Revisar seleção" else "Limpeza inteligente", if (review) "Confira cada caminho antes de mover." else "Uma cópia de cada grupo fica protegida.")
                Card {
                    if (!review) {
                        ScopeBar()
                        if (report.optBoolean("scanning")) Btn("Cancelar análise", modifier = Modifier.fillMaxWidth()) { act("cancel") }
                        else Btn("Analisar neste aparelho", true, Modifier.fillMaxWidth(), !busy) { act("scan") }
                    }
                    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth(), color = K.accent)
                    Text(if (review) "$count itens · $size. O espaço só será liberado ao esvaziar a lixeira." else report.optString("status").ifEmpty { "Compara o conteúdo, mesmo quando os nomes são diferentes." }, color = K.text)
                    if (error.isNotEmpty()) Text(error, color = K.accentText)
                }
                if (!review) Card {
                    Text("Pergunte à Drippy", fontWeight = FontWeight.Bold, color = K.accentText, fontSize = 19.sp)
                    Text("Envia sua pergunta e o resumo numérico ao servidor. Fotos e caminhos ficam aqui.", color = K.text2)
                    OutlinedTextField(question, {question = it.take(160)}, modifier = Modifier.fillMaxWidth(), placeholder = {Text("O que vale a pena limpar?")}, shape = RoundedCornerShape(4.dp))
                    Btn("Enviar à Drippy", enabled = !busy) {act("ask")}
                    if (report.optString("reply").isNotBlank()) Text(report.optString("reply"), color = K.text)
                }
                if (rows.isNotEmpty() && !review) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                    TextButton({act("all")},enabled = !busy) {Text("Selecionar tudo")}
                    TextButton({act("none")},enabled = !busy) {Text("Desmarcar")}
                }
            }
            items(rows, key = {it.getInt("index")}) { row ->
                Card {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (!review) Checkbox(row.getBoolean("checked"), if (busy) null else {{act("toggle",row.getInt("index"))}})
                        Text(if (review) "Mover · ${row.getString("size")}" else "Cópia · ${row.getString("size")}",color = K.accentText,fontWeight = FontWeight.Bold)
                    }
                    PhotoPreview(row.getString("file"))
                    for (key in listOf("file","keep")) {
                        val path = row.getString(key)
                        if (key=="keep") Text("Manter",color=K.ok,fontWeight=FontWeight.Bold)
                        Text(path,color=K.text,modifier=Modifier.clickable {openFile(ctx,path)}.padding(vertical=6.dp))
                    }
                    if (!review) TextButton({act("swap",row.getInt("index"))},enabled = !busy) { Text("Trocar a cópia que fica") }
                }
            }
        }
        if (count>0) Row(Modifier.fillMaxWidth().background(K.side).padding(10.dp),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            if (review) Btn("Voltar") { act("back") }
            Btn(if (review) "Mover para a lixeira ($count)" else "Revisar $count · $size",true,Modifier.weight(1f),!busy) {act(if(review) "confirm" else "review")}
        }
    }
}

@Composable
private fun PhotoPreview(path:String) {
    if (path.substringAfterLast('.').lowercase() !in listOf("png","jpg","jpeg","webp","heic","avif")) return
    val ctx = LocalContext.current
    val image by produceState<ImageBitmap?>(null,path) {
        value = null
        value = withContext(Dispatchers.IO) {
            runCatching {
                val options = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds=true; inSampleSize=1 }
                android.graphics.BitmapFactory.decodeFile(path, options)
                while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 640) options.inSampleSize *= 2
                options.inJustDecodeBounds=false
                android.graphics.BitmapFactory.decodeFile(path,options)?.asImageBitmap()
            }.getOrNull()
        }
    }
    image?.let { Image(it,"Prévia da foto", Modifier.fillMaxWidth().height(158.dp).clickable {openFile(ctx,path)}) }
}

/** EasyDex: shown only on phones where the DeX desktop can open (Galaxy, Android 11+, 64-bit ARM, DeX present). */
@Composable
fun DexCard() {
    val ctx = LocalContext.current
    val phone = remember { if (android.os.Build.VERSION.SDK_INT >= 30) solutions.kuky.easydex.core.Checks.phone(ctx) else null }
    val arm64 = remember { "arm64-v8a" in android.os.Build.SUPPORTED_ABIS }
    val support = phone?.support ?: return
    if (!arm64 || support == solutions.kuky.easydex.core.Support.NOT_GALAXY || support == solutions.kuky.easydex.core.Support.NO_SECOND_SCREEN) return
    Card {
        Text("Área de trabalho (EasyDex)", color = K.text, fontWeight = FontWeight.Bold)
        Text(when (support) {
            solutions.kuky.easydex.core.Support.TESTED -> "Seu celular é o modelo testado. Abre a área de trabalho do DeX na própria tela, sem monitor e sem cabo."
            solutions.kuky.easydex.core.Support.LIKELY -> "Seu Galaxy tem o DeX. Abre a área de trabalho na própria tela, sem monitor e sem cabo. Ainda em teste neste modelo."
            else -> "Seu Galaxy pode não ter o DeX ou ter um sistema antigo. Você pode tentar, mas talvez não funcione."
        }, color = K.text2)
        Btn("Abrir EasyDex", true, Modifier.fillMaxWidth()) { ctx.startActivity(android.content.Intent(ctx, solutions.kuky.easydex.DexActivity::class.java)) }
    }
}
