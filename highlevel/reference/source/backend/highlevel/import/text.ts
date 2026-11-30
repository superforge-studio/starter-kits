// HighLevel's HTML as the plain text a row keeps: an email's `body`, which
// the timeline and search read (its HTML is kept whole in the bucket), and
// a note's, which HighLevel's editor writes as HTML. A reader of text, not
// a renderer: it keeps the words and the lines between them, and leaves out
// the history a reply quotes below its own.

// The entities an email's HTML uses most, beside numbered ones
const ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    copy: "©",
    reg: "®",
    trade: "™",
    bull: "•",
    middot: "·"
}

/** The text an email's or a note's HTML says, a paragraph to a line. */
export function textOfHtml(html: string) {
    const text = html
        // What's never read: the head, styles, scripts and comments
        .replace(/<head[\s\S]*?<\/head>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "")
        // The history a reply quotes, in Gmail's block or a blockquote
        .replace(/<div[^>]*class="[^"]*gmail_quote[^"]*"[\s\S]*$/i, "")
        .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "")
        // A line where the HTML breaks one
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|tr|h[1-6]|table)\s*>/gi, "\n")
        .replace(/<li[^>]*>/gi, "• ")
        // Every other tag gone, and what's left decoded
        .replace(/<[^>]+>/g, "")
        .replace(/&#(\d+);/g, (_whole, code: string) =>
            String.fromCodePoint(Number(code))
        )
        .replace(/&#x([0-9a-f]+);/gi, (_whole, code: string) =>
            String.fromCodePoint(Number.parseInt(code, 16))
        )
        .replace(
            /&([a-z]+);/gi,
            (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole
        )
    return withoutQuotedHistory(tidy(text))
}

/**
 * A HighLevel note's or internal comment's text: its plain text when
 * HighLevel sends it, or else its HTML read as text, with each mention
 * (`@Name<userId>…</userId>`) as the name it shows.
 */
export function textOfNote(
    body: string | null | undefined,
    plain?: string | null
) {
    if (plain !== null && plain !== undefined && plain.trim() !== "") {
        return tidy(plain)
    }
    if (body === null || body === undefined) {
        return ""
    }
    const mentioned = body.replace(/<userId>[\s\S]*?<\/userId>/gi, "")
    return /<[a-z][\s\S]*>/i.test(mentioned)
        ? textOfHtml(mentioned)
        : tidy(mentioned)
}

// Each line without its spaces at either end, and at most one blank line
// between paragraphs
function tidy(text: string) {
    return text
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t ]+/g, " ")
        .split("\n")
        .map((line) => line.trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
}

// A reply's own words, without the history it quotes below them as plain
// text: from a line like "On Mon, Nov 2, 2026 at 4:31 AM Maria <…> wrote:"
function withoutQuotedHistory(text: string) {
    const quoted = /^On .{4,300}wrote:\s*$/m.exec(text)
    if (quoted === null || quoted.index === 0) {
        return text
    } else {
        return text.slice(0, quoted.index).trim()
    }
}
