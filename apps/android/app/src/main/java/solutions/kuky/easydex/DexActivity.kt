package solutions.kuky.easydex

import android.app.ActivityOptions
import solutions.kuky.kukylink.R
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import solutions.kuky.easydex.core.Prefs
import solutions.kuky.easydex.session.Desk
import solutions.kuky.easydex.session.DeskService
import solutions.kuky.easydex.session.DeskState
import solutions.kuky.easydex.ui.Root
import solutions.kuky.easydex.viewer.ViewerActivity

class DexActivity : ComponentActivity() {
    /** The viewer opens by itself once per start, not each time the user comes back here. */
    private var openViewer = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val bars = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(bars, bars)
        openViewer = savedInstanceState?.getBoolean(OPEN_VIEWER) ?: false
        setContent { Root(onOpen = ::open) }
        if (savedInstanceState == null) handle(intent)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                Desk.state.map { it is DeskState.Active }.distinctUntilChanged().collect { active ->
                    if (active && openViewer) {
                        openViewer = false
                        show()
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(OPEN_VIEWER, openViewer)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent) {
        if (intent.action == ACTION_OPEN && Prefs(this).paired) open()
    }

    private fun show() = startActivity(
        Intent(this, ViewerActivity::class.java),
        ActivityOptions.makeCustomAnimation(this, R.anim.desktop_open, R.anim.stay).toBundle(),
    )

    private fun open() {
        if (Desk.state.value is DeskState.Active) {
            show()
            return
        }
        openViewer = true
        DeskService.start(this)
    }

    companion object {
        const val ACTION_OPEN = "solutions.kuky.easydex.OPEN"
        private const val OPEN_VIEWER = "open-viewer"
    }
}
