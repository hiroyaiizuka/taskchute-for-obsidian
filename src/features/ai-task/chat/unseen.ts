/** Text for the agent that the user did not write, and is left out wherever the conversation is shown or searched. */
export function unseen(text: string): string {
  return `\n\n<taskchute-context>\n${text}\n</taskchute-context>`
}

const UNSEEN = /\s*<taskchute-context>[\s\S]*?<\/taskchute-context>/gu
/** Also of a text that was cut before its end. */
const UNSEEN_OR_CUT = /\s*<taskchute-context>[\s\S]*?(?:<\/taskchute-context>|$)/gu

/** Of a message that may still be coming in. */
export function withoutUnseen(text: string): string {
  return text.replace(UNSEEN, '')
}

/** Of a message read from an agent's own file. */
export function withoutUnseenOrCut(text: string): string {
  return text.replace(UNSEEN_OR_CUT, '')
}
