import { and, eq, sql } from "drizzle-orm"
import type { Database } from "@/database"
import { fields, record_fields } from "@/database/schema"
import {
    FIELD_NAME_PATTERN,
    type FieldKind,
    type FieldRecordTable
} from "@/utilities/contacts"
import type { HighLevelContact, HighLevelCustomField } from "../records"
import type { ImportContext, ImportSetup } from "./context"
import { findExternalRecord, keepExternalRecord, same } from "./external"

// A HighLevel contact's values that come in as fields (`record_fields`):
// HighLevel's own properties named below, and each of its custom fields,
// each the field the import made for it (`fields`), by its HighLevel ID in
// `external_ids`. A value is read as its field's kind keeps it, then
// written only where the contact's own is empty, or still what HighLevel
// gave last time, as the contact's name is (external.ts's
// `fieldsToWrite`), so a value changed here is never written over. A value
// that doesn't fit its kind is skipped and logged, never the value itself,
// and stays in the record kept beside the contact (`external_ids.data`),
// as a file or a signature does, which no field holds.

/** A field as the import keeps it: its name, label, kind and options. */
export type FieldDefinition = ImportSetup["fields"][string]

/**
 * HighLevel's own properties of a contact that come in as fields, by the
 * property's name on its record. Who they're with (`assignedTo`) is a
 * column of the contact's (`assigned_to`), not a field.
 */
export const PROPERTY_FIELDS: Record<string, FieldDefinition> = {
    dateOfBirth: {
        name: "birthday",
        label: "Birthday",
        kind: "date",
        options: []
    },
    timezone: {
        name: "time-zone",
        label: "Time zone",
        kind: "text",
        options: []
    },
    source: { name: "source", label: "Source", kind: "text", options: [] },
    companyName: {
        name: "company",
        label: "Company",
        kind: "text",
        options: []
    },
    website: { name: "website", label: "Website", kind: "text", options: [] },
    type: { name: "type", label: "Type", kind: "text", options: [] }
}

// The longest name a field may have
const LONGEST_NAME = 60

/**
 * The kind each of HighLevel's custom field types comes in as. A file or a
 * signature has none, since no field holds one: it stays in the kept
 * record.
 */
const KINDS: Record<string, FieldKind | null> = {
    TEXT: "text",
    LARGE_TEXT: "long-text",
    TEXTBOX_LIST: "long-text",
    PHONE: "text",
    EMAIL: "text",
    NUMERICAL: "number",
    // HighLevel's spelling
    MONETORY: "money",
    DATE: "date",
    RADIO: "choice",
    SINGLE_OPTIONS: "choice",
    CHECKBOX: "choices",
    MULTIPLE_OPTIONS: "choices",
    FILE_UPLOAD: null,
    SIGNATURE: null
}

/**
 * A HighLevel custom field's definition here, or null for one no field
 * holds: its name from its key without `contact.` (`contact.lead_source`
 * is `lead-source`), its label HighLevel's, its kind from its type, and a
 * choice's options from HighLevel's list. A type this list doesn't know is
 * read as text.
 */
export function definitionOf(
    field: HighLevelCustomField
): FieldDefinition | null {
    const listed = KINDS[field.dataType ?? ""]
    if (listed === null) {
        return null
    }
    const options = optionsOf(field)
    const kind =
        listed === undefined
            ? "text"
            : (listed === "choice" || listed === "choices") &&
                options.length === 0
              ? "text"
              : listed
    const name = nameOf(field)
    return {
        name,
        label: field.name?.trim() || name,
        kind,
        options: kind === "choice" || kind === "choices" ? options : []
    }
}

/** Whether a HighLevel custom field is a contact's, not another record's. */
export function isContacts(field: HighLevelCustomField) {
    return (
        field.model === null ||
        field.model === undefined ||
        field.model === "contact"
    )
}

// A field's name for a HighLevel custom field: its key without `contact.`,
// as lowercase words joined by hyphens, cut at a word when it's longer than
// a name may be
function nameOf(field: HighLevelCustomField) {
    const key = (field.fieldKey ?? field.name ?? "").replace(/^contact\./, "")
    let name = key
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word !== "")
        .join("-")
    if (name.length > LONGEST_NAME) {
        const cut = name.slice(0, LONGEST_NAME + 1)
        name = cut.slice(0, cut.lastIndexOf("-"))
    }
    if (!FIELD_NAME_PATTERN.test(name)) {
        name = `field-${name}`.replace(/-+$/, "").slice(0, LONGEST_NAME)
    }
    return name
}

// A choice's options as HighLevel lists them: each a label, or an object
// with one
function optionsOf(field: HighLevelCustomField) {
    const listed = Array.isArray(field.picklistOptions)
        ? field.picklistOptions
        : []
    const labels = listed.flatMap((option: unknown) => {
        const label =
            typeof option === "string"
                ? option
                : typeof option === "object" &&
                    option !== null &&
                    "label" in option &&
                    typeof option.label === "string"
                  ? option.label
                  : ""
        return label.trim() === "" ? [] : [label.trim()]
    })
    return labels.filter((label, at) => labels.indexOf(label) === at)
}

/**
 * Makes or brings up to date the fields HighLevel's properties and custom
 * fields come in as, and answers each custom field's by its HighLevel ID,
 * for the run's setup. A name another field already has is given a number
 * (`source-2`), so a custom field never writes into a property's field.
 */
export async function keepFieldDefinitions(
    database: Database,
    custom: HighLevelCustomField[]
): Promise<ImportSetup["fields"]> {
    for (const definition of Object.values(PROPERTY_FIELDS)) {
        await database
            .insert(fields)
            .values({ record_table: "contacts", ...definition })
            .onConflictDoNothing()
    }
    const kept: ImportSetup["fields"] = {}
    for (const field of custom.filter(isContacts)) {
        const definition = definitionOf(field)
        if (definition === null) {
            continue
        }
        const found = await findExternalRecord(database, {
            table: "fields",
            external_id: field.id
        })
        let id: string
        let name: string
        if (found === null) {
            name = await freeName(database, "contacts", definition.name)
            const [made] = await database
                .insert(fields)
                .values({ record_table: "contacts", ...definition, name })
                .returning({ id: fields.id })
            if (made === undefined) {
                throw new Error("The field's insert answered no row")
            }
            id = made.id
        } else {
            // Its name never changes, since its values are kept by it;
            // HighLevel's label, kind and options are taken as they are now
            id = found.record_id
            const [ours] = await database
                .update(fields)
                .set({
                    label: definition.label,
                    kind: definition.kind,
                    options: definition.options
                })
                .where(eq(fields.id, id))
                .returning({ name: fields.name })
            name = ours?.name ?? definition.name
        }
        await keepExternalRecord(database, {
            table: "fields",
            external_id: field.id,
            record_id: id,
            data: field
        })
        kept[field.id] = { ...definition, name }
    }
    return kept
}

// A name no field of the table has yet: the one asked for, or it with the
// first number that's free
async function freeName(
    database: Database,
    record_table: FieldRecordTable,
    wanted: string
) {
    for (let number = 1; ; number += 1) {
        const name =
            number === 1
                ? wanted
                : `${wanted.slice(0, LONGEST_NAME - String(number).length - 1)}-${number}`
        const [taken] = await database
            .select({ id: fields.id })
            .from(fields)
            .where(
                and(
                    eq(fields.record_table, record_table),
                    eq(fields.name, name)
                )
            )
        if (taken === undefined) {
            return name
        }
    }
}

/** A field's value as its kind keeps it: text, a number, or a list of options. */
export type FieldValue = string | number | string[]

/** What a contact's fields came to, for the import's counts. */
export type FieldCounts = { written: number; skipped: number }

/**
 * Writes a HighLevel contact's fields under the merge rule, comparing
 * with the record HighLevel last sent (`previous`), and answers what they
 * came to.
 */
export async function keepFields(
    database: Database,
    context: ImportContext,
    {
        contact_id,
        record,
        previous
    }: {
        contact_id: string
        record: HighLevelContact
        previous: HighLevelContact | null
    }
): Promise<FieldCounts> {
    const counts: FieldCounts = { written: 0, skipped: 0 }
    const ours = await database
        .select()
        .from(record_fields)
        .where(
            and(
                eq(record_fields.record_table, "contacts"),
                eq(record_fields.record_id, contact_id)
            )
        )
    const current = new Map(ours.map((row) => [row.name, valueOfRow(row)]))
    for (const { definition, read } of fieldsOf(context)) {
        const next = readValue(definition, read(record))
        if (!next.ok) {
            console.warn("A HighLevel value doesn't fit its field", {
                field: definition.name,
                kind: definition.kind,
                reason: next.error
            })
            counts.skipped += 1
            continue
        }
        const before =
            previous === null ? null : readValue(definition, read(previous))
        const last = before?.ok === true ? before.data : null
        const now = current.get(definition.name) ?? null
        // Ours as HighLevel left it, or with nothing in it
        const untouched = now === null || (previous !== null && same(now, last))
        if (!untouched || same(now, next.data)) {
            continue
        }
        if (next.data === null) {
            await database
                .delete(record_fields)
                .where(
                    and(
                        eq(record_fields.record_table, "contacts"),
                        eq(record_fields.record_id, contact_id),
                        eq(record_fields.name, definition.name)
                    )
                )
        } else {
            const columns = columnsFor(definition.kind, next.data)
            await database
                .insert(record_fields)
                .values({
                    record_table: "contacts",
                    record_id: contact_id,
                    name: definition.name,
                    ...columns
                })
                .onConflictDoUpdate({
                    target: [
                        record_fields.record_table,
                        record_fields.record_id,
                        record_fields.name
                    ],
                    set: { ...columns, updated_at: sql`now()` }
                })
        }
        counts.written += 1
    }
    return counts
}

// Every field the import brings, and where on HighLevel's record its value
// is: the properties, then each custom field the setup kept
function fieldsOf(context: ImportContext) {
    const properties = Object.entries(PROPERTY_FIELDS).map(
        ([property, definition]) => ({
            definition,
            read: (record: HighLevelContact): unknown => record[property]
        })
    )
    const custom = Object.entries(context.fields).map(([id, definition]) => ({
        definition,
        read: (record: HighLevelContact): unknown =>
            (record.customFields ?? []).find((field) => field.id === id)?.value
    }))
    return [...properties, ...custom]
}

// The one column a kind keeps its value in, the others empty
function columnsFor(kind: FieldKind, value: FieldValue) {
    const empty = {
        text_value: null,
        number_value: null,
        date_value: null,
        choices: null
    }
    if (Array.isArray(value)) {
        return { ...empty, choices: value }
    } else if (typeof value === "number") {
        return { ...empty, number_value: value }
    } else if (kind === "date") {
        return { ...empty, date_value: value }
    } else {
        return { ...empty, text_value: value }
    }
}

// A row's value, whichever column holds it
function valueOfRow(row: typeof record_fields.$inferSelect): FieldValue | null {
    return (
        row.text_value ??
        row.number_value ??
        row.date_value ??
        row.choices ??
        null
    )
}

/**
 * What HighLevel sent for a field, `raw`, as the field's kind keeps it,
 * null when HighLevel has none, or why it doesn't fit. HighLevel sends
 * strings and numbers, a list of a choice's options, an object for a list
 * of text boxes, a string spread into an object a character a key (as some
 * integrations write one), and a day as an ISO string or milliseconds.
 */
export function readValue(
    definition: FieldDefinition,
    raw: unknown
): OperationResult<FieldValue | null, string> {
    const plain = plainOf(raw)
    if (!plain.ok) {
        return plain
    } else if (plain.data === null) {
        return { ok: true, data: null }
    }
    const values = Array.isArray(plain.data) ? plain.data : [plain.data]
    const [one] = values.length === 1 ? values : []
    switch (definition.kind) {
        case "text":
            return { ok: true, data: values.map(String).join(", ").trim() }
        case "long-text":
            return { ok: true, data: values.map(String).join("\n").trim() }
        case "number":
        case "money": {
            const number = one === undefined ? null : numberIn(one)
            if (number === null) {
                return { ok: false, error: "Not a number" }
            }
            // Money in cents: HighLevel's is in dollars
            return {
                ok: true,
                data:
                    definition.kind === "money"
                        ? Math.round(number * 100)
                        : number
            }
        }
        case "date": {
            const day = one === undefined ? null : dayIn(one)
            return day === null
                ? {
                      ok: false,
                      error: "Not a day: YYYY-MM-DD, an ISO time or milliseconds"
                  }
                : { ok: true, data: day }
        }
        case "choice":
            return one === undefined
                ? { ok: false, error: "Several options, where one is chosen" }
                : { ok: true, data: optionNamed(definition, String(one)) }
        case "choices":
            return {
                ok: true,
                data: values.map((value) =>
                    optionNamed(definition, String(value))
                )
            }
    }
}

// One value HighLevel sent
type Scalar = string | number | boolean

// HighLevel's value as one value or a list, or null for an empty one
function plainOf(
    raw: unknown
): OperationResult<Scalar | Scalar[] | null, string> {
    if (raw === null || raw === undefined) {
        return { ok: true, data: null }
    } else if (typeof raw === "string") {
        return { ok: true, data: raw.trim() === "" ? null : raw.trim() }
    } else if (typeof raw === "number") {
        return { ok: true, data: Number.isFinite(raw) ? raw : null }
    } else if (typeof raw === "boolean") {
        return { ok: true, data: raw }
    } else if (Array.isArray(raw)) {
        return listOf(raw)
    } else if (typeof raw === "object") {
        const spread = spreadString(raw)
        return spread === null
            ? listOf(Object.values(raw))
            : { ok: true, data: spread.trim() === "" ? null : spread.trim() }
    } else {
        return { ok: false, error: "Not a value a field holds" }
    }
}

// A list's values, none of them empty, or why it's no list of values,
// like a file's
function listOf(values: unknown[]): OperationResult<Scalar[] | null, string> {
    const items: Scalar[] = []
    for (const value of values) {
        if (typeof value === "string") {
            if (value.trim() !== "") {
                items.push(value.trim())
            }
        } else if (typeof value === "number" || typeof value === "boolean") {
            items.push(value)
        } else if (value !== null && value !== undefined) {
            return {
                ok: false,
                error: "Not a value a field holds, like a file"
            }
        }
    }
    return { ok: true, data: items.length === 0 ? null : items }
}

// A string spread into an object a character a key ({ "0": "9", "1": "0" }),
// put back together, or null for any other object
function spreadString(raw: object): string | null {
    const entries = Object.entries(raw)
    const spread =
        entries.length > 0 &&
        entries.every(
            ([key, character], at) =>
                key === String(at) &&
                typeof character === "string" &&
                character.length === 1
        )
    return spread ? entries.map(([, character]) => character).join("") : null
}

// A number, from one or a string of one, with any dollar sign and commas
function numberIn(value: Scalar) {
    if (typeof value === "number") {
        return value
    } else if (typeof value === "string") {
        const written = value.replace(/[$,\s]/g, "")
        return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(written)
            ? Number(written)
            : null
    } else {
        return null
    }
}

// A day, YYYY-MM-DD: the day an ISO string starts with, or the day in UTC
// of a moment in milliseconds, which is how HighLevel keeps a day
function dayIn(value: Scalar) {
    const milliseconds =
        typeof value === "number"
            ? value
            : typeof value === "string" && /^\d+$/.test(value)
              ? Number(value)
              : null
    if (milliseconds !== null) {
        const at = new Date(milliseconds)
        return Number.isNaN(at.getTime()) ? null : at.toISOString().slice(0, 10)
    } else if (typeof value === "string") {
        return /^(\d{4}-\d{2}-\d{2})/.exec(value)?.[1] ?? null
    } else {
        return null
    }
}

// The option a value names, whatever its case, or the value as HighLevel
// wrote it when it names none, since an option can be renamed there after
// it was chosen
function optionNamed(definition: FieldDefinition, value: string) {
    const wanted = value.trim().toLowerCase()
    return (
        definition.options.find((option) => option.toLowerCase() === wanted) ??
        value.trim()
    )
}
