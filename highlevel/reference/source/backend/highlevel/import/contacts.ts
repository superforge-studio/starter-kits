import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm"
import { parsePhoneNumberFromString } from "libphonenumber-js/min"
import type { Database } from "@/database"
import { contacts, email_addresses, phone_numbers } from "@/database/schema"
import { email_address } from "@/utilities/schemas/auth"
import { PHONE_COUNTRY } from "../app"
import { dateOf, type HighLevelContact, highlevel_contact } from "../records"
import type { ImportContext } from "./context"
import {
    fieldsToWrite,
    findExternalRecord,
    keepExternalRecord
} from "./external"
import { type FieldCounts, keepFields } from "./fields"

// A HighLevel contact as a contact here: their name, tags and who they're
// with on the contact, each email address and phone number in the table
// for its kind, their fields (fields.ts), and HighLevel's whole record
// beside them (`external_ids.data`), their address and custom fields and
// all. Someone already here, by an email address and then a phone number
// of theirs, is the same contact: HighLevel's duplicates become one
// contact with both IDs.

// What HighLevel may hold of a contact that the app never keeps, even in
// the record kept beside them: a Social Security number, which a business
// can put in HighLevel's `ssn` field
const NEVER_KEPT = ["ssn"]

/** What a HighLevel contact is on the contact itself. */
export function contactFields(
    context: Pick<ImportContext, "team">,
    record: HighLevelContact
) {
    const tags = (record.tags ?? [])
        .flatMap((tag) => (typeof tag === "string" ? [tag.trim()] : []))
        .filter((tag) => tag !== "")
    return {
        first_name: nameOf(record.firstName),
        last_name: nameOf(record.lastName),
        tags: tags.filter((tag, at) => tags.indexOf(tag) === at),
        assigned_to:
            typeof record.assignedTo === "string"
                ? (context.team[record.assignedTo] ?? null)
                : null
    }
}

/** An email address as it's kept, trimmed and lowercased, or null for none. */
export function cleanEmail(value: string) {
    const parsed = email_address.safeParse(value)
    return parsed.success ? parsed.data : null
}

/** A phone number as it's kept, in E.164, or null for one that isn't one. */
export function cleanPhone(value: string) {
    const parsed = parsePhoneNumberFromString(value, PHONE_COUNTRY)
    return parsed?.isValid() ? parsed.number : null
}

/** Their email addresses and phone numbers, cleaned as the app keeps them. */
export function addressesOf(record: HighLevelContact) {
    const emails = unique(
        [record.email, ...(record.additionalEmails ?? []).map(listed)].flatMap(
            (value) => {
                const cleaned =
                    typeof value === "string" ? cleanEmail(value) : null
                return cleaned === null ? [] : [cleaned]
            }
        )
    )
    const phones = unique(
        [record.phone, ...(record.additionalPhones ?? []).map(listed)].flatMap(
            (value) => {
                const cleaned =
                    typeof value === "string" ? cleanPhone(value) : null
                return cleaned === null ? [] : [cleaned]
            }
        )
    )
    return { emails, phones }
}

/** Whether HighLevel holds them out of a channel: `SMS`, `Email`, … */
export function doNotDisturb(record: HighLevelContact, channel: string) {
    const setting = record.dndSettings?.[channel]
    return record.dnd === true || setting?.status === "active"
}

/**
 * Makes or brings up to date the contact a HighLevel one became, with
 * their addresses and fields, and answers their ID and what their fields
 * came to. A contact already here gets only what they're missing, or what
 * still holds what HighLevel gave last time. An address that's someone
 * else's stays theirs.
 */
export async function keepContact(
    context: ImportContext,
    record: HighLevelContact
): Promise<{ id: string; fields: FieldCounts }> {
    const { database } = context
    const next = contactFields(context, record)
    const addresses = addressesOf(record)
    const found = await findExternalRecord(database, {
        table: "contacts",
        external_id: record.id
    })
    const matched = found === null ? await ownerOf(database, addresses) : null
    // HighLevel's record as it was kept the last time, which what's
    // changed here is told apart from
    const kept = found === null ? null : highlevel_contact.safeParse(found.data)
    const previous = kept?.success === true ? kept.data : null

    return await database.transaction(async (transaction) => {
        let id: string
        const existing = found?.record_id ?? matched
        if (existing === null || existing === undefined) {
            const [contact] = await transaction
                .insert(contacts)
                .values({
                    ...next,
                    created_at: dateOf(record.dateAdded) ?? new Date()
                })
                .returning({ id: contacts.id })
            if (contact === undefined) {
                throw new Error("The contact's insert answered no row")
            }
            id = contact.id
        } else {
            id = existing
            const [ours] = await transaction
                .select({
                    first_name: contacts.first_name,
                    last_name: contacts.last_name,
                    tags: contacts.tags,
                    assigned_to: contacts.assigned_to
                })
                .from(contacts)
                .where(eq(contacts.id, id))
            const write = fieldsToWrite(
                ours ?? null,
                previous === null ? null : contactFields(context, previous),
                next
            )
            if (Object.keys(write).length > 0) {
                await transaction
                    .update(contacts)
                    .set({ ...write, updated_at: sql`now()` })
                    .where(eq(contacts.id, id))
            }
        }

        for (const address of addresses.emails) {
            await keepAddress(transaction, id, "email", address)
        }
        for (const number of addresses.phones) {
            await keepAddress(transaction, id, "phone", number)
        }
        // An opt-out comes in and stays: one HighLevel lifts later is
        // lifted here by hand, never by an import
        if (doNotDisturb(record, "Email")) {
            await transaction
                .update(contacts)
                .set({ unsubscribed_at: sql`now()` })
                .where(
                    and(eq(contacts.id, id), isNull(contacts.unsubscribed_at))
                )
        }
        if (doNotDisturb(record, "SMS")) {
            await transaction
                .update(phone_numbers)
                .set({ texts_opted_out_at: sql`now()` })
                .where(
                    and(
                        eq(phone_numbers.contact_id, id),
                        isNull(phone_numbers.texts_opted_out_at)
                    )
                )
        }

        // Their fields, before the record they're told apart by is replaced
        const fields = await keepFields(transaction, context, {
            contact_id: id,
            record,
            previous
        })

        await keepExternalRecord(transaction, {
            table: "contacts",
            external_id: record.id,
            record_id: id,
            data: Object.fromEntries(
                Object.entries(record).filter(
                    ([key]) => !NEVER_KEPT.includes(key)
                )
            )
        })
        return { id, fields }
    })
}

/**
 * Makes an address theirs: theirs already, no one's yet and now theirs, or
 * new. The first of its kind they have is the one to use first. Answers its
 * ID, or null when it's someone else's, which leaves it with them.
 */
export async function keepAddress(
    database: Database,
    contact_id: string,
    kind: "email" | "phone",
    value: string
) {
    const table = kind === "email" ? email_addresses : phone_numbers
    const column =
        kind === "email" ? email_addresses.address : phone_numbers.number
    const [row] = await database
        .select({ id: table.id, contact_id: table.contact_id })
        .from(table)
        .where(eq(column, value))
    if (row !== undefined && row.contact_id === contact_id) {
        return row.id
    } else if (row !== undefined && row.contact_id !== null) {
        console.warn("An imported address is another contact's", {
            kind,
            contact_id,
            owner: row.contact_id
        })
        return null
    }
    const [primary] = await database
        .select({ id: table.id })
        .from(table)
        .where(
            and(eq(table.contact_id, contact_id), eq(table.is_primary, true))
        )
    if (row !== undefined) {
        await database
            .update(table)
            .set({ contact_id, is_primary: primary === undefined })
            .where(eq(table.id, row.id))
        return row.id
    }
    const [added] =
        kind === "email"
            ? await database
                  .insert(email_addresses)
                  .values({
                      contact_id,
                      address: value,
                      is_primary: primary === undefined
                  })
                  .returning({ id: email_addresses.id })
            : await database
                  .insert(phone_numbers)
                  .values({
                      contact_id,
                      number: value,
                      is_primary: primary === undefined
                  })
                  .returning({ id: phone_numbers.id })
    return added?.id ?? null
}

/**
 * The contact already here who has one of these addresses: by an email
 * address first, then a phone number. Null when nobody does.
 */
export async function ownerOf(
    database: Database,
    { emails, phones }: { emails: string[]; phones: string[] }
) {
    if (emails.length > 0) {
        const [owned] = await database
            .select({ contact_id: email_addresses.contact_id })
            .from(email_addresses)
            .where(
                and(
                    inArray(email_addresses.address, emails),
                    isNotNull(email_addresses.contact_id)
                )
            )
            .limit(1)
        if (owned?.contact_id) {
            return owned.contact_id
        }
    }
    if (phones.length > 0) {
        const [owned] = await database
            .select({ contact_id: phone_numbers.contact_id })
            .from(phone_numbers)
            .where(
                and(
                    inArray(phone_numbers.number, phones),
                    isNotNull(phone_numbers.contact_id)
                )
            )
            .limit(1)
        if (owned?.contact_id) {
            return owned.contact_id
        }
    }
    return null
}

// A name as HighLevel has it, or null for none
function nameOf(value: string | null | undefined) {
    const name = value?.trim() ?? ""
    return name === "" ? null : name.slice(0, 100)
}

// An address in a list of them: a string, or an object naming one
function listed(value: unknown): unknown {
    if (typeof value === "object" && value !== null) {
        if ("email" in value) {
            return value.email
        } else if ("phone" in value) {
            return value.phone
        }
    }
    return value
}

function unique(values: string[]) {
    return values.filter((value, at) => values.indexOf(value) === at)
}
