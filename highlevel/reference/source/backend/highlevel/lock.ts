import { sql } from "drizzle-orm"
import { z } from "zod"
import type { Database } from "@/database"
import { MINUTE } from "@/utilities/primitives/durations"

// One HighLevel contact written by one thing at a time. The import and the
// scheduled read (sync/) each find a message by HighLevel's ID before they
// make its row, so two of them reading the same contact at once, as when
// the import is run again while the copy is kept current, could both find
// nothing and both make it. Each takes this lock around what it writes of
// the contact, so the second waits for the first and then finds what it
// wrote.
//
// It's a transaction's advisory lock, so it's let go however the work ends,
// even with the process. Whoever holds it holds that one connection, idle,
// while the work writes through the pool. Whoever waits holds none: it asks
// for the lock, and while someone else has it, lets its connection go and
// asks again a moment later, so a pile of waiters can never take the
// connections the holder's work needs.

// The lock's first key, in the two-key form of an advisory lock, beside the
// template's own: the workflows' gate (1689), the visitors' (1690) and the
// folders' (1691)
const CONTACT_LOCK = 1692

// How long a wait for the lock is between asks, and at most in all, which
// is longer than any one contact's read
const ASK_EVERY = 250
const WAIT_AT_MOST = 10 * MINUTE

// What asking for the lock answers
const taken_row = z.object({ taken: z.boolean() })

/**
 * Runs `work` holding the lock on one HighLevel contact, by their ID
 * there, once whoever has it is done, and answers what it answered.
 * `work` writes through the database it has, not the lock's transaction,
 * which only holds the lock. Waiting longer than anything should take
 * throws.
 */
export async function holdingHighLevelContact<Result>(
    database: Database,
    highlevel_contact_id: string,
    work: () => Promise<Result>
): Promise<Result> {
    const started = Date.now()
    for (;;) {
        const held = await database.transaction(async (transaction) => {
            const asked = await transaction.execute(
                sql`select pg_try_advisory_xact_lock(${CONTACT_LOCK}, hashtext(${highlevel_contact_id})) as taken`
            )
            const [row] = z.array(taken_row).parse(asked.rows)
            if (row?.taken !== true) {
                return { held: false as const }
            }
            return { held: true as const, result: await work() }
        })
        if (held.held) {
            return held.result
        } else if (Date.now() - started > WAIT_AT_MOST) {
            throw new Error("A HighLevel contact's lock was held too long")
        } else {
            await new Promise((resolve) => setTimeout(resolve, ASK_EVERY))
        }
    }
}
