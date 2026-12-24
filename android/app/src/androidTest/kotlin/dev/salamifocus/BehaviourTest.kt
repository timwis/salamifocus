package dev.salamifocus

import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.powersync.DatabaseDriverFactory
import com.powersync.PowerSyncDatabase
import com.powersync.db.getString
import com.powersync.db.internal.ConnectionContext
import dev.salamifocus.data.AppSchema
import dev.salamifocus.data.Completion
import dev.salamifocus.data.FolderScope
import dev.salamifocus.data.Lists
import dev.salamifocus.data.TaskGroup
import dev.salamifocus.data.UNTAGGED
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.time.Instant

/**
 * The shared behaviour fixtures (fixtures/README.md), checked against what the phone's lists work out from a local
 * database that never syncs. Perspectives and visibilities the phone does not have are skipped.
 */
@RunWith(Parameterized::class)
class BehaviourTest(@Suppress("unused") private val name: String, private val example: JsonObject) {
    private lateinit var db: PowerSyncDatabase
    private lateinit var lists: Lists
    private lateinit var completion: Completion

    @Before
    fun seed() = runBlocking {
        db = PowerSyncDatabase(DatabaseDriverFactory(ApplicationProvider.getApplicationContext()), AppSchema, dbFilename = "behaviour-fixtures.db")
        db.disconnectAndClear()
        val clock = Instant.parse(example.text("clock"))
        lists = Lists(db, clock = { clock })
        completion = Completion(db, clock = { clock })
        val records = example.getValue("records").jsonObject
        db.writeTransaction { tx ->
            for (table in listOf("folders", "projects", "tags", "tasks", "task_tags")) {
                for (row in records[table]?.jsonArray.orEmpty()) insert(tx, table, row.jsonObject)
            }
            insert(tx, "settings", JsonObject(records["settings"]?.jsonObject.orEmpty() + ("id" to JsonPrimitive("settings"))))
        }
    }

    @After
    fun close() = runBlocking { db.close() }

    @Test
    fun behaves() = runBlocking {
        val expected = example.getValue("expect").jsonObject
        example["completes"]?.jsonPrimitive?.content?.let { completed ->
            val before = tasks()
            completion.complete(completed, confirmed = true)
            assertEquals(expected.getValue("created").jsonArray.map { created(it.jsonObject) }.toSet(), (tasks() - before.keys).values.map(::created).toSet())

            // Undoing it leaves everything as it was, but for tasks completed along with it; then it is done again.
            val beneath = tasks().filterKeys { it in before && it != completed }
            completion.undo(completed)
            assertEquals(before + beneath, tasks())
            completion.complete(completed, confirmed = true)
        }
        for (perspective in expected.getValue("perspectives").jsonArray.map { it.jsonObject }) {
            val selected = perspective.getValue("selection").jsonArray.map { it.jsonPrimitive.content }.firstOrNull()
            val described = "${perspective.text("perspective")} with $selected selected"
            val shown = when (perspective.text("perspective")) {
                "tags" -> if (perspective["visibility"] in listOf(null, JsonPrimitive("remaining"))) lists.tagged(selected!!).first() else continue
                "personal", "work" -> {
                    val actionable = lists.actionable(FolderScope.valueOf(perspective.text("perspective").uppercase()), selected).first()
                    val sidebar = actionable.tags.map { it.id to it.depth } + if (actionable.untagged) listOf(UNTAGGED to 1) else emptyList()
                    perspective["sidebar"]?.let { expected ->
                        assertEquals("tags to choose in $described", expected.jsonArray.map { it.jsonObject.text("id") to it.jsonObject.getValue("depth").jsonPrimitive.int }, sidebar)
                    }
                    actionable.groups
                }
                else -> continue
            }
            val groups = perspective.getValue("groups").jsonArray.map { group ->
                group.jsonObject.text("id") to group.jsonObject.getValue("tasks").jsonArray.map { it.jsonObject.text("id") }
            }
            assertEquals(described, groups, shown.map(::ids))
        }

        // The phone shows every unfinished task under its tags, so one tag on them all shows the availability of each.
        db.execute("INSERT INTO tags (id, name, position) VALUES ('every', 'Every task', 'z0')")
        db.execute("INSERT INTO task_tags (id, task_id, tag_id) SELECT 'every-' || id, id, 'every' FROM tasks")
        val availability = lists.tagged("every").first().flatMap { it.tasks }.associate { task -> task.id to task.unavailable.map { it.name.lowercase() } }
        for ((task, reasons) in expected.getValue("unavailable").jsonObject) {
            val unavailable = reasons.jsonArray.map { it.jsonPrimitive.content }
            val finished = unavailable.any { it == "completed" || it == "dropped" }
            assertEquals("availability of $task", if (finished) null else unavailable, availability[task])
        }
    }

    /** Every task by its id, as stored, with the links to its tags. */
    private suspend fun tasks(): Map<String, JsonObject> =
        db.getAll(
            "SELECT json_object(${(listOf("id") + columns("tasks")).joinToString { "'$it', $it" }}, 'tags', " +
                "(SELECT json_group_array(json_object('id', l.id, 'tag_id', l.tag_id)) FROM task_tags l WHERE l.task_id = t.id)) AS task FROM tasks t",
        ) { Json.parseToJsonElement(it.getString("task")).jsonObject }.associateBy { it.text("id") }

    /** The columns a created task is compared by (all that the fixtures list), and its tags in any order. */
    private fun created(task: JsonObject): Map<String, Any?> =
        listOf("id", "title", "note", "project_id", "parent_id", "defer_until", "due_at", "repeat_mode", "repeat_time_zone", "repeat_day").associateWith { task[it] } +
            ("tags" to task.getValue("tags").jsonArray.toSet())

    private fun columns(table: String) = AppSchema.tables.single { it.name == table }.columns.map { it.name }

    private fun insert(tx: ConnectionContext, table: String, row: JsonObject) {
        val values = row.filterKeys { it == "id" || it in columns(table) }.mapValues { (_, value) -> stored(value.jsonPrimitive) }
        tx.execute("INSERT INTO $table (${values.keys.joinToString()}) VALUES (${values.keys.joinToString { "?" }})", values.values.toList())
    }

    private fun ids(group: TaskGroup) = (group.tag?.id ?: UNTAGGED) to group.tasks.map { it.id }

    private fun stored(value: JsonPrimitive): Any? = when {
        value is JsonNull -> null
        value.isString -> value.content
        value.booleanOrNull != null -> if (value.booleanOrNull == true) 1L else 0L
        else -> value.content.toLong()
    }

    companion object {
        private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.contentOrNull!!

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun examples(): List<Array<Any>> {
            val assets = InstrumentationRegistry.getInstrumentation().context.assets
            return assets.list("")!!.filter { it.endsWith(".json") }.flatMap { file ->
                val scenario = Json.parseToJsonElement(assets.open(file).bufferedReader().readText()).jsonObject
                scenario.getValue("examples").jsonArray.map { arrayOf(file.removeSuffix(".json") + ": " + it.jsonObject.text("name"), it.jsonObject) }
            }
        }
    }
}
