package dev.salamifocus

import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.printToLog
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import dev.salamifocus.ui.MainActivity
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.After
import org.junit.Before
import org.junit.Rule
import java.util.UUID

/**
 * Drives the real app, signed in, against the real server, Postgres and PowerSync.
 *
 * Instrumentation arguments:
 * - serverUrl: the address the app signs in to (default http://10.0.2.2:3100)
 * - directServerUrl: the server without the network switch in between, used by
 *   the simulated web client (defaults to serverUrl)
 * - networkControl: the network switch's control address; offline tests are
 *   skipped without it
 * - password: the owner password (default "salami")
 */
abstract class SignedInTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    protected val args = InstrumentationRegistry.getArguments()
    protected val serverUrl = args.getString("serverUrl") ?: "http://10.0.2.2:3100"
    protected val directServerUrl = args.getString("directServerUrl") ?: serverUrl
    protected val networkControl = args.getString("networkControl")
    protected val password = args.getString("password") ?: "salami"
    protected val app get() = ApplicationProvider.getApplicationContext<SalamifocusApp>()

    /** Keeps this test's records apart from others'. */
    protected val run = UUID.randomUUID().toString().take(8)
    protected var scenario: ActivityScenario<MainActivity>? = null

    @Before
    fun start() {
        network("online")
        app.sessions.clear()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        signIn()
    }

    @After
    fun stop() {
        scenario?.close()
        network("online")
    }

    protected fun signIn() {
        compose.onNodeWithTag("server-url").performTextReplacement(serverUrl)
        compose.onNodeWithTag("password").performTextInput(password)
        compose.onNodeWithText("Sign in").performClick()
        waitForText("Inbox")
    }

    protected fun waitForText(text: String, substring: Boolean = false) =
        waitFor("\"$text\" never appeared") { compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }

    /** Waits for something to be so, or fails with [otherwise] and what was on the screen in the log. */
    protected fun waitFor(otherwise: String, timeoutMillis: Long = 30_000, condition: () -> Boolean) {
        try {
            compose.waitUntil(timeoutMillis = timeoutMillis, condition = condition)
        } catch (e: ComposeTimeoutException) {
            compose.onRoot(useUnmergedTree = true).printToLog(javaClass.simpleName)
            throw AssertionError(otherwise, e)
        }
    }

    protected fun network(state: String) {
        val control = networkControl ?: return
        val request = Request.Builder().url("$control/$state").post(ByteArray(0).toRequestBody()).build()
        OkHttpClient().newCall(request).execute().close()
    }
}
