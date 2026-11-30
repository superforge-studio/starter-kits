import { describe, expect, test } from "vitest"
import { type Clock, limitsOf, Pacer } from "../pacing"

// The pace HighLevel is called at: a share of the location's burst limit,
// what its answers say of the limit taken in, and a pause after a 429

// A clock that moves only when something waits on it
function virtualClock() {
    let now = 1_000_000
    const waits: number[] = []
    const clock: Clock = {
        now: () => now,
        wait: async (milliseconds) => {
            waits.push(milliseconds)
            now += milliseconds
        }
    }
    return { clock, waits, advance: (by: number) => (now += by) }
}

// What an answer says of the burst alone
function burst(max: number, interval_milliseconds: number, remaining: number) {
    return {
        max,
        interval_milliseconds,
        remaining,
        daily_remaining: null,
        daily_reset_milliseconds: null
    }
}

describe("Pacer", () => {
    test("lets a share of the burst through, then waits for the window", async () => {
        const { clock, waits } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(burst(10, 1000, 10))
        for (let call = 0; call < 6; call += 1) {
            await pacer.turn()
        }
        expect(waits).toEqual([])
        await pacer.turn()
        expect(waits).toEqual([1000])
    })

    test("pauses when HighLevel says the window is used up", async () => {
        const { clock, waits } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(burst(100, 10_000, 1))
        await pacer.turn()
        expect(waits).toEqual([10_000])
    })

    test("a 429's pause holds every call until it's over", async () => {
        const { clock, waits } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.pause(2500)
        await pacer.turn()
        expect(waits).toEqual([2500])
    })
})

test("reads the limit headers, missing or garbled ones as unknown", () => {
    expect(
        limitsOf(
            new Headers({
                "x-ratelimit-max": "100",
                "x-ratelimit-interval-milliseconds": "10000",
                "x-ratelimit-remaining": "nope",
                "x-ratelimit-daily-remaining": "195141",
                "x-ratelimit-daily-reset": "55795000"
            })
        )
    ).toEqual({
        max: 100,
        interval_milliseconds: 10_000,
        remaining: null,
        daily_remaining: 195_141,
        daily_reset_milliseconds: 55_795_000
    })
})

describe("the background lane", () => {
    test("takes a third of the share, leaving the rest to the default lane", async () => {
        const { clock, waits } = virtualClock()
        const pacer = new Pacer(clock)
        // Six calls a second, two of them in the background
        pacer.heard(burst(10, 1000, 10))
        await pacer.turn("background")
        await pacer.turn("background")
        for (let call = 0; call < 4; call += 1) {
            await pacer.turn()
        }
        expect(waits).toEqual([])

        // A third in the background waits for the window
        await pacer.turn("background")
        expect(waits).toEqual([1000])
    })

    test("leaves the default lane its share while the background waits", async () => {
        const { clock, waits } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(burst(10, 1000, 10))
        await pacer.turn("background")
        await pacer.turn("background")
        await pacer.turn()
        expect(waits).toEqual([])
    })
})

describe("the day's calls", () => {
    const HOUR = 60 * 60 * 1000

    // An answer that leaves `remaining` of the day, which starts again in
    // three hours
    const day = (remaining: number) => ({
        ...burst(100, 10_000, 90),
        daily_remaining: remaining,
        daily_reset_milliseconds: 3 * HOUR
    })

    test("hold nothing while no answer has said", () => {
        const { clock } = virtualClock()
        const pacer = new Pacer(clock)
        expect(pacer.heldToday("import")).toBeNull()
        expect(pacer.heldToday("background")).toBeNull()
    })

    test("hold the import at the reserve, leaving it to keeping current", async () => {
        const { clock } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(day(20_001))
        expect(pacer.heldToday("import")).toBeNull()

        // One more call, counted before the next answer says so
        await pacer.turn()
        expect(pacer.heldToday("import")).toBe(clock.now() + 3 * HOUR)
        expect(pacer.heldToday("background")).toBeNull()
    })

    test("hold keeping current at its smaller reserve, leaving the last to anything else", () => {
        const { clock } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(day(5_000))
        const resets_at = clock.now() + 3 * HOUR
        expect(pacer.heldToday("import")).toBe(resets_at)
        expect(pacer.heldToday("background")).toBe(resets_at)
    })

    test("hold nothing once the day has started again", () => {
        const { clock, advance } = virtualClock()
        const pacer = new Pacer(clock)
        pacer.heard(day(100))
        advance(3 * HOUR)
        expect(pacer.heldToday("import")).toBeNull()
    })
})
