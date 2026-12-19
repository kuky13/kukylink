package solutions.kuky.kukylink

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Environment
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import rikka.shizuku.Shizuku
import java.io.File

/**
 * Browses the phone with the ADB (shell) identity through Shizuku: Android/data, Android/obb, /data/local/tmp and
 * other places a normal app cannot open. It is not root: what ADB cannot read stays closed. Deleting asks first.
 */
@Composable
fun ShizukuFilesScreen(onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val home = remember { Environment.getExternalStorageDirectory().path }
    var status by remember { mutableStateOf(AdbSession.status()) }
    var dir by remember { mutableStateOf("$home/Android/data") }
    var entries by remember { mutableStateOf(listOf<JSONObject>()) }
    var info by remember { mutableStateOf("") }
    var reload by remember { mutableStateOf(0) }
    var menu by remember { mutableStateOf<JSONObject?>(null) }
    var confirmDelete by remember { mutableStateOf<JSONObject?>(null) }
    var rename by remember { mutableStateOf<JSONObject?>(null) }
    var mkdir by remember { mutableStateOf(false) }
    var clip by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val session = remember { AdbSession(ctx) }
    DisposableEffect(Unit) { onDispose { session.close() } }
    LaunchedEffect(Unit) { while (true) { status = AdbSession.status(); delay(1500) } }
    LaunchedEffect(dir, reload, status) {
        if (status != "adb") return@LaunchedEffect
        info = "Carregando…"
        entries = try {
            session.list(dir).let { a -> (0 until a.length()).map { i -> a.getJSONObject(i).also { o ->
                if (!o.optBoolean("dir")) o.put("size_text", android.text.format.Formatter.formatShortFileSize(ctx, o.optLong("size"))) } } }
                .also { info = "${it.size} itens · com permissão ADB" }
        } catch (e: Exception) { info = e.message ?: "Erro."; emptyList() }
    }
    fun act(block: suspend () -> String) { if (busy) return; busy = true; scope.launch { try { val r = block(); if (r.isNotEmpty()) info = r; reload++ } catch (e: Exception) { info = e.message ?: "Erro." } finally { busy = false } } }
    BackHandler { if (dir == "/" ) onClose() else dir = File(dir).parent ?: "/" }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Arquivos com Shizuku", Modifier.weight(1f), fontWeight = FontWeight.Bold, fontSize = 20.sp, color = K.text)
            TextButton(onClick = onClose) { Text("Fechar") }
        }
        if (status != "adb") {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(when (status) {
                    "ask" -> "O Shizuku está rodando. Autorize o Kukylink para ver as pastas protegidas."
                    "old" -> "Atualize o Shizuku para a versão 13 ou mais nova."
                    "other" -> "O Shizuku está em modo root. O Kukylink só usa o modo ADB: reinicie o Shizuku pela depuração sem fio."
                    else -> "Abra o app Shizuku e inicie o serviço pela depuração sem fio. Depois de reiniciar o celular, inicie de novo."
                }, color = K.text)
                Text("Com o Shizuku você vê e organiza pastas que apps comuns não abrem, como Android/data e Android/obb, com a mesma permissão do ADB. Não é root: as pastas privadas de outros apps continuam fechadas.", color = K.text2)
                if (status == "ask") Btn("Autorizar no Shizuku", true, Modifier.fillMaxWidth()) { runCatching { Shizuku.requestPermission(AdbSession.PERMISSION_CODE) } }
                TextButton(onClick = { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://shizuku.rikka.app/guide/setup/"))) } }) { Text("Como iniciar o Shizuku") }
            }
            return@Column
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(listOf("Android/data" to "$home/Android/data", "Android/obb" to "$home/Android/obb", "Armazenamento" to home, "/data/local/tmp" to "/data/local/tmp", "Raiz /" to "/")) { (label, path) ->
                Btn(label, dir == path) { dir = path }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (dir != "/") Text("‹", fontSize = 30.sp, color = K.text2, modifier = Modifier.padding(start = 8.dp).size(48.dp).clickable { dir = File(dir).parent ?: "/" }.wrapContentSize())
            Column(Modifier.weight(1f).padding(horizontal = 8.dp, vertical = 6.dp)) {
                Text(dir, color = K.text, fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(info, color = K.text2, fontSize = 12.sp, maxLines = 2)
            }
            HeaderAction("Nova pasta", "+") { mkdir = true }
        }
        clip?.let { c ->
            Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Colar ${File(c).name} aqui", true, enabled = !busy) { act { session.op("copy", c, dir).also { if (it.isEmpty()) clip = null } } }
                Btn("Cancelar") { clip = null }
            }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth(), color = K.accent)
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 8.dp)) {
            items(entries, key = { it.optString("path") }) { e ->
                FileRow(e, false, onClick = {
                    if (e.optBoolean("dir")) dir = e.optString("path")
                    else act { val f = session.fetch(e.optString("path"), File(ctx.cacheDir, "shizuku")); openFile(ctx, f.path); "" }
                }, onLong = { menu = e })
            }
        }
    }
    menu?.let { e ->
        val name = e.optString("name"); val path = e.optString("path")
        AlertDialog(onDismissRequest = { menu = null }, containerColor = K.bg, title = { Text(name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
            text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Copiar (para colar em outra pasta)", modifier = Modifier.fillMaxWidth()) { clip = path; menu = null }
                Btn("Copiar para Downloads", modifier = Modifier.fillMaxWidth()) { menu = null; act { session.op("copy", path, "$home/Download").ifEmpty { "Copiado para Download." } } }
                Btn("Renomear", modifier = Modifier.fillMaxWidth()) { rename = e; menu = null }
                Btn("Apagar", true, Modifier.fillMaxWidth()) { confirmDelete = e; menu = null }
            } },
            confirmButton = { TextButton(onClick = { menu = null }) { Text("Fechar") } })
    }
    confirmDelete?.let { e ->
        AlertDialog(onDismissRequest = { confirmDelete = null }, containerColor = K.bg,
            title = { Text("Apagar de vez?") },
            text = { Text("${e.optString("path")}\n\nIsto apaga com permissão ADB e não passa pela Lixeira. Apagar dados de outro app pode fazer ele perder o que salvou.", color = K.text2) },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text("Cancelar") } },
            confirmButton = { TextButton(onClick = { val p = e.optString("path"); confirmDelete = null; act { session.op("delete", p) } }) { Text("Apagar") } })
    }
    rename?.let { e ->
        var name by remember(e) { mutableStateOf(e.optString("name")) }
        AlertDialog(onDismissRequest = { rename = null }, containerColor = K.bg, title = { Text("Renomear") },
            text = { OutlinedTextField(name, { name = it }, singleLine = true) },
            dismissButton = { TextButton(onClick = { rename = null }) { Text("Cancelar") } },
            confirmButton = { TextButton(onClick = { val p = e.optString("path"); rename = null; act { session.op("rename", p, name) } }) { Text("OK") } })
    }
    if (mkdir) {
        var name by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { mkdir = false }, containerColor = K.bg, title = { Text("Nova pasta") },
            text = { OutlinedTextField(name, { name = it }, singleLine = true) },
            dismissButton = { TextButton(onClick = { mkdir = false }) { Text("Cancelar") } },
            confirmButton = { TextButton(onClick = { mkdir = false; act { session.op("mkdir", dir, name) } }) { Text("Criar") } })
    }
}
