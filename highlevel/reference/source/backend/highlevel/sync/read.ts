import { and, eq, inArray } from "drizzle-orm"
import type { Database } from "@/database"
import { external_ids } from "@/database/schema"
import type { Storage } from "@/database/storage"
import type { HighLevelRead } from "@/database/storage/highlevel"
import { MINUTE } from "@/utilities/primitives/durations"
import { importContact } from "../import/contact"
import {
    addCounts,
    type ImportContext,
    type ImportCounts,
    noCounts,
    SOURCE
} from "../import/context"
import type { HighLevel } from "../index"
import { changedSince } from "./changes"
import { setupFor } from "./setup"

// The scheduled read: what changed in HighLevel since the last read
// (changes.ts), each contact it changed for read again whole through the
// import's own code (import/contact.ts), which finds every row by
// HighLevel's ID before it makes one and keeps what was changed here.
// Where it got to is one value in the bucket (`Storage.highlevel_reads`),
// and the runner (runner.ts) starts a read once the last is five minutes
// old.

// How far before where the last read got to each read asks from: HighLevel
// can list a change a little after it's made, and reading a contact twice
// changes nothing
const OVERLAP = 5 * MINUTE

// A contact read again only when their latest change is this much after
// they were last read, so a change made while they were being read, or a
// clock a little off HighLevel's, is read again rather than missed
const SETTLE = MINUTE

/** What a read works with. */
export type ReadContext = {
    database: Database
    storage: Storage
    highlevel: HighLevel
    // The clock, which a test sets
    now: () => number
    // Whether the read has time for another contact, or stops and leaves
    // the rest to the next, which starts at once
    time_left: () => boolean
}

/** What a read did, for the log. */
export type ReadOutcome = {
    from: string
    // The contacts something changed for, those read again, and those read
    // since their change already
    changed: number
    read: number
    already_read: number
    // Those left for the next read, when this one ran out of time
    left: number
    counts: ImportCounts
    state: HighLevelRead
}

/**
 * Reads what changed in HighLevel since where the last read got to, or
 * `since` the first time, and keeps where it got to. The contacts are read
 * the latest change first, so what just happened comes in first however
 * much is waiting, and each one read since their change already is passed
 * over, so a read that's started again after one ran out of time, or a
 * deploy cut off, takes up where it was. Where it got to moves only once
 * every contact it found is in. HighLevel being down throws, leaving where
 * it got to as it was.
 */
export async function readChanges(
    context: ReadContext,
    since: string
): Promise<ReadOutcome> {
    const { database, storage, highlevel, now } = context
    const key = { location_id: highlevel.location_id }
    const before = await storage.highlevel_reads.get(key)
    const through = Date.parse(before?.through ?? since)
    const listed_at = now()
    const from = through - OVERLAP

    // What it needs of the sub-account, then what changed
    const prepared = await setupFor(database, highlevel, listed_at)
    if (!prepared.ok) {
        throw new Error(`HighLevel couldn't be read: ${prepared.error.message}`)
    }
    const imported: ImportContext = {
        ...prepared.data,
        database,
        highlevel
    }
    const changes = await changedSince(highlevel, {
        from,
        now: listed_at,
        calendars: Object.keys(prepared.data.calendars)
    })
    if (!changes.ok) {
        throw new Error(`HighLevel couldn't be read: ${changes.error.message}`)
    }

    // Each contact, the latest change first, unless they've been read since
    const read_at = await lastRead(database, [...changes.data.keys()])
    const due = [...changes.data]
        .filter(([id, moment]) => (read_at.get(id) ?? 0) <= moment + SETTLE)
        .sort(([, one], [, other]) => other - one)
    let counts = noCounts()
    let read = 0
    for (const [id] of due) {
        if (!context.time_left()) {
            break
        }
        counts = addCounts(counts, await importContact(imported, id))
        read += 1
    }
    const left = due.length - read

    // Where it got to: everything up to when it listed, once it's all in
    const state: HighLevelRead = {
        through:
            left === 0
                ? new Date(listed_at).toISOString()
                : new Date(through).toISOString(),
        read_at: new Date(now()).toISOString(),
        caught_up: left === 0
    }
    await storage.highlevel_reads.put(key, state)
    const outcome: ReadOutcome = {
        from: new Date(from).toISOString(),
        changed: changes.data.size,
        read,
        already_read: changes.data.size - due.length,
        left,
        counts,
        state
    }
    console.info("HighLevel was read for what changed", {
        location_id: highlevel.location_id,
        ...outcome
    })
    return outcome
}

// When each of these HighLevel contacts was last read, by their IDs there,
// in milliseconds; one never read isn't in the map
async function lastRead(database: Database, ids: string[]) {
    const read = new Map<string, number>()
    for (let start = 0; start < ids.length; start += 1000) {
        const rows = await database
            .select({
                external_id: external_ids.external_id,
                synced_at: external_ids.synced_at
            })
            .from(external_ids)
            .where(
                and(
                    eq(external_ids.record_table, "contacts"),
                    eq(external_ids.source, SOURCE),
                    inArray(
                        external_ids.external_id,
                        ids.slice(start, start + 1000)
                    )
                )
            )
        for (const row of rows) {
            if (row.synced_at !== null) {
                read.set(row.external_id, row.synced_at.getTime())
            }
        }
    }
    return read
}
