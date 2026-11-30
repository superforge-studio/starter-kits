import { describe, expect, test } from "vitest"
import { highLevelClient } from "../client"
import type { Clock } from "../pacing"

// The calls to HighLevel: tried again while it's worth it, refused with
// HighLevel's reason, and each row checked on its own. Against a fetch that
// answers as HighLevel does, with made-up records, and a clock that never
// really waits.

// A clock that moves only when the client waits on it, so a 429's pause
// passes at once
let now = Date.UTC(2026, 10, 2)
const clock: Clock = {
    now: () => now,
    wait: async (milliseconds) => {
        now += milliseconds
    }
}

type Call = { url: URL; init: RequestInit }

// A fetch that answers each call with the next of `answers`, and the client
// it's handed to
function clientWith(answers: ((call: Call) => Response)[]) {
    const calls: Call[] = []
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input)
        const call = { url, init: init ?? {} }
        calls.push(call)
        const answer = answers[Math.min(calls.length - 1, answers.length - 1)]
        if (answer === undefined) {
            throw new Error("No answer for the call")
        }
        return answer(call)
    }
    const highlevel = highLevelClient({
        token: "pit-test-token",
        location_id: "location123",
        fetch,
        clock
    })
    return { highlevel, calls }
}

function json(status: number, body: unknown) {
    return () =>
        new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" }
        })
}

describe("each call", () => {
    test("sends the token and the endpoint's version", async () => {
        const { highlevel, calls } = clientWith([json(200, { users: [] })])
        await highlevel.users()
        const [call] = calls
        expect(call?.url.toString()).toBe(
            "https://services.leadconnectorhq.com/users/?locationId=location123"
        )
        expect(call?.init.headers).toMatchObject({
            Authorization: "Bearer pit-test-token",
            Version: "2021-07-28"
        })
    })

    test("is tried again after a 429 and a 5xx", async () => {
        const { highlevel, calls } = clientWith([
            json(429, { message: "Too many requests" }),
            json(502, { message: "Bad gateway" }),
            json(200, { users: [{ id: "user1", email: "ada@example.com" }] })
        ])
        const read = await highlevel.users()
        expect(read).toMatchObject({ ok: true, data: [{ id: "user1" }] })
        expect(calls).toHaveLength(3)
    })

    test("gives up as unavailable after its last try", async () => {
        const { highlevel, calls } = clientWith([
            json(503, { message: "Down" })
        ])
        const read = await highlevel.users()
        expect(read).toMatchObject({
            ok: false,
            error: { reason: "unavailable" }
        })
        expect(calls).toHaveLength(5)
    })

    test("says why HighLevel refused it", async () => {
        const { highlevel } = clientWith([
            json(401, { message: "Invalid Private Integration token" })
        ])
        expect(await highlevel.users()).toEqual({
            ok: false,
            error: {
                reason: "refused",
                message: "Invalid Private Integration token"
            }
        })
    })

    test("leaves out a row that isn't the shape, and keeps the rest", async () => {
        const { highlevel } = clientWith([
            json(200, {
                notes: [
                    { id: "note1", body: "Called about the gate" },
                    { body: "No ID at all" }
                ]
            })
        ])
        const read = await highlevel.notes("contact1")
        expect(read.ok && read.data.map((note) => note.id)).toEqual(["note1"])
    })
})

describe("reads", () => {
    test("a transcript HighLevel doesn't have is none", async () => {
        const { highlevel } = clientWith([
            json(400, {
                message: "Transcription does not exist with id call1"
            })
        ])
        expect(await highlevel.transcript("call1")).toEqual({
            ok: true,
            data: null
        })
    })

    test("a transcript comes in the order it was said", async () => {
        const { highlevel } = clientWith([
            json(200, [
                {
                    mediaChannel: "1",
                    sentenceIndex: "1",
                    startTime: "4.2",
                    endTime: "6",
                    transcript: "Hi there"
                },
                {
                    mediaChannel: "2",
                    sentenceIndex: "0",
                    startTime: "0.5",
                    endTime: "3.9",
                    transcript: "Thanks for calling"
                }
            ])
        ])
        const read = await highlevel.transcript("call1")
        expect(read.ok && read.data?.map((one) => one.transcript)).toEqual([
            "Thanks for calling",
            "Hi there"
        ])
    })

    test("pages the contacts by where the last one ended", async () => {
        const full = Array.from({ length: 100 }, (_, at) => ({
            id: `contact${at}`,
            searchAfter: [1_700_000_000_000 - at, `contact${at}`]
        }))
        const { highlevel, calls } = clientWith([
            json(200, { contacts: full, total: 101 }),
            json(200, { contacts: [{ id: "contact100" }], total: 101 })
        ])
        const first = await highlevel.contacts(null)
        expect(first.ok && first.data.next).toEqual([
            1_700_000_000_000 - 99,
            "contact99"
        ])
        const second = await highlevel.contacts(
            first.ok ? first.data.next : null
        )
        expect(second.ok && second.data.next).toBeNull()
        expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({
            searchAfter: [1_700_000_000_000 - 99, "contact99"]
        })
    })
})
