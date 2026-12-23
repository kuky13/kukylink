package solutions.kuky.kukylink.diag

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import solutions.kuky.kukylink.Core
import java.io.File
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Bug reports, saved first on the phone (files/relatos/<id>/), then sent to the Kukylink team when the app is linked
 * to an account. A report can also be shared as a .zip (e-mail, WhatsApp, Drive) without an account.
 */
object Relatos {
    const val MAX_FOTOS = 4
    val CATEGORIAS = listOf("fechou" to "O app fechou ou travou", "erro" to "Algo deu errado", "visual" to "Aparência ou texto", "ideia" to "Sugestão", "outro" to "Outro")

    class Relato(val dir: File, val json: JSONObject) {
        val id get() = json.optString("id")
        val ts get() = json.optLong("ts")
        val categoria get() = json.optString("categoria")
        val titulo get() = json.optString("titulo")
        val descricao get() = json.optString("descricao")
        val enviado get() = json.optBoolean("enviado")
        val fotos get() = (0 until (json.optJSONArray("fotos")?.length() ?: 0)).map { File(dir, json.getJSONArray("fotos").getString(it)) }.filter { it.exists() }
    }

    private fun raiz(ctx: Context) = File(ctx.filesDir, "relatos").apply { mkdirs() }

    fun lista(ctx: Context): List<Relato> = raiz(ctx).listFiles()?.mapNotNull { d ->
        runCatching { Relato(d, JSONObject(File(d, "relato.json").readText())) }.getOrNull()
    }?.sortedByDescending { it.ts } ?: emptyList()

    /** Shrinks to at most 1600 px and JPEG: a few hundred KB per picture. */
    fun reduzir(bmp: Bitmap): Bitmap {
        val maior = maxOf(bmp.width, bmp.height)
        if (maior <= 1600) return bmp
        val f = 1600f / maior
        return Bitmap.createScaledBitmap(bmp, (bmp.width * f).toInt().coerceAtLeast(1), (bmp.height * f).toInt().coerceAtLeast(1), true)
    }

    fun abrirImagem(ctx: Context, uri: Uri): Bitmap? = runCatching {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
        var amostra = 1
        while (maxOf(opts.outWidth, opts.outHeight) / (amostra * 2) >= 1600) amostra *= 2
        ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = amostra }) }?.let(::reduzir)
    }.getOrNull()

    /** Saves a new report with its pictures (already annotated) and, if [anexar], the error log. */
    fun salvar(ctx: Context, categoria: String, titulo: String, descricao: String, fotos: List<Bitmap>, anexar: Boolean): Relato {
        val id = UUID.randomUUID().toString()
        val dir = File(raiz(ctx), id).apply { mkdirs() }
        val nomes = JSONArray()
        fotos.take(MAX_FOTOS).forEachIndexed { i, b ->
            val f = File(dir, "foto$i.jpg")
            f.outputStream().use { reduzir(b).compress(Bitmap.CompressFormat.JPEG, 82, it) }
            nomes.put(f.name)
        }
        if (anexar) File(dir, "registros.txt").writeText(Diario.coletar(ctx))
        val j = JSONObject().put("id", id).put("ts", System.currentTimeMillis()).put("categoria", categoria)
            .put("titulo", titulo.trim().take(120)).put("descricao", descricao.trim().take(4000)).put("fotos", nomes)
            .put("anexar", anexar).put("enviado", false)
        File(dir, "relato.json").writeText(j.toString())
        Diario.i("relato de bug salvo ($categoria)")
        return Relato(dir, j)
    }

    /** Sends to the team. "" when it went well, otherwise a sentence for the screen. Blocks: call off the main thread. */
    fun enviar(ctx: Context, r: Relato): String = try {
        val imgs = JSONArray()
        r.fotos.forEach { imgs.put(Base64.encodeToString(it.readBytes(), Base64.NO_WRAP)) }
        val log = File(r.dir, "registros.txt").takeIf { it.exists() }?.readText().orEmpty()
        val corpo = JSONObject().put("id", r.id).put("app", "android").put("versao", versao(ctx)).put("categoria", r.categoria)
            .put("titulo", r.titulo).put("descricao", r.descricao).put("log", log).put("imagens", imgs)
            .put("aparelho", "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        val res = JSONObject(Core.call("bug_enviar", corpo.toString()))
        if (res.optBoolean("ok")) {
            r.json.put("enviado", true).put("enviado_em", System.currentTimeMillis())
            File(r.dir, "relato.json").writeText(r.json.toString())
            Diario.i("relato de bug enviado")
            ""
        } else res.optString("error", "Não foi possível enviar agora.")
    } catch (t: Throwable) { Diario.erro("enviar relato", t) }

    fun apagar(r: Relato) { r.dir.deleteRecursively() }

    /** Shares the report as a .zip through any app (e-mail, WhatsApp, Drive). */
    fun compartilhar(ctx: Context, r: Relato) {
        val pasta = File(ctx.cacheDir, "relatos").apply { mkdirs() }
        pasta.listFiles()?.filter { it.name.endsWith(".zip") }?.forEach { it.delete() }
        val zip = File(pasta, "relato-kukylink-${r.id.take(8)}.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("relato.txt"))
            z.write("Categoria: ${r.categoria}\nTítulo: ${r.titulo}\nVersão: ${versao(ctx)}\nAparelho: ${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}\n\n${r.descricao}\n".toByteArray())
            (r.fotos + listOfNotNull(File(r.dir, "registros.txt").takeIf { it.exists() })).forEach { f ->
                z.putNextEntry(ZipEntry(f.name)); f.inputStream().use { it.copyTo(z) }
            }
        }
        val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", zip)
        val send = Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_SUBJECT, "Relato de problema do Kukylink").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        ctx.startActivity(Intent.createChooser(send, "Compartilhar relato").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun versao(ctx: Context) = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"
}
