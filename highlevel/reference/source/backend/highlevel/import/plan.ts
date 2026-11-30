import type { JobPlan } from "@/backend/jobs/define"
import type { Database } from "@/database"
import { DAY } from "@/utilities/primitives/durations"
import { PHONE_COUNTRY } from "../app"
import type { HighLevel, HighLevelFailure } from "../index"
import { addressesOf, ownerOf } from "./contacts"
import { findExternalRecord } from "./external"
import { definitionOf, isContacts, PROPERTY_FIELDS } from "./fields"
import { teamOf } from "./setup"

// An import's dry run: what it would bring from which sub-account, read from
// HighLevel and changing nothing. Before that, it reads once from each list
// the import needs, and names the scope a token is missing for each one
// HighLevel refuses, so a token made without one is caught before the run.
// Then who on HighLevel's team isn't on the team here, whose messages would
// come in without a sender, and how the custom fields come in.

/**
 * The scopes a Private Integration Token needs, each with what it reads:
 * what README.md has the owner tick when they make it.
 */
export const SCOPES = {
    "locations.readonly": "the sub-account itself",
    "users.readonly": "the team",
    "locations/customFields.readonly": "the custom fields",
    "contacts.readonly": "the contacts, their notes and tasks",
    "conversations.readonly": "the conversations",
    "conversations/message.readonly":
        "the messages, emails and call transcripts",
    "calendars.readonly": "the calendars",
    "calendars/events.readonly": "the appointments"
} as const

// How many of the latest contacts the dry run names, to try the import on
const SAMPLE_CONTACTS = 5

/** What an import of `contacts`, or of everyone, would bring. */
export async function planImport(
    database: Database,
    highlevel: HighLevel,
    contacts: string[] | undefined
): Promise<JobPlan> {
    const location = await highlevel.location()
    if (!location.ok) {
        return refused(location.error, "locations.readonly")
    }
    const account = location.data.name ?? highlevel.location_id
    const lines: string[] = []
    let changes = 0

    // Each list the import reads, once, for a scope the token lacks
    const missing: (keyof typeof SCOPES)[] = []
    const check = async <Data>(
        scope: keyof typeof SCOPES,
        read: () => AsyncOperationResult<Data, HighLevelFailure>
    ) => {
        const answered = await read()
        if (!answered.ok && answered.error.reason === "refused") {
            missing.push(scope)
        } else if (!answered.ok) {
            lines.push(
                `Reading ${SCOPES[scope]} failed: ${answered.error.message}`
            )
        }
        return answered
    }
    const people = await check("users.readonly", () => highlevel.users())
    const fields = await check("locations/customFields.readonly", () =>
        highlevel.customFields()
    )
    const calendars = await check("calendars.readonly", () =>
        highlevel.calendars()
    )
    const first = await check("contacts.readonly", () =>
        highlevel.contacts(null)
    )
    const conversations = await check("conversations.readonly", () =>
        highlevel.activeConversations(null)
    )
    const [conversation] = conversations.ok
        ? conversations.data.conversations
        : []
    if (conversation !== undefined) {
        await check("conversations/message.readonly", () =>
            highlevel.messages(conversation.id, null)
        )
    }
    const [calendar] = calendars.ok ? calendars.data : []
    if (calendar !== undefined) {
        const now = Date.now()
        await check("calendars/events.readonly", () =>
            highlevel.events(calendar.id, now - DAY, now + DAY)
        )
    }
    if (missing.length > 0) {
        return {
            summary: `HighLevel's ${account} (${highlevel.location_id}) refused the token for ${missing.map((scope) => SCOPES[scope]).join(", ")}: make a Private Integration Token with ${missing.join(", ")} ticked too, put it in HIGHLEVEL_PIT, and run the dry run again.`,
            changes: 0
        }
    }

    if (contacts === undefined) {
        changes = first.ok ? first.data.total : 0
        // The latest added, to try the import on first
        const latest = first.ok
            ? first.data.contacts.slice(0, SAMPLE_CONTACTS).map((contact) => {
                  const name = [contact.firstName, contact.lastName]
                      .filter((part) => part !== null && part !== undefined)
                      .join(" ")
                  return `${contact.id}${name === "" ? "" : ` (${name})`}`
              })
            : []
        lines.push(
            `Would bring in all ${changes} contacts from HighLevel's ${account} (${highlevel.location_id}), each with their texts, calls, emails, direct messages, notes, tasks and appointments, at six calls a contact and one more for each email.${latest.length === 0 ? "" : ` The latest added, to try it on first with { contacts: [...] }: ${latest.join(", ")}.`}`
        )
    } else {
        let before = 0
        let matched = 0
        let unknown = 0
        for (const id of contacts) {
            const read = await highlevel.contact(id)
            if (!read.ok) {
                unknown += 1
                continue
            }
            const found = await findExternalRecord(database, {
                table: "contacts",
                external_id: id
            })
            if (found !== null) {
                before += 1
            } else if (
                (await ownerOf(database, addressesOf(read.data))) !== null
            ) {
                matched += 1
            }
        }
        changes = contacts.length - unknown
        lines.push(
            `Would bring in ${changes} of the ${contacts.length} contacts asked for from HighLevel's ${account} (${highlevel.location_id}), each with their texts, calls, emails, direct messages, notes, tasks and appointments: ${before} brought before, ${matched} already here by an email address or a phone number, and ${changes - before - matched} new.${unknown === 0 ? "" : ` HighLevel has no ${unknown} of them.`}`
        )
    }

    const country = location.data.country?.trim().toUpperCase()
    if (country !== undefined && country !== "" && country !== PHONE_COUNTRY) {
        lines.push(
            `The sub-account is in ${country}, but a phone number without its country code is read as ${PHONE_COUNTRY}'s: set PHONE_COUNTRY in source/backend/highlevel/app.ts to "${country}" before the run.`
        )
    }

    if (people.ok) {
        const team = await teamOf(database, people.data)
        const others = people.data.filter(
            (person) => team[person.id] === undefined && person.deleted !== true
        )
        lines.push(
            others.length === 0
                ? "Everyone on HighLevel's team is on the team here."
                : `${others.length} of HighLevel's ${people.data.length} users aren't on the team here (source/backend/auth/app.ts), by their email, so what they sent comes in without a sender: ${others.map((person) => person.name ?? person.email ?? person.id).join(", ")}. Add whoever should be, with the email they use in HighLevel, before the run.`
        )
    }

    if (fields.ok) {
        const custom = fields.data.filter(isContacts)
        const held = custom.filter((field) => definitionOf(field) !== null)
        const unheld = custom.filter((field) => definitionOf(field) === null)
        lines.push(
            `HighLevel's own ${Object.keys(PROPERTY_FIELDS).join(", ")} come in as fields, and ${held.length} of its ${custom.length} custom fields on contacts do too, each named for its key.${unheld.length === 0 ? "" : ` ${unheld.length} hold files or signatures, which no field holds, so they stay in the record kept beside each contact: ${unheld.map((field) => field.name ?? field.id).join(", ")}.`}`
        )
    }

    return { summary: lines.join(" "), changes }
}

// A dry run that couldn't read the sub-account, saying why
function refused(failure: HighLevelFailure, scope: keyof typeof SCOPES) {
    return {
        summary:
            failure.reason === "refused"
                ? `HighLevel refused the token: check that HIGHLEVEL_PIT is the sub-account's Private Integration Token, that source/backend/highlevel/app.ts has its location ID, and that the token has ${scope}. HighLevel said: ${failure.message}`
                : `HighLevel couldn't be read: ${failure.message}`,
        changes: 0
    }
}
