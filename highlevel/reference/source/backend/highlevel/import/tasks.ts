import { eq, sql } from "drizzle-orm"
import { tasks } from "@/database/schema"
import { dateOf, type HighLevelTask, highlevel_task } from "../records"
import type { ImportContext, ImportCounts } from "./context"
import {
    fieldsToWrite,
    findExternalRecord,
    keepExternalRecord
} from "./external"
import { teamMember } from "./messages"

// The tasks HighLevel has about a contact, as the team's tasks here. Done is
// when it was done, never a flag (`tasks.completed_at`), and HighLevel says
// only whether one is: the moment it last changed stands in for when.

/** What a HighLevel task is here, besides whom it's about. */
function taskFields(context: ImportContext, task: HighLevelTask) {
    const due_at = dateOf(task.dueDate)
    return {
        title: task.title?.trim() || "A task from HighLevel",
        body: task.body?.trim() || null,
        due_at,
        completed_at:
            task.completed === true
                ? (dateOf(task.dateUpdated) ?? due_at ?? dateOf(task.dateAdded))
                : null,
        assigned_to: teamMember(context, task.assignedTo)
    }
}

/** Brings in the tasks about a HighLevel contact, and counts them. */
export async function keepTasks(
    context: ImportContext,
    {
        contact_id,
        highlevel_contact_id
    }: { contact_id: string; highlevel_contact_id: string },
    counts: ImportCounts
) {
    const { database, highlevel } = context
    const listed = await highlevel.tasks(highlevel_contact_id)
    if (!listed.ok) {
        console.warn("A HighLevel contact's tasks couldn't be read", {
            contact_id,
            reason: listed.error.reason
        })
        counts.failed += 1
        return
    }
    for (const task of listed.data) {
        const external_id = task.id ?? task._id
        if (external_id === null || external_id === undefined) {
            counts.skipped += 1
            continue
        }
        const next = taskFields(context, task)
        const found = await findExternalRecord(database, {
            table: "tasks",
            external_id
        })
        let id: string
        if (found === null) {
            const at = dateOf(task.dateAdded) ?? new Date()
            const [made] = await database
                .insert(tasks)
                .values({ ...next, contact_id, created_at: at, updated_at: at })
                .returning({ id: tasks.id })
            if (made === undefined) {
                throw new Error("The task's insert answered no row")
            }
            id = made.id
        } else {
            id = found.record_id
            const [ours] = await database
                .select({
                    title: tasks.title,
                    body: tasks.body,
                    due_at: tasks.due_at,
                    completed_at: tasks.completed_at,
                    assigned_to: tasks.assigned_to
                })
                .from(tasks)
                .where(eq(tasks.id, id))
            const before = highlevel_task.safeParse(found.data)
            const write = fieldsToWrite(
                ours ?? null,
                before.success ? taskFields(context, before.data) : null,
                next
            )
            if (Object.keys(write).length > 0) {
                await database
                    .update(tasks)
                    .set({ ...write, updated_at: sql`now()` })
                    .where(eq(tasks.id, id))
            }
        }
        await keepExternalRecord(database, {
            table: "tasks",
            external_id,
            record_id: id,
            data: task
        })
        counts.tasks += 1
    }
}
