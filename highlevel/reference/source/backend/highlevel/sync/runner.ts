import type { Runner } from "@/backend/workflows/runners"
import type { Database } from "@/database"
import type { Storage } from "@/database/storage"
import type { HighLevelRead } from "@/database/storage/highlevel"
import { MINUTE, SECOND } from "@/utilities/primitives/durations"
import { traced } from "@/utilities/tracing"
import { KEEP_CURRENT_SINCE } from "../app"
import { appHighLevel, type HighLevel, type HighLevelFailure } from "../index"
import { type ReadOutcome, readChanges } from "./read"

// When the scheduled read runs: a runner looks every few seconds, and
// starts a read once the last one is five minutes old, or at once when the
// last stopped for time with contacts left. Not a workflow: a read is
// short, it keeps where it got to as it ends, and one a deploy cuts off is
// still due, so the next process reads again from where the last got to
// (backend/workflows/README.md, "Runners").

// How often a read runs once it's caught up
const EVERY = 5 * MINUTE

// How long one read goes on reading contacts before it stops and leaves
// the rest to the next, which starts at once
const TURN = 10 * MINUTE

/** What the runner reads with: the switch, HighLevel, and a clock. */
export type ReadsOptions = {
    // When keeping it current began (../app.ts), or null when it's off
    since: string | null
    highlevel: () => OperationResult<HighLevel, HighLevelFailure>
    now: () => number
}

/** Where the last read in this process got to, or null before one. */
export type ReadsState = { last: HighLevelRead | null }

/**
 * Reads what changed in HighLevel when a read is due: never while it's
 * switched off, nor while HighLevel isn't set up, nor while the day's calls
 * are down to the last few thousand, and otherwise once the last read is
 * five minutes old, or straight after one that ran out of time. Answers
 * what it did, or why it didn't read.
 */
export async function readIfDue(
    context: { database: Database; storage: Storage },
    options: ReadsOptions,
    state: ReadsState
): Promise<ReadOutcome | "off" | "not-set-up" | "held" | "not-due"> {
    const { since, now } = options
    if (since === null) {
        return "off"
    }
    const highlevel = options.highlevel()
    if (!highlevel.ok) {
        warnOnce(highlevel.error.message)
        return "not-set-up"
    }
    // The day's calls down to the last few thousand (pacing.ts): nothing's
    // read until the day starts again
    const held = highlevel.data.heldToday("background")
    if (held !== null) {
        sayHeld(held)
        return "held"
    }
    // Where the last read got to: this process's, or the bucket's once
    if (state.last === null) {
        state.last = await context.storage.highlevel_reads.get({
            location_id: highlevel.data.location_id
        })
    }
    const last = state.last
    if (last?.caught_up === true && now() - Date.parse(last.read_at) < EVERY) {
        return "not-due"
    }
    const started = now()
    const outcome = await traced("highlevel read", () =>
        readChanges(
            {
                ...context,
                highlevel: highlevel.data.background(),
                now,
                time_left: () =>
                    now() - started < TURN &&
                    highlevel.data.heldToday("background") === null
            },
            since
        )
    )
    state.last = outcome.state
    return outcome
}

/** The runner that keeps the copy current, listed in workflows/app.ts. */
export function highLevelReadsRunner(
    options: ReadsOptions = {
        since: KEEP_CURRENT_SINCE,
        highlevel: appHighLevel,
        now: () => Date.now()
    }
): Runner {
    const state: ReadsState = { last: null }
    return {
        name: "highlevel-reads",
        every: 5 * SECOND,
        run: async (context) => {
            await readIfDue(context, options, state)
        }
    }
}

// A hold is said once, as it starts, rather than every few seconds
let held_until: number | null = null
function sayHeld(until: number) {
    if (held_until !== until) {
        held_until = until
        console.warn("Keeping HighLevel current waits for the day's calls", {
            until: new Date(until).toISOString()
        })
    }
}

// A switch that's on with no HighLevel to read is said once a process,
// rather than every few seconds
let warned = false
function warnOnce(message: string) {
    if (!warned) {
        warned = true
        console.warn("HighLevel is kept current, but can't be read", {
            message
        })
    }
}
