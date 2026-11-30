import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { contacts, external_ids, users } from "@/database/schema"
import { Storage } from "@/database/storage"
import { testDatabase } from "@/database/tests/support/database"
import { memoryStore } from "@/database/tests/support/storage"
import { HOUR, MINUTE } from "@/utilities/primitives/durations"
import {
    emptyAccount,
    type FakeAccount,
    fakeHighLevel
} from "../../tests/support/fake"
import { readChanges } from "../read"
import { readIfDue } from "../runner"

// The scheduled read, against a sub-account made up here: what changed
// since the last read comes in, by each of the lists that say so, the
// latest change first, a contact read since their change is passed over,
// and a read out of time leaves the rest to the next

// The moment the read runs, and when keeping it current began. Now, since
// a contact read keeps when it was read by the database's clock
const NOW = Date.now()
const at = (offset: number) => new Date(NOW + offset).toISOString()
const SINCE = at(-2 * HOUR)

// Four contacts: one changed since, one texted since, one whose
// appointment moved since, and one nothing happened to
function account(): FakeAccount {
    const account = emptyAccount()
    account.users = [{ id: "hl-ada", name: "Ada", email: "ada@example.com" }]
    account.calendars = [{ id: "hl-calendar", name: "Consultation" }]
    account.contacts = [
        {
            id: "hl-changed",
            firstName: "Maria",
            phone: "+14155550101",
            dateAdded: at(-30 * 24 * HOUR),
            dateUpdated: at(-HOUR)
        },
        {
            id: "hl-texted",
            firstName: "Tom",
            phone: "+14155550102",
            dateAdded: at(-30 * 24 * HOUR),
            dateUpdated: at(-5 * 24 * HOUR)
        },
        {
            id: "hl-booked",
            firstName: "Lea",
            dateAdded: at(-30 * 24 * HOUR),
            dateUpdated: at(-6 * 24 * HOUR)
        },
        {
            id: "hl-quiet",
            firstName: "Sam",
            dateAdded: at(-30 * 24 * HOUR),
            dateUpdated: at(-7 * 24 * HOUR)
        }
    ]
    account.conversations = {
        "hl-texted": [
            {
                id: "hl-texted-conversation",
                contactId: "hl-texted",
                lastMessageDate: at(-30 * MINUTE)
            }
        ],
        "hl-quiet": [
            {
                id: "hl-quiet-conversation",
                contactId: "hl-quiet",
                lastMessageDate: at(-3 * 24 * HOUR)
            }
        ]
    }
    account.messages = {
        "hl-texted-conversation": [
            {
                id: "hl-text",
                messageType: "TYPE_SMS",
                direction: "inbound",
                body: "Still on for Friday?",
                from: "+14155550102",
                to: "+14155550100",
                dateAdded: at(-30 * MINUTE)
            }
        ]
    }
    account.appointments = {
        "hl-booked": [
            {
                id: "hl-appointment",
                calendarId: "hl-calendar",
                contactId: "hl-booked",
                title: "Consult",
                appointmentStatus: "confirmed",
                startTime: at(48 * HOUR),
                endTime: at(49 * HOUR),
                dateAdded: at(-10 * 24 * HOUR),
                dateUpdated: at(-20 * MINUTE)
            }
        ]
    }
    return account
}

async function setUp(fake: FakeAccount) {
    const database = await testDatabase()
    await database
        .insert(users)
        .values({ slug: "ada", email: "ada@example.com", name: "Ada" })
    const storage = new Storage(memoryStore().store)
    const { highlevel, asked } = fakeHighLevel(fake)
    let now = NOW
    const context = {
        database,
        storage,
        highlevel,
        now: () => now,
        time_left: () => true
    }
    return {
        database,
        storage,
        highlevel,
        asked,
        context,
        later: (by: number) => {
            now += by
        }
    }
}

// The contacts it read, by their HighLevel IDs, in the order it read them
function readIds(asked: string[]) {
    return asked.flatMap((call) =>
        call.startsWith("contact ") ? [call.slice("contact ".length)] : []
    )
}

describe("the scheduled read", () => {
    test("brings what changed since, by each list that says so, the latest first", async () => {
        const { database, storage, asked, context } = await setUp(account())
        const outcome = await readChanges(context, SINCE)

        expect(readIds(asked)).toEqual(["hl-booked", "hl-texted", "hl-changed"])
        expect(outcome).toMatchObject({
            changed: 3,
            read: 3,
            already_read: 0,
            left: 0
        })
        expect(outcome.counts).toMatchObject({
            contacts: 3,
            texts: 1,
            appointments: 1
        })
        const names = await database
            .select({ first_name: contacts.first_name })
            .from(contacts)
        expect(names.map((name) => name.first_name).sort()).toEqual([
            "Lea",
            "Maria",
            "Tom"
        ])

        // Everything up to when it listed is in, which the bucket keeps
        expect(
            await storage.highlevel_reads.get({ location_id: "location-test" })
        ).toEqual({
            through: at(0),
            read_at: at(0),
            caught_up: true
        })
    })

    test("asks from a few minutes before where the last got to", async () => {
        const fake = account()
        const { storage, asked, context, later } = await setUp(fake)
        await readChanges(context, SINCE)
        asked.length = 0

        // Five minutes on, nothing has changed but a new text from Tom
        later(5 * MINUTE)
        const conversation = fake.conversations["hl-texted"]?.[0]
        if (conversation === undefined) {
            throw new Error("No conversation")
        }
        conversation.lastMessageDate = at(4 * MINUTE)
        fake.messages["hl-texted-conversation"]?.unshift({
            id: "hl-text-2",
            messageType: "TYPE_SMS",
            direction: "inbound",
            body: "Never mind, Saturday?",
            from: "+14155550102",
            to: "+14155550100",
            dateAdded: at(4 * MINUTE)
        })
        const outcome = await readChanges(context, SINCE)

        expect(outcome.from).toBe(at(-5 * MINUTE))
        expect(readIds(asked)).toEqual(["hl-texted"])
        expect(outcome.counts.texts).toBe(2)
        expect(
            (
                await storage.highlevel_reads.get({
                    location_id: "location-test"
                })
            )?.through
        ).toBe(at(5 * MINUTE))
    })

    test("passes over a contact read since their change", async () => {
        const { storage, asked, context } = await setUp(account())
        await readChanges(context, SINCE)
        asked.length = 0

        // Asked from the start again, every change is listed again, and
        // every contact was read since
        await storage.highlevel_reads.delete({ location_id: "location-test" })
        const outcome = await readChanges(context, SINCE)
        expect(readIds(asked)).toEqual([])
        expect(outcome).toMatchObject({ changed: 3, read: 0, already_read: 3 })
    })

    test("a read out of time leaves the rest, and the next goes on", async () => {
        const { storage, asked, context } = await setUp(account())
        let reads = 0
        const first = await readChanges(
            { ...context, time_left: () => reads++ < 1 },
            SINCE
        )

        // The latest change first, then out of time
        expect(readIds(asked)).toEqual(["hl-booked"])
        expect(first).toMatchObject({ read: 1, left: 2 })
        expect(
            await storage.highlevel_reads.get({ location_id: "location-test" })
        ).toEqual({ through: SINCE, read_at: at(0), caught_up: false })

        // The next reads from the same place, passing over who's in
        asked.length = 0
        const second = await readChanges(context, SINCE)
        expect(readIds(asked)).toEqual(["hl-texted", "hl-changed"])
        expect(second).toMatchObject({ read: 2, already_read: 1, left: 0 })
        expect(
            (
                await storage.highlevel_reads.get({
                    location_id: "location-test"
                })
            )?.caught_up
        ).toBe(true)
    })
})

describe("when a read is due", () => {
    test("never while it's off", async () => {
        const { database, storage, highlevel, asked } = await setUp(account())
        expect(
            await readIfDue(
                { database, storage },
                {
                    since: null,
                    highlevel: () => ({ ok: true, data: highlevel }),
                    now: () => NOW
                },
                { last: null }
            )
        ).toBe("off")
        expect(asked).toEqual([])
    })

    test("in the background lane, then again once the last is five minutes old", async () => {
        const { database, storage, highlevel, asked } = await setUp(account())
        let now = NOW
        const options = {
            since: SINCE,
            highlevel: () => ({ ok: true as const, data: highlevel }),
            now: () => now
        }
        const state = { last: null }
        const first = await readIfDue({ database, storage }, options, state)
        expect(first).toMatchObject({ read: 3 })
        expect(asked.length).toBeGreaterThan(0)
        expect(asked.every((call) => call.startsWith("background "))).toBe(true)

        now += 4 * MINUTE
        expect(await readIfDue({ database, storage }, options, state)).toBe(
            "not-due"
        )
        now += 2 * MINUTE
        expect(
            await readIfDue({ database, storage }, options, state)
        ).toMatchObject({
            read: 0
        })
    })

    test("never while the day's calls are down to the last few thousand", async () => {
        const fake = account()
        fake.held.background = NOW + HOUR
        const { database, storage, highlevel, asked } = await setUp(fake)
        expect(
            await readIfDue(
                { database, storage },
                {
                    since: SINCE,
                    highlevel: () => ({ ok: true, data: highlevel }),
                    now: () => NOW
                },
                { last: null }
            )
        ).toBe("held")
        expect(asked).toEqual([])
    })

    test("says so once when HighLevel isn't set up", async () => {
        const { database, storage } = await setUp(account())
        expect(
            await readIfDue(
                { database, storage },
                {
                    since: SINCE,
                    highlevel: () => ({
                        ok: false,
                        error: { reason: "not-set-up", message: "No token" }
                    }),
                    now: () => NOW
                },
                { last: null }
            )
        ).toBe("not-set-up")
    })
})

test("every contact it read keeps when it was read", async () => {
    const { database, context } = await setUp(account())
    await readChanges(context, SINCE)
    const kept = await database
        .select({
            external_id: external_ids.external_id,
            synced_at: external_ids.synced_at
        })
        .from(external_ids)
        .where(eq(external_ids.record_table, "contacts"))
    expect(kept.map((row) => row.external_id).sort()).toEqual([
        "hl-booked",
        "hl-changed",
        "hl-texted"
    ])
    expect(kept.every((row) => row.synced_at !== null)).toBe(true)
})
