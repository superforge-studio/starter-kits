import type { HighLevelFailure } from "../index"
import { holdingHighLevelContact } from "../lock"
import { kindOf } from "../message-types"
import { keepAppointments } from "./appointments"
import { keepContact } from "./contacts"
import { type ImportContext, type ImportCounts, noCounts } from "./context"
import { keepEmailThread } from "./emails"
import { keepMessage } from "./messages"
import { keepNotes } from "./notes"
import { keepTasks } from "./tasks"

// One HighLevel contact and everything they have there, as a step of an
// import's run (../jobs.ts) or of a scheduled read (../sync/read.ts): the
// contact with their fields, their conversations' every message, their
// notes, tasks and appointments. Safe to run again, as a step that's cut
// off is: every row it brings is found by HighLevel's ID before it's made,
// and held by the contact's lock (../lock.ts) while it's read, so the
// import and the scheduled read never write one contact at once.

/** Brings in one HighLevel contact with their history, and counts it. */
export async function importContact(
    context: ImportContext,
    highlevel_contact_id: string
): Promise<ImportCounts> {
    return await holdingHighLevelContact(
        context.database,
        highlevel_contact_id,
        () => bringContact(context, highlevel_contact_id)
    )
}

// The contact and their history, while their lock is held
async function bringContact(
    context: ImportContext,
    highlevel_contact_id: string
): Promise<ImportCounts> {
    const counts = noCounts()
    const { highlevel } = context
    const read = await highlevel.contact(highlevel_contact_id)
    if (!read.ok) {
        return failedOrThrow(read.error, counts, "contact")
    }
    const { id: contact_id, fields } = await keepContact(context, read.data)
    counts.contacts += 1
    counts.fields_written += fields.written
    counts.fields_skipped += fields.skipped
    const ids = { contact_id, highlevel_contact_id }

    // Their conversations' messages, each page newest first
    const conversations = await highlevel.conversations(highlevel_contact_id)
    if (!conversations.ok) {
        failedOrThrow(conversations.error, counts, "conversations")
    } else {
        for (const conversation of conversations.data) {
            let after: string | null = null
            do {
                const page = await highlevel.messages(conversation.id, after)
                if (!page.ok) {
                    failedOrThrow(page.error, counts, "messages")
                    break
                }
                for (const message of page.data.messages) {
                    if (kindOf(message.messageType)?.kind === "email") {
                        await keepEmailThread(
                            context,
                            contact_id,
                            message,
                            counts
                        )
                    } else {
                        await keepMessage(context, contact_id, message, counts)
                    }
                }
                after = page.data.next
            } while (after !== null)
        }
    }

    await keepNotes(context, ids, counts)
    await keepTasks(context, ids, counts)
    await keepAppointments(context, ids, counts)
    console.info("A HighLevel contact was imported", { contact_id, ...counts })
    return counts
}

// A read that failed: one worth trying again throws, so the step is tried
// again and the run waits on it, and any other is counted and logged
function failedOrThrow(
    failure: HighLevelFailure,
    counts: ImportCounts,
    what: string
) {
    if (failure.reason === "unavailable") {
        throw new Error(`HighLevel couldn't be read: ${failure.message}`)
    }
    console.warn("Part of a HighLevel contact couldn't be read", {
        what,
        reason: failure.reason,
        message: failure.message
    })
    counts.failed += 1
    return counts
}
