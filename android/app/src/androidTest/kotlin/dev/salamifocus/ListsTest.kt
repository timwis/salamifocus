package dev.salamifocus

import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.powersync.db.getString
import com.powersync.db.getStringOptional
import dev.salamifocus.data.nameBasedId
import dev.salamifocus.data.successorId
import dev.salamifocus.ui.DOUBLE_TAP_MILLIS
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** The lists of tasks by context, and completing tasks from them, over records made on the web. */
@RunWith(AndroidJUnit4::class)
class ListsTest : SignedInTest() {
    private val web by lazy { SimulatedWebClient.signIn(directServerUrl, password) }

    @Test
    fun openingATagShowsItsUnfinishedTasksAndThoseBeneathItWithTheirProjectTagsAndDates() {
        val errands = web.createTag("Errands $run")
        val chemist = web.createTag("Chemist $run", errands)
        val quick = web.createTag("Quick $run")
        val home = web.createProject("Home $run")
        val stamps = web.createTask("Buy stamps $run", home, errands, quick)
        web.change("set_task_due", "tasks", stamps, "due_at" to dueIn2099)
        val prescription = web.createTask("Collect the prescription $run", home, chemist)
        val returnsAt = Instant.now().plusSeconds(20)
        web.change("defer_task", "tasks", prescription, "defer_until" to returnsAt.toString())
        val done = web.createTask("Post the parcel $run", home, errands)
        web.change("complete_task", "tasks", done, "completed_at" to Instant.now().toString())

        compose.onNodeWithTag("go-tags").performClick()
        open("tags", hasText("Errands $run"))

        compose.onNodeWithTag("title").assertTextEquals("Errands $run")
        waitForRow("Errands $run : Chemist $run")
        waitForRow("Buy stamps $run", "Home $run · Quick $run · Due Mon 5 Jan 2099")
        waitForRow("Collect the prescription $run", "Deferred until", "Home $run")
        waitForNoRow("Post the parcel $run")

        // Its date arrives while the list is open, with nothing else changing.
        network("offline")
        waitFor("The task never stopped being deferred") {
            compose.scrollToRow("tasks", hasText("Collect the prescription $run") and !hasText("Deferred", substring = true))
        }

        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithTag("title").assertTextEquals("Tags")
        scenario!!.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("title").assertTextEquals("Inbox")
    }

    @Test
    fun personalShowsOnlyWhatCanBeDoneNowInItsFolderAndNarrowsToATag() {
        val personal = web.createFolder("Personal $run")
        val nested = web.createFolder("House $run", personal)
        web.change("designate_folder", "settings", SETTINGS, "personal_folder_id" to personal)
        val errands = web.createTag("Errands $run")
        val phone = web.createTag("Phone $run")
        val home = web.createProject("Home $run", nested)
        val elsewhere = web.createProject("Elsewhere $run")
        web.createTask("Buy stamps $run", home, errands)
        web.createTask("Write to the bank $run", home)
        web.createTask("Buy toner $run", elsewhere, errands)
        val report = web.createTask("Send the forms $run", home, phone)
        web.createTask("Ask for the forms $run", home, phone, parentId = report)
        val parcel = web.createTask("Collect the parcel $run", home, errands)
        web.change("defer_task", "tasks", parcel, "defer_until" to Instant.now().plusSeconds(20).toString())

        compose.onNodeWithTag("go-personal").performClick()
        waitForRow("Buy stamps $run", "Home $run")
        waitForRow("Ask for the forms $run")
        waitForRow("Untagged")
        waitForRow("Write to the bank $run")
        waitForNoRow("Send the forms $run")
        waitForNoRow("Buy toner $run")
        waitForNoRow("Collect the parcel $run")

        compose.onNodeWithTag("choose-tag").performClick()
        compose.onNode(hasText("Errands $run") and hasClickAction()).performClick()
        waitForNoRow("Ask for the forms $run")
        // It joins the list when its date arrives, with nothing else changing.
        network("offline")
        waitForRow("Collect the parcel $run")
        waitForRow("Buy stamps $run")
    }

    @Test
    fun completingOfflineBringsForwardWhatWasWaitingAndTheNextOccurrenceAndSyncsLater() {
        assumeTrue("Needs the networkControl argument", networkControl != null)
        val personal = web.createFolder("Personal $run")
        web.change("designate_folder", "settings", SETTINGS, "personal_folder_id" to personal)
        val home = web.createProject("Home $run", personal)
        val forms = web.createTask("Send the forms $run", home)
        web.createTask("Ask for the forms $run", home, parentId = forms)
        val plants = web.createTask("Water the plants $run", home)
        repeatMonthly(plants)

        compose.onNodeWithTag("go-personal").performClick()
        waitForRow("Water the plants $run", "Due Mon 5 Jan 2099")
        waitForNoRow("Send the forms $run")
        network("offline")
        complete("Ask for the forms $run")
        waitForRow("Send the forms $run")
        waitForNoRow("Ask for the forms $run")

        complete("Water the plants $run")
        waitForRow("Water the plants $run", "Due Thu 5 Feb 2099")
        waitForNoRow("Due Mon 5 Jan 2099")
        // As turning the phone does.
        scenario!!.recreate()
        waitForText("Undo")
        compose.onNodeWithText("Undo").performClick()
        waitForRow("Water the plants $run", "Due Mon 5 Jan 2099")
        waitForNoRow("Due Thu 5 Feb 2099")
        complete("Water the plants $run")
        waitForRow("Water the plants $run", "Due Thu 5 Feb 2099")

        network("online")
        waitForPlacing(successorId(plants))
        assertEquals(setOf(plants to true, successorId(plants) to false), named("Water the plants $run"))
        waitForRow("Water the plants $run", "Due Thu 5 Feb 2099")
        waitForNoRow("Ask for the forms $run")
    }

    @Test
    fun completingATaskWithUnfinishedTasksBeneathItAsksFirst() {
        val garden = web.createTag("Garden $run")
        val home = web.createProject("Home $run")
        val lawn = web.createTask("Mow the lawn $run", home, garden)
        val mower = web.createTask("Charge the mower $run", home, garden, parentId = lawn)
        repeatMonthly(lawn)
        compose.onNodeWithTag("go-tags").performClick()
        open("tags", hasText("Garden $run"))
        waitForRow("Charge the mower $run")
        waitForRow("Mow the lawn $run", "Due Mon 5 Jan 2099")

        complete("Mow the lawn $run")
        waitForText("Complete “Mow the lawn $run” and 1 unfinished task beneath it?")
        scenario!!.recreate()
        waitForText("Complete “Mow the lawn $run” and 1 unfinished task beneath it?")
        compose.onNodeWithText("Cancel").performClick()
        waitForRow("Mow the lawn $run", "Due Mon 5 Jan 2099")
        assertEquals(setOf(lawn to false), named("Mow the lawn $run"))

        complete("Mow the lawn $run")
        waitForText("Complete all")
        compose.onNodeWithText("Complete all").performClick()
        waitForRow("Mow the lawn $run", "Due Thu 5 Feb 2099")
        waitForPlacing(successorId(lawn))
        assertEquals(setOf(lawn to true, successorId(lawn) to false), named("Mow the lawn $run"))
        assertEquals(setOf(mower to true, nameBasedId("copy:${successorId(lawn)}:$mower") to false), named("Charge the mower $run"))
    }

    @Test
    fun aDoubleTapCompletesOnlyTheTaskFirstTapped() {
        val garden = web.createTag("Garden $run")
        val home = web.createProject("Home $run")
        web.createTask("Mow the lawn $run", home, garden)
        val hedge = web.createTask("Trim the hedge $run", home, garden)
        compose.onNodeWithTag("go-tags").performClick()
        open("tags", hasText("Garden $run"))
        waitForRow("Mow the lawn $run")
        waitForRow("Trim the hedge $run")

        // The list has closed up by the second tap, so it lands on the next task. One gesture, to be quick enough.
        val list = compose.onNodeWithTag("tasks").fetchSemanticsNode().boundsInRoot
        val (lawnRow, hedgeRow) = listOf("Mow the lawn $run", "Trim the hedge $run").map {
            compose.onNode(hasText(it) and isToggleable()).fetchSemanticsNode().boundsInRoot.center - list.topLeft
        }
        compose.onNodeWithTag("tasks").performTouchInput {
            click(lawnRow)
            click(hedgeRow)
        }
        waitForNoRow("Mow the lawn $run")
        assertEquals(setOf(hedge to false), named("Trim the hedge $run"))

        complete("Trim the hedge $run")
        waitForText("Nothing left to do here.")
    }

    /** Taps a task, long enough after the last tap not to be a double tap. */
    private fun complete(title: String) {
        Thread.sleep(DOUBLE_TAP_MILLIS)
        open("tasks", hasText(title))
    }

    /** Makes a task due at 17:00 on 5 January 2099 and on the 5th of each month after. */
    private fun repeatMonthly(taskId: String) {
        web.change("set_task_due", "tasks", taskId, "due_at" to dueIn2099)
        web.change("set_task_repeat", "tasks", taskId, "repeat_mode" to "fixed", "repeat_time_zone" to ZoneId.systemDefault().id)
    }

    /** Waits for the server to have created a next occurrence too: only it decides where one goes in its list. */
    private fun waitForPlacing(taskId: String) = waitFor("The server never placed the next occurrence") {
        runBlocking { app.database.getOptional("SELECT id FROM tasks WHERE id = ? AND position IS NOT NULL", listOf(taskId)) { it.getString("id") } } != null
    }

    /** The ids of the tasks on the phone with a title, and whether each is completed. */
    private fun named(title: String): Set<Pair<String, Boolean>> = runBlocking {
        app.database.getAll("SELECT id, completed_at FROM tasks WHERE title = ?", listOf(title)) { it.getString("id") to (it.getStringOptional("completed_at") != null) }
    }.toSet()

    private fun open(list: String, row: SemanticsMatcher) {
        waitFor("Nothing to open in $list") { compose.scrollToRow(list, row) }
        compose.onNode(row and hasAnyAncestor(hasTestTag(list))).performClick()
    }

    /** Waits for a row of the list to show all of these. */
    private fun waitForRow(vararg texts: String) {
        val row = texts.map { hasText(it, substring = true) }.reduce { all, text -> all and text }
        waitFor("No row showed ${texts.joinToString()}") { compose.scrollToRow("tasks", row) }
    }

    private fun waitForNoRow(text: String) =
        waitFor("\"$text\" stayed in the list") { !compose.scrollToRow("tasks", hasText(text, substring = true)) }

    private companion object {
        /** 17:00 on 5 January 2099 by the phone's clock. */
        val dueIn2099 = LocalDateTime.of(2099, 1, 5, 17, 0).atZone(ZoneId.systemDefault()).toInstant().toString()

        /** The id of the settings row (settingsId in domain/src/settings.ts). */
        const val SETTINGS = "00000000-0000-4000-8000-000000000001"
    }
}
