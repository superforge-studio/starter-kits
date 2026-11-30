import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"
import { z } from "zod"
import { HIGHLEVEL_LOCATION_ID } from "./app"
import { highLevelClient } from "./client"
import type { HeldWork } from "./pacing"
import type {
    ContactsAfter,
    HighLevelAppointment,
    HighLevelCalendar,
    HighLevelContact,
    HighLevelConversation,
    HighLevelCustomField,
    HighLevelEmail,
    HighLevelLocation,
    HighLevelMessage,
    HighLevelNote,
    HighLevelSentence,
    HighLevelTask,
    HighLevelUser
} from "./records"

// HighLevel, which a business may be moving off, through the one wrapper
// the import and the scheduled read call it with: `appHighLevel()`, for
// the sub-account ./app.ts names, with its Private Integration Token from
// the server's environment. It owns the token, the pacing, the retries and
// reading what HighLevel answers (client.ts), and it only reads. README.md
// here has how to set it up.

/** Why a read of HighLevel didn't work. */
export type HighLevelFailure = {
    reason:
        | "not-set-up" // No token or location: the app has no HighLevel
        | "refused" // The token isn't let do it: a wrong token, or a scope it lacks
        | "not-found" // HighLevel has no such thing, or none any more
        | "unavailable" // HighLevel couldn't be reached, or had trouble: try again
        | "unexpected" // HighLevel answered, but not with what it should have
    message: string
}

type Read<Data> = AsyncOperationResult<Data, HighLevelFailure>

/** A sub-account's data, as the import reads it. */
export type HighLevel = {
    /** The sub-account, which HighLevel calls a location. */
    location_id: string
    /**
     * The same calls in the pacer's background lane (pacing.ts), which
     * takes only a third of its share, for reads nobody is waiting on, like
     * keeping the copy current (sync/), so an import always has room.
     */
    background(): HighLevel
    /**
     * When the day's calls HighLevel allows are down to the reserve `work`
     * leaves for what comes after it (pacing.ts), the moment the day starts
     * again, in milliseconds; null while there are enough.
     */
    heldToday(work: HeldWork): number | null
    location(): Read<HighLevelLocation>
    users(): Read<HighLevelUser[]>
    customFields(): Read<HighLevelCustomField[]>
    calendars(): Read<HighLevelCalendar[]>
    /**
     * A page of contacts, newest added first, or the last changed first,
     * and where the next starts.
     */
    contacts(
        after: ContactsAfter | null,
        order?: "added" | "updated"
    ): Read<{
        contacts: HighLevelContact[]
        total: number
        next: ContactsAfter | null
    }>
    /** One contact, with every field, which the search leaves some of out. */
    contact(id: string): Read<HighLevelContact>
    conversations(contact_id: string): Read<HighLevelConversation[]>
    /**
     * A page of the sub-account's conversations, the latest message's first,
     * and the sort value the next page starts after.
     */
    activeConversations(after: number | null): Read<{
        conversations: HighLevelConversation[]
        next: number | null
    }>
    /** A page of a conversation's messages, newest first, and the next. */
    messages(
        conversation_id: string,
        after: string | null
    ): Read<{ messages: HighLevelMessage[]; next: string | null }>
    email(id: string): Read<HighLevelEmail>
    /** A call's transcript, or null when it has none. */
    transcript(message_id: string): Read<HighLevelSentence[] | null>
    /**
     * Where HighLevel serves a call's recording, read with the token: the
     * only address it gives for one, since it never lists it on the call.
     */
    recordingAddress(message_id: string): string
    notes(contact_id: string): Read<HighLevelNote[]>
    tasks(contact_id: string): Read<HighLevelTask[]>
    appointments(contact_id: string): Read<HighLevelAppointment[]>
    /**
     * A calendar's appointments that start between `from` and `to`, in
     * milliseconds.
     */
    events(
        calendar_id: string,
        from: number,
        to: number
    ): Read<HighLevelAppointment[]>
}

/**
 * The variable HighLevel is read with: the sub-account's Private
 * Integration Token, made in HighLevel's settings, a secret on the app's
 * service in Railway (`.railway/app.ts`), or in a dev server's `.env`.
 */
export const highlevel_environment = z.object({
    HIGHLEVEL_PIT: z.string().trim().min(1).optional()
})

/**
 * The wrapper for the sub-account `location_id` names, with the token the
 * environment has, or why there's none.
 */
export function chooseHighLevel(
    environment: Record<string, string | undefined>,
    location_id: string | null
): OperationResult<HighLevel, HighLevelFailure> {
    const parsed = highlevel_environment.safeParse(environment)
    if (location_id === null) {
        return notSetUp(
            "HighLevel isn't set up: put the sub-account's location ID in source/backend/highlevel/app.ts, from the address HighLevel opens it at (…/location/<ID>/…)."
        )
    } else if (!parsed.success || parsed.data.HIGHLEVEL_PIT === undefined) {
        return notSetUp(
            "HighLevel isn't set up: set HIGHLEVEL_PIT, the sub-account's Private Integration Token, in .env for a dev server, or on the app's service in Railway."
        )
    }
    return {
        ok: true,
        data: highLevelClient({
            token: parsed.data.HIGHLEVEL_PIT,
            location_id
        })
    }
}

function notSetUp(message: string): { ok: false; error: HighLevelFailure } {
    return { ok: false, error: { reason: "not-set-up", message } }
}

// The server's one wrapper, once it's set up, since its pacer counts the
// calls the whole process makes
let shared: HighLevel | undefined

/**
 * The server's wrapper, for the sub-account ./app.ts names: with the token
 * on the app's service in a build, and in a dev server, the token in the
 * checkout's `.env` too, so the owner pastes it there once and it never
 * passes through a chat or a commit. Until it's set up, each call looks
 * again, so a token pasted into `.env` works without a restart.
 */
export function appHighLevel(): OperationResult<HighLevel, HighLevelFailure> {
    if (shared !== undefined) {
        return { ok: true, data: shared }
    }
    const environment = import.meta.env.DEV
        ? { ...checkoutVariables(), ...process.env }
        : process.env
    const chosen = chooseHighLevel(environment, HIGHLEVEL_LOCATION_ID)
    if (chosen.ok) {
        shared = chosen.data
    }
    return chosen
}

// What the checkout's `.env` sets, which git ignores, or nothing when
// there's no such file
function checkoutVariables(): Record<string, string | undefined> {
    try {
        return parseEnv(readFileSync(join(process.cwd(), ".env"), "utf8"))
    } catch (error) {
        console.debug("The checkout has no .env to read HIGHLEVEL_PIT from", {
            error
        })
        return {}
    }
}
