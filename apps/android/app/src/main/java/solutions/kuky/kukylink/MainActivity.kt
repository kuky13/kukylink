package solutions.kuky.kukylink

import androidx.compose.foundation.border
import androidx.compose.ui.graphics.Brush
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Clean and simple: white, one orange accent, almost no borders, big search on top, touch targets >= 44 dp.
object K {
    var dark by mutableStateOf(false)
    var scope by mutableStateOf("todos")
    val bg get() = if (dark) Color(0xFF171619) else Color(0xFFFFFFFF)
    val side get() = if (dark) Color(0xFF242327) else Color(0xFFFAFAF9)
    val text get() = if (dark) Color(0xFFFCFAF9) else Color(0xFF1C1917)
    val text2 get() = if (dark) Color(0xFFD6D3D1) else Color(0xFF57534E)
    val text3 get() = if (dark) Color(0xFFA8A29E) else Color(0xFF78716C)
    val fill get() = if (dark) Color(0xFF302E32) else Color(0xFFF5F5F4)
    val fill2 get() = if (dark) Color(0xFF49464C) else Color(0xFFE7E5E4)
    val accent get() = if (dark) Color(0xFFEA580C) else Color(0xFFEA580C)
    val accentText get() = if (dark) Color(0xFFFFAB76) else Color(0xFFC2410C)
    val tint get() = if (dark) Color(0xFF482C21) else Color(0xFFFFF7ED)
    val ok get() = if (dark) Color(0xFF4ADE80) else Color(0xFF16A34A)
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        val prefs = getSharedPreferences("kukylink", MODE_PRIVATE)
        K.dark = prefs.getBoolean("dark", (resources.configuration.uiMode and 48) == 32)
        K.scope = prefs.getString("scope", "todos") ?: "todos"
        enableEdgeToEdge()
        setContent {
            val dark = K.dark
            SideEffect {
                val bars = androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
                bars.isAppearanceLightStatusBars = !dark
                bars.isAppearanceLightNavigationBars = !dark
                if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
            }
            val palette = if (K.dark) darkColorScheme(primary = K.accentText, background = K.bg, surface = K.side)
                else lightColorScheme(primary = K.accentText, background = K.bg, surface = K.side)
            MaterialTheme(colorScheme = palette) { Root() }
        }
    }
}

fun hasAllFiles(ctx: android.content.Context): Boolean =
    if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager()
    else ctx.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Root() {
    var tab by rememberSaveable { mutableStateOf(0) }
    var status by remember { mutableStateOf(JSONObject()) }
    var approvals by remember { mutableStateOf(listOf<JSONObject>()) }
    val ctx = LocalContext.current
    var allFiles by remember { mutableStateOf(hasAllFiles(ctx)) }
    LaunchedEffect(Unit) {
        while (true) {
            status = Core.call("status")
            approvals = Core.call("approvals").optJSONArray("approvals").objects()
            val now = hasAllFiles(ctx)
            if (now && !allFiles) {
                // Access just granted: shared folder default and the name index.
                val home = Environment.getExternalStorageDirectory().path
                if (status.optString("workspace").isEmpty()) Core.call("set_workspace", mapOf("path" to "$home/Kukylink"))
                Core.call("index", mapOf("roots" to listOf(home)))
            }
            allFiles = now
            delay(800)
        }
    }
    LaunchedEffect(Unit) {
        if (hasAllFiles(ctx)) {
            val home = Environment.getExternalStorageDirectory().path
            if (Core.call("status").optString("workspace").isEmpty()) Core.call("set_workspace", mapOf("path" to "$home/Kukylink"))
            Core.call("index", mapOf("roots" to listOf(home)))
        }
    }
    var terminalDir by rememberSaveable { mutableStateOf<String?>(null) }
    var shizukuFiles by rememberSaveable { mutableStateOf(false) }
    val defaultDir = if (allFiles) Environment.getExternalStorageDirectory().path else ctx.filesDir.path
    val savedTabs = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    Column(Modifier.fillMaxSize().background(K.bg).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).imePadding()) {
        val terminal = terminalDir
        if (terminal != null) {
            Box(Modifier.weight(1f).navigationBarsPadding()) {
                TerminalScreen(terminal) { terminalDir = null }
            }
        } else if (shizukuFiles) {
            Box(Modifier.weight(1f).navigationBarsPadding()) { ShizukuFilesScreen { shizukuFiles = false } }
        } else {
        Box(Modifier.weight(1f).fillMaxWidth().background(Brush.verticalGradient(listOf(K.bg,K.side.copy(alpha=.35f),K.bg)))) {
            savedTabs.SaveableStateProvider(tab) {
            when (tab) {
                0 -> if (allFiles) FilesScreen(onShizuku = { shizukuFiles = true }) { terminalDir = it } else AccessScreen(ctx)
                1 -> AiScreen(status, approvals)
                2 -> TrashScreen()
                3 -> if (allFiles) CleanScreen() else AccessScreen(ctx)
                else -> SettingsScreen { terminalDir = defaultDir }
            }
            }
        }
        if (!WindowInsets.isImeVisible) {
            Row(Modifier.fillMaxWidth().background(K.side).navigationBarsPadding().selectableGroup().padding(horizontal = 4.dp, vertical = 3.dp)) {
                listOf("Arquivos", "IA", "Lixeira", "Limpar", "Ajustes").forEachIndexed { i, label ->
                    val active = tab == i
                    Column(Modifier.weight(1f).heightIn(min=54.dp).clip(RoundedCornerShape(16.dp))
                        .background(if (active) K.tint else Color.Transparent)
                        .selectable(active, role = Role.Tab, onClick = {tab=i}),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        NavGlyph(i, active)
                        Text(if (i==1 && approvals.isNotEmpty()) "IA (${approvals.size})" else label,
                            color=if(active) K.accentText else K.text2, fontSize=11.sp, lineHeight=15.sp,
                            fontWeight=if(active) FontWeight.Bold else FontWeight.Medium, maxLines=1)
                    }
                }
            }
        }
        }
    }
}

@Composable
fun Dot(c: Color, size: Int = 10) = Box(Modifier.size(size.dp).clip(RoundedCornerShape(50)).background(c))

@Composable
fun Title(t: String, sub: String = "") {
    Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
        Text(t, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = K.text)
        if (sub.isNotEmpty()) Text(sub, fontSize = 13.sp, color = K.text3, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun Btn(label: String, primary: Boolean = false, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Box(modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp))
        .background(if (!enabled) K.fill else if (primary) Color(0xFFCA4809) else K.fill)
        .clickable(enabled = enabled) { onClick() }.padding(horizontal = 18.dp), contentAlignment = Alignment.Center) {
        Text(label, color = if (!enabled) K.text3 else if (primary) Color.White else K.text, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
    }
}

@Composable
fun Card(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(24.dp)).background(K.side.copy(alpha = .86f)).border(1.dp, K.fill2, RoundedCornerShape(24.dp)).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

@Composable
fun SearchBox(value: String, onChange: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).height(48.dp).clip(RoundedCornerShape(27.dp)).background(K.side).border(1.dp, K.fill2, RoundedCornerShape(27.dp))
        .padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        androidx.compose.foundation.Canvas(Modifier.size(20.dp)) {
            val u=size.width/20
            drawCircle(K.text2,6*u,androidx.compose.ui.geometry.Offset(8*u,8*u),style=androidx.compose.ui.graphics.drawscope.Stroke(2*u))
            drawLine(K.text2,androidx.compose.ui.geometry.Offset(13*u,13*u),androidx.compose.ui.geometry.Offset(18*u,18*u),2*u)
        }
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) Text("Buscar em todos os arquivos", color = K.text3, fontSize = 16.sp)
            BasicTextField(value, onChange, singleLine = true, textStyle = TextStyle(fontSize = 16.sp, color = K.text),
                cursorBrush = SolidColor(K.accent), modifier = Modifier.fillMaxWidth())
        }
        if (value.isNotEmpty()) Text("×", fontSize = 22.sp, color = K.text3, modifier = Modifier.clickable { onChange("") }.padding(8.dp))
    }
}

val CATS = listOf("" to "Tudo", "imagens" to "Imagens", "documentos" to "Documentos", "videos" to "Vídeos", "musicas" to "Músicas",
    "apps" to "Apps", "compactados" to "Compactados")

fun fmtDate(ms: Long): String {
    if (ms <= 0) return ""
    val d = Date(ms)
    val today = SimpleDateFormat("yyyyMMdd", Locale.US).format(Date())
    return if (SimpleDateFormat("yyyyMMdd", Locale.US).format(d) == today) "hoje, " + SimpleDateFormat("HH:mm", Locale.US).format(d)
    else SimpleDateFormat("dd/MM/yyyy", Locale.US).format(d)
}

fun openFile(ctx: android.content.Context, path: String) {
    val f = File(path)
    val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase()) ?: "*/*"
    try {
        ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: ActivityNotFoundException) {
        android.widget.Toast.makeText(ctx, "Nenhum app abre esse tipo de arquivo", android.widget.Toast.LENGTH_SHORT).show()
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun FileRow(e: JSONObject, selected: Boolean, sub: String = "", onClick: () -> Unit, onLong: () -> Unit, trailing: @Composable () -> Unit = {}) {
    val dir = e.optBoolean("dir")
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 8.dp).clip(RoundedCornerShape(12.dp))
        .background(if (selected) K.tint else Color.Transparent)
        .combinedClickable(onClick = onClick, onLongClick = onLong).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(if (dir) K.tint else K.fill), contentAlignment = Alignment.Center) {
            if (dir) FolderGlyph()
            else Text(e.optString("name").substringAfterLast('.', "").uppercase().take(4).ifEmpty { "ARQ" }, fontSize = 10.sp, fontWeight = FontWeight.Bold, color = K.text2)
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(e.optString("name"), fontSize = 15.sp, color = K.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (e.optBoolean("ai")) {
                    Spacer(Modifier.width(6.dp))
                    Text("editado pela IA", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = K.accentText,
                        modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(K.tint).padding(horizontal = 8.dp, vertical = 2.dp))
                }
            }
            val meta = listOf(e.optString("size_text"), fmtDate(e.optLong("modified"))).filter { it.isNotEmpty() }.joinToString("  ·  ")
            Text(if (sub.isNotEmpty()) "$meta  ·  $sub" else meta, fontSize = 12.sp, color = K.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (dir && !selected) Text("›", color=K.text3, fontSize=22.sp)
        trailing()
    }
}

@Composable
fun FilesScreen(onShizuku:()->Unit = {}, onTerminal:(String)->Unit) {
    val ctx = LocalContext.current
    val home = remember { Environment.getExternalStorageDirectory().path }
    var dir by rememberSaveable { mutableStateOf(home) }
    var query by rememberSaveable { mutableStateOf("") }
    var cat by rememberSaveable { mutableStateOf("") }
    var entries by remember { mutableStateOf(listOf<JSONObject>()) }
    var info by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf(setOf<String>()) }
    var clip by remember { mutableStateOf(listOf<String>()) }
    var cut by remember { mutableStateOf(false) }
    var ops by remember { mutableStateOf(listOf<JSONObject>()) }
    var dialog by remember { mutableStateOf("") }
    var reload by remember { mutableStateOf(0) }
    val searching = query.isNotBlank() || cat.isNotEmpty()

    LaunchedEffect(dir, query, cat, reload) {
        if (searching) {
            val r = Core.call("search", mapOf("q" to query, "category" to cat, "limit" to 300))
            entries = r.optJSONArray("entries").objects()
            info = "${entries.size} resultados · ${r.optInt("indexed")} itens indexados" + if (r.optBoolean("building")) " (indexando…)" else ""
        } else {
            val r = Core.call("list", mapOf("path" to dir, "sort" to "nome"))
            entries = r.optJSONArray("entries").objects()
            info = if (r.ok()) "${entries.size} itens" else r.err()
        }
        selected = emptySet()
    }
    LaunchedEffect(Unit) {
        var busy = false
        while (true) {
            ops = Core.call("ops").optJSONArray("ops").objects().filter { it.optString("state") in listOf("fila", "rodando") }
            if (busy && ops.isEmpty()) reload++
            busy = ops.isNotEmpty()
            if (searching) reload++
            delay(if (busy) 400 else 1500)
        }
    }
    BackHandler(enabled = selected.isNotEmpty() || searching || dir != home) {
        when {
            selected.isNotEmpty() -> selected = emptySet()
            searching -> { query = ""; cat = "" }
            else -> dir = File(dir).parent ?: home
        }
    }
    Column(Modifier.fillMaxSize()) {
        SearchBox(query) { query = it }
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(CATS) { (k, label) ->
                Text(label, fontSize = 14.sp, color = if (cat == k) K.accentText else K.text2, fontWeight = if (cat == k) FontWeight.SemiBold else FontWeight.Normal,
                    modifier = Modifier.heightIn(min = 40.dp).clip(RoundedCornerShape(20.dp)).background(if (cat == k) K.tint else K.fill)
                        .clickable { cat = k }.padding(horizontal = 16.dp, vertical = 10.dp))
            }
        }
        val title = if (searching) (if (query.isNotBlank()) "Resultados para \"$query\"" else CATS.first { it.first == cat }.second)
            else if (dir == home) "Armazenamento interno" else File(dir).name
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 6.dp)) {
            if (!searching && dir != home) Text("‹", fontSize = 30.sp, color = K.text2, modifier = Modifier.padding(start = 8.dp).size(48.dp).clickable { dir = File(dir).parent ?: home }.wrapContentSize())
            Column(Modifier.weight(1f).padding(start=if(dir==home || searching) 18.dp else 0.dp, end=6.dp, top=8.dp,bottom=8.dp)) {
                Text(title, color=K.text, fontSize=19.sp, lineHeight=23.sp, fontWeight=FontWeight.Bold, maxLines=2, overflow=TextOverflow.Ellipsis)
                Text(info, color=K.text2, fontSize=12.sp, lineHeight=16.sp, maxLines=1)
            }
            if (!searching && selected.isEmpty() && clip.isEmpty()) {
                Row(Modifier.padding(end=12.dp), horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                    HeaderAction("Arquivos com acesso ADB", "ADB") { onShizuku() }
                    HeaderAction("Terminal", ">_") { onTerminal(dir) }
                    HeaderAction("Nova pasta", "+") { dialog="mkdir" }
                }
            }
        }
        if (selected.isNotEmpty()) {
            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                item { Btn("Copiar") { clip = selected.toList(); cut = false; selected = emptySet() } }
                item { Btn("Mover") { clip = selected.toList(); cut = true; selected = emptySet() } }
                if (selected.size == 1) item { Btn("Renomear") { dialog = "rename" } }
                item { Btn("Lixeira", primary = true) { Core.call("trash", mapOf("paths" to selected.toList())); selected = emptySet() } }
            }
        } else if (clip.isNotEmpty() && !searching) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn(if (cut) "Mover ${clip.size} para cá" else "Colar ${clip.size} aqui", primary = true) {
                    Core.call(if (cut) "move" else "copy", mapOf("paths" to clip, "dest" to dir)); clip = emptyList()
                }
                Btn("Cancelar") { clip = emptyList() }
            }
        }
        for (o in ops) {
            val total = o.optLong("total"); val done = o.optLong("done")
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).clip(RoundedCornerShape(10.dp)).background(K.side).padding(12.dp)) {
                Text(o.optString("label"), fontSize = 13.sp, color = K.text)
                LinearProgressIndicator(progress = { if (total > 0) done.toFloat() / total else 0f }, color = K.accent, trackColor = K.fill2,
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp))
            }
        }
        if (entries.isEmpty()) Text(if (searching) "Nada encontrado com esse nome." else "Pasta vazia.", color = K.text3, modifier = Modifier.padding(24.dp))
        val fileList = androidx.compose.foundation.lazy.rememberLazyListState()
        LaunchedEffect(dir,cat,query) {fileList.scrollToItem(0)}
        LazyColumn(Modifier.weight(1f),state=fileList, contentPadding=PaddingValues(bottom=8.dp)) {
            items(entries, key = { it.optString("path") }) { e ->
                val p = e.optString("path")
                FileRow(e, p in selected, sub = if (searching) File(p).parent?.removePrefix(home)?.ifEmpty { "/" } ?: "" else "",
                    onClick = {
                        if (selected.isNotEmpty()) selected = if (p in selected) selected - p else selected + p
                        else if (e.optBoolean("dir")) { dir = p; query = ""; cat = "" }
                        else openFile(ctx, p)
                    },
                    onLong = { selected = selected + p })
            }
        }
    }
    if (dialog.isNotEmpty()) {
        var name by remember { mutableStateOf(if (dialog == "rename") File(selected.firstOrNull() ?: "").name else "") }
        var error by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { dialog = "" }, containerColor = K.bg,
            title = { Text(if (dialog == "rename") "Renomear" else "Nova pasta", fontWeight = FontWeight.Bold) },
            text = {
                Column {
                    OutlinedTextField(name, { name = it }, singleLine = true)
                    if (error.isNotEmpty()) Text(error, color = K.accentText, fontSize = 13.sp)
                }
            },
            confirmButton = { Btn("OK", primary = true) {
                val r = if (dialog == "rename") Core.call("rename", mapOf("path" to selected.first(), "name" to name))
                    else Core.call("mkdir", mapOf("path" to dir, "name" to name))
                if (r.ok()) { dialog = ""; reload++ } else error = r.err()
            } },
            dismissButton = { Btn("Cancelar") { dialog = "" } })
    }
}

@Composable
fun AccessScreen(ctx: android.content.Context) {
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {}
    var tree by remember { mutableStateOf(Prefs.safTree(ctx)) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            ctx.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            Prefs.setSafTree(ctx, uri.toString()); tree = uri.toString()
        }
    }
    if (tree != null) { SafScreen(Uri.parse(tree)) { Prefs.setSafTree(ctx, null); tree = null }; return }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = 24.dp)) {
        Title("Permitir acesso aos arquivos", "O Kukylink precisa ver seus arquivos para listar, buscar e organizar. A análise de cópias é local.")
        Card {
            Text("Recomendado: acesso a todos os arquivos", fontWeight = FontWeight.Bold, color = K.text)
            Text("Abre a tela do Android \"Acesso a todos os arquivos\". Ligue a chave do Kukylink e volte.", color = K.text2, fontSize = 14.sp)
            Btn("Abrir configuração", primary = true, modifier = Modifier.fillMaxWidth()) {
                val pkg = Uri.parse("package:" + ctx.packageName)
                if (Build.VERSION.SDK_INT >= 30) {
                    try { ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, pkg)) }
                    catch (e: ActivityNotFoundException) { ctx.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }
                } else permissions.launch(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE))
            }
        }
        Card {
            Text("Prefere dar só uma pasta?", fontWeight = FontWeight.Bold, color = K.text)
            Text("Escolha uma pasta pelo seletor do Android. Você navega e abre os arquivos dela; a busca, a limpeza e a IA precisam do acesso completo.", color = K.text2, fontSize = 14.sp)
            Btn("Escolher uma pasta", modifier = Modifier.fillMaxWidth()) { picker.launch(null) }
        }
    }
}

/** Fallback without "all files" access: browse one folder chosen in the system picker (Storage Access Framework). */
@Composable
fun SafScreen(tree: Uri, onForget: () -> Unit) {
    val ctx = LocalContext.current
    val rootId = remember(tree) { DocumentsContract.getTreeDocumentId(tree) }
    var docId by remember { mutableStateOf(rootId) }
    var rows by remember { mutableStateOf(listOf<JSONObject>()) }
    LaunchedEffect(docId) {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
        val out = mutableListOf<JSONObject>()
        try {
            ctx.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED), null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val dir = c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR
                    out += JSONObject().put("path", c.getString(0)).put("name", c.getString(1)).put("dir", dir).put("mime", c.getString(2))
                        .put("size_text", if (dir) "" else android.text.format.Formatter.formatShortFileSize(ctx, c.getLong(3))).put("modified", c.getLong(4))
                }
            }
        } catch (e: Exception) { }
        rows = out.sortedWith(compareBy({ !it.optBoolean("dir") }, { it.optString("name").lowercase() }))
    }
    BackHandler(enabled = docId != rootId) { docId = rootId }
    Column(Modifier.fillMaxSize()) {
        Title("Pasta escolhida", "Modo limitado. Para buscar e usar a IA, permita o acesso a todos os arquivos.")
        Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (docId != rootId) Btn("Voltar ao início") { docId = rootId }
            Btn("Trocar o modo de acesso") { onForget() }
        }
        LazyColumn(Modifier.weight(1f)) {
            items(rows, key = { it.optString("path") }) { e ->
                FileRow(e, false, onClick = {
                    if (e.optBoolean("dir")) docId = e.optString("path")
                    else try {
                        ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(DocumentsContract.buildDocumentUriUsingTree(tree, e.optString("path")), e.optString("mime"))
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    } catch (x: ActivityNotFoundException) { }
                }, onLong = {})
            }
        }
    }
}

@Composable
fun AiScreen(status: JSONObject, approvals: List<JSONObject>) {
    val ctx = LocalContext.current
    var activity by remember { mutableStateOf(listOf<JSONObject>()) }
    var msg by remember { mutableStateOf("") }
    var alwaysOn by remember { mutableStateOf(Prefs.alwaysOn(ctx)) }
    LaunchedEffect(Unit) { while (true) { activity = Core.call("activity").optJSONArray("activity").objects().take(40); delay(1500) } }
    val paired = status.optBoolean("paired")
    val connected = status.optBoolean("connected")
    val paused = status.optLong("paused_until") > 0
    val pairing = status.optJSONObject("pairing")
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = 16.dp, bottom = 24.dp)) {
        Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("IA", fontSize = 24.sp, fontWeight = FontWeight.Bold, color = K.text)
            Spacer(Modifier.width(10.dp))
            Text(if (connected) "conectada" else if (paused) "pausada" else "desconectada", fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                color = if (connected) Color(0xFF15803D) else K.text2,
                modifier = Modifier.clip(RoundedCornerShape(12.dp)).background(if (connected) Color(0xFFDCFCE7) else K.fill2).padding(horizontal = 10.dp, vertical = 4.dp))
        }
        Text(if (paired) "${status.optString("name")} · pasta ${status.optString("workspace")}" else "Conecte este celular à sua conta Kukylink para a sua IA usar a pasta escolhida.",
            fontSize = 13.sp, color = K.text3, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
        if (paired && !connected && status.optString("error").isNotEmpty() && !paused)
            Text(status.optString("error"), fontSize = 13.sp, color = K.accentText, modifier = Modifier.padding(horizontal = 20.dp))

        for (a in approvals) Card {
            Text("A IA quer rodar um comando", fontWeight = FontWeight.Bold, color = K.text)
            Text(a.optString("command"), fontFamily = FontFamily.Monospace, fontSize = 14.sp, color = K.text,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(K.fill).padding(12.dp))
            Text("na pasta: " + a.optString("cwd"), fontSize = 12.sp, color = K.text3)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Recusar", modifier = Modifier.weight(1f)) { Core.call("decide", mapOf("id" to a.optString("id"), "approve" to false)) }
                Btn("Aprovar", primary = true, modifier = Modifier.weight(1f)) { Core.call("decide", mapOf("id" to a.optString("id"), "approve" to true)) }
            }
        }

        if (!paired) Card {
            Text("Conectar à sua conta", fontWeight = FontWeight.Bold, color = K.text)
            if (pairing != null && pairing.optString("status") == "aguardando") {
                Text(pairing.optString("code"), fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, color = K.accentText, letterSpacing = 3.sp)
                Text("Confirme este código no site. Esta tela atualiza sozinha.", color = K.text2, fontSize = 14.sp)
                Btn("Abrir o site para confirmar", primary = true, modifier = Modifier.fillMaxWidth()) {
                    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(pairing.optString("url"))))
                }
            } else {
                if (pairing != null) Text(when (pairing.optString("status")) { "recusado" -> "O pedido foi recusado no site."; "expirado" -> "O código expirou. Gere outro."; else -> pairing.optString("status") }, color = K.text2)
                Btn("Gerar código", primary = true, modifier = Modifier.fillMaxWidth()) {
                    val r = Core.call("pair_start")
                    if (r.ok()) ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.optString("url")))) else msg = r.err()
                }
            }
        }

        Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(if (paused) "Retomar agora" else "Pausar 1 hora", modifier = Modifier.weight(1f)) { Core.call("pause", mapOf("minutes" to if (paused) 0 else 60)) }
        }
        if (msg.isNotEmpty()) Text(msg, color = K.accentText, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 20.dp))

        Card {
            Text("Permissões", fontWeight = FontWeight.Bold, color = K.text)
            PermRow("Editar arquivos", "Criar, alterar, mover e apagar (vai para a lixeira)", status.optBoolean("allow_write")) {
                Core.call("set_permission", mapOf("key" to "allow_write", "value" to it.toString())) }
            PermRow("Rodar comandos", "Desligado por padrão no celular; só dentro da pasta", status.optBoolean("allow_commands")) {
                Core.call("set_permission", mapOf("key" to "allow_commands", "value" to it.toString())) }
            PermRow("Pedir aprovação para cada comando", "O pedido aparece aqui e na notificação", status.optString("approval") != "always") {
                Core.call("set_permission", mapOf("key" to "command_approval", "value" to if (it) "ask" else "always")) }
            PermRow("Sempre ligado", "Mantém a IA conectada com a tela desligada (notificação fixa)", alwaysOn) {
                alwaysOn = it; Prefs.setAlwaysOn(ctx, it); if (it) AgentService.start(ctx) else AgentService.stop(ctx) }
            Text("As mudanças valem em até 30 segundos e aparecem também no site.", fontSize = 12.sp, color = K.text3)
        }
        if (android.os.Build.VERSION.SDK_INT >= 30) Card {
            val tela = status.optJSONObject("tela_ativa")
            val svcOn = solutions.kuky.kukylink.tela.TelaService.instance != null
            Text("Controle de tela", fontWeight = FontWeight.Bold, color = K.text)
            PermRow("Permitir que a IA peça", "Cada vez você aprova no site, por até 30 minutos. Um quadrado vermelho fica na tela: toque para parar.", status.optString("tela") == "ask") {
                Core.call("set_permission", mapOf("key" to "tela", "value" to if (it) "ask" else "off")) }
            Text(if (svcOn) "Serviço de acessibilidade ligado." else "Para tocar e digitar, ligue \"Kukylink: controle de tela\" em Acessibilidade. Sem ele, o app usa o acesso ADB do Kukylink, se estiver ativo.", fontSize = 13.sp, color = K.text2)
            if (!svcOn) Btn("Abrir Acessibilidade", modifier = Modifier.fillMaxWidth()) {
                runCatching { ctx.startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)) } }
            if (!svcOn) solutions.kuky.kukylink.priv.AcessibilidadeAjuda(solutions.kuky.kukylink.priv.rememberPrivState() == "ready")
            if (tela != null) {
                Text(if (tela.optBoolean("controlar")) "A IA está controlando a tela agora." else "A IA está vendo a tela agora.", color = K.accentText, fontWeight = FontWeight.Bold)
                Btn("Parar agora", true, Modifier.fillMaxWidth()) { solutions.kuky.kukylink.tela.Tela.userStop(ctx) }
            }
            Text("O Kukylink nunca digita em campos de senha e os prints não ficam guardados.", fontSize = 12.sp, color = K.text3)
        }
        if (android.os.Build.VERSION.SDK_INT >= 30) Card { solutions.kuky.kukylink.cerebro.AssistenteCard(status.optString("tela") == "ask") }

        Text("O que a IA fez", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = K.text, modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp))
        if (activity.isEmpty()) Text("Nada ainda. Quando a IA usar seus arquivos, aparece aqui.", color = K.text3, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 20.dp))
        for (a in activity) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp).clip(RoundedCornerShape(12.dp)).background(K.side).padding(12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(a.optString("summary"), fontSize = 14.sp, color = if (a.optBoolean("undone")) K.text3 else K.text)
                Text(SimpleDateFormat("HH:mm", Locale.US).format(Date(a.optLong("at"))) + if (a.optBoolean("undone")) "  · desfeito" else if (!a.optBoolean("ok")) "  · não deu certo" else "",
                    fontSize = 12.sp, color = K.text3)
            }
            if (a.optBoolean("can_undo")) Text("Desfazer", color = K.accentText, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
                modifier = Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(8.dp)).clickable {
                    val r = Core.call("undo", mapOf("id" to a.optLong("id"))); msg = if (r.ok()) r.optString("message") else r.err()
                }.padding(horizontal = 10.dp).wrapContentHeight())
        }
        if (paired) Box(Modifier.padding(16.dp)) { Btn("Desconectar este celular") { Core.call("unpair") } }
    }
}

@Composable
fun PermRow(title: String, sub: String, value: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold, color = K.text, fontSize = 15.sp)
            Text(sub, color = K.text3, fontSize = 12.sp)
        }
        Switch(value, onChange, colors = SwitchDefaults.colors(checkedTrackColor = K.accent, uncheckedTrackColor = K.fill2, uncheckedBorderColor = K.fill2))
    }
}

@Composable
fun TrashScreen() {
    var items by remember { mutableStateOf(listOf<JSONObject>()) }
    var reload by remember { mutableStateOf(0) }
    var msg by remember { mutableStateOf("") }
    LaunchedEffect(reload) { items = Core.call("trash_list").optJSONArray("items").objects() }
    Column(Modifier.fillMaxSize().padding(top = 16.dp)) {
        Title("Lixeira", "O que a IA ou você apagou fica aqui até você apagar de vez.")
        if (msg.isNotEmpty()) Text(msg, color = K.accentText, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 20.dp))
        if (items.isEmpty()) Text("A lixeira está vazia.", color = K.text3, modifier = Modifier.padding(24.dp))
        LazyColumn(Modifier.weight(1f)) {
            items(items, key = { it.optString("path") }) { e ->
                val orig = e.optString("original").takeIf { it.isNotEmpty() && it != "null" }
                FileRow(e, false, sub = orig?.let { "de " + (File(it).parent ?: "") } ?: "", onClick = {}, onLong = {}) {
                    Column(horizontalAlignment = Alignment.End) {
                        Text("Restaurar", color = K.accentText, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
                            modifier = Modifier.heightIn(min = 44.dp).clickable {
                                val r = Core.call("restore", mapOf("path" to e.optString("path"))); msg = if (r.ok()) "Restaurado" else r.err(); reload++
                            }.padding(horizontal = 8.dp).wrapContentHeight())
                        Text("Apagar de vez", color = K.text3, fontSize = 13.sp,
                            modifier = Modifier.heightIn(min = 44.dp).clickable {
                                val r = Core.call("purge", mapOf("path" to e.optString("path"))); msg = if (r.ok()) "Apagado de vez" else r.err(); reload++
                            }.padding(horizontal = 8.dp).wrapContentHeight())
                    }
                }
            }
        }
    }
}

@Composable
fun HeaderAction(label:String, glyph:String, click:()->Unit) {
    Box(Modifier.size(48.dp).clip(RoundedCornerShape(16.dp)).background(if(glyph=="+") K.tint else K.fill)
        .semantics { contentDescription = label }.clickable(role=Role.Button,onClick=click),contentAlignment=Alignment.Center) {
        Text(glyph,color=if(glyph=="+") K.accentText else K.text,fontFamily=FontFamily.Monospace,
            fontSize=if(glyph=="+") 26.sp else 16.sp,fontWeight=FontWeight.Bold)
    }
}

@Composable
fun FolderGlyph() {
    androidx.compose.foundation.Canvas(Modifier.size(24.dp)) {
        val u=size.width/24
        drawRoundRect(K.accentText,androidx.compose.ui.geometry.Offset(u,3*u),androidx.compose.ui.geometry.Size(10*u,8*u),androidx.compose.ui.geometry.CornerRadius(2*u))
        drawRoundRect(K.accentText,androidx.compose.ui.geometry.Offset(u,5*u),androidx.compose.ui.geometry.Size(22*u,15*u),androidx.compose.ui.geometry.CornerRadius(3*u))
        drawRoundRect(Brush.verticalGradient(listOf(Color(0xFFFFAD66),Color(0xFFEA580C))),androidx.compose.ui.geometry.Offset(u,8*u),androidx.compose.ui.geometry.Size(22*u,13*u),androidx.compose.ui.geometry.CornerRadius(3*u))
    }
}
