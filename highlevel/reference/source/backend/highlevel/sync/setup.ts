import type { Database } from "@/database"
import { MINUTE } from "@/utilities/primitives/durations"
import type { ImportSetup } from "../import/context"
import { prepareImport } from "../import/setup"
import type { HighLevel, HighLevelFailure } from "../index"

// What a contact's read needs of the sub-account (import/setup.ts: whom
// each HighLevel user is, the calendars, the custom fields), kept a while
// in the process, so a read every few minutes doesn't read the team, the
// calendars and the fields again each time.

// How long it's kept: a change to the team, the calendars or the custom
// fields in HighLevel is seen within this
const KEPT_FOR = 15 * MINUTE

// By the wrapper it was read through, which the server has one of in each
// lane and a test one of its own
const kept = new WeakMap<HighLevel, { read_at: number; setup: ImportSetup }>()

/** What a contact's read needs, read again once it's a while old. */
export async function setupFor(
    database: Database,
    highlevel: HighLevel,
    now: number
): AsyncOperationResult<ImportSetup, HighLevelFailure> {
    const found = kept.get(highlevel)
    if (found !== undefined && now - found.read_at < KEPT_FOR) {
        return { ok: true, data: found.setup }
    }
    const prepared = await prepareImport(database, highlevel)
    if (prepared.ok) {
        kept.set(highlevel, { read_at: now, setup: prepared.data })
    }
    return prepared
}
