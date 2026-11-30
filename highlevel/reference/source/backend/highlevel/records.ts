import { z } from "zod"

// HighLevel's records, as its API sends them, each checked with zod as it
// comes in (client.ts), leniently: HighLevel's data is messy (numbers where
// strings belong, fields that come and go, dates as ISO strings on most
// endpoints and milliseconds on some), and one odd row mustn't stop an
// import. Each schema keeps every field HighLevel sent (`z.looseObject`),
// since the import keeps the whole record beside the row it made
// (`external_ids.data`), and names only the fields the import reads.
// Shapes and quirks checked against real sub-accounts by Superforge's own
// imports.

/** A date as HighLevel sends it: an ISO 8601 string, or milliseconds. */
export const highlevel_date = z.union([z.string(), z.number()]).nullish()

/** A HighLevel date as a Date, or null for a missing or garbled one. */
export function dateOf(value: string | number | null | undefined) {
    if (value === null || value === undefined || value === "") {
        return null
    }
    const at = new Date(typeof value === "number" ? value : value.trim())
    return Number.isNaN(at.getTime()) ? null : at
}

/** The sub-account: its name, time zone and country, for the dry run. */
export const highlevel_location = z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    timezone: z.string().nullish(),
    // Two letters, `US`
    country: z.string().nullish()
})
export type HighLevelLocation = z.output<typeof highlevel_location>

/** Someone on the sub-account's team. */
export const highlevel_user = z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    email: z.string().nullish(),
    deleted: z.boolean().nullish()
})
export type HighLevelUser = z.output<typeof highlevel_user>

/**
 * A custom field, which names the values contacts have for it: its label
 * (`name`), its key (`contact.lead_source`), its type (TEXT, RADIO,
 * CHECKBOX, …, and MONETORY, HighLevel's spelling), and a choice's
 * options, a list of labels or of objects with one, read only where it's a
 * list (import/fields.ts).
 */
export const highlevel_custom_field = z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    fieldKey: z.string().nullish(),
    dataType: z.string().nullish(),
    model: z.string().nullish(),
    picklistOptions: z.unknown().optional()
})
export type HighLevelCustomField = z.output<typeof highlevel_custom_field>

/** A contact, as the search and a read of one send them. */
export const highlevel_contact = z.looseObject({
    id: z.string(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
    email: z.string().nullish(),
    phone: z.string().nullish(),
    // Each a string, or an object naming one, depending on the endpoint
    additionalEmails: z.array(z.unknown()).nullish(),
    additionalPhones: z.array(z.unknown()).nullish(),
    tags: z.array(z.unknown()).nullish(),
    // Whether they've opted out of everything, and of each channel, keyed
    // by channel (`SMS`, `Email`, `Call`, `FB`, …), each with its status
    dnd: z.boolean().nullish(),
    dndSettings: z
        .record(
            z.string(),
            z.looseObject({ status: z.string().nullish() }).nullish()
        )
        .nullish(),
    // Each custom field's value: a string, a number, a list of a choice's
    // options, or, for a list of text boxes, an object of them
    customFields: z
        .array(z.looseObject({ id: z.string(), value: z.unknown() }))
        .nullish(),
    // Their own properties that come in as fields (import/fields.ts), each
    // as HighLevel sent it, which the import reads as its field's kind;
    // `assignedTo` is the HighLevel user they're with
    dateOfBirth: z.unknown().optional(),
    timezone: z.unknown().optional(),
    source: z.unknown().optional(),
    companyName: z.unknown().optional(),
    website: z.unknown().optional(),
    assignedTo: z.unknown().optional(),
    type: z.unknown().optional(),
    dateAdded: highlevel_date,
    dateUpdated: highlevel_date
})
export type HighLevelContact = z.output<typeof highlevel_contact>

/**
 * Where a page of the contact search ends: the last contact's sort value
 * and ID, which HighLevel hands back on each as `searchAfter`. Paging by it
 * rather than by number gets past the search's window of 10,000.
 */
export const contacts_after = z.tuple([z.number(), z.string()])
export type ContactsAfter = z.output<typeof contacts_after>

/** One of a contact's conversations: in practice, one a contact. */
export const highlevel_conversation = z.looseObject({
    id: z.string(),
    contactId: z.string().nullish(),
    // How many of its messages nobody has read in HighLevel's inbox
    unreadCount: z.number().nullish(),
    lastMessageDate: highlevel_date
})
export type HighLevelConversation = z.output<typeof highlevel_conversation>

/**
 * A message in a conversation: a text, a call, a direct message, an
 * internal comment, or an email thread, whose `meta.email.messageIds` are
 * its emails, oldest first, each read on its own (`highlevel_email`).
 */
export const highlevel_message = z.looseObject({
    id: z.string(),
    conversationId: z.string().nullish(),
    contactId: z.string().nullish(),
    // HighLevel's type: TYPE_SMS, TYPE_CALL, TYPE_EMAIL, …
    messageType: z.string().nullish(),
    direction: z.string().nullish(),
    // Delivery status (delivered, failed, …), or how a call went
    status: z.string().nullish(),
    body: z.string().nullish(),
    // Links to its files, never a call's recording, which HighLevel serves
    // at an address of its own (client.ts's `recordingAddress`)
    attachments: z.array(z.unknown()).nullish(),
    dateAdded: highlevel_date,
    // The HighLevel user who sent it, when one did
    userId: z.string().nullish(),
    // What sent it: app, workflow, campaign, bulk_actions or api
    source: z.string().nullish(),
    // The phone provider's own ID for a text or a call, like Twilio's
    altId: z.string().nullish(),
    // The numbers it went between; a direct message's sender's name
    from: z.string().nullish(),
    to: z.string().nullish(),
    meta: z
        .looseObject({
            call: z
                .looseObject({
                    duration: z.union([z.number(), z.string()]).nullish(),
                    status: z.string().nullish()
                })
                .nullish(),
            email: z
                .looseObject({ messageIds: z.array(z.string()).nullish() })
                .nullish()
        })
        .nullish()
})
export type HighLevelMessage = z.output<typeof highlevel_message>

/**
 * One email, read by its ID. No mail header comes with it: HighLevel keeps
 * its Message-ID to itself, and says only which of its threads it's in
 * (`threadId`, the thread's message) and, on a reply sent from HighLevel,
 * the email it answers (`replyToMessageId`).
 */
export const highlevel_email = z.looseObject({
    id: z.string(),
    threadId: z.string().nullish(),
    contactId: z.string().nullish(),
    direction: z.string().nullish(),
    // delivered, opened, clicked, failed, …, or null for one that came in
    status: z.string().nullish(),
    subject: z.string().nullish(),
    // Its HTML
    body: z.string().nullish(),
    // `Name <address>` or an address
    from: z.string().nullish(),
    to: z.union([z.array(z.string()), z.string()]).nullish(),
    cc: z.array(z.string()).nullish(),
    bcc: z.array(z.string()).nullish(),
    attachments: z.array(z.unknown()).nullish(),
    replyToMessageId: z.string().nullish(),
    userId: z.string().nullish(),
    source: z.string().nullish(),
    dateAdded: highlevel_date
})
export type HighLevelEmail = z.output<typeof highlevel_email>

/**
 * One sentence of a call's transcript. `mediaChannel` is the side that
 * said it, 1 the contact and 2 the team; the times are in seconds from the
 * recording's start, sent as strings ("17.62"), though HighLevel's docs say
 * milliseconds (as six real transcripts showed).
 */
export const highlevel_sentence = z.looseObject({
    mediaChannel: z.coerce.number(),
    sentenceIndex: z.coerce.number(),
    startTime: z.coerce.number(),
    endTime: z.coerce.number(),
    transcript: z.string()
})
export type HighLevelSentence = z.output<typeof highlevel_sentence>

/** A note the team keeps on a contact. */
export const highlevel_note = z.looseObject({
    id: z.string(),
    body: z.string().nullish(),
    // The note as plain text, when HighLevel's editor wrote HTML
    bodyText: z.string().nullish(),
    userId: z.string().nullish(),
    pinned: z.boolean().nullish(),
    dateAdded: highlevel_date
})
export type HighLevelNote = z.output<typeof highlevel_note>

/** Something the team has to do, about a contact. */
export const highlevel_task = z.looseObject({
    id: z.string().nullish(),
    _id: z.string().nullish(),
    title: z.string().nullish(),
    body: z.string().nullish(),
    assignedTo: z.string().nullish(),
    dueDate: highlevel_date,
    completed: z.boolean().nullish(),
    contactId: z.string().nullish(),
    dateAdded: highlevel_date,
    dateUpdated: highlevel_date
})
export type HighLevelTask = z.output<typeof highlevel_task>

/** A calendar, which its appointments are booked on. */
export const highlevel_calendar = z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    isActive: z.boolean().nullish(),
    slotDuration: z.number().nullish(),
    // `mins` or `hours`
    slotDurationUnit: z.string().nullish(),
    teamMembers: z
        .array(z.looseObject({ userId: z.string().nullish() }))
        .nullish()
})
export type HighLevelCalendar = z.output<typeof highlevel_calendar>

/** An appointment booked with a contact. */
export const highlevel_appointment = z.looseObject({
    id: z.string(),
    // Left out of one booked through another integration with no calendar
    calendarId: z.string().nullish(),
    contactId: z.string().nullish(),
    title: z.string().nullish(),
    // new, confirmed, showed, noshow, cancelled or invalid
    appointmentStatus: z.string().nullish(),
    assignedUserId: z.string().nullish(),
    notes: z.string().nullish(),
    // An address, or a link to a video call
    address: z.string().nullish(),
    startTime: highlevel_date,
    endTime: highlevel_date,
    dateAdded: highlevel_date,
    dateUpdated: highlevel_date,
    deleted: z.boolean().nullish()
})
export type HighLevelAppointment = z.output<typeof highlevel_appointment>
