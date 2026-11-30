import type { PhoneMessageService, SocialPlatform } from "@/utilities/contacts"

// HighLevel's message types (`messageType`: TYPE_SMS, TYPE_CALL, …), by the
// table each comes in as: the types HighLevel documents, and the ones
// Superforge's imports have met on real sub-accounts
// (TYPE_SMS_REVIEW_REQUEST is in no list of HighLevel's, but real).

/** What a HighLevel message comes in as. */
export type MessageKind =
    | { kind: "text"; service: PhoneMessageService }
    | { kind: "direct_message"; platform: SocialPlatform }
    | { kind: "call" }
    | { kind: "email" }
    | { kind: "internal_comment" }

const TEXT: MessageKind = { kind: "text", service: "sms" }
const CALL: MessageKind = { kind: "call" }
const EMAIL: MessageKind = { kind: "email" }

const TYPES = new Map<string, MessageKind>([
    ["TYPE_SMS", TEXT],
    ["TYPE_CUSTOM_SMS", TEXT],
    ["TYPE_CUSTOM_PROVIDER_SMS", TEXT],
    ["TYPE_CAMPAIGN_SMS", TEXT],
    ["TYPE_CAMPAIGN_MANUAL_SMS", TEXT],
    ["TYPE_SMS_REVIEW_REQUEST", TEXT],
    ["TYPE_SMS_NO_SHOW_REQUEST", TEXT],
    // A tapback on a phone (`Liked "…"`), which comes as a text
    ["TYPE_SMS_REACTION", TEXT],
    ["TYPE_RCS", { kind: "text", service: "rcs" }],
    ["TYPE_WHATSAPP", { kind: "text", service: "whatsapp" }],
    ["TYPE_FACEBOOK", { kind: "direct_message", platform: "facebook" }],
    [
        "TYPE_CAMPAIGN_FACEBOOK",
        { kind: "direct_message", platform: "facebook" }
    ],
    ["TYPE_INSTAGRAM", { kind: "direct_message", platform: "instagram" }],
    ["TYPE_TIKTOK", { kind: "direct_message", platform: "tiktok" }],
    ["TYPE_CALL", CALL],
    ["TYPE_IVR_CALL", CALL],
    ["TYPE_CUSTOM_CALL", CALL],
    ["TYPE_CAMPAIGN_CALL", CALL],
    ["TYPE_CAMPAIGN_MANUAL_CALL", CALL],
    // A voicemail a workflow left without ringing
    ["TYPE_CAMPAIGN_VOICEMAIL", CALL],
    ["TYPE_EMAIL", EMAIL],
    ["TYPE_CAMPAIGN_EMAIL", EMAIL],
    ["TYPE_CUSTOM_EMAIL", EMAIL],
    ["TYPE_CUSTOM_PROVIDER_EMAIL", EMAIL],
    ["TYPE_INTERNAL_COMMENT", { kind: "internal_comment" }]
])

/**
 * What a message of this type comes in as, or null for one that isn't
 * kept: what HighLevel notes itself (TYPE_ACTIVITY_*), live chat and web
 * chat, Google Business, comments on social posts, reviews, and any type
 * that's new since this list.
 */
export function kindOf(type: string | null | undefined): MessageKind | null {
    return type === null || type === undefined
        ? null
        : (TYPES.get(type) ?? null)
}
