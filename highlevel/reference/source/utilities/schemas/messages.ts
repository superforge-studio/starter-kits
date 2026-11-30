import { z } from "zod"
import { TRANSCRIPT_SPEAKERS } from "../contacts"

// What a message keeps as JSON beside its columns (database/schema/app.ts's
// phone_calls, email_messages, phone_messages and social_messages): a
// call's transcript, and the files a message came with. Both are stored and
// read back by later versions of the code, so each is read through its
// schema here, never typed over.

/**
 * One line of a call's transcript: who said it, what they said, and when,
 * in seconds from the start of the recording.
 */
export const transcript_line = z.object({
    speaker: z.enum(TRANSCRIPT_SPEAKERS).catch("unknown"),
    content: z.string().catch(""),
    start: z.number().nonnegative().optional().catch(undefined),
    end: z.number().nonnegative().optional().catch(undefined)
})
export type TranscriptLine = z.output<typeof transcript_line>

/** A call's transcript as it's kept, a line at a time, in the order said. */
export const transcript_lines = z.array(transcript_line)

/**
 * A file a message came with: its name, its media type when it's known,
 * and where it is. An import keeps the platform's link (`url`), which works
 * only while the business has an account there; copying the files into the
 * app's own bucket is a step of its own.
 */
export const message_attachment = z.object({
    name: z.string(),
    type: z.string().nullable(),
    url: z.string()
})
export type MessageAttachment = z.output<typeof message_attachment>

/** A message's files, in the order they came. */
export const message_attachments = z.array(message_attachment)
