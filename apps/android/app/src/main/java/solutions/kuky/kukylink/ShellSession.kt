package solutions.kuky.kukylink

import java.io.File
import java.util.concurrent.Executors

/** Local UI only. No IPC, remote input or persisted transcript. */
class ShellSession(private val folder:File, private val shell:String="/system/bin/sh") : AutoCloseable {
    private val worker=Executors.newSingleThreadExecutor()
    private val log=StringBuilder()
    @Volatile private var process:Process?=null
    @Volatile private var closed=false
    @Volatile var ready=false
        private set

    @Synchronized private fun append(s:String) {
        log.append(s)
        if(log.length>65536) log.delete(0,log.length-49152)
    }
    @Synchronized fun output()=log.toString()
    @Synchronized fun clear() { log.setLength(0) }
    init {
        worker.execute {
            try {
                val child=ProcessBuilder(shell).directory(folder).redirectErrorStream(true).start()
                process=child
                if(closed) { child.destroyForcibly(); return@execute }
                ready=true
                Thread({
                    try {
                        child.inputStream.bufferedReader().use { reader ->
                            val chunk=CharArray(2048)
                            while(!closed) {
                                val n=reader.read(chunk)
                                if(n<0) break
                                append(String(chunk,0,n))
                            }
                        }
                    } catch (_:Exception) {
                        if(!closed) append("\nFalha na leitura.\n")
                    } finally {
                        ready=false
                        append("\nSessão encerrada.\n")
                    }
                }, "Kukylink terminal").apply {isDaemon=true;start()}
            } catch(e:Exception){ append("Falha ao iniciar o shell. "+e.message) }
        }
    }
    fun send(line:String) {
        if(!ready || closed || line.isBlank()) return
        append("\n$ "+line+"\n")
        worker.execute {
            try {
                process?.outputStream?.apply { write((line+"\n").toByteArray());flush() }
            } catch (_:Exception) {ready=false;append("Entrada encerrada.")}
        }
    }
    override fun close() {
        closed=true
        ready=false
        process?.destroyForcibly()
        worker.shutdownNow()
    }
}
