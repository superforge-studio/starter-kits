import { and, eq, sql } from "drizzle-orm"
import type { Database } from "@/database"
import {
    appointments,
    calendars,
    contacts,
    email_messages,
    external_ids,
    fields,
    notes,
    phone_calls,
    phone_messages,
    social_messages,
    tasks,
    users
} from "@/database/schema"
import type { ExternalIdTable } from "@/utilities/contacts"
import { SOURCE } from "./context"

// A record HighLevel keeps, beside the row of ours it became
// (`external_ids`): its ID there, and the record itself as the import last
// read it (`data`). The import finds a row by it before it makes one, so it
// never makes one twice, and compares a row with it before changing it, so
// a value someone changed here is never written over (`fieldsToWrite`).

// Each table an ID can point into, to check the row is still there
const TABLES = {
    users,
    contacts,
    email_messages,
    phone_messages,
    phone_calls,
    social_messages,
    calendars,
    appointments,
    tasks,
    notes,
    fields
} satisfies Record<ExternalIdTable, unknown>

/** The row a HighLevel record became, and the record as it was last read. */
export type ExternalRecord = { record_id: string; data: unknown }

/**
 * The row this HighLevel record became and the record as it was last read,
 * or null when it hasn't become one. An ID left pointing at a row that's
 * gone answers null too, and is deleted.
 */
export async function findExternalRecord(
    database: Database,
    { table, external_id }: { table: ExternalIdTable; external_id: string }
): Promise<ExternalRecord | null> {
    const [found] = await database
        .select({
            id: external_ids.id,
            record_id: external_ids.record_id,
            data: external_ids.data
        })
        .from(external_ids)
        .where(
            and(
                eq(external_ids.record_table, table),
                eq(external_ids.source, SOURCE),
                eq(external_ids.external_id, external_id)
            )
        )
    if (found === undefined) {
        return null
    }
    const target = TABLES[table]
    const [row] = await database
        .select({ id: target.id })
        .from(target)
        .where(eq(target.id, found.record_id))
    if (row === undefined) {
        await database.delete(external_ids).where(eq(external_ids.id, found.id))
        return null
    } else {
        return { record_id: row.id, data: found.data }
    }
}

/**
 * Keeps a HighLevel record as the row of ours it became: its ID is this
 * row's, moved here if it was another's, and `data` is the record as it
 * was just read, with when.
 */
export async function keepExternalRecord(
    database: Database,
    {
        table,
        external_id,
        record_id,
        data
    }: {
        table: ExternalIdTable
        external_id: string
        record_id: string
        data: unknown
    }
) {
    await database
        .insert(external_ids)
        .values({
            record_table: table,
            record_id,
            source: SOURCE,
            external_id,
            data,
            synced_at: sql`now()`
        })
        .onConflictDoUpdate({
            target: [
                external_ids.record_table,
                external_ids.source,
                external_ids.external_id
            ],
            set: {
                record_id: sql`excluded.record_id`,
                data: sql`excluded.data`,
                synced_at: sql`excluded.synced_at`
            }
        })
}

/**
 * The values of `next` to write over a row of ours, `ours`: each one the
 * row hasn't got, or still holds as `previous` gave it, the last time
 * HighLevel was read, and that's changed. With no row yet, every one. With
 * no last copy, which is a row HighLevel didn't make, like a contact who
 * came in through the site first, only the ones the row hasn't got. So
 * running an import again brings what changed there and keeps what changed
 * here: a value both changed keeps ours.
 */
export function fieldsToWrite<Values extends Record<string, unknown>>(
    ours: Partial<Values> | null,
    previous: Partial<Values> | null,
    next: Values
): Partial<Values> {
    if (ours === null) {
        return next
    }
    const write: Partial<Values> = {}
    for (const key of Object.keys(next) as (keyof Values & string)[]) {
        const current = ours[key]
        const value = next[key]
        const untouched =
            isEmpty(current) ||
            (previous !== null && same(current, previous[key]))
        if (untouched && !same(current, value)) {
            write[key] = value
        }
    }
    return write
}

/** Whether a value has nothing in it: null, nothing, "" or an empty list. */
export function isEmpty(value: unknown) {
    return (
        value === null ||
        value === undefined ||
        value === "" ||
        (Array.isArray(value) && value.length === 0)
    )
}

/** Whether two values are the same, a moment's by when it is. */
export function same(one: unknown, other: unknown): boolean {
    return JSON.stringify(comparable(one)) === JSON.stringify(comparable(other))
}

// A value as it compares: a moment as its ISO string, an empty one as null
function comparable(value: unknown): unknown {
    if (value instanceof Date) {
        return value.toISOString()
    } else if (isEmpty(value)) {
        return null
    } else if (Array.isArray(value)) {
        return value.map(comparable)
    } else {
        return value
    }
}
