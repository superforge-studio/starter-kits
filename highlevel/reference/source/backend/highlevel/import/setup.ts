import { and, eq, isNull } from "drizzle-orm"
import type { Database } from "@/database"
import { calendars, external_ids, users } from "@/database/schema"
import type { HighLevel, HighLevelFailure } from "../index"
import {
    type HighLevelCalendar,
    type HighLevelUser,
    highlevel_calendar
} from "../records"
import { type ImportSetup, SOURCE } from "./context"
import {
    fieldsToWrite,
    findExternalRecord,
    keepExternalRecord
} from "./external"
import { keepFieldDefinitions } from "./fields"

// What an import reads once, before any contact (context.ts's
// `import_setup`): the team, the calendars and the custom fields.

/**
 * Reads the sub-account's team, calendars and custom fields, keeps its
 * calendars and fields as ours, and answers what each contact's step needs
 * of them.
 */
export async function prepareImport(
    database: Database,
    highlevel: HighLevel
): AsyncOperationResult<ImportSetup, HighLevelFailure> {
    const people = await highlevel.users()
    if (!people.ok) {
        return people
    }
    const team = await teamOf(database, people.data)

    const listed = await highlevel.calendars()
    if (!listed.ok) {
        return listed
    }
    const kept: Record<string, string> = {}
    for (const calendar of listed.data) {
        kept[calendar.id] = await keepCalendar(database, calendar, team)
    }

    const custom = await highlevel.customFields()
    if (!custom.ok) {
        return custom
    }
    const fields = await keepFieldDefinitions(database, custom.data)
    console.info("A HighLevel import is ready", {
        team: Object.keys(team).length,
        of: people.data.length,
        calendars: listed.data.length,
        fields: Object.keys(fields).length
    })
    return { ok: true, data: { team, calendars: kept, fields } }
}

/**
 * Whom each HighLevel user is on the team: the team member an ID in
 * `external_ids` names them as, or else whose email is theirs. Nobody is
 * added: the list in code is the team (backend/auth/app.ts), so someone in
 * HighLevel who isn't on it, like someone who's left, is no one here, and
 * what they sent comes in without a sender.
 */
export async function teamOf(database: Database, people: HighLevelUser[]) {
    const members = await database
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(isNull(users.deactivated_at))
    const named = await database
        .select({
            external_id: external_ids.external_id,
            record_id: external_ids.record_id
        })
        .from(external_ids)
        .where(
            and(
                eq(external_ids.record_table, "users"),
                eq(external_ids.source, SOURCE)
            )
        )
    const byEmail = new Map(
        members.map((member) => [member.email.toLowerCase(), member.id])
    )
    const active = new Set(members.map((member) => member.id))
    const byId = new Map(
        named
            .filter((id) => active.has(id.record_id))
            .map((id) => [id.external_id, id.record_id])
    )
    const team: Record<string, string> = {}
    for (const person of people) {
        const member =
            byId.get(person.id) ??
            (person.email === null || person.email === undefined
                ? undefined
                : byEmail.get(person.email.trim().toLowerCase()))
        if (member !== undefined) {
            team[person.id] = member
        }
    }
    return team
}

// What a HighLevel calendar is here: its name, how long a booking takes,
// whose it is when it's one person's, and whether it's still bookable
function calendarFields(
    calendar: HighLevelCalendar,
    team: Record<string, string>
) {
    const minutes =
        calendar.slotDuration === null || calendar.slotDuration === undefined
            ? 60
            : calendar.slotDurationUnit === "hours"
              ? calendar.slotDuration * 60
              : calendar.slotDuration
    const members = (calendar.teamMembers ?? []).flatMap((member) => {
        const id =
            member.userId === null || member.userId === undefined
                ? undefined
                : team[member.userId]
        return id === undefined ? [] : [id]
    })
    return {
        name: calendar.name?.trim() || "Calendar",
        duration_minutes: minutes > 0 ? Math.round(minutes) : 60,
        assigned_to: members.length === 1 ? (members[0] ?? null) : null
    }
}

// Makes or brings up to date the calendar a HighLevel one became, and
// answers its ID
async function keepCalendar(
    database: Database,
    calendar: HighLevelCalendar,
    team: Record<string, string>
) {
    const next = calendarFields(calendar, team)
    const found = await findExternalRecord(database, {
        table: "calendars",
        external_id: calendar.id
    })
    return await database.transaction(async (transaction) => {
        let id: string
        if (found === null) {
            const [made] = await transaction
                .insert(calendars)
                .values({
                    ...next,
                    archived_at: calendar.isActive === false ? new Date() : null
                })
                .returning({ id: calendars.id })
            if (made === undefined) {
                throw new Error("The calendar's insert answered no row")
            }
            id = made.id
        } else {
            const [ours] = await transaction
                .select({
                    name: calendars.name,
                    duration_minutes: calendars.duration_minutes,
                    assigned_to: calendars.assigned_to
                })
                .from(calendars)
                .where(eq(calendars.id, found.record_id))
            const before = highlevel_calendar.safeParse(found.data)
            const write = fieldsToWrite(
                ours ?? null,
                before.success ? calendarFields(before.data, team) : null,
                next
            )
            if (Object.keys(write).length > 0) {
                await transaction
                    .update(calendars)
                    .set(write)
                    .where(eq(calendars.id, found.record_id))
            }
            id = found.record_id
        }
        await keepExternalRecord(transaction, {
            table: "calendars",
            external_id: calendar.id,
            record_id: id,
            data: calendar
        })
        return id
    })
}
