// What both sides know of the contacts and everything kept about them
// (database/schema/app.ts): the fixed lists the tables' checks are made
// from, so a value added here is added there by `pnpm database:generate`.
// From Superforge's HighLevel kit, after Skylevel's own lists.

/** Which way a message went: to the business, or from it. */
export const MESSAGE_DIRECTIONS = ["inbound", "outbound"] as const
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number]

/**
 * Where a text or a direct message is: `queued` and `sent` on its way out,
 * `delivered` and `read` as the network says, `failed`, or `received`, one
 * that came in.
 */
export const MESSAGE_STATUSES = [
    "queued",
    "sent",
    "delivered",
    "read",
    "failed",
    "received"
] as const
export type MessageStatus = (typeof MESSAGE_STATUSES)[number]

/**
 * Where an email is: `waiting` to go, `sent`, `failed`, or `received`, one
 * that came in.
 */
export const EMAIL_STATUSES = ["waiting", "sent", "failed", "received"] as const
export type EmailStatus = (typeof EMAIL_STATUSES)[number]

/** Who an address is on an email: its sender, or where it was sent. */
export const EMAIL_PARTICIPANT_ROLES = ["from", "to", "cc", "bcc"] as const
export type EmailParticipantRole = (typeof EMAIL_PARTICIPANT_ROLES)[number]

/**
 * How a message to or from a phone number traveled: a text (`sms`), one
 * with a picture (`mms`), RCS, or WhatsApp, whose accounts are phone
 * numbers.
 */
export const PHONE_MESSAGE_SERVICES = ["sms", "mms", "rcs", "whatsapp"] as const
export type PhoneMessageService = (typeof PHONE_MESSAGE_SERVICES)[number]

/** How a call ended. A voicemail is a call that ended in one. */
export const PHONE_CALL_OUTCOMES = [
    "answered",
    "missed",
    "voicemail",
    "busy",
    "failed"
] as const
export type PhoneCallOutcome = (typeof PHONE_CALL_OUTCOMES)[number]

/**
 * Who said a line of a call's transcript: someone on the `team`, the
 * `contact`, a `recorded` message, or `unknown`.
 */
export const TRANSCRIPT_SPEAKERS = [
    "team",
    "contact",
    "recorded",
    "unknown"
] as const
export type TranscriptSpeaker = (typeof TRANSCRIPT_SPEAKERS)[number]

/** The social platforms a contact can have a profile on. */
export const SOCIAL_PLATFORMS = ["instagram", "facebook", "tiktok"] as const
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]

/**
 * Where an appointment is: `booked`, `confirmed` by the contact, `done`,
 * `canceled`, or `no-show`, when they didn't come.
 */
export const APPOINTMENT_STATUSES = [
    "booked",
    "confirmed",
    "done",
    "canceled",
    "no-show"
] as const
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]

/**
 * The kinds of value a field holds, each in one column of `record_fields`:
 * `text`, `long-text` and `choice` in `text_value`, `number` and `money`
 * (in cents) in `number_value`, `date` (YYYY-MM-DD) in `date_value`, and
 * `choices` in `choices`.
 */
export const FIELD_KINDS = [
    "text",
    "long-text",
    "number",
    "money",
    "date",
    "choice",
    "choices"
] as const
export type FieldKind = (typeof FIELD_KINDS)[number]

/** The tables whose records have fields. */
export const FIELD_RECORD_TABLES = ["contacts"] as const
export type FieldRecordTable = (typeof FIELD_RECORD_TABLES)[number]

/**
 * How a field's name is written: lowercase words joined by hyphens, as
 * `lead-source`, at most 60 characters.
 */
export const FIELD_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

/**
 * The tables whose rows can have an ID on another platform
 * (`external_ids`): each kind of row an import brings. A copy adds its own
 * when an import brings a table of its own.
 */
export const EXTERNAL_ID_TABLES = [
    "users",
    "contacts",
    "email_messages",
    "phone_messages",
    "phone_calls",
    "social_messages",
    "calendars",
    "appointments",
    "tasks",
    "notes",
    "fields"
] as const
export type ExternalIdTable = (typeof EXTERNAL_ID_TABLES)[number]

/** How a platform is named on an ID: lowercase words joined by hyphens. */
export const SOURCE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
