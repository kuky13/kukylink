package solutions.kuky.easydex.core

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** Finds the ports this phone's wireless debugging listens on. They change every time. */
object Ports {
    const val CONNECT = "_adb-tls-connect._tcp"
    const val PAIRING = "_adb-tls-pairing._tcp"

    /** Blocks for up to [timeoutMs]. [cancelled] is checked a few times per second. */
    fun find(c: Context, type: String, timeoutMs: Long, cancelled: () -> Boolean = { false }): Int? {
        val nsd = c.getSystemService(NsdManager::class.java)
        val found = LinkedBlockingQueue<NsdServiceInfo>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(s: NsdServiceInfo) { found.add(s) }
            override fun onServiceLost(s: NsdServiceInfo) = Unit
            override fun onDiscoveryStarted(type: String) = Unit
            override fun onDiscoveryStopped(type: String) = Unit
            override fun onStartDiscoveryFailed(type: String, code: Int) = Native.note("discovery failed: $code")
            override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
        }
        val end = System.nanoTime() + timeoutMs * 1_000_000
        if (runCatching { nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener) }.isFailure) return null
        try {
            while (System.nanoTime() < end && !cancelled()) {
                val service = found.poll(250, TimeUnit.MILLISECONDS) ?: continue
                val resolved = resolve(nsd, service)
                if (resolved == null) {
                    found.add(service)
                    Thread.sleep(100)
                } else if (isThisPhone(resolved) && (type == PAIRING || listening(resolved.port))) {
                    return resolved.port
                }
            }
            return null
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }
    }

    @Suppress("DEPRECATION") // The replacement needs API 34 and gains nothing here.
    private fun resolve(nsd: NsdManager, s: NsdServiceInfo): NsdServiceInfo? {
        val answer = LinkedBlockingQueue<Result<NsdServiceInfo>>()
        nsd.resolveService(s, object : NsdManager.ResolveListener {
            override fun onServiceResolved(s: NsdServiceInfo) { answer.add(Result.success(s)) }
            override fun onResolveFailed(s: NsdServiceInfo, code: Int) { answer.add(Result.failure(Exception())) }
        })
        return answer.poll(3, TimeUnit.SECONDS)?.getOrNull()
    }

    /** Other phones on the same Wi-Fi advertise the same service. */
    @Suppress("DEPRECATION")
    private fun isThisPhone(s: NsdServiceInfo): Boolean {
        val host = s.host ?: return false
        // getNetworkInterfaces() can be null or throw on some phones: treat as "not this phone" instead of crashing
        return runCatching {
            (NetworkInterface.getNetworkInterfaces() ?: return false).asSequence()
                .flatMap { it.inetAddresses.asSequence() }
                .any { it.address.contentEquals(host.address) }
        }.getOrDefault(false)
    }

    // Never probe the pairing port: Android counts any connection that does not finish pairing as a failed attempt,
    // closes the "Pair with code" window and voids the code.
    private fun listening(port: Int) = runCatching {
        Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 1000) }
    }.isSuccess
}
