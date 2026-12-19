package solutions.kuky.easydex.core

import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat

object Codecs {
    /** Both directions run on this phone, so both need dedicated hardware. */
    val h265: Boolean by lazy {
        val all = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { it.isHardwareAccelerated && it.supportedTypes.any { t -> t.equals(MediaFormat.MIMETYPE_VIDEO_HEVC, true) } }
        all.any(MediaCodecInfo::isEncoder) && all.any { !it.isEncoder }
    }
}
