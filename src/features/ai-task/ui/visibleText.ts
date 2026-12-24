const TURNS_DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
const UNSEEN = '\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}'
const NOT_ASCII = `[^\\p{ASCII}${UNSEEN}]`
const UNSEEN_OR_KEPT = new RegExp(`(${NOT_ASCII}[${UNSEEN}]+(?=${NOT_ASCII}))|[${UNSEEN}]`, 'gu')

/**
 * A command without what is not seen in it: nothing may press a key, end the
 * paste to be run, or make another command of it. Between characters that are
 * not ASCII it is part of the writing, as in Persian, or of an emoji.
 */
export function visibleText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .replace(TURNS_DIRECTION, '')
    .replace(UNSEEN_OR_KEPT, '$1')
    .trim()
}
