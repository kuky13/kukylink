package solutions.kuky.easydex.session

import kotlinx.coroutines.flow.MutableStateFlow

sealed interface DeskState {
    data object Idle : DeskState

    /** Turning wireless debugging on, finding its port, connecting. */
    data object Connecting : DeskState
    data object Starting : DeskState
    data object Reconnecting : DeskState
    data class Active(val handle: Long, val width: Int, val height: Int, val h265: Boolean) : DeskState
    data object Stopping : DeskState

    /** [code] comes from Rust, or is one of `no_port`, `no_wifi`, `heat`. */
    data class Failed(val code: String) : DeskState
}

sealed interface PairState {
    data object Idle : PairState

    /** Waiting for the user to open the dialog with the code. */
    data object Searching : PairState
    data object CodeNeeded : PairState
    data object Working : PairState
    data object Done : PairState
    data class Failed(val code: String) : PairState
}

/** [latencyMs] is from capture to leaving the decoder. [fps] is 0 while nothing on the desktop moves. */
data class Stats(val latencyMs: Int, val fps: Int)

/** State of the one desktop this app can have, shared by service and screens. */
object Desk {
    val state = MutableStateFlow<DeskState>(DeskState.Idle)
    val pairing = MutableStateFlow<PairState>(PairState.Idle)
    val stats = MutableStateFlow<Stats?>(null)
    val hot = MutableStateFlow(false)

    /** Whether the desktop is on the screen right now. */
    @Volatile var watched = false

    val running get() = state.value.let { it !is DeskState.Idle && it !is DeskState.Failed }
}
