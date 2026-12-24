const TURNS_DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
const UNSEEN = '\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}'
const NOT_ASCII = `[^\\p{ASCII}${UNSEEN}]`
const FORM = '\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}'
const UNSEEN_OR_KEPT = new RegExp(`(${NOT_ASCII}[${FORM}]?\\u200D?(?=${NOT_ASCII})|${NOT_ASCII}[${FORM}\\u200C](?=${NOT_ASCII})|${NOT_ASCII}[${FORM}]|[0-9#*]\\uFE0F(?=\\u20E3))|[${UNSEEN}]`, 'gu')

const withLineFeeds = (text: string): string => text.replace(/\r\n?/g, '\n')

const withoutUnseen = (text: string): string =>
  text
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .replace(TURNS_DIRECTION, '')
    .replace(UNSEEN_OR_KEPT, '$1')

/**
 * A command without what is not seen in it: nothing may press a key, end the
 * paste to be run, or make another command of it. Between characters that are
 * not ASCII it is part of the writing, as in Persian, or of an emoji.
 */
export function visibleText(text: string): string {
  return withoutUnseen(withLineFeeds(text)).trim()
}

/** Whether visibleText takes away more than the space around it. */
export function hasUnseen(text: string): boolean {
  const lines = withLineFeeds(text)
  return withoutUnseen(lines) !== lines
}
