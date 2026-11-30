import { z } from "zod"
import { defineJob } from "@/backend/jobs/define"
import {
    addCounts,
    type ImportContext,
    import_setup,
    noCounts
} from "./import/context"
import { bringContact } from "./import/held"
import { planImport } from "./import/plan"
import { prepareImport } from "./import/setup"
import { appHighLevel } from "./index"
import { contacts_after } from "./records"

// Bringing a business's HighLevel sub-account into the app, as a job
// (backend/jobs/README.md): its dry run first, then a run that reads the
// team, the calendars and the custom fields once, then each contact with
// their fields and their whole history, a step each. Every step is safe to
// run again, and the whole job too: each row it brings is found by
// HighLevel's ID before it's made, and a value someone changed here is
// never written over (import/external.ts). Once the day's calls HighLevel
// allows are down to what it leaves for keeping the copy current, it waits
// for the day to start again (import/held.ts). README.md here has what
// comes in where.

/**
 * What it takes: the HighLevel IDs of the contacts to bring, for a test of
 * a few, or nothing, for every contact the sub-account has.
 */
export const import_input = z.object({
    contacts: z
        .array(z.string().trim().min(1).max(64))
        .min(1)
        .max(100)
        .optional()
})

// What a page of the contact search answered, as DBOS keeps a step's result
const contacts_page = z.object({
    ids: z.array(z.string()),
    next: contacts_after.nullable()
})

export const importHighLevel = defineJob({
    name: "import-highlevel",
    description:
        "Brings in the HighLevel sub-account that source/backend/highlevel/app.ts names, with its token in HIGHLEVEL_PIT: its contacts, each with their fields, texts, emails, calls, direct messages, notes, tasks and appointments. Takes { contacts?: [<HighLevel contact IDs>] }, a few to try it, or nothing for every contact. Safe to run again: it brings what changed there, and keeps what changed here.",
    input: import_input,
    plan: async (database, input) => {
        const highlevel = appHighLevel()
        if (!highlevel.ok) {
            return { summary: highlevel.error.message, changes: 0 }
        }
        return await planImport(database, highlevel.data, input.contacts)
    },
    title: (input) =>
        input.contacts === undefined
            ? "Import everything from HighLevel"
            : `Import ${input.contacts.length} contacts from HighLevel`,
    run: async (input, context) => {
        const highlevel = appHighLevel()
        if (!highlevel.ok) {
            throw new Error(highlevel.error.message)
        }
        const setup = import_setup.parse(
            await context.step("setup", async () => {
                const prepared = await prepareImport(
                    context.database,
                    highlevel.data
                )
                if (!prepared.ok) {
                    throw new Error(
                        `HighLevel couldn't be read: ${prepared.error.message}`
                    )
                }
                return prepared.data
            })
        )
        const imported: ImportContext = {
            ...setup,
            database: context.database,
            highlevel: highlevel.data
        }

        // Each contact, with their history, a step each, waiting out the
        // day's calls running low (import/held.ts)
        let totals = noCounts()
        const bring = async (id: string) => {
            const counts = await bringContact(context.step, imported, id)
            totals = addCounts(totals, counts)
        }
        if (input.contacts !== undefined) {
            for (const id of input.contacts) {
                await bring(id)
            }
        } else {
            let after: z.output<typeof contacts_after> | null = null
            let page = 0
            do {
                const cursor = after
                const listed = contacts_page.parse(
                    await context.step(`contacts-page-${page}`, async () => {
                        const read = await highlevel.data.contacts(cursor)
                        if (!read.ok) {
                            throw new Error(
                                `HighLevel's contacts couldn't be read: ${read.error.message}`
                            )
                        }
                        return {
                            ids: read.data.contacts.map(
                                (contact) => contact.id
                            ),
                            next: read.data.next
                        }
                    })
                )
                for (const id of listed.ids) {
                    await bring(id)
                }
                after = listed.next
                page += 1
            } while (after !== null)
        }
        console.info("A HighLevel import finished", totals)
        return totals
    }
})
