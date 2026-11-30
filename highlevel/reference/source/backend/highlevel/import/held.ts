import { z } from "zod"
import type { WorkflowContext } from "@/backend/workflows/define"
import { MINUTE } from "@/utilities/primitives/durations"
import { importContact } from "./contact"
import { type ImportContext, type ImportCounts, import_counts } from "./context"

// An import's contacts, one step each, waiting out the day's calls running
// low (pacing.ts): once they're down to what the import leaves for keeping
// the copy current, a contact's step makes no call and says until when,
// and the run waits for the day to start again, then reads them. A wait of hours can't sit inside one step, which DBOS gives ten
// minutes, so it's a step of at most nine minutes at a time, each named for
// its turn, so a run a deploy cut off goes on waiting where it was.

// The longest one step of a wait sleeps
const WAIT_AT_MOST = 9 * MINUTE

/** What a contact's step answered: what it brought, or until when it held. */
export const contact_step = z.union([
    import_counts,
    z.object({ held_until: z.number() })
])

/**
 * Brings in one HighLevel contact as `step`s of a run: its own, named
 * `contact-<id>`, unless the day's calls have run low, when it waits for
 * the day to start again and then brings them in a step named for how many
 * times it waited.
 */
export async function bringContact(
    step: WorkflowContext["step"],
    imported: ImportContext,
    highlevel_contact_id: string
): Promise<ImportCounts> {
    for (let attempt = 0; ; attempt += 1) {
        const name =
            attempt === 0
                ? `contact-${highlevel_contact_id}`
                : `contact-${highlevel_contact_id}-after-${attempt}`
        const result = contact_step.parse(
            await step(name, async () => {
                const held_until = imported.highlevel.heldToday("import")
                if (held_until !== null) {
                    console.info(
                        "A HighLevel import waits for the day's calls to start again",
                        { until: new Date(held_until).toISOString() }
                    )
                    return { held_until }
                }
                return await importContact(imported, highlevel_contact_id)
            })
        )
        if ("held_until" in result) {
            await waitUntil(step, `${name}-wait`, result.held_until)
        } else {
            return result
        }
    }
}

// Waits until `moment`, in steps of at most WAIT_AT_MOST
async function waitUntil(
    step: WorkflowContext["step"],
    name: string,
    moment: number
) {
    for (let turn = 0; ; turn += 1) {
        const reached = z.boolean().parse(
            await step(`${name}-${turn}`, async () => {
                const left = moment - Date.now()
                if (left > 0) {
                    await new Promise((resolve) =>
                        setTimeout(resolve, Math.min(left, WAIT_AT_MOST))
                    )
                }
                return Date.now() >= moment
            })
        )
        if (reached) {
            return
        }
    }
}
