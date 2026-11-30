import { asc, desc, eq } from "drizzle-orm"
import type { Database } from "@/database"
import {
    email_addresses,
    email_messages,
    email_participants
} from "@/database/schema"
import type { EmailParticipantRole } from "@/utilities/contacts"
import { dateOf, type HighLevelEmail, type HighLevelMessage } from "../records"
import { cleanEmail, keepAddress } from "./contacts"
import type { ImportContext, ImportCounts } from "./context"
import { findExternalRecord, keepExternalRecord } from "./external"
import { attachmentsOf } from "./messages"
import { textOfHtml } from "./text"

// A HighLevel email thread, the conversation's one message that names its
// emails, oldest first (`meta.email.messageIds`), as the emails it holds,
// each a row of `email_messages` with its addresses and its files' links,
// its text in `body` and its HTML in the record kept beside it
// (`external_ids.data`). HighLevel keeps
// every email's Message-ID to itself, so each gets one made from its
// HighLevel ID, and the thread becomes a reply chain like any other: each
// email answers the one HighLevel says it does (`replyToMessageId`, on a
// reply the team sent from HighLevel), or else the one before it in the
// thread, and every email shares the first one's as its `thread_root`.

/**
 * The Message-ID an imported email is given: its HighLevel ID, under a
 * domain that can't be real (`.invalid` is reserved), so it's the same on
 * every run and never anyone's real one.
 */
export function madeMessageId(highlevel_email_id: string) {
    return `<${highlevel_email_id}@highlevel.invalid>`
}

/**
 * Where each of a thread's emails sits in it, by HighLevel's IDs, in the
 * thread's order: the email it answers and the ones before that, oldest
 * first, as an email's References list them.
 */
export function threadOf(
    ids: string[],
    reply_to: Map<string, string | null>
): Map<string, { parent: string | null; references: string[] }> {
    const placed = new Map<
        string,
        { parent: string | null; references: string[] }
    >()
    for (const [at, id] of ids.entries()) {
        const named = reply_to.get(id) ?? null
        // The one HighLevel names, when it's an earlier one in the thread,
        // or else the one before it
        const parent =
            named !== null && ids.indexOf(named) >= 0 && ids.indexOf(named) < at
                ? named
                : at === 0
                  ? null
                  : (ids[at - 1] ?? null)
        const above = parent === null ? undefined : placed.get(parent)
        placed.set(id, {
            parent,
            references:
                parent === null ? [] : [...(above?.references ?? []), parent]
        })
    }
    return placed
}

/** Brings in every email of a HighLevel thread, oldest first, and counts them. */
export async function keepEmailThread(
    context: ImportContext,
    contact_id: string,
    thread: HighLevelMessage,
    counts: ImportCounts
) {
    const ids = thread.meta?.email?.messageIds ?? []
    if (ids.length === 0) {
        counts.skipped += 1
        return
    }
    const emails: HighLevelEmail[] = []
    for (const id of ids) {
        const read = await context.highlevel.email(id)
        if (read.ok) {
            emails.push(read.data)
        } else {
            console.warn("A HighLevel email couldn't be read", {
                contact_id,
                reason: read.error.reason
            })
            counts.failed += 1
        }
    }
    const placed = threadOf(
        ids,
        new Map(
            emails.map((email) => [email.id, email.replyToMessageId ?? null])
        )
    )
    const [first] = ids
    const thread_root = first === undefined ? null : madeMessageId(first)
    for (const email of emails) {
        const place = placed.get(email.id)
        const kept = await keepEmail(context, contact_id, email, {
            header_message_id: madeMessageId(email.id),
            in_reply_to:
                place?.parent === null || place?.parent === undefined
                    ? null
                    : madeMessageId(place.parent),
            reference_ids: (place?.references ?? []).map(madeMessageId),
            thread_root
        })
        if (kept === null) {
            counts.failed += 1
        } else {
            counts.emails += 1
        }
    }
}

type Threading = {
    header_message_id: string
    in_reply_to: string | null
    reference_ids: string[]
    thread_root: string | null
}

// One email, with its addresses and its files' links. Null when it has no
// address of the contact's to be on
async function keepEmail(
    context: ImportContext,
    contact_id: string,
    email: HighLevelEmail,
    threading: Threading
): Promise<{ id: string } | null> {
    const { database } = context
    const inbound = email.direction === "inbound"
    const from = addressOf(email.from)
    const to = listOf(email.to).map(addressOf)
    const address = inbound ? from?.address : to[0]?.address
    const theirs = address ?? (await primaryEmailOf(database, contact_id))
    if (theirs === null || theirs === undefined) {
        console.warn("A HighLevel email had no address of the contact's", {
            contact_id
        })
        return null
    }
    const html = email.body ?? ""
    const fields = {
        contact_id,
        address: theirs,
        direction: inbound ? ("inbound" as const) : ("outbound" as const),
        subject: email.subject?.trim() || null,
        body: textOfHtml(html),
        status: emailStatus(email),
        sent_by:
            inbound || email.userId === null || email.userId === undefined
                ? null
                : (context.team[email.userId] ?? null),
        sent_at: dateOf(email.dateAdded) ?? new Date(),
        ...threading
    }
    const found = await findExternalRecord(database, {
        table: "email_messages",
        external_id: email.id
    })
    let id: string
    if (found === null) {
        const [made] = await database
            .insert(email_messages)
            .values({
                ...fields,
                attachments: attachmentsOf(email.attachments)
            })
            .returning({ id: email_messages.id })
        if (made === undefined) {
            throw new Error("The email's insert answered no row")
        }
        id = made.id
    } else {
        id = found.record_id
        // An email isn't edited here: only how it went, and where it sits
        // in its thread, which a reply HighLevel had to place later moves
        await database
            .update(email_messages)
            .set({ status: fields.status, ...threading })
            .where(eq(email_messages.id, id))
    }
    await keepParticipants(database, contact_id, theirs, id, [
        ...(from === null ? [] : [{ ...from, role: "from" as const }]),
        ...to.flatMap((one) =>
            one === null ? [] : [{ ...one, role: "to" as const }]
        ),
        ...listOf(email.cc).flatMap((value) => {
            const one = addressOf(value)
            return one === null ? [] : [{ ...one, role: "cc" as const }]
        }),
        ...listOf(email.bcc).flatMap((value) => {
            const one = addressOf(value)
            return one === null ? [] : [{ ...one, role: "bcc" as const }]
        })
    ])
    // HighLevel's email whole, its HTML among it
    await keepExternalRecord(database, {
        table: "email_messages",
        external_id: email.id,
        record_id: id,
        data: email
    })
    return { id }
}

// Every address on the email, by what it is to it: the contact's own made
// theirs, anyone else's kept as no one's until it's someone's
async function keepParticipants(
    database: Database,
    contact_id: string,
    theirs: string,
    email_message_id: string,
    participants: {
        address: string
        name: string | null
        role: EmailParticipantRole
    }[]
) {
    for (const participant of participants) {
        const email_address_id =
            participant.address === theirs
                ? await keepAddress(database, contact_id, "email", theirs)
                : await strangersAddress(database, participant.address)
        if (email_address_id === null) {
            continue
        }
        await database
            .insert(email_participants)
            .values({
                email_message_id,
                email_address_id,
                role: participant.role,
                display_name: participant.name
            })
            .onConflictDoNothing()
    }
}

// An address that isn't the contact's: whoever's it already is, or a new
// one that's no one's, like the business's own sending address
async function strangersAddress(database: Database, address: string) {
    const [row] = await database
        .select({ id: email_addresses.id })
        .from(email_addresses)
        .where(eq(email_addresses.address, address))
    if (row !== undefined) {
        return row.id
    }
    const [made] = await database
        .insert(email_addresses)
        .values({ address })
        .onConflictDoNothing()
        .returning({ id: email_addresses.id })
    return made?.id ?? null
}

// The contact's address to use first, for an email that names none of theirs
async function primaryEmailOf(database: Database, contact_id: string) {
    const [row] = await database
        .select({ address: email_addresses.address })
        .from(email_addresses)
        .where(eq(email_addresses.contact_id, contact_id))
        .orderBy(
            desc(email_addresses.is_primary),
            asc(email_addresses.created_at)
        )
    return row?.address ?? null
}

/** How an email went, as the app says it. */
export function emailStatus(email: HighLevelEmail) {
    if (email.direction === "inbound") {
        return "received" as const
    }
    const status = email.status?.toLowerCase() ?? ""
    if (
        ["failed", "bounced", "rejected", "complained", "undelivered"].includes(
            status
        )
    ) {
        return "failed" as const
    } else if (["pending", "queued", "scheduled"].includes(status)) {
        return "waiting" as const
    } else {
        return "sent" as const
    }
}

/** An address as a header writes it, `Name <address>` or bare, cleaned. */
export function addressOf(value: string | null | undefined) {
    if (value === null || value === undefined) {
        return null
    }
    const angled = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value)
    const name = angled?.[1]?.trim() || null
    const address = cleanEmail(angled?.[2] ?? value)
    return address === null ? null : { address, name }
}

// A header that's a list or one address, as a list
function listOf(value: string[] | string | null | undefined) {
    if (value === null || value === undefined) {
        return []
    } else if (Array.isArray(value)) {
        return value
    } else {
        return value.split(",")
    }
}
