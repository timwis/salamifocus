package dev.salamifocus

import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** The lists of tasks by context, over records made on the web. */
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
        web.change("set_task_due", "tasks", stamps, "due_at" to LocalDateTime.of(2099, 1, 5, 17, 0).atZone(ZoneId.systemDefault()).toInstant().toString())
        val prescription = web.createTask("Collect the prescription $run", home, chemist)
        val returnsAt = Instant.now().plusSeconds(20)
        web.change("defer_task", "tasks", prescription, "defer_until" to returnsAt.toString())
        val done = web.createTask("Post the parcel $run", home, errands)
        web.change("complete_task", "tasks", done, "completed_at" to Instant.now().toString())

        compose.onNodeWithTag("go-tags").performClick()
        open("tags", hasText("Errands $run"))

        compose.onNodeWithTag("title").assertTextEquals("Errands $run")
        waitForRow("Errands $run : Chemist $run")
        waitForRow("Buy stamps $run", "Due Mon 5 Jan 2099 · Home $run · Quick $run")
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
        /** The id of the settings row (settingsId in domain/src/settings.ts). */
        const val SETTINGS = "00000000-0000-4000-8000-000000000001"
    }
}
