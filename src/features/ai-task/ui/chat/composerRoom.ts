/** What stays between a menu and the top it must not pass. */
const MENU_GAP = 8
/** In a menu lower than this, its keys and its button would push the first row out of sight. */
const LOW_MENU = 230
/** What stays in sight of the attachments, or of what is over the box, when there is no room for all: a row. */
const ONE_ROW = 34
/** The least of a row with a button to press. */
const BUTTON_ROW = 26
/** The messages that stay in sight while the list beside them has room to give. */
const MESSAGES_ROOM = 74
/** As in styles.css: in a chat this low the padding of the messages gives way as well. */
const LOW_CHAT = 250

interface ComposerParts {
  box: HTMLElement
  input: HTMLElement
  toolbar: HTMLElement
  /** What is in the box and can be short. */
  inBox: readonly HTMLElement[]
}

const px = (el: HTMLElement, ...names: string[]): number => {
  const style = window.getComputedStyle(el)
  return names.reduce((sum, name) => sum + (parseFloat(style.getPropertyValue(name)) || 0), 0)
}
// Not offsetHeight: rounded, it goes up and down with what is set from it.
const heightOf = (els: readonly HTMLElement[]): number => els.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0)
/** All that is in it; scrollHeight is rounded, so only where it scrolls. */
const contentOf = (el: HTMLElement): number => {
  const height = heightOf([el])
  return el.scrollHeight - height < 1 ? height : el.scrollHeight
}

/**
 * The Bot screen can be low and narrow. Measures what the chat in it needs, for the narrow layout in styles.css:
 * the list gives its place first, then the messages, then what is attached.
 */
export function observeRoom({ box, input, toolbar, inBox }: ComposerParts): { fit: () => void; stop: () => void } {
  const parent = box.parentElement!
  // Two chats can be in one main part: of a project, and of its thread at the side.
  const needName = parent.matches('.ai-chat__bottom') ? '--bot-main-chat-need' : '--bot-main-project-need'
  const overBox = (Array.from(parent.children) as HTMLElement[])
    .filter(el => el !== box && !el.matches('.ai-chat__messages, .project-conversation__header'))
  const parts = [...inBox, ...overBox]
  const isLast = (el: HTMLElement) => overBox.includes(el) && !el.matches('.ai-chat__quota')
  const waiting = parent.querySelector('.ai-chat__messages > .ai-chat__queue')
  let main: HTMLElement | null = null

  const fit = () => {
    main = box.closest<HTMLElement>('.bot-view__main')
    if (!main) return
    // A menu over the input is cut off at the top of the part beside the list.
    const room = Math.floor(box.getBoundingClientRect().top - main.getBoundingClientRect().top) - MENU_GAP
    box.style.setProperty('--ai-chat-menu-room', `${Math.max(0, room)}px`)
    box.toggleClass('has-low-menu', room < LOW_MENU)

    const body = parent.closest<HTMLElement>('.ai-chat__body')
    const messages = Array.from(body?.children ?? []).find(el => el.matches('.ai-chat__messages')) as HTMLElement | undefined
    const isProject = parent === body
    // As high as what is in them, not as they were left.
    for (const el of messages ? [...parts, messages] : parts) el.style.removeProperty('--ai-chat-part')
    const top = box.getBoundingClientRect().top
    // What never gives way: in the box all but the draft, and around it the padding, the gaps and the header of a project.
    let fixed = toolbar.getBoundingClientRect().bottom + px(box, 'padding-bottom', 'border-bottom-width') - top -
      heightOf([input, ...inBox])
    let rest = top - parent.getBoundingClientRect().top + px(parent, 'padding-bottom') -
      heightOf(isProject && messages ? [...overBox, messages] : overBox)
    const line = px(input, 'min-height')
    // Over: only what waits is under the messages.
    if (box.classList.contains('is-hidden')) {
      fixed = -line
      rest = px(parent, 'padding-top', 'padding-bottom')
    }
    const wants = parts.map(el => ({ el, height: Math.min(contentOf(el), ONE_ROW), isLast: isLast(el) }))
    const isShown = box.getClientRects().length > 0
    // What a project says is whole while the list can give the place.
    const rows = wants.reduce((sum, { el, height, isLast }) => sum + (isProject && isLast ? contentOf(el) : height), 0)
    const need = body && isShown ? heightOf([main]) - heightOf([body]) + fixed + line + rest + rows + MESSAGES_ROOM : 0
    main.style.setProperty(needName, `${need}px`)

    // With nothing left to take from the list, all share what there is. What waits and what a project says have buttons
    // to press, so these are never lower than one.
    let left = Infinity
    if (body && messages && isShown) {
      const height = heightOf([body])
      const padding = height - px(body, 'padding-top', 'padding-bottom') > LOW_CHAT
        ? px(messages, 'padding-top', 'padding-bottom') : 0
      left = height - fixed - line - rest - padding
    }
    // In a project the waiting messages are in with the others.
    if (isProject && messages) {
      const height = Math.min(messages.querySelector('.ai-chat__queue')?.scrollHeight ?? 0, ONE_ROW)
      wants.push({ el: messages, height, isLast: true })
    }
    const shown = wants.filter(({ height }) => height > 0)
      .sort((a, b) => Number(b.isLast) - Number(a.isLast) || a.height - b.height)
    const lasting = shown.filter(({ isLast }) => isLast).length
    shown.forEach(({ el, height, isLast }, index) => {
      const share = left / (shown.length - index)
      const part = Math.max(0, Math.min(height, isLast ? Math.min(left / (lasting - index), Math.max(BUTTON_ROW, share)) : share))
      left -= part
      el.style.setProperty('--ai-chat-part', `${part}px`)
      if (inBox.includes(el)) fixed += part
      else if (el !== messages) rest += part
    })
    const scope = body ?? parent
    scope.style.setProperty('--ai-chat-composer-fixed', `${fixed}px`)
    scope.style.setProperty('--ai-chat-bottom-rest', `${rest}px`)
  }

  const resize = new ResizeObserver(fit)
  for (const el of [box, toolbar, ...parts, waiting, parent.closest('.ai-chat__chat') ?? parent]) if (el) resize.observe(el)
  return {
    fit,
    stop: () => {
      resize.disconnect()
      main?.style.removeProperty(needName)
    },
  }
}
