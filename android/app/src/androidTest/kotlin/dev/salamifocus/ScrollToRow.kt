package dev.salamifocus

import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode

/** Scrolls the list tagged [list] to [row], and says whether the row is there. */
fun ComposeTestRule.scrollToRow(list: String, row: SemanticsMatcher): Boolean {
    // performScrollToNode never returns for a list with no height, so a waitUntil around it could not time out.
    val hasHeight = onAllNodesWithTag(list).fetchSemanticsNodes().any { it.size.height > 0 }
    return hasHeight &&
        runCatching { onNodeWithTag(list).performScrollToNode(row) }.isSuccess &&
        onAllNodes(row).fetchSemanticsNodes().isNotEmpty()
}
