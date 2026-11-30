import { and, asc, eq } from "drizzle-orm"
import type { Database } from "@/database"
import {
    notes,
    phone_calls,
    phone_messages,
    phone_numbers,
    social_messages,
    social_profiles
} from "@/database/schema"
import type {
    MessageStatus,
    PhoneCallOutcome,
    PhoneMessageService,
    SocialPlatform
} from "@/utilities/contacts"
import type {
    MessageAttachment,
    TranscriptLine
} from "@/utilities/schemas/messages"
import { kindOf } from "../message-types"
import {
    dateOf,
    type HighLevelMessage,
    type HighLevelSentence
} from "../records"
import { cleanPhone, keepAddress } from "./contacts"
import type { ImportContext, ImportCounts } from "./context"
import { findExternalRecord, keepExternalRecord } from "./external"
import { textOfNote } from "./text"

// One HighLevel message as the row of its kind: a text on the contact's
// phone number (`phone_messages`), a direct message on their profile
// (`social_messages`), a call (`phone_calls`), with its transcript and
// where its recording is, or an internal comment, as one of the team's
// notes. An email thread is emails.ts's. Each row keeps HighLevel's
// message beside it, so a run again finds it rather than adding it twice,
// and a message's files are kept as their links (`attachments`).

/**
 * Brings one message in as the row of its kind, and counts what it
 * brought. An email thread is left to the caller (emails.ts), which reads
 * each of its emails.
 */
export async function keepMessage(
    context: ImportContext,
    contact_id: string,
    message: HighLevelMessage,
    counts: ImportCounts
) {
    const kind = kindOf(message.messageType)
    if (kind === null) {
        counts.skipped += 1
        return
    } else if (kind.kind === "text") {
        const kept = await keepText(context, contact_id, message, kind.service)
        if (kept === null) {
            counts.failed += 1
        } else {
            counts.texts += 1
        }
    } else if (kind.kind === "direct_message") {
        await keepDirectMessage(context, contact_id, message, kind.platform)
        counts.direct_messages += 1
    } else if (kind.kind === "call") {
        const kept = await keepCall(context, contact_id, message)
        if (kept === null) {
            counts.failed += 1
        } else {
            counts.calls += 1
        }
    } else if (kind.kind === "internal_comment") {
        await keepComment(context, contact_id, message)
        counts.notes += 1
    }
}

// A text, on the contact's number it went to or came from. Null when
// there's no number for it
async function keepText(
    context: ImportContext,
    contact_id: string,
    message: HighLevelMessage,
    service: PhoneMessageService
) {
    const { database } = context
    const inbound = message.direction === "inbound"
    const phone_number_id = await numberFor(
        database,
        contact_id,
        inbound ? message.from : message.to
    )
    if (phone_number_id === null) {
        console.warn("A HighLevel text had no number to keep it on", {
            contact_id,
            message_id: message.id
        })
        return null
    }
    const found = await findExternalRecord(database, {
        table: "phone_messages",
        external_id: message.id
    })
    const attachments = attachmentsOf(message.attachments)
    const fields = {
        service:
            service === "sms" && attachments.length > 0
                ? ("mms" as const)
                : service,
        direction: inbound ? ("inbound" as const) : ("outbound" as const),
        body: message.body ?? "",
        status: messageStatus(message),
        sent_by: inbound ? null : teamMember(context, message.userId),
        provider_id: providerIdOf(message),
        sent_at: dateOf(message.dateAdded) ?? new Date()
    }
    let id: string
    if (found === null) {
        const [made] = await database
            .insert(phone_messages)
            .values({ ...fields, attachments, phone_number_id })
            .returning({ id: phone_messages.id })
        if (made === undefined) {
            throw new Error("The text's insert answered no row")
        }
        id = made.id
    } else {
        id = found.record_id
        // A message isn't edited here: only how it went changes
        await database
            .update(phone_messages)
            .set({ status: fields.status })
            .where(eq(phone_messages.id, id))
    }
    await keepExternalRecord(database, {
        table: "phone_messages",
        external_id: message.id,
        record_id: id,
        data: message
    })
    return { id }
}

// A direct message, on the contact's profile on its platform
async function keepDirectMessage(
    context: ImportContext,
    contact_id: string,
    message: HighLevelMessage,
    platform: SocialPlatform
) {
    const { database } = context
    const inbound = message.direction === "inbound"
    const social_profile_id = await profileFor(
        database,
        contact_id,
        platform,
        inbound ? message.from : null
    )
    const found = await findExternalRecord(database, {
        table: "social_messages",
        external_id: message.id
    })
    const fields = {
        direction: inbound ? ("inbound" as const) : ("outbound" as const),
        body: message.body ?? "",
        status: messageStatus(message),
        sent_by: inbound ? null : teamMember(context, message.userId),
        sent_at: dateOf(message.dateAdded) ?? new Date()
    }
    let id: string
    if (found === null) {
        const [made] = await database
            .insert(social_messages)
            .values({
                ...fields,
                attachments: attachmentsOf(message.attachments),
                social_profile_id
            })
            .returning({ id: social_messages.id })
        if (made === undefined) {
            throw new Error("The direct message's insert answered no row")
        }
        id = made.id
    } else {
        id = found.record_id
        await database
            .update(social_messages)
            .set({ status: fields.status })
            .where(eq(social_messages.id, id))
    }
    await keepExternalRecord(database, {
        table: "social_messages",
        external_id: message.id,
        record_id: id,
        data: message
    })
}

// A call, with its transcript when HighLevel has one, and where its
// recording is. Null when there's no number for it
async function keepCall(
    context: ImportContext,
    contact_id: string,
    message: HighLevelMessage
) {
    const { database, highlevel } = context
    const inbound = message.direction === "inbound"
    const phone_number_id = await numberFor(
        database,
        contact_id,
        inbound ? message.from : message.to
    )
    if (phone_number_id === null) {
        console.warn("A HighLevel call had no number to keep it on", {
            contact_id,
            message_id: message.id
        })
        return null
    }
    const found = await findExternalRecord(database, {
        table: "phone_calls",
        external_id: message.id
    })
    const outcome = callOutcome(message)
    const duration_seconds = durationOf(message)
    // Only a call someone spoke on can have a recording or a transcript, and
    // HighLevel answers every other's with a refusal that costs a call
    const spoken =
        duration_seconds > 0 &&
        (outcome === "answered" || outcome === "voicemail")

    let id: string
    if (found === null) {
        const sentences = spoken ? await highlevel.transcript(message.id) : null
        const [made] = await database
            .insert(phone_calls)
            .values({
                phone_number_id,
                direction: inbound ? "inbound" : "outbound",
                outcome,
                duration_seconds,
                transcript_lines:
                    sentences?.ok === true && sentences.data !== null
                        ? transcriptOf(sentences.data)
                        : null,
                // HighLevel never lists a call's recording on the call: it
                // serves it at an address of its own, read with the token,
                // a WAV, for a call someone spoke on while recording was on,
                // and answers a 422 for one without
                recording_url: spoken
                    ? highlevel.recordingAddress(message.id)
                    : null,
                answered_by: teamMember(context, message.userId),
                provider_id: providerIdOf(message),
                started_at: dateOf(message.dateAdded) ?? new Date()
            })
            .returning({ id: phone_calls.id })
        if (made === undefined) {
            throw new Error("The call's insert answered no row")
        }
        id = made.id
    } else {
        id = found.record_id
    }
    await keepExternalRecord(database, {
        table: "phone_calls",
        external_id: message.id,
        record_id: id,
        data: message
    })
    return { id }
}

// An internal comment, as one of the team's notes on the contact
async function keepComment(
    context: ImportContext,
    contact_id: string,
    message: HighLevelMessage
) {
    const { database } = context
    const found = await findExternalRecord(database, {
        table: "notes",
        external_id: message.id
    })
    const body = textOfNote(message.body)
    let id: string
    if (found === null) {
        const at = dateOf(message.dateAdded) ?? new Date()
        const [made] = await database
            .insert(notes)
            .values({
                body: body === "" ? "(an empty comment)" : body,
                created_by: teamMember(context, message.userId),
                contact_id,
                created_at: at,
                updated_at: at
            })
            .returning({ id: notes.id })
        if (made === undefined) {
            throw new Error("The comment's insert answered no row")
        }
        id = made.id
    } else {
        id = found.record_id
    }
    await keepExternalRecord(database, {
        table: "notes",
        external_id: message.id,
        record_id: id,
        data: message
    })
}

/** HighLevel's transcript as lines: its sentences, each side's turns. */
export function transcriptOf(sentences: HighLevelSentence[]): TranscriptLine[] {
    return sentences.flatMap((sentence) => {
        const content = spoken(sentence.transcript)
        if (content === "") {
            return []
        }
        return [
            {
                speaker: sentence.mediaChannel === 2 ? "team" : "contact",
                content,
                start: sentence.startTime,
                end: sentence.endTime
            }
        ]
    })
}

// What a sentence says, without the recognizer's marks: a hesitation
// (`[hes]`) kept as a trailing off, a sound that isn't speech (`[noise]`)
// and a word it couldn't make out (`<unk>`) left out
function spoken(transcript: string) {
    return transcript
        .replace(/\s*\[hes\]\s*/gi, "… ")
        .replace(/\[[a-z]+\]|<unk>/gi, "")
        .replace(/\s+([.,!?])/g, "$1")
        .replace(/\s+/g, " ")
        .trim()
}

/** How a text or a direct message went, as the app says it. */
export function messageStatus(message: HighLevelMessage): MessageStatus {
    if (message.direction === "inbound") {
        return "received"
    }
    const status = message.status?.toLowerCase() ?? ""
    if (status === "delivered") {
        return "delivered"
    } else if (status === "read") {
        return "read"
    } else if (["failed", "undelivered", "error"].includes(status)) {
        return "failed"
    } else if (["pending", "queued", "scheduled"].includes(status)) {
        return "queued"
    } else {
        return "sent"
    }
}

/** How a call ended, from what HighLevel says of it. */
export function callOutcome(message: HighLevelMessage): PhoneCallOutcome {
    if (message.messageType === "TYPE_CAMPAIGN_VOICEMAIL") {
        return "voicemail"
    }
    const status = (
        message.status ??
        message.meta?.call?.status ??
        ""
    ).toLowerCase()
    if (status === "completed" || status === "answered") {
        return "answered"
    } else if (status === "voicemail") {
        return "voicemail"
    } else if (status === "busy") {
        return "busy"
    } else if (status === "failed") {
        return "failed"
    } else {
        // no-answer, canceled, and the ones still ringing when it was read
        return "missed"
    }
}

// How long a call lasted, in whole seconds, 0 when HighLevel doesn't say
function durationOf(message: HighLevelMessage) {
    const duration = Number(message.meta?.call?.duration ?? 0)
    return Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0
}

// The provider's own ID for a text or a call, like Twilio's, which
// HighLevel calls its `altId`
function providerIdOf(message: HighLevelMessage) {
    const alternate = message.altId
    return typeof alternate === "string" && alternate !== "" ? alternate : null
}

/**
 * A message's files, as the links HighLevel lists them by, each named for
 * the end of its address. They work only while the business has its
 * HighLevel account, and HighLevel's newer email attachments read only with
 * the token (`/files/d/<slug>`): copying them into the app's own bucket is
 * a step of its own (README.md, "What's left").
 */
export function attachmentsOf(
    links: unknown[] | null | undefined
): MessageAttachment[] {
    return (links ?? []).flatMap((link) => {
        const url =
            typeof link === "string"
                ? link
                : typeof link === "object" &&
                    link !== null &&
                    "url" in link &&
                    typeof link.url === "string"
                  ? link.url
                  : null
        if (url === null || url.trim() === "") {
            return []
        }
        const end = url.split("?")[0]?.split("/").at(-1) ?? ""
        let name = end
        try {
            name = decodeURIComponent(end)
        } catch (error) {
            console.debug("A file's link wasn't encoded as one", { error })
        }
        return [{ name: name || "file", type: null, url: url.trim() }]
    })
}

/** The team member a HighLevel user is, or null for no one on the team. */
export function teamMember(
    context: ImportContext,
    user_id: string | null | undefined
) {
    if (user_id === null || user_id === undefined) {
        return null
    } else {
        return context.team[user_id] ?? null
    }
}

// The row of the contact's number a text or a call was with: the number it
// names, made theirs if it's no one's yet, or else their number to use
// first. Null when there's neither
async function numberFor(
    database: Database,
    contact_id: string,
    named: string | null | undefined
) {
    const number =
        named === null || named === undefined ? null : cleanPhone(named)
    if (number !== null) {
        const kept = await keepAddress(database, contact_id, "phone", number)
        if (kept !== null) {
            return kept
        }
        // Another contact's: what was said through it is theirs
        const [owned] = await database
            .select({ id: phone_numbers.id })
            .from(phone_numbers)
            .where(eq(phone_numbers.number, number))
        if (owned !== undefined) {
            return owned.id
        }
    }
    const [theirs] = await database
        .select({ id: phone_numbers.id })
        .from(phone_numbers)
        .where(eq(phone_numbers.contact_id, contact_id))
        .orderBy(asc(phone_numbers.created_at))
    return theirs?.id ?? null
}

// The contact's profile on a platform: theirs already, or one made for the
// messages, with the sender's name as its handle when it reads as one and
// no one else has it, and none otherwise, since HighLevel names who wrote
// but never their handle
async function profileFor(
    database: Database,
    contact_id: string,
    platform: SocialPlatform,
    sender: string | null | undefined
) {
    const [theirs] = await database
        .select({ id: social_profiles.id })
        .from(social_profiles)
        .where(
            and(
                eq(social_profiles.contact_id, contact_id),
                eq(social_profiles.platform, platform)
            )
        )
        .orderBy(asc(social_profiles.created_at))
    if (theirs !== undefined) {
        return theirs.id
    }
    const handle =
        sender !== null &&
        sender !== undefined &&
        /^[A-Za-z0-9._]{1,30}$/.test(sender.trim())
            ? sender.trim()
            : null
    const [taken] =
        handle === null
            ? [undefined]
            : await database
                  .select({ id: social_profiles.id })
                  .from(social_profiles)
                  .where(
                      and(
                          eq(social_profiles.platform, platform),
                          eq(social_profiles.handle, handle)
                      )
                  )
    const [made] = await database
        .insert(social_profiles)
        .values({
            contact_id,
            platform,
            handle: taken === undefined ? handle : null
        })
        .returning({ id: social_profiles.id })
    if (made === undefined) {
        throw new Error("The profile's insert answered no row")
    }
    return made.id
}
