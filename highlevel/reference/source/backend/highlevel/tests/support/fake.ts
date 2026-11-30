import type { HighLevel } from "../../index"
import type {
    HighLevelAppointment,
    HighLevelCalendar,
    HighLevelContact,
    HighLevelConversation,
    HighLevelCustomField,
    HighLevelEmail,
    HighLevelMessage,
    HighLevelNote,
    HighLevelSentence,
    HighLevelTask,
    HighLevelUser
} from "../../records"
import { dateOf } from "../../records"

// A sub-account in memory, answering as the wrapper does (../../index.ts),
// for a test of the import to hand it in HighLevel's place. Every record in
// it is made up by the test: no real lead's data goes in a test.

export type FakeAccount = {
    name: string
    users: HighLevelUser[]
    calendars: HighLevelCalendar[]
    fields: HighLevelCustomField[]
    contacts: HighLevelContact[]
    // By contact, by conversation, by email, by call
    conversations: Record<string, HighLevelConversation[]>
    messages: Record<string, HighLevelMessage[]>
    emails: Record<string, HighLevelEmail>
    transcripts: Record<string, HighLevelSentence[]>
    notes: Record<string, HighLevelNote[]>
    tasks: Record<string, HighLevelTask[]>
    appointments: Record<string, HighLevelAppointment[]>
    // Until when the day's calls are down to each work's reserve, as the
    // pacer would say (pacing.ts), when a test says they are
    held: { import?: number; background?: number }
}

/** An empty account, for a test to fill in. */
export function emptyAccount(): FakeAccount {
    return {
        name: "Acme Detailing",
        users: [],
        calendars: [],
        fields: [],
        contacts: [],
        conversations: {},
        messages: {},
        emails: {},
        transcripts: {},
        notes: {},
        tasks: {},
        appointments: {},
        held: {}
    }
}

/**
 * The wrapper over `account`, which counts the calls it's asked: each by
 * its name and what it named, and a call in the background lane with
 * `background ` before it.
 */
export function fakeHighLevel(account: FakeAccount) {
    const asked: string[] = []
    const missing = { reason: "not-found" as const, message: "No such thing" }
    const lanes = new Map<string, HighLevel>()
    const inLane = (lane: "default" | "background") => {
        const made = lanes.get(lane) ?? calls(lane)
        lanes.set(lane, made)
        return made
    }
    const calls = (lane: "default" | "background"): HighLevel => {
        const asked_for = (what: string) =>
            asked.push(lane === "background" ? `background ${what}` : what)
        return {
            location_id: "location-test",
            background: () => inLane("background"),
            // Until the moment the test gave, as the pacer holds until the
            // day starts again
            heldToday: (work) => {
                const until = account.held[work]
                return until !== undefined && Date.now() < until ? until : null
            },
            location: async () => {
                asked_for("location")
                return {
                    ok: true,
                    data: {
                        id: "location-test",
                        name: account.name,
                        timezone: null,
                        country: "US"
                    }
                }
            },
            users: async () => {
                asked_for("users")
                return { ok: true, data: account.users }
            },
            customFields: async () => {
                asked_for("customFields")
                return { ok: true, data: account.fields }
            },
            calendars: async () => {
                asked_for("calendars")
                return { ok: true, data: account.calendars }
            },
            contacts: async (_after, order = "added") => {
                asked_for(`contacts by ${order}`)
                // As the test lists them, or the last changed first
                const changed = (contact: HighLevelContact) =>
                    dateOf(contact.dateUpdated)?.getTime() ?? 0
                return {
                    ok: true,
                    data: {
                        contacts:
                            order === "added"
                                ? account.contacts
                                : [...account.contacts].sort(
                                      (one, other) =>
                                          changed(other) - changed(one)
                                  ),
                        total: account.contacts.length,
                        next: null
                    }
                }
            },
            contact: async (id) => {
                asked_for(`contact ${id}`)
                const contact = account.contacts.find((one) => one.id === id)
                return contact === undefined
                    ? { ok: false, error: missing }
                    : { ok: true, data: contact }
            },
            conversations: async (contact_id) => {
                asked_for(`conversations ${contact_id}`)
                return {
                    ok: true,
                    data: account.conversations[contact_id] ?? []
                }
            },
            activeConversations: async () => {
                asked_for("active conversations")
                const moment = (conversation: HighLevelConversation) =>
                    dateOf(conversation.lastMessageDate)?.getTime() ?? 0
                return {
                    ok: true,
                    data: {
                        conversations: Object.values(account.conversations)
                            .flat()
                            .sort((one, other) => moment(other) - moment(one)),
                        next: null
                    }
                }
            },
            messages: async (conversation_id) => {
                asked_for(`messages ${conversation_id}`)
                return {
                    ok: true,
                    data: {
                        messages: account.messages[conversation_id] ?? [],
                        next: null
                    }
                }
            },
            email: async (id) => {
                asked_for(`email ${id}`)
                const email = account.emails[id]
                return email === undefined
                    ? { ok: false, error: missing }
                    : { ok: true, data: email }
            },
            transcript: async (message_id) => {
                asked_for(`transcript ${message_id}`)
                return {
                    ok: true,
                    data: account.transcripts[message_id] ?? null
                }
            },
            recordingAddress: (message_id) =>
                `https://services.leadconnectorhq.com/conversations/messages/${message_id}/locations/location-test/recording`,
            notes: async (contact_id) => {
                asked_for(`notes ${contact_id}`)
                return { ok: true, data: account.notes[contact_id] ?? [] }
            },
            tasks: async (contact_id) => {
                asked_for(`tasks ${contact_id}`)
                return { ok: true, data: account.tasks[contact_id] ?? [] }
            },
            appointments: async (contact_id) => {
                asked_for(`appointments ${contact_id}`)
                return {
                    ok: true,
                    data: account.appointments[contact_id] ?? []
                }
            },
            events: async (calendar_id, from, to) => {
                asked_for(`events ${calendar_id}`)
                return {
                    ok: true,
                    data: Object.values(account.appointments)
                        .flat()
                        .filter((appointment) => {
                            const start = dateOf(
                                appointment.startTime
                            )?.getTime()
                            return (
                                appointment.calendarId === calendar_id &&
                                start !== undefined &&
                                start >= from &&
                                start <= to
                            )
                        })
                }
            }
        }
    }
    return { highlevel: inLane("default"), asked }
}
