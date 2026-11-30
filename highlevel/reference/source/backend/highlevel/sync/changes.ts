import { DAY } from "@/utilities/primitives/durations"
import type { HighLevel, HighLevelFailure } from "../index"
import { dateOf } from "../records"

// What changed in HighLevel since a moment, as the contacts it changed for,
// each with when their latest change was: HighLevel has no list of every
// change, so it's read from three that each say when theirs was. Each lists
// the latest first, so a read stops at the first that's older.
//
// - Contacts, the last changed first, by `dateUpdated`, which a contact
//   added since has too, and which changing only a custom field moves
//   (checked on a real sub-account).
// - Conversations, the latest message's first, by `lastMessageDate`: a new
//   text, call, email or comment, whoever sent it.
// - Each calendar's appointments from a week ago to a year ahead, by
//   `dateUpdated`: booked, moved or marked since.
//
// Notes and tasks have no such list: they come with each contact read
// (import/contact.ts), when something else changed for them.

// The most pages one list is read to, of a hundred each: past the
// sub-account's every contact, so it's only ever a guard against a list
// that never ends
const MAXIMUM_PAGES = 500

// The appointments' window, around now
const APPOINTMENTS_BEFORE = 7 * DAY
const APPOINTMENTS_AHEAD = 365 * DAY

/** The contacts something changed for, by their HighLevel IDs, and when. */
export type Changes = Map<string, number>

/**
 * The contacts something changed for in HighLevel since `from`, in
 * milliseconds, each with its latest change, from the lists above;
 * `calendars` are the HighLevel calendars to read the appointments of. A
 * list HighLevel can't be read for, as it's down, fails the whole; one it
 * refuses, like a calendar's, is logged and left out.
 */
export async function changedSince(
    highlevel: HighLevel,
    { from, now, calendars }: { from: number; now: number; calendars: string[] }
): AsyncOperationResult<Changes, HighLevelFailure> {
    const changes: Changes = new Map()
    const changed = (id: string | null | undefined, at: Date | null) => {
        if (id === null || id === undefined || at === null) {
            return
        }
        const moment = at.getTime()
        if (moment >= from) {
            changes.set(id, Math.max(changes.get(id) ?? 0, moment))
        }
    }

    // Contacts, the last changed first
    const contacts = await untilOlder(
        from,
        (after: Parameters<HighLevel["contacts"]>[0]) =>
            highlevel.contacts(after, "updated"),
        (page) => page.contacts,
        (contact) => dateOf(contact.dateUpdated ?? contact.dateAdded)
    )
    if (!contacts.ok) {
        return contacts
    }
    for (const contact of contacts.data) {
        changed(contact.id, dateOf(contact.dateUpdated ?? contact.dateAdded))
    }

    // Conversations, the latest message's first
    const conversations = await untilOlder(
        from,
        (after: number | null) => highlevel.activeConversations(after),
        (page) => page.conversations,
        (conversation) => dateOf(conversation.lastMessageDate)
    )
    if (!conversations.ok) {
        return conversations
    }
    for (const conversation of conversations.data) {
        changed(conversation.contactId, dateOf(conversation.lastMessageDate))
    }

    // Each calendar's appointments, by when each last changed
    for (const calendar of calendars) {
        const events = await highlevel.events(
            calendar,
            now - APPOINTMENTS_BEFORE,
            now + APPOINTMENTS_AHEAD
        )
        if (!events.ok && events.error.reason === "unavailable") {
            return events
        } else if (!events.ok) {
            console.warn(
                "A HighLevel calendar's appointments couldn't be read",
                {
                    calendar,
                    reason: events.error.reason,
                    message: events.error.message
                }
            )
        } else {
            for (const appointment of events.data) {
                changed(
                    appointment.contactId,
                    dateOf(appointment.dateUpdated ?? appointment.dateAdded)
                )
            }
        }
    }
    return { ok: true, data: changes }
}

// A list's rows from the latest down to the first older than `from`, a page
// at a time: the page each `read` answers, its rows, and each row's moment.
// A row without one is kept, since nothing says it's older
async function untilOlder<Page extends { next: Cursor | null }, Row, Cursor>(
    from: number,
    read: (
        after: Cursor | null
    ) => AsyncOperationResult<Page, HighLevelFailure>,
    rowsOf: (page: Page) => Row[],
    momentOf: (row: Row) => Date | null
): AsyncOperationResult<Row[], HighLevelFailure> {
    const rows: Row[] = []
    let after: Cursor | null = null
    for (let page = 0; page < MAXIMUM_PAGES; page += 1) {
        const listed = await read(after)
        if (!listed.ok) {
            return listed
        }
        const listed_rows = rowsOf(listed.data)
        rows.push(...listed_rows)
        const reached = listed_rows.some(
            (row) => (momentOf(row)?.getTime() ?? from) < from
        )
        after = listed.data.next
        if (reached || after === null) {
            return { ok: true, data: rows }
        }
    }
    console.warn("A HighLevel list ran past the pages a read takes", {
        pages: MAXIMUM_PAGES
    })
    return { ok: true, data: rows }
}
