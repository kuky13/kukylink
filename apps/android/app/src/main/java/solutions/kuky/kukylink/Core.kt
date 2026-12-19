package solutions.kuky.kukylink

import org.json.JSONArray
import org.json.JSONObject

/** The Rust core (libkukylink_core.so). Every call is JSON in, JSON out: {"ok": true, ...} or {"ok": false, "error": "..."}. */
object Core {
    init { System.loadLibrary("kukylink_core") }

    external fun init(dataDir: String, home: String, deviceName: String): String
    external fun call(method: String, args: String): String

    fun call(method: String, args: Map<String, Any?> = emptyMap()): JSONObject {
        val o = JSONObject()
        for ((k, v) in args) o.put(k, when (v) {
            is List<*> -> JSONArray(v)
            null -> JSONObject.NULL
            else -> v
        })
        return try { JSONObject(call(method, o.toString())) } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: "erro") }
    }
}

fun JSONObject.ok() = optBoolean("ok", false)
fun JSONObject.err() = optString("error", "erro")
fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).map { getJSONObject(it) }
