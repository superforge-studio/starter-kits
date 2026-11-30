import { z } from "zod"
import type { Database } from "@/database"
import { FIELD_KINDS } from "@/utilities/contacts"
import type { HighLevel } from "../index"

// What every part of an import works with: the database, HighLevel, and
// what the run read once before the contacts, so each contact's step can
// name its people, its calendars and its fields without asking HighLevel
// again.

/** The platform's name on every ID the import keeps (`external_ids.source`). */
export const SOURCE = "highlevel"

/**
 * What the run read once, before any contact: whom each HighLevel user is
 * on the team, which calendar each of HighLevel's became, and each custom
 * field with the field it became. A DBOS step's result, so it's checked as
 * it's read back.
 */
export const import_setup = z.object({
    // HighLevel's user IDs → the team members they are, by our IDs
    team: z.record(z.string(), z.uuid()),
    // HighLevel's calendar IDs → the calendars they became
    calendars: z.record(z.string(), z.uuid()),
    // HighLevel's custom field IDs → the fields they became, by their
    // names, kinds and options; a file or a signature, which no field
    // holds, isn't here
    fields: z.record(
        z.string(),
        z.object({
            name: z.string(),
            label: z.string(),
            kind: z.enum(FIELD_KINDS),
            options: z.array(z.string())
        })
    )
})
export type ImportSetup = z.output<typeof import_setup>

export type ImportContext = ImportSetup & {
    database: Database
    highlevel: HighLevel
}

/** What one contact's import brought, by kind, for the run to add up. */
export const import_counts = z.object({
    contacts: z.number().int(),
    emails: z.number().int(),
    texts: z.number().int(),
    calls: z.number().int(),
    direct_messages: z.number().int(),
    notes: z.number().int(),
    tasks: z.number().int(),
    appointments: z.number().int(),
    // Their fields' values, set or cleared (fields.ts), and those that
    // didn't fit their field's kind, each logged with why
    fields_written: z.number().int(),
    fields_skipped: z.number().int(),
    // What HighLevel has that isn't kept: activity lines, live chat, Google
    // Business, comments on posts, and any type HighLevel adds after this
    skipped: z.number().int(),
    // What couldn't be read or kept, each logged where it failed
    failed: z.number().int()
})
export type ImportCounts = z.output<typeof import_counts>

/** Nothing yet. */
export function noCounts(): ImportCounts {
    return {
        contacts: 0,
        emails: 0,
        texts: 0,
        calls: 0,
        direct_messages: 0,
        notes: 0,
        tasks: 0,
        appointments: 0,
        fields_written: 0,
        fields_skipped: 0,
        skipped: 0,
        failed: 0
    }
}

/** Two counts added together. */
export function addCounts(
    one: ImportCounts,
    other: ImportCounts
): ImportCounts {
    const sum = noCounts()
    for (const key of Object.keys(sum) as (keyof ImportCounts)[]) {
        sum[key] = one[key] + other[key]
    }
    return sum
}
