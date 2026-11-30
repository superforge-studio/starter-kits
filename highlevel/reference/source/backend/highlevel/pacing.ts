// How fast the app calls HighLevel: within the location's burst limit,
// which HighLevel states on every answer (`x-ratelimit-max` calls each
// `x-ratelimit-interval-milliseconds`, 100 every 10 seconds as documented)
// and which every app on the location shares. One business is one
// location, and DBOS runs an import in one process at a time, so the
// pacing is kept here, in the process, rather than in Postgres as a
// limiter for many accounts at once would keep it. A call that
// lands over the limit anyway, while two deployments overlap, is answered
// 429 and tried again after the window (client.ts).
//
// Calls go in one of two lanes. The import's, and anything a person waits
// on, are the default lane, which may take the whole share. Keeping the
// copy current (sync/) is the background lane, which may take only a third
// of it, so an import run beside it always has the rest of each window.
//
// HighLevel caps the day too, 200,000 calls on a typical sub-account
// (`x-ratelimit-limit-daily`), shared by everything on the token, and
// says on each answer how many are left (`x-ratelimit-daily-remaining`)
// and how long until the day starts again (`x-ratelimit-daily-reset`, in
// milliseconds; read on a live answer, Nov 26, 2026). Past it, every call
// is a 429 until the reset. So the pacer keeps a reserve of the day's
// calls: the import holds once 20,000 are left, which leaves them to
// keeping the copy current, and keeping it current holds once 5,000 are
// left, which leaves those to anything else on the token. What holds is
// the work's to wait out (`heldToday`), between its steps, since a wait of
// hours can't sit inside a call.

/** What the pacer reads off an answer's headers. */
export type Limits = {
    max: number | null
    interval_milliseconds: number | null
    remaining: number | null
    // The day's calls left, and how long until the day starts again
    daily_remaining: number | null
    daily_reset_milliseconds: number | null
}

/** The work that holds once the day's calls run low. */
export type HeldWork = "import" | "background"

/**
 * Which share a call may take: `default` the whole of the pacer's, and
 * `background` a third of it, for reads nobody is waiting on.
 */
export type Lane = "default" | "background"

/** A clock and a way to wait, which the tests replace. */
export type Clock = {
    now(): number
    wait(milliseconds: number): Promise<void>
}

export const SYSTEM_CLOCK: Clock = {
    now: () => Date.now(),
    wait: (milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))
}

// HighLevel's documented burst limit, until an answer says otherwise
const MAX = 100
const INTERVAL_MILLISECONDS = 10_000

// The share of the burst this takes, leaving the rest to the other apps on
// the location and to a second deployment while one goes out
const SHARE = 0.6

// The part of that share the background lane may take in a window
const BACKGROUND_SHARE = 1 / 3

// How many of the day's calls each work leaves for what comes after it
const DAILY_RESERVES: Record<HeldWork, number> = {
    import: 20_000,
    background: 5_000
}

// The longest a day's reset is ever waited for, whatever an answer says
const LONGEST_DAY = 24 * 60 * 60 * 1000

export class Pacer {
    readonly #clock: Clock
    // When each call in the window went out, oldest first, and its lane
    #sent: { at: number; lane: Lane }[] = []
    #max = MAX
    #interval = INTERVAL_MILLISECONDS
    // When HighLevel said the window's calls were all used, until then
    #paused_until = 0
    // The day's calls left, as the last answer said less each call sent
    // since, and when the day starts again; null until an answer says
    #daily: { remaining: number; resets_at: number } | null = null

    constructor(clock: Clock = SYSTEM_CLOCK) {
        this.#clock = clock
    }

    /** Waits until a call in `lane` may go out, then counts it. */
    async turn(lane: Lane = "default") {
        for (;;) {
            const now = this.#clock.now()
            this.#sent = this.#sent.filter(
                (call) => call.at > now - this.#interval
            )
            const allowed = Math.max(1, Math.floor(this.#max * SHARE))
            const oldest = this.#sent[0]
            const background = this.#sent.filter(
                (call) => call.lane === "background"
            )
            const oldest_background = background[0]
            const background_allowed = Math.max(
                1,
                Math.floor(allowed * BACKGROUND_SHARE)
            )
            if (now < this.#paused_until) {
                await this.#clock.wait(this.#paused_until - now)
            } else if (this.#sent.length >= allowed && oldest !== undefined) {
                await this.#clock.wait(oldest.at + this.#interval - now)
            } else if (
                lane === "background" &&
                background.length >= background_allowed &&
                oldest_background !== undefined
            ) {
                await this.#clock.wait(
                    oldest_background.at + this.#interval - now
                )
            } else {
                this.#sent.push({ at: now, lane })
                if (this.#daily !== null) {
                    this.#daily.remaining -= 1
                }
                return
            }
        }
    }

    /**
     * When the day's calls are down to the reserve `work` leaves, the moment
     * the day starts again, which it waits for; null while there are enough,
     * or while no answer has said.
     */
    heldToday(work: HeldWork): number | null {
        const daily = this.#daily
        if (daily === null || this.#clock.now() >= daily.resets_at) {
            return null
        } else if (daily.remaining <= DAILY_RESERVES[work]) {
            return daily.resets_at
        } else {
            return null
        }
    }

    /** Takes in what an answer said of the limit. */
    heard(limits: Limits) {
        if (limits.max !== null && limits.max > 0) {
            this.#max = limits.max
        }
        if (
            limits.interval_milliseconds !== null &&
            limits.interval_milliseconds > 0
        ) {
            this.#interval = limits.interval_milliseconds
        }
        if (limits.remaining !== null && limits.remaining <= 1) {
            this.pause(this.#interval)
        }
        if (
            limits.daily_remaining !== null &&
            limits.daily_reset_milliseconds !== null &&
            limits.daily_reset_milliseconds >= 0
        ) {
            this.#daily = {
                remaining: limits.daily_remaining,
                resets_at:
                    this.#clock.now() +
                    Math.min(limits.daily_reset_milliseconds, LONGEST_DAY)
            }
        }
    }

    /** Sends nothing for a while, as after a 429. */
    pause(milliseconds: number) {
        this.#paused_until = Math.max(
            this.#paused_until,
            this.#clock.now() + milliseconds
        )
    }

    /** The window HighLevel last stated, in milliseconds. */
    get interval() {
        return this.#interval
    }
}

/** What the rate limit headers on an answer say, missing ones as null. */
export function limitsOf(headers: Headers): Limits {
    return {
        max: numberOf(headers.get("x-ratelimit-max")),
        interval_milliseconds: numberOf(
            headers.get("x-ratelimit-interval-milliseconds")
        ),
        remaining: numberOf(headers.get("x-ratelimit-remaining")),
        daily_remaining: numberOf(headers.get("x-ratelimit-daily-remaining")),
        daily_reset_milliseconds: numberOf(
            headers.get("x-ratelimit-daily-reset")
        )
    }
}

// A header's number, or null for a missing or garbled one: never zero,
// which would read as no calls left
function numberOf(value: string | null) {
    if (value === null || value.trim() === "") {
        return null
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
}
