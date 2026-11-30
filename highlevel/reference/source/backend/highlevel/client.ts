import { z } from "zod"
import type { HighLevel, HighLevelFailure } from "./index"
import { type Clock, type Lane, limitsOf, Pacer, SYSTEM_CLOCK } from "./pacing"
import {
    type ContactsAfter,
    contacts_after,
    dateOf,
    highlevel_appointment,
    highlevel_calendar,
    highlevel_contact,
    highlevel_conversation,
    highlevel_custom_field,
    highlevel_date,
    highlevel_email,
    highlevel_location,
    highlevel_message,
    highlevel_note,
    highlevel_sentence,
    highlevel_task,
    highlevel_user
} from "./records"

// The calls to HighLevel's API, with a sub-account's Private Integration
// Token: each paced within the location's burst limit (pacing.ts), tried
// again after a 429, a 5xx or a dropped connection, and its answer checked
// with zod, a row at a time, since HighLevel sometimes answers a failure
// with a 200 and an error-shaped body. Each endpoint has its own dated
// `Version` header, which is part of the call: the wrong one can answer a
// 404 or another shape. The only code that holds HighLevel's address and
// the token, which goes nowhere but HighLevel. From superforge.studio's
// sync, which has read a real sub-account every few minutes since Nov 26,
// 2026.

const BASE = "https://services.leadconnectorhq.com"

// How long an answer may take
const TIMEOUT_MILLISECONDS = 30_000

// How many times one call is tried before it's given up, and how long the
// first wait between tries is, doubling after each
const ATTEMPTS = 5
const FIRST_BACKOFF_MILLISECONDS = 1000

// How many rows each page asks for
const CONTACTS_PAGE_SIZE = 100
const CONVERSATIONS_PAGE_SIZE = 100
const MESSAGES_PAGE_SIZE = 100

// Where a page of conversations ends: the last one's sort value, which
// HighLevel sends as `sort`, or else its last message's date
const conversation_sort = z.object({
    sort: z.array(z.unknown()).nullish(),
    lastMessageDate: highlevel_date
})

type Request = {
    method: "GET" | "POST"
    path: string
    query?: Record<string, string>
    // HighLevel's dated API version, which differs per endpoint
    version: string
    body?: object
}

type Answered = {
    status: number
    body: Uint8Array<ArrayBuffer>
}

export type ClientOptions = {
    token: string
    location_id: string
    fetch?: typeof fetch
    clock?: Clock
}

/** The wrapper for one sub-account, with its token. */
export function highLevelClient(options: ClientOptions): HighLevel {
    const { token, location_id } = options
    const send = options.fetch ?? fetch
    const clock = options.clock ?? SYSTEM_CLOCK
    const pacer = new Pacer(clock)
    const location = encodeURIComponent(location_id)

    const lanes = new Map<Lane, HighLevel>()

    // The calls in one lane of the pacer (pacing.ts), made once each
    function inLane(lane: Lane): HighLevel {
        const made = lanes.get(lane)
        if (made !== undefined) {
            return made
        }
        const highlevel = calls(lane)
        lanes.set(lane, highlevel)
        return highlevel
    }

    function calls(lane: Lane): HighLevel {
        // One call, tried again while it's worth it, and its answer's bytes
        async function call(
            request: Request
        ): AsyncOperationResult<Answered, HighLevelFailure> {
            const url = new URL(`${BASE}${request.path}`)
            for (const [name, value] of Object.entries(request.query ?? {})) {
                url.searchParams.set(name, value)
            }
            let backoff = FIRST_BACKOFF_MILLISECONDS
            for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
                const last = attempt === ATTEMPTS
                await pacer.turn(lane)
                let response: Response
                try {
                    response = await send(url, {
                        method: request.method,
                        headers: {
                            Authorization: `Bearer ${token}`,
                            Version: request.version,
                            Accept: "application/json",
                            ...(request.body === undefined
                                ? {}
                                : { "Content-Type": "application/json" })
                        },
                        body:
                            request.body === undefined
                                ? undefined
                                : JSON.stringify(request.body),
                        signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS)
                    })
                } catch (error) {
                    console.warn("HighLevel couldn't be reached", {
                        method: request.method,
                        path: request.path,
                        attempt,
                        error
                    })
                    if (last) {
                        return unavailable("HighLevel couldn't be reached")
                    } else {
                        await clock.wait(backoff)
                        backoff *= 2
                        continue
                    }
                }
                pacer.heard(limitsOf(response.headers))
                const body = new Uint8Array(await response.arrayBuffer())
                const status = response.status
                console.info("HighLevel answered", {
                    method: request.method,
                    path: request.path,
                    status,
                    attempt
                })
                if (status === 429 || status >= 500) {
                    if (status === 429) {
                        pacer.pause(
                            retryAfter(response.headers) ?? pacer.interval
                        )
                    }
                    if (last) {
                        return unavailable(
                            `HighLevel answered ${status}: ${messageOf(body)}`
                        )
                    } else {
                        await clock.wait(status === 429 ? 0 : backoff)
                        backoff *= 2
                        continue
                    }
                }
                return { ok: true, data: { status, body } }
            }
            return unavailable("HighLevel couldn't be reached")
        }

        // A call whose answer is JSON, checked with `schema`
        async function json<Schema extends z.ZodType>(
            request: Request,
            schema: Schema
        ): AsyncOperationResult<z.output<Schema>, HighLevelFailure> {
            const answered = await call(request)
            if (!answered.ok) {
                return answered
            }
            const { status, body } = answered.data
            if (status < 200 || status >= 300) {
                return refusal(request, status, body)
            }
            let parsed: unknown
            try {
                parsed = JSON.parse(new TextDecoder().decode(body))
            } catch (error) {
                console.error("HighLevel's answer wasn't JSON", {
                    path: request.path,
                    status,
                    error
                })
                return unexpected("HighLevel's answer wasn't JSON")
            }
            const checked = schema.safeParse(parsed)
            if (checked.success) {
                return { ok: true, data: checked.data }
            } else {
                console.error("HighLevel's answer had an unexpected shape", {
                    path: request.path,
                    status,
                    issues: checked.error.issues
                })
                return unexpected("HighLevel's answer had an unexpected shape")
            }
        }

        // A list's rows, each checked on its own: one that isn't the shape asked
        // for is logged and left out, never the page around it. Only the issues
        // are logged, never the row, which is a customer's data.
        function rows<Schema extends z.ZodType>(
            schema: Schema,
            listed: unknown[],
            path: string
        ): z.output<Schema>[] {
            return listed.flatMap((row) => {
                const checked = schema.safeParse(row)
                if (checked.success) {
                    return [checked.data]
                } else {
                    console.warn("A HighLevel row had an unexpected shape", {
                        path,
                        issues: checked.error.issues
                    })
                    return []
                }
            })
        }

        return {
            location_id,

            background() {
                return inLane("background")
            },

            heldToday(work) {
                return pacer.heldToday(work)
            },

            async location() {
                return await json(
                    {
                        method: "GET",
                        path: `/locations/${location}`,
                        version: "2021-07-28"
                    },
                    z
                        .object({ location: highlevel_location })
                        .transform(({ location }) => location)
                )
            },

            async users() {
                const path = "/users/"
                const listed = await json(
                    {
                        method: "GET",
                        path,
                        query: { locationId: location_id },
                        version: "2021-07-28"
                    },
                    z.object({ users: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_user, listed.data.users, path)
                }
            },

            async customFields() {
                const path = `/locations/${location}/customFields`
                const listed = await json(
                    { method: "GET", path, version: "2021-07-28" },
                    z.object({ customFields: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(
                        highlevel_custom_field,
                        listed.data.customFields,
                        path
                    )
                }
            },

            async calendars() {
                const path = "/calendars/"
                const listed = await json(
                    {
                        method: "GET",
                        // HighLevel answers this only with its trailing slash
                        path,
                        query: { locationId: location_id },
                        version: "2021-04-15"
                    },
                    z.object({ calendars: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_calendar, listed.data.calendars, path)
                }
            },

            async contacts(
                after: ContactsAfter | null,
                order: "added" | "updated" = "added"
            ) {
                const path = "/contacts/search"
                const searched = await json(
                    {
                        method: "POST",
                        path,
                        version: "2021-07-28",
                        body: {
                            locationId: location_id,
                            // Always the first page: `searchAfter` moves the
                            // window instead, past the search's 10,000
                            page: 1,
                            pageLimit: CONTACTS_PAGE_SIZE,
                            // By when each was added, which never changes, so
                            // an edit can't move a contact past the walk, or
                            // by when each last changed, for a read of what
                            // changed since (sync/)
                            sort: [
                                {
                                    field:
                                        order === "added"
                                            ? "dateAdded"
                                            : "dateUpdated",
                                    direction: "desc"
                                }
                            ],
                            ...(after === null ? {} : { searchAfter: after })
                        }
                    },
                    z.object({
                        contacts: z.array(z.unknown()),
                        total: z.number()
                    })
                )
                if (!searched.ok) {
                    return searched
                }
                const { contacts, total } = searched.data
                // A short page is the last one
                let next: ContactsAfter | null = null
                if (contacts.length >= CONTACTS_PAGE_SIZE) {
                    const last = z
                        .object({ searchAfter: contacts_after })
                        .safeParse(contacts.at(-1))
                    if (last.success) {
                        next = last.data.searchAfter
                    } else {
                        console.error(
                            "HighLevel sent a full page of contacts without a cursor",
                            { path, issues: last.error.issues }
                        )
                        return unexpected(
                            "HighLevel sent a full page of contacts without saying where the next starts"
                        )
                    }
                }
                return {
                    ok: true,
                    data: {
                        contacts: rows(highlevel_contact, contacts, path),
                        total,
                        next
                    }
                }
            },

            async contact(id: string) {
                return await json(
                    {
                        method: "GET",
                        path: `/contacts/${encodeURIComponent(id)}`,
                        version: "2021-07-28"
                    },
                    z
                        .object({ contact: highlevel_contact })
                        .transform(({ contact }) => contact)
                )
            },

            async conversations(contact_id: string) {
                const path = "/conversations/search"
                const listed = await json(
                    {
                        method: "GET",
                        path,
                        query: {
                            locationId: location_id,
                            contactId: contact_id,
                            limit: String(CONVERSATIONS_PAGE_SIZE)
                        },
                        version: "2021-07-28"
                    },
                    z.object({ conversations: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(
                        highlevel_conversation,
                        listed.data.conversations,
                        path
                    )
                }
            },

            async activeConversations(after: number | null) {
                const path = "/conversations/search"
                const listed = await json(
                    {
                        method: "GET",
                        path,
                        query: {
                            locationId: location_id,
                            limit: String(CONVERSATIONS_PAGE_SIZE),
                            sortBy: "last_message_date",
                            sort: "desc",
                            ...(after === null
                                ? {}
                                : { startAfterDate: String(after) })
                        },
                        version: "2021-07-28"
                    },
                    z.object({ conversations: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                const { conversations } = listed.data
                // A short page is the last one. HighLevel pages by the last
                // one's sort value alone, which it sends as `sort`, its
                // last message's date
                let next: number | null = null
                if (conversations.length >= CONVERSATIONS_PAGE_SIZE) {
                    const last = conversation_sort.safeParse(
                        conversations.at(-1)
                    )
                    const [sorted] = last.success ? (last.data.sort ?? []) : []
                    const dated = last.success
                        ? dateOf(last.data.lastMessageDate)
                        : null
                    if (typeof sorted === "number") {
                        next = sorted
                    } else if (dated !== null) {
                        next = dated.getTime()
                    } else {
                        console.warn(
                            "HighLevel sent a full page of conversations without a cursor",
                            { path }
                        )
                    }
                }
                return {
                    ok: true,
                    data: {
                        conversations: rows(
                            highlevel_conversation,
                            conversations,
                            path
                        ),
                        next
                    }
                }
            },

            async messages(conversation_id: string, after: string | null) {
                const path = `/conversations/${encodeURIComponent(conversation_id)}/messages`
                const listed = await json(
                    {
                        method: "GET",
                        path,
                        query: {
                            limit: String(MESSAGES_PAGE_SIZE),
                            ...(after === null ? {} : { lastMessageId: after })
                        },
                        version: "2021-04-15"
                    },
                    z.object({
                        messages: z.object({
                            lastMessageId: z.string().nullish(),
                            nextPage: z.boolean().nullish(),
                            messages: z.array(z.unknown())
                        })
                    })
                )
                if (!listed.ok) {
                    return listed
                }
                const { lastMessageId, nextPage, messages } =
                    listed.data.messages
                return {
                    ok: true,
                    data: {
                        messages: rows(highlevel_message, messages, path),
                        next:
                            nextPage === true &&
                            typeof lastMessageId === "string"
                                ? lastMessageId
                                : null
                    }
                }
            },

            async email(id: string) {
                return await json(
                    {
                        method: "GET",
                        path: `/conversations/messages/email/${encodeURIComponent(id)}`,
                        version: "2021-04-15"
                    },
                    z
                        .object({ emailMessage: highlevel_email })
                        .transform(({ emailMessage }) => emailMessage)
                )
            },

            async transcript(message_id: string) {
                const path = `/conversations/locations/${location}/messages/${encodeURIComponent(message_id)}/transcription`
                const read = await json(
                    { method: "GET", path, version: "2021-07-28" },
                    z.array(z.unknown())
                )
                if (!read.ok) {
                    // A call made while transcription was off has none, which
                    // HighLevel answers with a 400 ("Transcription does not
                    // exist")
                    if (read.error.reason === "not-found") {
                        return { ok: true, data: null }
                    } else {
                        return read
                    }
                }
                const sentences = rows(
                    highlevel_sentence,
                    read.data,
                    path
                ).sort((one, other) => one.sentenceIndex - other.sentenceIndex)
                return {
                    ok: true,
                    data: sentences.length === 0 ? null : sentences
                }
            },

            recordingAddress(message_id: string) {
                return `${BASE}/conversations/messages/${encodeURIComponent(message_id)}/locations/${location}/recording`
            },

            async notes(contact_id: string) {
                const path = `/contacts/${encodeURIComponent(contact_id)}/notes`
                const listed = await json(
                    { method: "GET", path, version: "2021-07-28" },
                    z.object({ notes: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_note, listed.data.notes, path)
                }
            },

            async tasks(contact_id: string) {
                const path = `/contacts/${encodeURIComponent(contact_id)}/tasks`
                const listed = await json(
                    { method: "GET", path, version: "2021-07-28" },
                    z.object({ tasks: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_task, listed.data.tasks, path)
                }
            },

            async appointments(contact_id: string) {
                const path = `/contacts/${encodeURIComponent(contact_id)}/appointments`
                const listed = await json(
                    { method: "GET", path, version: "2021-07-28" },
                    z.object({ events: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_appointment, listed.data.events, path)
                }
            },

            async events(calendar_id: string, from: number, to: number) {
                const path = "/calendars/events"
                const listed = await json(
                    {
                        method: "GET",
                        path,
                        query: {
                            locationId: location_id,
                            calendarId: calendar_id,
                            startTime: String(from),
                            endTime: String(to)
                        },
                        version: "2021-04-15"
                    },
                    z.object({ events: z.array(z.unknown()) })
                )
                if (!listed.ok) {
                    return listed
                }
                return {
                    ok: true,
                    data: rows(highlevel_appointment, listed.data.events, path)
                }
            }
        }
    }

    return inLane("default")
}

// What HighLevel's refusal says, as a failure the import can act on
function refusal(
    request: Request,
    status: number,
    body: Uint8Array<ArrayBuffer>
): { ok: false; error: HighLevelFailure } {
    const message = messageOf(body)
    console.warn("HighLevel refused a call", {
        method: request.method,
        path: request.path,
        status,
        message
    })
    if (status === 401 || status === 403) {
        return { ok: false, error: { reason: "refused", message } }
    } else if (
        status === 404 ||
        status === 422 ||
        (status === 400 && /does not exist|not found/i.test(message))
    ) {
        return { ok: false, error: { reason: "not-found", message } }
    } else {
        return { ok: false, error: { reason: "unexpected", message } }
    }
}

// The message an error answer carries, `message` as a string or a list,
// or its status when it has none
function messageOf(body: Uint8Array<ArrayBuffer>) {
    const text = new TextDecoder().decode(body)
    const parsed = z
        .object({
            message: z.union([z.string(), z.array(z.string())]).nullish()
        })
        .safeParse(safeJson(text))
    if (
        parsed.success &&
        parsed.data.message !== null &&
        parsed.data.message !== undefined
    ) {
        return Array.isArray(parsed.data.message)
            ? parsed.data.message.join("; ")
            : parsed.data.message
    } else {
        return text.slice(0, 200)
    }
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text)
    } catch (error) {
        // An answer that isn't JSON, like a gateway's error page: read as
        // text by the caller, which already has it
        console.debug("HighLevel's error answer wasn't JSON", { error })
        return null
    }
}

// How long a 429 says to wait, in milliseconds, or null when it doesn't
function retryAfter(headers: Headers) {
    const value = headers.get("retry-after")
    if (value === null) {
        return null
    }
    const seconds = Number(value)
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null
}

function unavailable(message: string): { ok: false; error: HighLevelFailure } {
    return { ok: false, error: { reason: "unavailable", message } }
}

function unexpected(message: string): { ok: false; error: HighLevelFailure } {
    return { ok: false, error: { reason: "unexpected", message } }
}
