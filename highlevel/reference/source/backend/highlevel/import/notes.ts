import { eq, sql } from "drizzle-orm"
import { notes } from "@/database/schema"
import { dateOf, type HighLevelNote, highlevel_note } from "../records"
import type { ImportContext, ImportCounts } from "./context"
import {
    fieldsToWrite,
    findExternalRecord,
    keepExternalRecord
} from "./external"
import { teamMember } from "./messages"
import { textOfNote } from "./text"

// The notes HighLevel keeps on a contact, as the team's notes on them here.
// Its internal comments, which sit in the conversation, come in with the
// messages (messages.ts).

/** What a HighLevel note is here, besides whose it is. */
function noteFields(note: HighLevelNote) {
    const body = textOfNote(note.body, note.bodyText)
    return {
        body: body === "" ? "(an empty note)" : body,
        pinned_at:
            note.pinned === true ? (dateOf(note.dateAdded) ?? new Date()) : null
    }
}

/** Brings in the notes on a HighLevel contact, and counts them. */
export async function keepNotes(
    context: ImportContext,
    {
        contact_id,
        highlevel_contact_id
    }: { contact_id: string; highlevel_contact_id: string },
    counts: ImportCounts
) {
    const { database, highlevel } = context
    const listed = await highlevel.notes(highlevel_contact_id)
    if (!listed.ok) {
        console.warn("A HighLevel contact's notes couldn't be read", {
            contact_id,
            reason: listed.error.reason
        })
        counts.failed += 1
        return
    }
    for (const note of listed.data) {
        const next = noteFields(note)
        const found = await findExternalRecord(database, {
            table: "notes",
            external_id: note.id
        })
        let id: string
        if (found === null) {
            const at = dateOf(note.dateAdded) ?? new Date()
            const [made] = await database
                .insert(notes)
                .values({
                    ...next,
                    created_by: teamMember(context, note.userId),
                    contact_id,
                    created_at: at,
                    updated_at: at
                })
                .returning({ id: notes.id })
            if (made === undefined) {
                throw new Error("The note's insert answered no row")
            }
            id = made.id
        } else {
            id = found.record_id
            const [ours] = await database
                .select({ body: notes.body, pinned_at: notes.pinned_at })
                .from(notes)
                .where(eq(notes.id, id))
            const before = highlevel_note.safeParse(found.data)
            const write = fieldsToWrite(
                ours ?? null,
                before.success ? noteFields(before.data) : null,
                next
            )
            if (Object.keys(write).length > 0) {
                await database
                    .update(notes)
                    .set({ ...write, updated_at: sql`now()` })
                    .where(eq(notes.id, id))
            }
        }
        await keepExternalRecord(database, {
            table: "notes",
            external_id: note.id,
            record_id: id,
            data: note
        })
        counts.notes += 1
    }
}
