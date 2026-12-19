package solutions.kuky.easydex.core

/** How likely this phone is to work. Says no more than what is known. */
enum class Support {
    /** The model and system version used in the tests. */
    TESTED,

    /** Has what is needed, but nobody confirmed it yet. */
    LIKELY,

    /** A recent enough Galaxy that shows no sign of DeX. */
    NO_DEX_FOUND,

    /** A Galaxy whose system probably does not open DeX on an extra screen. */
    OLD_SYSTEM,
    NOT_GALAXY,

    /** Android says this device cannot run apps on another screen. */
    NO_SECOND_SCREEN,
    ;

    val possible get() = this != NOT_GALAXY && this != NO_SECOND_SCREEN
}

/** [oneUi] is the version times 10000, so 8.5 is 80500. Null when the phone does not tell. */
data class Phone(
    val galaxy: Boolean,
    val model: String,
    val sdk: Int,
    val oneUi: Int?,
    val dex: Boolean,
    val secondScreen: Boolean,
) {
    val support: Support
        get() = when {
            !galaxy -> Support.NOT_GALAXY
            !secondScreen -> Support.NO_SECOND_SCREEN
            model == "SM-S911B" && sdk == 37 -> Support.TESTED
            // One UI 8 is Android 16. Either one tells.
            (oneUi ?: 0) < 80000 && sdk < 36 -> Support.OLD_SYSTEM
            !dex -> Support.NO_DEX_FOUND
            else -> Support.LIKELY
        }
}
