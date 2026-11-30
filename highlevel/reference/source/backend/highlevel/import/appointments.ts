import { eq, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { appointments, notes } from "@/database/schema"
import type { AppointmentStatus } from "@/utilities/contacts"
import {
    dateOf,
    type HighLevelAppointment,
    highlevel_appointment
} from "../records"
import type { ImportContext, ImportCounts } from "./context"
import {
    fieldsToWrite,
    findExternalRecord,
    keepExternalRecord
} from "./external"
import { teamMember } from "./messages"
import { textOfNote } from "./text"

// The appointments HighLevel has with a contact, on the calendars the run
// kept (setup.ts), as appointments here. What the team wrote on one in
// HighLevel comes in as a note on it.

// How long an appointment HighLevel gives no end to takes
const FALLBACK_MINUTES = 30

/** Where an appointment is, from HighLevel's status. */
export function appointmentStatus(
    status: string | null | undefined
): AppointmentStatus {
    const value = status?.toLowerCase() ?? ""
    if (value === "confirmed") {
        return "confirmed"
    } else if (value === "showed") {
        return "done"
    } else if (value === "noshow") {
        return "no-show"
    } else if (value === "cancelled" || value === "invalid") {
        return "canceled"
    } else {
        return "booked"
    }
}

// What a HighLevel appointment is here, besides whose it is, or null for
// one with no time
function appointmentFields(
    context: ImportContext,
    appointment: HighLevelAppointment
) {
    const starts_at = dateOf(appointment.startTime)
    if (starts_at === null) {
        return null
    }
    const ends = dateOf(appointment.endTime)
    const ends_at =
        ends !== null && ends > starts_at
            ? ends
            : new Date(starts_at.getTime() + FALLBACK_MINUTES * 60_000)
    const status = appointmentStatus(appointment.appointmentStatus)
    const address = appointment.address?.trim() || null
    const link = address !== null && /^https?:\/\//i.test(address)
    return {
        calendar_id:
            appointment.calendarId === null ||
            appointment.calendarId === undefined
                ? null
                : (context.calendars[appointment.calendarId] ?? null),
        assigned_to: teamMember(context, appointment.assignedUserId),
        title: appointment.title?.trim() || "An appointment from HighLevel",
        starts_at,
        ends_at,
        status,
        location: link ? null : address,
        meeting_url: link ? address : null,
        canceled_at:
            status === "canceled"
                ? (dateOf(appointment.dateUpdated) ?? starts_at)
                : null
    }
}

/** Brings in a HighLevel contact's appointments, and counts them. */
export async function keepAppointments(
    context: ImportContext,
    {
        contact_id,
        highlevel_contact_id
    }: { contact_id: string; highlevel_contact_id: string },
    counts: ImportCounts
) {
    const { database, highlevel } = context
    const listed = await highlevel.appointments(highlevel_contact_id)
    if (!listed.ok) {
        console.warn("A HighLevel contact's appointments couldn't be read", {
            contact_id,
            reason: listed.error.reason
        })
        counts.failed += 1
        return
    }
    for (const appointment of listed.data) {
        const next =
            appointment.deleted === true
                ? null
                : appointmentFields(context, appointment)
        if (next === null) {
            counts.skipped += 1
            continue
        }
        const found = await findExternalRecord(database, {
            table: "appointments",
            external_id: appointment.id
        })
        let id: string
        if (found === null) {
            const at = dateOf(appointment.dateAdded) ?? new Date()
            const [made] = await database
                .insert(appointments)
                .values({
                    ...next,
                    contact_id,
                    created_at: at,
                    updated_at: at
                })
                .returning({ id: appointments.id })
            if (made === undefined) {
                throw new Error("The appointment's insert answered no row")
            }
            id = made.id
        } else {
            id = found.record_id
            const [ours] = await database
                .select({
                    calendar_id: appointments.calendar_id,
                    assigned_to: appointments.assigned_to,
                    title: appointments.title,
                    starts_at: appointments.starts_at,
                    ends_at: appointments.ends_at,
                    status: appointments.status,
                    location: appointments.location,
                    meeting_url: appointments.meeting_url,
                    canceled_at: appointments.canceled_at
                })
                .from(appointments)
                .where(eq(appointments.id, id))
            const before = highlevel_appointment.safeParse(found.data)
            const write = fieldsToWrite(
                ours ?? null,
                before.success ? appointmentFields(context, before.data) : null,
                next
            )
            if (Object.keys(write).length > 0) {
                await database
                    .update(appointments)
                    .set({ ...write, updated_at: sql`now()` })
                    .where(eq(appointments.id, id))
            }
        }
        await keepExternalRecord(database, {
            table: "appointments",
            external_id: appointment.id,
            record_id: id,
            data: appointment
        })
        await keepAppointmentNote(database, {
            appointment,
            appointment_id: id,
            contact_id,
            counts
        })
        counts.appointments += 1
    }
}

// What the team wrote on an appointment in HighLevel, as a note on it, the
// first time: a note is the team's to change after that
async function keepAppointmentNote(
    database: Database,
    {
        appointment,
        appointment_id,
        contact_id,
        counts
    }: {
        appointment: HighLevelAppointment
        appointment_id: string
        contact_id: string
        counts: ImportCounts
    }
) {
    const body = textOfNote(appointment.notes)
    if (body === "") {
        return
    }
    // The note has no HighLevel ID of its own, so it's kept under its
    // appointment's
    const external_id = `${appointment.id}/notes`
    const found = await findExternalRecord(database, {
        table: "notes",
        external_id
    })
    if (found !== null) {
        return
    }
    const at = dateOf(appointment.dateAdded) ?? new Date()
    const [made] = await database
        .insert(notes)
        .values({
            body,
            contact_id,
            appointment_id,
            created_at: at,
            updated_at: at
        })
        .returning({ id: notes.id })
    if (made === undefined) {
        throw new Error("The appointment's note's insert answered no row")
    }
    await keepExternalRecord(database, {
        table: "notes",
        external_id,
        record_id: made.id,
        data: { appointment: appointment.id, notes: appointment.notes }
    })
    counts.notes += 1
}
