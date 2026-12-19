package solutions.kuky.easydex.viewer

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.ParcelFileDescriptor
import android.view.Surface
import solutions.kuky.easydex.core.Native
import solutions.kuky.easydex.session.Desk
import solutions.kuky.easydex.session.Stats
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.IOException
import kotlin.concurrent.thread

/**
 * Reads the video socket and shows the newest frame. The stream is the one scrcpy
 * defines: 12-byte headers, either a new video size or a packet's time and length.
 */
class Decoder(fd: Int, private val surface: Surface, private val mime: String, private val onBroken: () -> Unit) {
    private val socket = ParcelFileDescriptor.adoptFd(fd)

    @Volatile private var closed = false
    private val reader = thread(name = "video-in", start = false) { read() }

    fun start() = reader.start()

    /** Returns once the surface is no longer in use. */
    fun close() {
        closed = true
        // Wakes the reader. Closing alone would leave it blocked.
        runCatching { android.system.Os.shutdown(socket.fileDescriptor, android.system.OsConstants.SHUT_RDWR) }
        reader.join(2000)
    }

    private fun read() {
        var codec: MediaCodec? = null
        var output: Thread? = null
        fun release() {
            val c = codec ?: return
            codec = null
            runCatching { c.stop() } // Makes the output thread leave.
            output?.join()
            c.release()
        }
        try {
            DataInputStream(BufferedInputStream(ParcelFileDescriptor.AutoCloseInputStream(socket), 256 * 1024)).use { input ->
                while (!closed) {
                    val first = input.readInt()
                    val second = input.readInt()
                    val third = input.readInt()
                    if (first < 0) {
                        release()
                        codec = open(second, third).also { c -> output = thread(name = "video-out") { show(c) } }
                        continue
                    }
                    val c = codec ?: throw IOException("frame before size")
                    feed(c, input, first, second, third)
                }
            }
        } catch (e: IOException) {
            if (!closed) Native.note("video ended: ${e.message}")
        } catch (e: RuntimeException) {
            // MediaCodec reports trouble with several of these.
            if (!closed) Native.note("decoder failed: ${e.message}")
        } finally {
            release()
            if (!closed) onBroken()
        }
    }

    private fun open(width: Int, height: Int): MediaCodec {
        val format = MediaFormat.createVideoFormat(mime, width, height).apply {
            setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            setInteger(MediaFormat.KEY_PRIORITY, 0)
        }
        val codec = MediaCodec.createDecoderByType(mime)
        try {
            codec.configure(format, surface, null, 0)
            codec.start()
        } catch (e: RuntimeException) {
            codec.release()
            throw IllegalStateException("cannot start decoder", e)
        }
        Native.note("decoder ${codec.name} ${width}x$height")
        return codec
    }

    private fun feed(codec: MediaCodec, input: DataInputStream, high: Int, low: Int, length: Int) {
        var index: Int
        do {
            index = codec.dequeueInputBuffer(100_000)
        } while (index < 0 && !closed)
        if (closed) throw IOException("closed")
        val buffer = codec.getInputBuffer(index) ?: throw IOException("no buffer")
        if (length > buffer.capacity()) throw IOException("frame of $length bytes does not fit")
        val data = scratch(length)
        input.readFully(data, 0, length)
        buffer.put(data, 0, length)
        val config = high and CONFIG != 0
        val pts = (high and FLAGS.inv()).toLong().shl(32) or (low.toLong() and 0xffffffffL)
        codec.queueInputBuffer(index, 0, length, if (config) 0 else pts, if (config) MediaCodec.BUFFER_FLAG_CODEC_CONFIG else 0)
    }

    private var scratch = ByteArray(256 * 1024)
    private fun scratch(size: Int): ByteArray {
        if (scratch.size < size) scratch = ByteArray(size)
        return scratch
    }

    private fun show(codec: MediaCodec) {
        val info = MediaCodec.BufferInfo()
        var frames = 0
        var delay = 0L
        var since = System.nanoTime()
        try {
            while (!closed) {
                var index = codec.dequeueOutputBuffer(info, 100_000)
                if (index < 0) {
                    // A still desktop sends nothing, which is not the same as being slow.
                    if (System.nanoTime() - since >= 1_000_000_000) {
                        Desk.stats.value = Desk.stats.value?.copy(fps = 0)
                        frames = 0
                        delay = 0
                        since = System.nanoTime()
                    }
                    continue
                }
                // If decoding got ahead of the screen, only the newest frame matters.
                while (true) {
                    val next = codec.dequeueOutputBuffer(info, 0)
                    if (next < 0) break
                    codec.releaseOutputBuffer(index, false)
                    index = next
                }
                codec.releaseOutputBuffer(index, true)
                // Capture and display share one clock: both ends are this phone.
                val now = System.nanoTime()
                frames++
                delay += now / 1000 - info.presentationTimeUs
                if (now - since >= 1_000_000_000) {
                    val fps = (frames * 1_000_000_000L / (now - since)).toInt()
                    Desk.stats.value = Stats((delay / frames / 1000).toInt(), fps)
                    frames = 0
                    delay = 0
                    since = now
                }
            }
        } catch (_: IllegalStateException) {
            // The codec was stopped.
        }
    }

    private companion object {
        const val CONFIG = 1 shl 30
        const val FLAGS = 0b111 shl 29
    }
}
