// The contacts and everything kept about them, from Superforge's HighLevel
// kit (github.com/superforge-studio/starter-kits): Skylevel's tables, cut
// to what an import brings. One person a contact, each way to reach them a
// row of its own, every message through those ways a row of its kind, and
// beside each row that came from another platform its ID there and the
// record as it last sent it (`external_ids`). ./app.ts exports them. Imports
// here are relative, since drizzle-kit reads this file without the app's
// `@/` paths.
import { sql } from "drizzle-orm"
import {
    boolean,
    check,
    date,
    index,
    integer,
    jsonb,
    numeric,
    pgTable,
    primaryKey,
    text,
    unique,
    uniqueIndex,
    uuid
} from "drizzle-orm/pg-core"
import {
    APPOINTMENT_STATUSES,
    EMAIL_PARTICIPANT_ROLES,
    EMAIL_STATUSES,
    EXTERNAL_ID_TABLES,
    FIELD_KINDS,
    FIELD_NAME_PATTERN,
    FIELD_RECORD_TABLES,
    MESSAGE_DIRECTIONS,
    MESSAGE_STATUSES,
    PHONE_CALL_OUTCOMES,
    PHONE_MESSAGE_SERVICES,
    SOCIAL_PLATFORMS,
    SOURCE_PATTERN
} from "../../utilities/contacts"
import { id, oneOf, textList, timestamp } from "../columns"
import { users } from "./foundation"

// One person the business can reach: by email, a call, a text or a direct
// message. Two people are two contacts, even in one household. Whatever
// the business builds on them (bookings, jobs, deals) points at
// `contacts.id`.
export const contacts = pgTable(
    "contacts",
    {
        id: id(),
        // As much of their name as is known: a missed call may leave neither
        first_name: text(),
        last_name: text(),
        // The team's own words for them, to find and sort them by
        tags: textList(),
        // Who on the team they're with
        assigned_to: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        // When they opted out of the business's emails: one opt-out covers
        // every address of theirs. Null while they're subscribed.
        unsubscribed_at: timestamp(),
        created_at: timestamp().notNull().defaultNow(),
        updated_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("contacts_created_at_index").on(table.created_at),
        index("contacts_assigned_to_index").on(table.assigned_to),
        index("contacts_tags_index").using("gin", table.tags)
    ]
)

// Each way to reach someone is a row of the table for its kind. An address
// is one person's at most, so a message from it always lands on one
// contact, and it can be no one's yet, like a stranger's on an email. The
// first of each kind is the one to use first (`is_primary`).

// An email address
export const email_addresses = pgTable(
    "email_addresses",
    {
        id: id(),
        // Whose it is, or null for no one's yet
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        // Trimmed and lowercased as it comes in
        address: text().notNull().unique(),
        // What it is to them: "Work", "Home"
        label: text(),
        is_primary: boolean().notNull().default(false),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("email_addresses_contact_id_index").on(table.contact_id),
        uniqueIndex("email_addresses_primary_index")
            .on(table.contact_id)
            .where(sql`${table.is_primary}`)
    ]
)

// A phone number
export const phone_numbers = pgTable(
    "phone_numbers",
    {
        id: id(),
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        // In E.164, `+14155550143`, however it was typed
        number: text().notNull().unique(),
        label: text(),
        is_primary: boolean().notNull().default(false),
        // When they replied STOP: no texts until they reply START
        texts_opted_out_at: timestamp(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("phone_numbers_contact_id_index").on(table.contact_id),
        uniqueIndex("phone_numbers_primary_index")
            .on(table.contact_id)
            .where(sql`${table.is_primary}`)
    ]
)

// A profile on a social platform, one table for them all
export const social_profiles = pgTable(
    "social_profiles",
    {
        id: id(),
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        platform: text({ enum: SOCIAL_PLATFORMS }).notNull(),
        // Without its `@`, or null for a profile known only by the messages
        // it sent, as HighLevel names who wrote but never their handle
        handle: text(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf(
            "social_profiles_platform_check",
            table.platform,
            SOCIAL_PLATFORMS
        ),
        unique("social_profiles_platform_handle_unique").on(
            table.platform,
            table.handle
        ),
        index("social_profiles_contact_id_index").on(table.contact_id)
    ]
)

// Every email between the business and a contact, either way, one row
// each, with its addresses (`email_participants`) and its place in its
// thread, so a thread is one lookup (`thread_root`). Its HTML stays in the
// record kept beside it (`external_ids.data`); `body` is its text.
export const email_messages = pgTable(
    "email_messages",
    {
        id: id(),
        // The contact it went to or came from
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        // The contact's address it went to or came from, as it was then
        address: text().notNull(),
        direction: text({ enum: MESSAGE_DIRECTIONS }).notNull(),
        subject: text(),
        // As plain text, without the history a reply quotes
        body: text(),
        status: text({ enum: EMAIL_STATUSES }).notNull(),
        // Who on the team sent it; null for a workflow's, or one that came in
        sent_by: uuid().references(() => users.id, { onDelete: "set null" }),
        // Its Message-ID, the one it answers, and the chain above it,
        // oldest first, so a reply threads in mail apps
        header_message_id: text(),
        in_reply_to: text(),
        reference_ids: textList(),
        // The Message-ID of its thread's first email, which every email in
        // the thread shares
        thread_root: text(),
        // Its files, by their links (utilities/schemas/messages.ts)
        attachments: jsonb().notNull().default(sql`'[]'::jsonb`),
        // When it went out or came in
        sent_at: timestamp().notNull(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf("email_messages_status_check", table.status, EMAIL_STATUSES),
        oneOf(
            "email_messages_direction_check",
            table.direction,
            MESSAGE_DIRECTIONS
        ),
        index("email_messages_contact_id_index").on(
            table.contact_id,
            table.sent_at
        ),
        index("email_messages_sent_by_index").on(table.sent_by),
        index("email_messages_thread_root_index").on(table.thread_root),
        index("email_messages_header_message_id_index").on(
            table.header_message_id
        )
    ]
)

// Every address on an email, by what it is to it
export const email_participants = pgTable(
    "email_participants",
    {
        email_message_id: uuid()
            .notNull()
            .references(() => email_messages.id, { onDelete: "cascade" }),
        email_address_id: uuid()
            .notNull()
            .references(() => email_addresses.id, { onDelete: "cascade" }),
        role: text({ enum: EMAIL_PARTICIPANT_ROLES }).notNull(),
        // The name its header gave, as it was then
        display_name: text()
    },
    (table) => [
        primaryKey({
            columns: [
                table.email_message_id,
                table.email_address_id,
                table.role
            ]
        }),
        oneOf(
            "email_participants_role_check",
            table.role,
            EMAIL_PARTICIPANT_ROLES
        ),
        index("email_participants_email_address_id_index").on(
            table.email_address_id
        )
    ]
)

// A message to or from a phone number: a text, one with a picture, RCS or
// WhatsApp
export const phone_messages = pgTable(
    "phone_messages",
    {
        id: id(),
        phone_number_id: uuid()
            .notNull()
            .references(() => phone_numbers.id, { onDelete: "cascade" }),
        service: text({ enum: PHONE_MESSAGE_SERVICES }).notNull(),
        direction: text({ enum: MESSAGE_DIRECTIONS }).notNull(),
        body: text().notNull(),
        status: text({ enum: MESSAGE_STATUSES }).notNull(),
        sent_by: uuid().references(() => users.id, { onDelete: "set null" }),
        attachments: jsonb().notNull().default(sql`'[]'::jsonb`),
        // The phone provider's own ID for it, like Twilio's
        provider_id: text(),
        sent_at: timestamp().notNull()
    },
    (table) => [
        oneOf(
            "phone_messages_service_check",
            table.service,
            PHONE_MESSAGE_SERVICES
        ),
        oneOf(
            "phone_messages_direction_check",
            table.direction,
            MESSAGE_DIRECTIONS
        ),
        oneOf("phone_messages_status_check", table.status, MESSAGE_STATUSES),
        index("phone_messages_phone_number_id_index").on(
            table.phone_number_id,
            table.sent_at
        ),
        index("phone_messages_sent_by_index").on(table.sent_by)
    ]
)

// A call to or from a phone number. A voicemail is a call that ended in one.
export const phone_calls = pgTable(
    "phone_calls",
    {
        id: id(),
        phone_number_id: uuid()
            .notNull()
            .references(() => phone_numbers.id, { onDelete: "cascade" }),
        direction: text({ enum: MESSAGE_DIRECTIONS }).notNull(),
        outcome: text({ enum: PHONE_CALL_OUTCOMES }).notNull(),
        duration_seconds: integer().notNull().default(0),
        // What was said, a line at a time, with who said it and when
        // (utilities/schemas/messages.ts's `transcript_lines`)
        transcript_lines: jsonb(),
        // Where its recording is: the phone provider's address, which may
        // need its credential, like HighLevel's
        recording_url: text(),
        // Who on the team took or made it
        answered_by: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        provider_id: text(),
        started_at: timestamp().notNull()
    },
    (table) => [
        oneOf(
            "phone_calls_direction_check",
            table.direction,
            MESSAGE_DIRECTIONS
        ),
        oneOf("phone_calls_outcome_check", table.outcome, PHONE_CALL_OUTCOMES),
        check(
            "phone_calls_duration_check",
            sql`${table.duration_seconds} >= 0`
        ),
        index("phone_calls_phone_number_id_index").on(
            table.phone_number_id,
            table.started_at
        ),
        index("phone_calls_answered_by_index").on(table.answered_by)
    ]
)

// A direct message to or from a social profile
export const social_messages = pgTable(
    "social_messages",
    {
        id: id(),
        social_profile_id: uuid()
            .notNull()
            .references(() => social_profiles.id, { onDelete: "cascade" }),
        direction: text({ enum: MESSAGE_DIRECTIONS }).notNull(),
        body: text().notNull(),
        status: text({ enum: MESSAGE_STATUSES }).notNull(),
        sent_by: uuid().references(() => users.id, { onDelete: "set null" }),
        attachments: jsonb().notNull().default(sql`'[]'::jsonb`),
        sent_at: timestamp().notNull()
    },
    (table) => [
        oneOf(
            "social_messages_direction_check",
            table.direction,
            MESSAGE_DIRECTIONS
        ),
        oneOf("social_messages_status_check", table.status, MESSAGE_STATUSES),
        index("social_messages_social_profile_id_index").on(
            table.social_profile_id,
            table.sent_at
        ),
        index("social_messages_sent_by_index").on(table.sent_by)
    ]
)

// What can be booked, and whose time it takes: "Service visits"
export const calendars = pgTable(
    "calendars",
    {
        id: id(),
        name: text().notNull(),
        // Whose calendar it is, or null for the team's
        assigned_to: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        // How long a booking on it takes
        duration_minutes: integer().notNull().default(60),
        created_at: timestamp().notNull().defaultNow(),
        // No longer bookable since then; its appointments stay
        archived_at: timestamp()
    },
    (table) => [
        check("calendars_duration_check", sql`${table.duration_minutes} > 0`),
        index("calendars_assigned_to_index").on(table.assigned_to)
    ]
)

// A time booked with a contact: a visit, a call, a meeting
export const appointments = pgTable(
    "appointments",
    {
        id: id(),
        calendar_id: uuid().references(() => calendars.id, {
            onDelete: "set null"
        }),
        contact_id: uuid()
            .notNull()
            .references(() => contacts.id, { onDelete: "cascade" }),
        // Who on the team it's with
        assigned_to: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        title: text().notNull(),
        starts_at: timestamp().notNull(),
        ends_at: timestamp().notNull(),
        status: text({ enum: APPOINTMENT_STATUSES })
            .notNull()
            .default("booked"),
        // An address, or "Phone"
        location: text(),
        // A video call's link
        meeting_url: text(),
        canceled_at: timestamp(),
        created_at: timestamp().notNull().defaultNow(),
        updated_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf("appointments_status_check", table.status, APPOINTMENT_STATUSES),
        check(
            "appointments_ends_check",
            sql`${table.ends_at} > ${table.starts_at}`
        ),
        index("appointments_contact_id_index").on(
            table.contact_id,
            table.starts_at
        ),
        index("appointments_starts_at_index").on(table.starts_at),
        index("appointments_calendar_id_index").on(table.calendar_id),
        index("appointments_assigned_to_index").on(table.assigned_to)
    ]
)

// Something the team has to do, about a contact or nothing at all. Done is
// when it was done (`completed_at`), never a flag.
export const tasks = pgTable(
    "tasks",
    {
        id: id(),
        title: text().notNull(),
        body: text(),
        due_at: timestamp(),
        completed_at: timestamp(),
        assigned_to: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        created_by: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        created_at: timestamp().notNull().defaultNow(),
        updated_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        index("tasks_contact_id_index").on(table.contact_id),
        index("tasks_assigned_to_index").on(table.assigned_to),
        index("tasks_created_by_index").on(table.created_by),
        index("tasks_open_index")
            .on(table.due_at)
            .where(sql`${table.completed_at} is null`)
    ]
)

// What the team writes down, internal comments among it: on a contact, an
// appointment, or both
export const notes = pgTable(
    "notes",
    {
        id: id(),
        body: text().notNull(),
        pinned_at: timestamp(),
        // Who wrote it, or null for no one on the team
        created_by: uuid().references(() => users.id, {
            onDelete: "set null"
        }),
        contact_id: uuid().references(() => contacts.id, {
            onDelete: "cascade"
        }),
        appointment_id: uuid().references(() => appointments.id, {
            onDelete: "cascade"
        }),
        created_at: timestamp().notNull().defaultNow(),
        updated_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        check(
            "notes_about_check",
            sql.raw(
                `num_nonnulls("${table.contact_id.name}", "${table.appointment_id.name}") >= 1`
            )
        ),
        index("notes_contact_id_index").on(table.contact_id, table.created_at),
        index("notes_appointment_id_index").on(table.appointment_id),
        index("notes_created_by_index").on(table.created_by)
    ]
)

// What a row of ours is called on another platform: a contact's ID in
// HighLevel, a team member's, a message's. An import finds the row it
// brought before by it, so it never makes one twice, and keeps beside it
// the record as the platform last sent it (`data`), which it compares a
// row with before changing it, so a value someone changed here is never
// written over (backend/highlevel/import/merge.ts), and where whatever no
// column takes is kept: a contact's address, their attribution, a custom
// field with no definition, an email's HTML. `record_id` points into a
// different table on each row, so it's no foreign key: a lookup answers
// only a row that's still there.
export const external_ids = pgTable(
    "external_ids",
    {
        id: id(),
        record_table: text({ enum: EXTERNAL_ID_TABLES }).notNull(),
        record_id: uuid().notNull(),
        // The platform: `highlevel`
        source: text().notNull(),
        // Its ID there, as the platform writes it
        external_id: text().notNull(),
        // The record as the platform last sent it
        data: jsonb(),
        // When an import last read the record into `data`
        synced_at: timestamp(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf(
            "external_ids_record_table_check",
            table.record_table,
            EXTERNAL_ID_TABLES
        ),
        check(
            "external_ids_source_check",
            sql.raw(`"${table.source.name}" ~ '${SOURCE_PATTERN.source}'`)
        ),
        unique("external_ids_external_id_unique").on(
            table.record_table,
            table.source,
            table.external_id
        ),
        index("external_ids_record_index").on(
            table.record_table,
            table.record_id
        )
    ]
)

// The fields a record can have, one row each: a plain value that differs
// from business to business and that most records lack, like a contact's
// birthday or how they heard of the business. An import makes a definition
// for each field the platform has, and its ID there is in `external_ids`.
export const fields = pgTable(
    "fields",
    {
        id: id(),
        record_table: text({ enum: FIELD_RECORD_TABLES }).notNull(),
        // Lowercase words joined by hyphens: `lead-source`
        name: text().notNull(),
        // As people read it: "Lead source"
        label: text().notNull(),
        kind: text({ enum: FIELD_KINDS }).notNull(),
        // A choice's options, in order
        options: textList(),
        created_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf(
            "fields_record_table_check",
            table.record_table,
            FIELD_RECORD_TABLES
        ),
        oneOf("fields_kind_check", table.kind, FIELD_KINDS),
        check(
            "fields_name_check",
            sql.raw(`"${table.name.name}" ~ '${FIELD_NAME_PATTERN.source}'`)
        ),
        unique("fields_record_table_name_unique").on(
            table.record_table,
            table.name
        )
    ]
)

// A record's value for one of its fields, in the one column its field's
// kind keeps it in (utilities/contacts.ts's FIELD_KINDS): never JSON, so
// each value keeps its type and plain SQL reads it. A record has a field
// once. Polymorphic as `external_ids` is: deleting a record forgets its
// fields in the same transaction.
export const record_fields = pgTable(
    "record_fields",
    {
        id: id(),
        record_table: text({ enum: FIELD_RECORD_TABLES }).notNull(),
        record_id: uuid().notNull(),
        // Its field's name in `fields`
        name: text().notNull(),
        text_value: text(),
        number_value: numeric({ mode: "number" }),
        date_value: date({ mode: "string" }),
        choices: text().array(),
        created_at: timestamp().notNull().defaultNow(),
        updated_at: timestamp().notNull().defaultNow()
    },
    (table) => [
        oneOf(
            "record_fields_record_table_check",
            table.record_table,
            FIELD_RECORD_TABLES
        ),
        check(
            "record_fields_name_check",
            sql.raw(`"${table.name.name}" ~ '${FIELD_NAME_PATTERN.source}'`)
        ),
        check(
            "record_fields_one_value_check",
            sql.raw(
                `num_nonnulls(${[
                    table.text_value,
                    table.number_value,
                    table.date_value,
                    table.choices
                ]
                    .map((column) => `"${column.name}"`)
                    .join(", ")}) = 1`
            )
        ),
        unique("record_fields_record_name_unique").on(
            table.record_table,
            table.record_id,
            table.name
        ),
        index("record_fields_name_index").on(table.record_table, table.name)
    ]
)
