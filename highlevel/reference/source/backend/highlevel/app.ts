import type { CountryCode } from "libphonenumber-js/min"

/**
 * The business's HighLevel sub-account, which HighLevel calls a location:
 * its ID, the part of the address HighLevel opens it at after `/location/`
 * (`app.gohighlevel.com/v2/location/<ID>/dashboard`), or null for a
 * business that has none. It's here in the code, where anyone reading it,
 * an agent among them, sees which sub-account the import reads, since
 * HighLevel can't be asked which one a token is for. Only the token,
 * `HIGHLEVEL_PIT`, is a secret, which Railway keeps (README.md).
 */
export const HIGHLEVEL_LOCATION_ID: string | null = null

/**
 * When the app began keeping its copy of the sub-account current (sync/),
 * as an ISO time, or null while it doesn't. Off as the kit ships: it's set
 * once the full import has finished, to the moment that import began, from
 * its run's start (`/api/workflows/runs`), so the first scheduled read
 * brings everything that changed in HighLevel while the import ran:
 * `"2026-11-27T15:04:00.000Z"`. From then on each read starts from where
 * the last one got to, kept in the bucket (`Storage.highlevel_reads`).
 * Null again switches it off, keeping where it got to.
 */
export const KEEP_CURRENT_SINCE: string | null = null

/**
 * The country a phone number written without its country code is read in,
 * as two letters (`US`, `GB`, `AU`): the sub-account's own, which the
 * import's dry run says. HighLevel keeps most numbers with their code
 * already (`+14155550143`).
 */
export const PHONE_COUNTRY: CountryCode = "US"
