package solutions.kuky.easydex.core

/** [code] is one of the stable names in `rust/adb/src/error.rs`. */
class NativeException(val code: String) : Exception(code)

/** Implemented in `rust/ffi`. Calls that reach the network must run off the main thread. */
object Native {
    init {
        System.loadLibrary("easydex")
    }

    external fun pair(port: Int, code: String, key: ByteArray)
    external fun shell(port: Int, key: ByteArray, command: String): String
    external fun preset(index: Int, a: Int, b: Int): IntArray
    external fun start(port: Int, key: ByteArray, server: ByteArray, width: Int, height: Int, dpi: Int, fps: Int, bitrate: Int, h265: Boolean): Long
    external fun poll(handle: Long, timeoutMs: Int): String?
    external fun attach(handle: Long): Int
    external fun detach(handle: Long)
    external fun touch(handle: Long, action: Int, changed: Int, ids: LongArray, xy: FloatArray, now: Long, slop: Float, notch: Float, pointer: Float): Long
    external fun cursor(handle: Long): Long
    external fun tick(handle: Long, now: Long)
    external fun mouse(handle: Long, action: Int, x: Float, y: Float, button: Int, buttons: Int)
    external fun wheel(handle: Long, x: Float, y: Float, h: Float, v: Float)
    external fun key(handle: Long, action: Int, code: Int, repeat: Int, meta: Int)
    external fun closeRecents(handle: Long)
    external fun stop(handle: Long)
    external fun free(handle: Long)
    external fun note(text: String)
    external fun log(): String
}
