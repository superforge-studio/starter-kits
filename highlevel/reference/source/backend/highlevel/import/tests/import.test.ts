import { and, eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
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
    phone_numbers,
    record_fields,
    social_messages,
    tasks,
    users
} from "@/database/schema"
import { testDatabase } from "@/database/tests/support/database"
import {
    emptyAccount,
    type FakeAccount,
    fakeHighLevel
} from "../../tests/support/fake"
import { importContact } from "../contact"
import type { ImportContext } from "../context"
import { readValue } from "../fields"
import { prepareImport } from "../setup"

// A HighLevel contact brought in whole, from a sub-account made up here:
// each kind of record into its table, an email thread as a reply chain,
// their custom fields as fields, and a run again changing nothing that was
// changed here

const DAY = 24 * 60 * 60 * 1000
const since = (days: number) =>
    new Date(Date.UTC(2026, 9, 1) + days * DAY).toISOString()

// One contact with one of everything
function account(): FakeAccount {
    const account = emptyAccount()
    account.users = [
        { id: "hl-ada", name: "Ada Example", email: "ada@example.com" },
        { id: "hl-gone", name: "Left Long Ago", email: "gone@example.com" }
    ]
    account.calendars = [
        {
            id: "hl-calendar",
            name: "Consultation",
            slotDuration: 30,
            slotDurationUnit: "mins",
            teamMembers: [{ userId: "hl-ada" }]
        }
    ]
    account.fields = [
        {
            id: "field-color",
            name: "Color / Style",
            fieldKey: "contact.color_style",
            dataType: "SINGLE_OPTIONS",
            picklistOptions: ["Matte black", "Gloss white"]
        },
        {
            id: "field-budget",
            name: "Budget",
            fieldKey: "contact.budget",
            dataType: "MONETORY"
        },
        {
            id: "field-photo",
            name: "Photo",
            fieldKey: "contact.photo",
            dataType: "FILE_UPLOAD"
        }
    ]
    account.contacts = [
        {
            id: "hl-maria",
            firstName: "Maria",
            lastName: "Santos",
            email: "maria@example.com",
            phone: "+14155550143",
            tags: ["lead", "ceramic"],
            assignedTo: "hl-ada",
            source: "Google",
            dateOfBirth: "1990-04-12T00:00:00.000Z",
            customFields: [
                { id: "field-color", value: "matte BLACK" },
                { id: "field-budget", value: "1,250.50" },
                { id: "field-photo", value: { url: "https://example.com/p" } }
            ],
            ssn: "000-00-0000",
            dateAdded: since(0),
            dateUpdated: since(10)
        }
    ]
    account.conversations = {
        "hl-maria": [{ id: "hl-conversation", contactId: "hl-maria" }]
    }
    account.messages = {
        "hl-conversation": [
            {
                id: "hl-text-in",
                messageType: "TYPE_SMS",
                direction: "inbound",
                status: "delivered",
                body: "Is Thursday open?",
                from: "+14155550143",
                to: "+14155550100",
                attachments: [
                    "https://crm.example.com/conversations-assets/car.jpg"
                ],
                dateAdded: since(9)
            },
            {
                id: "hl-text-out",
                messageType: "TYPE_SMS",
                direction: "outbound",
                status: "delivered",
                body: "Thursday at 10 works.",
                from: "+14155550100",
                to: "+14155550143",
                userId: "hl-ada",
                dateAdded: since(8)
            },
            {
                id: "hl-instagram",
                messageType: "TYPE_INSTAGRAM",
                direction: "inbound",
                status: "delivered",
                body: "Saw your post!",
                from: "Maria S",
                dateAdded: since(2)
            },
            {
                id: "hl-call",
                messageType: "TYPE_CALL",
                direction: "outbound",
                status: "completed",
                from: "+14155550100",
                to: "+14155550143",
                userId: "hl-ada",
                meta: { call: { duration: 95, status: "completed" } },
                dateAdded: since(7)
            },
            {
                id: "hl-thread",
                messageType: "TYPE_EMAIL",
                meta: {
                    email: {
                        messageIds: ["hl-email-1", "hl-email-2", "hl-email-3"]
                    }
                },
                dateAdded: since(6)
            },
            {
                id: "hl-comment",
                messageType: "TYPE_INTERNAL_COMMENT",
                body: "Over to you @Ada<userId>hl-ada</userId>",
                userId: "hl-gone",
                dateAdded: since(5)
            },
            {
                id: "hl-activity",
                messageType: "TYPE_ACTIVITY_OPPORTUNITY",
                body: "Opportunity moved",
                dateAdded: since(4)
            }
        ]
    }
    account.emails = {
        "hl-email-1": {
            id: "hl-email-1",
            threadId: "hl-thread",
            direction: "outbound",
            status: "delivered",
            subject: "Your quote",
            body: "<p>Here's your quote.</p>",
            from: "Ada Example <ada@example.com>",
            to: ["maria@example.com"],
            userId: "hl-ada",
            dateAdded: since(3)
        },
        "hl-email-2": {
            id: "hl-email-2",
            threadId: "hl-thread",
            direction: "inbound",
            subject: "Re: Your quote",
            body: "<p>Looks good!</p>",
            from: "Maria Santos <maria@example.com>",
            to: ["ada@example.com"],
            dateAdded: since(4)
        },
        "hl-email-3": {
            id: "hl-email-3",
            threadId: "hl-thread",
            direction: "outbound",
            status: "opened",
            subject: "Re: Your quote",
            body: "<p>Booked you in.</p>",
            from: "Ada Example <ada@example.com>",
            to: ["maria@example.com"],
            replyToMessageId: "hl-email-1",
            userId: "hl-ada",
            dateAdded: since(5)
        }
    }
    account.transcripts = {
        "hl-call": [
            {
                mediaChannel: 2,
                sentenceIndex: 0,
                startTime: 0.5,
                endTime: 2,
                transcript: "Hi Maria [hes] how are you?"
            },
            {
                mediaChannel: 1,
                sentenceIndex: 1,
                startTime: 2.4,
                endTime: 4,
                transcript: "Hi!"
            }
        ]
    }
    account.notes = {
        "hl-maria": [
            {
                id: "hl-note",
                body: "<p>Prefers mornings</p>",
                pinned: true,
                userId: "hl-ada",
                dateAdded: since(1)
            }
        ]
    }
    account.tasks = {
        "hl-maria": [
            {
                id: "hl-task-open",
                title: "Send the invoice",
                dueDate: since(12),
                completed: false,
                assignedTo: "hl-ada",
                dateAdded: since(6)
            },
            {
                _id: "hl-task-done",
                title: "Call back",
                completed: true,
                dateAdded: since(2),
                dateUpdated: since(3)
            }
        ]
    }
    account.appointments = {
        "hl-maria": [
            {
                id: "hl-appointment",
                calendarId: "hl-calendar",
                title: "Ceramic coating consult",
                appointmentStatus: "showed",
                assignedUserId: "hl-ada",
                notes: "Bring the paint gauge",
                address: "12 Gate Rd",
                startTime: since(9),
                endTime: since(9),
                dateAdded: since(8)
            }
        ]
    }
    return account
}

async function setUp(fake: FakeAccount) {
    const database = await testDatabase()
    const [ada] = await database
        .insert(users)
        .values({ slug: "ada", email: "ada@example.com", name: "Ada Example" })
        .returning({ id: users.id })
    const { highlevel, asked } = fakeHighLevel(fake)
    const setup = await prepareImport(database, highlevel)
    if (!setup.ok) {
        throw new Error(setup.error.message)
    }
    const context: ImportContext = { ...setup.data, database, highlevel }
    return { database, context, asked, ada_id: ada?.id }
}

describe("a HighLevel contact", () => {
    test("comes in whole, each kind of record into its table", async () => {
        const { database, context, ada_id } = await setUp(account())
        const counts = await importContact(context, "hl-maria")
        expect(counts).toMatchObject({
            contacts: 1,
            texts: 2,
            direct_messages: 1,
            calls: 1,
            emails: 3,
            notes: 3,
            tasks: 2,
            appointments: 1,
            skipped: 1,
            failed: 0
        })

        const [maria] = await database.select().from(contacts)
        expect(maria).toMatchObject({
            first_name: "Maria",
            last_name: "Santos",
            tags: ["lead", "ceramic"],
            assigned_to: ada_id,
            created_at: new Date(since(0))
        })

        // Her texts on her number, the picture she sent kept as its link
        const texts = await database.select().from(phone_messages)
        expect(
            texts.map((text) => [text.direction, text.service, text.status])
        ).toEqual(
            expect.arrayContaining([
                ["inbound", "mms", "received"],
                ["outbound", "sms", "delivered"]
            ])
        )
        const picture = texts.find((text) => text.direction === "inbound")
        expect(picture?.attachments).toEqual([
            {
                name: "car.jpg",
                type: null,
                url: "https://crm.example.com/conversations-assets/car.jpg"
            }
        ])
        const sent = texts.find((text) => text.direction === "outbound")
        expect(sent?.sent_by).toBe(ada_id)

        // The call with its transcript, and where its recording is
        const [call] = await database.select().from(phone_calls)
        expect(call).toMatchObject({
            outcome: "answered",
            duration_seconds: 95,
            answered_by: ada_id,
            recording_url:
                "https://services.leadconnectorhq.com/conversations/messages/hl-call/locations/location-test/recording",
            transcript_lines: [
                {
                    speaker: "team",
                    content: "Hi Maria… how are you?",
                    start: 0.5,
                    end: 2
                },
                { speaker: "contact", content: "Hi!", start: 2.4, end: 4 }
            ]
        })

        // The Instagram message on a profile made for it
        const [direct] = await database.select().from(social_messages)
        expect(direct).toMatchObject({
            body: "Saw your post!",
            direction: "inbound"
        })

        // The appointment on its calendar, with its note
        const [calendar] = await database.select().from(calendars)
        expect(calendar).toMatchObject({
            name: "Consultation",
            duration_minutes: 30,
            assigned_to: ada_id
        })
        const [appointment] = await database.select().from(appointments)
        expect(appointment).toMatchObject({
            calendar_id: calendar?.id,
            status: "done",
            location: "12 Gate Rd"
        })
        const written = await database.select().from(notes)
        expect(written.map((note) => note.body).sort()).toEqual([
            "Bring the paint gauge",
            "Over to you @Ada",
            "Prefers mornings"
        ])

        // The tasks, the done one done when HighLevel last changed it
        const kept = await database.select().from(tasks)
        expect(
            kept.find((task) => task.title === "Call back")?.completed_at
        ).toEqual(new Date(since(3)))

        // Everything she was sent kept beside her, but never her SSN
        const [record] = await database
            .select()
            .from(external_ids)
            .where(eq(external_ids.record_table, "contacts"))
        expect(record?.data).toMatchObject({ id: "hl-maria" })
        expect(record?.data).not.toHaveProperty("ssn")
    })

    test("an email thread is a reply chain", async () => {
        const { database, context } = await setUp(account())
        await importContact(context, "hl-maria")
        const emails = await database
            .select()
            .from(email_messages)
            .orderBy(email_messages.sent_at)
        expect(
            emails.map((email) => ({
                id: email.header_message_id,
                answers: email.in_reply_to,
                references: email.reference_ids,
                root: email.thread_root,
                status: email.status,
                body: email.body
            }))
        ).toEqual([
            {
                id: "<hl-email-1@highlevel.invalid>",
                answers: null,
                references: [],
                root: "<hl-email-1@highlevel.invalid>",
                status: "sent",
                body: "Here's your quote."
            },
            {
                id: "<hl-email-2@highlevel.invalid>",
                answers: "<hl-email-1@highlevel.invalid>",
                references: ["<hl-email-1@highlevel.invalid>"],
                root: "<hl-email-1@highlevel.invalid>",
                status: "received",
                body: "Looks good!"
            },
            {
                // HighLevel says it answers the first
                id: "<hl-email-3@highlevel.invalid>",
                answers: "<hl-email-1@highlevel.invalid>",
                references: ["<hl-email-1@highlevel.invalid>"],
                root: "<hl-email-1@highlevel.invalid>",
                status: "sent",
                body: "Booked you in."
            }
        ])
    })

    test("their fields come in by their kinds, a file's left out", async () => {
        const { database, context } = await setUp(account())
        const counts = await importContact(context, "hl-maria")
        const values = await database
            .select()
            .from(record_fields)
            .orderBy(record_fields.name)
        expect(
            values.map((value) => [
                value.name,
                value.text_value ??
                    value.number_value ??
                    value.date_value ??
                    value.choices
            ])
        ).toEqual([
            ["birthday", "1990-04-12"],
            ["budget", 125050],
            ["color-style", "Matte black"],
            ["source", "Google"]
        ])
        expect(counts.fields_written).toBe(4)
        const defined = await database.select().from(fields)
        expect(
            defined.find((field) => field.name === "color-style")
        ).toMatchObject({
            label: "Color / Style",
            kind: "choice",
            options: ["Matte black", "Gloss white"]
        })
        expect(defined.some((field) => field.name === "photo")).toBe(false)
    })

    test("a run again brings what changed there, and keeps what changed here", async () => {
        const fake = account()
        const { database, context } = await setUp(fake)
        await importContact(context, "hl-maria")
        const [maria] = await database.select().from(contacts)
        if (maria === undefined) {
            throw new Error("No contact")
        }
        // Changed here: her first name and her source
        await database
            .update(contacts)
            .set({ first_name: "Mari" })
            .where(eq(contacts.id, maria.id))
        await database
            .update(record_fields)
            .set({ text_value: "Referral" })
            .where(
                and(
                    eq(record_fields.record_id, maria.id),
                    eq(record_fields.name, "source")
                )
            )
        // Changed there: her names, her source, her tags and her budget
        const [record] = fake.contacts
        if (record === undefined) {
            throw new Error("No record")
        }
        fake.contacts = [
            {
                ...record,
                firstName: "Maria José",
                lastName: "Santos-Ruiz",
                source: "Facebook",
                tags: ["customer"],
                customFields: [{ id: "field-budget", value: 900 }]
            }
        ]
        await importContact(context, "hl-maria")

        const [after] = await database.select().from(contacts)
        expect(after).toMatchObject({
            first_name: "Mari",
            last_name: "Santos-Ruiz",
            tags: ["customer"]
        })
        const values = await database.select().from(record_fields)
        const value = (name: string) => values.find((one) => one.name === name)
        expect(value("source")?.text_value).toBe("Referral")
        expect(value("budget")?.number_value).toBe(90000)
        // HighLevel cleared her color, which was still HighLevel's here
        expect(value("color-style")).toBeUndefined()

        // Nothing brought twice
        expect(await database.select().from(phone_messages)).toHaveLength(2)
        expect(await database.select().from(email_messages)).toHaveLength(3)
        expect(await database.select().from(notes)).toHaveLength(3)
        expect(await database.select().from(phone_numbers)).toHaveLength(1)
    })

    test("someone already here by their email is the same contact", async () => {
        const { database, context } = await setUp(account())
        await importContact(context, "hl-maria")
        // HighLevel's duplicate of her, by the same address
        const fake = account()
        const [record] = fake.contacts
        if (record === undefined) {
            throw new Error("No record")
        }
        fake.contacts = [{ ...record, id: "hl-maria-again", phone: null }]
        const { highlevel } = fakeHighLevel(fake)
        await importContact({ ...context, highlevel }, "hl-maria-again")
        expect(await database.select().from(contacts)).toHaveLength(1)
        const ids = await database
            .select({ external_id: external_ids.external_id })
            .from(external_ids)
            .where(eq(external_ids.record_table, "contacts"))
        expect(ids.map((id) => id.external_id).sort()).toEqual([
            "hl-maria",
            "hl-maria-again"
        ])
    })
})

describe("a field's value", () => {
    const choice = {
        name: "color",
        label: "Color",
        kind: "choice" as const,
        options: ["Red", "Blue"]
    }

    test("is read as its kind keeps it", () => {
        expect(
            readValue({ ...choice, kind: "money", options: [] }, "$1,200")
        ).toEqual({ ok: true, data: 120000 })
        expect(
            readValue(
                { ...choice, kind: "date", options: [] },
                1_700_000_000_000
            )
        ).toEqual({ ok: true, data: "2023-11-14" })
        expect(readValue(choice, "blue")).toEqual({ ok: true, data: "Blue" })
        expect(
            readValue({ ...choice, kind: "choices" }, ["red", "Green"])
        ).toEqual({ ok: true, data: ["Red", "Green"] })
        // A string spread a character a key, as some integrations write one
        expect(
            readValue(
                { ...choice, kind: "text", options: [] },
                {
                    "0": "h",
                    "1": "i"
                }
            )
        ).toEqual({ ok: true, data: "hi" })
        expect(readValue(choice, "  ")).toEqual({ ok: true, data: null })
    })

    test("that doesn't fit its kind says why", () => {
        expect(
            readValue({ ...choice, kind: "number", options: [] }, "lots")
        ).toEqual({ ok: false, error: "Not a number" })
        expect(
            readValue({ ...choice, kind: "text", options: [] }, [
                { url: "https://example.com/file" }
            ])
        ).toMatchObject({ ok: false })
    })
})
