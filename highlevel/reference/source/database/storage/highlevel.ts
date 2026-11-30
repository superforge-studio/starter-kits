import { z } from "zod"
import type { ObjectStore } from "."
import { Files, json } from "./kind"

// What the HighLevel kit keeps in the bucket (backend/highlevel/sync/): how
// far the scheduled read of the sub-account has got, one value, so a file,
// not a table of one row. ./app.ts's `Storage` lists it as
// `highlevel_reads`.

/** How far the scheduled read of a HighLevel sub-account has got. */
export const highlevel_read = z.object({
    // Everything HighLevel changed before this is here: the next read asks
    // for what changed since, less a few minutes
    through: z.iso.datetime(),
    // When the last read ended
    read_at: z.iso.datetime(),
    // Whether that read brought everything that had changed, or stopped
    // for time with some left, which the next read goes on with at once
    caught_up: z.boolean()
})
export type HighLevelRead = z.infer<typeof highlevel_read>

/**
 * The kind, by the sub-account's ID (HighLevel's location):
 * `highlevel-reads/<location id>.json`. None until the read first runs.
 */
export function highLevelReads(store: ObjectStore) {
    return new Files(store, {
        folder: "highlevel-reads",
        shown: {
            name: "HighLevel reads",
            about: "How far the scheduled read of the HighLevel sub-account has got.",
            access: "locked",
            why: "The read starts from it each time, so changing it would leave out, or read again, what changed in HighLevel since."
        },
        key: z.object({ location_id: z.string().regex(/^[A-Za-z0-9-]+$/) }),
        path: ({ location_id }) => `${location_id}.json`,
        content: json(highlevel_read)
    })
}
