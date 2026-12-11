/**
 * Official SVG brand icons for the 4 AI CLI agents (Claude Code, Codex,
 * Cursor, Antigravity).
 *
 * All icons are built purely with Obsidian's `createSvg` DOM helper (never
 * `innerHTML`) and contain no `<title>` element so `container.textContent`
 * stays empty. Antigravity's masked/filtered layers assign unique per-instance
 * IDs so multiple icons rendered on screen never collide.
 */

import type { AiTaskHost } from '../types'

type SvgAttrs = {
  cls?: string | string[]
  attr?: Record<string, string>
}

interface AntigravityEllipseLayer {
  kind: 'ellipse'
  filter: { x: string; y: string; width: string; height: string; stdDeviation: string }
  cx: string
  cy: string
  rx: string
  ry: string
  fill: string
  transform: string
}

interface AntigravityPathLayer {
  kind: 'path'
  filter: { x: string; y: string; width: string; height: string; stdDeviation: string }
  d: string
  fill: string
}

type AntigravityLayer = AntigravityEllipseLayer | AntigravityPathLayer

const CLAUDE_PATH =
  'm7.75 26.27 7.77-4.36.13-.38-.13-.21h-.38l-1.3-.08-4.44-.12-3.85-.16-3.73-.2-.94-.2-.88-1.16.09-.58.79-.53 1.13.1 2.5.17 3.75.26 2.72.16 4.03.42h.64l.09-.26-.22-.16-.17-.16-3.88-2.63-4.2-2.78-2.2-1.6-1.19-.81-.6-.76-.26-1.66 1.08-1.19 1.45.1.37.1 1.47 1.13 3.14 2.43 4.1 3.02.6.5.24-.17.03-.12-.27-.45-2.23-4.03-2.38-4.1-1.06-1.7-.28-1.02c-.1-.42-.17-.77-.17-1.2l1.23-1.67.68-.22 1.64.22.69.6 1.02 2.33 1.65 3.67 2.56 4.99.75 1.48.4 1.37.15.42h.26v-.24l.21-2.81.39-3.45.38-4.44.13-1.25.62-1.5 1.23-.81.96.46.79 1.13-.11.73-.47 3.05-.92 4.78-.6 3.2h.35l.4-.4 1.62-2.15 2.72-3.4 1.2-1.35 1.4-1.49.9-.71h1.7l1.25 1.86-.56 1.92-1.75 2.22-1.45 1.88-2.08 2.8-1.3 2.24.12.18.31-.03 4.7-1 2.54-.46 3.03-.52 1.37.64.15.65-.54 1.33-3.24.8-3.8.76-5.66 1.34-.07.05.08.1 2.55.24 1.09.06h2.67l4.97.37 1.3.86.78 1.05-.13.8-2 1.02-2.7-.64-6.3-1.5-2.16-.54h-.3v.18l1.8 1.76 3.3 2.98 4.13 3.84.21.95-.53.75-.56-.08-3.63-2.73-1.4-1.23-3.17-2.67h-.21v.28l.73 1.07 3.86 5.8.2 1.78-.28.58-1 .35-1.1-.2-2.26-3.17-2.33-3.57-1.88-3.2-.23.13-1.11 11.95-.52.61-1.2.46-1-.76-.53-1.23.53-2.43.64-3.17.52-2.52.47-3.13.28-1.04-.02-.07-.23.03-2.36 3.24-3.59 4.85-2.84 3.04-.68.27-1.18-.61.11-1.09.66-.97 3.93-5 2.37-3.1 1.53-1.79-.01-.26h-.09l-10.44 6.78-1.86.24-.8-.75.1-1.23.38-.4 3.14-2.16z'

const CODEX_PATH =
  'm925.8 456.3c10.4 23.2 17 48 19.7 73.3 2.6 25.3 1.3 50.9-4.1 75.8-5.3 24.9-14.5 48.8-27.3 70.8-8.4 14.7-18.3 28.5-29.7 41.2-11.3 12.6-23.9 24-37.6 34-13.8 10-28.5 18.4-44.1 25.3-15.5 6.8-31.7 12-48.3 15.4-7.8 24.2-19.4 47.1-34.4 67.7-14.9 20.6-33 38.7-53.6 53.6-20.6 15-43.4 26.6-67.6 34.4-24.2 7.9-49.5 11.8-75 11.8-16.9.1-33.9-1.7-50.5-5.1-16.5-3.5-32.7-8.8-48.2-15.7s-30.2-15.5-43.9-25.5c-13.6-10-26.2-21.5-37.4-34.2-25 5.4-50.6 6.7-75.9 4.1-25.3-2.7-50.1-9.3-73.4-19.7-23.2-10.3-44.7-24.3-63.6-41.4s-35-37.1-47.7-59.1c-8.5-14.7-15.5-30.2-20.8-46.3s-8.8-32.7-10.6-49.6c-1.8-16.8-1.7-33.8.1-50.7 1.8-16.8 5.5-33.4 10.8-49.5-17-18.9-31-40.4-41.4-63.6-10.3-23.3-17-48-19.6-73.3-2.7-25.3-1.3-50.9 4-75.8s14.5-48.8 27.3-70.8c8.4-14.7 18.3-28.6 29.6-41.2s24-24 37.7-34 28.5-18.5 44-25.3c15.6-6.9 31.8-12 48.4-15.4 7.8-24.3 19.4-47.1 34.3-67.7 15-20.6 33.1-38.7 53.7-53.7 20.6-14.9 43.4-26.5 67.6-34.4 24.2-7.8 49.5-11.8 75-11.7 16.9-.1 33.9 1.6 50.5 5.1s32.8 8.7 48.3 15.6c15.5 7 30.2 15.5 43.9 25.5 13.7 10.1 26.3 21.5 37.5 34.2 24.9-5.3 50.5-6.6 75.8-4s50 9.3 73.3 19.6c23.2 10.4 44.7 24.3 63.6 41.4 18.9 17 35 36.9 47.7 59 8.5 14.6 15.5 30.1 20.8 46.3 5.3 16.1 8.9 32.7 10.6 49.6 1.8 16.9 1.8 33.9-.1 50.8-1.8 16.9-5.5 33.5-10.8 49.6 17.1 18.9 31 40.3 41.4 63.6zm-333.2 426.9c21.8-9 41.6-22.3 58.3-39s30-36.5 39-58.4c9-21.8 13.7-45.2 13.7-68.8v-223q-.1-.3-.2-.7-.1-.3-.3-.6-.2-.3-.5-.5-.3-.3-.6-.4l-80.7-46.6v269.4c0 2.7-.4 5.5-1.1 8.1-.7 2.7-1.7 5.2-3.1 7.6s-3 4.6-5 6.5a32.1 32.1 0 0 1-6.5 5l-191.1 110.3c-1.6 1-4.3 2.4-5.7 3.2 7.9 6.7 16.5 12.6 25.5 17.8 9.1 5.2 18.5 9.6 28.3 13.2 9.8 3.5 19.9 6.2 30.1 8 10.3 1.8 20.7 2.7 31.1 2.7 23.6 0 47-4.7 68.8-13.8zm-455.1-151.4c11.9 20.5 27.6 38.3 46.3 52.7 18.8 14.4 40.1 24.9 62.9 31s46.6 7.7 70 4.6 45.9-10.7 66.4-22.5l193.2-111.5.5-.5q.2-.2.3-.6.2-.3.3-.6v-94l-233.2 134.9c-2.4 1.4-4.9 2.4-7.5 3.2-2.7.7-5.4 1-8.2 1-2.7 0-5.4-.3-8.1-1-2.6-.8-5.2-1.8-7.6-3.2l-191.1-110.4c-1.7-1-4.2-2.5-5.6-3.4-1.8 10.3-2.7 20.7-2.7 31.1s1 20.8 2.8 31.1c1.8 10.2 4.6 20.3 8.1 30.1 3.6 9.8 8 19.2 13.2 28.2zm-50.2-417c-11.8 20.5-19.4 43.1-22.5 66.5s-1.5 47.1 4.6 70c6.1 22.8 16.6 44.1 31 62.9 14.4 18.7 32.3 34.4 52.7 46.2l193.1 111.6q.3.1.7.2h.7q.4 0 .7-.2.3-.1.6-.3l81-46.8-233.2-134.6c-2.3-1.4-4.5-3.1-6.5-5a32.1 32.1 0 0 1-5-6.5c-1.3-2.4-2.4-4.9-3.1-7.6-.7-2.6-1.1-5.3-1-8.1v-227.1c-9.8 3.6-19.3 8-28.3 13.2-9 5.3-17.5 11.3-25.5 18-7.9 6.7-15.3 14.1-22 22.1-6.7 7.9-12.6 16.5-17.8 25.5zm663.3 154.4c2.4 1.4 4.6 3 6.6 5 1.9 1.9 3.6 4.1 5 6.5 1.3 2.4 2.4 5 3.1 7.6.6 2.7 1 5.4.9 8.2v227.1c32.1-11.8 60.1-32.5 80.8-59.7 20.8-27.2 33.3-59.7 36.2-93.7s-3.9-68.2-19.7-98.5-39.9-55.5-69.5-72.5l-193.1-111.6q-.3-.1-.7-.2h-.7q-.3.1-.7.2-.3.1-.6.3l-80.6 46.6 233.2 134.7zm80.5-121h-.1v.1zm-.1-.1c5.8-33.6 1.9-68.2-11.3-99.7-13.1-31.5-35-58.6-63-78.2-28-19.5-61-30.7-95.1-32.2-34.2-1.4-68 6.9-97.6 23.9l-193.1 111.5q-.3.2-.5.5l-.4.6q-.1.3-.2.7-.1.3-.1.7v93.2l233.2-134.7c2.4-1.4 5-2.4 7.6-3.2 2.7-.7 5.4-1 8.1-1 2.8 0 5.5.3 8.2 1 2.6.8 5.1 1.8 7.5 3.2l191.1 110.4c1.7 1 4.2 2.4 5.6 3.3zm-505.3-103.2c0-2.7.4-5.4 1.1-8.1.7-2.6 1.7-5.2 3.1-7.6 1.4-2.3 3-4.5 5-6.5 1.9-1.9 4.1-3.6 6.5-4.9l191.1-110.3c1.8-1.1 4.3-2.5 5.7-3.2-26.2-21.9-58.2-35.9-92.1-40.2-33.9-4.4-68.3 1-99.2 15.5-31 14.5-57.2 37.6-75.5 66.4-18.3 28.9-28 62.3-28 96.5v223q.1.4.2.7.1.3.3.6.2.3.5.6.2.2.6.4l80.7 46.6zm43.8 294.7 103.9 60 103.9-60v-119.9l-103.8-60-103.9 60z'

const CURSOR_PATH =
  'M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z'

const ANTIGRAVITY_BASE_PATH =
  'M144.248 149.062C151.748 154.688 162.998 150.938 152.685 140.625C121.748 110.625 128.31 28.125 89.8727 28.125C51.4352 28.125 57.9977 110.625 27.0602 140.625C15.8102 151.875 27.9977 154.688 35.4977 149.062C64.5602 129.375 62.6852 94.6875 89.8727 94.6875C117.06 94.6875 115.185 129.375 144.248 149.062Z'

const ANTIGRAVITY_LAYERS: readonly AntigravityLayer[] = [
  {
    kind: 'ellipse',
    filter: { x: '4.09591', y: '-44.1761', width: '111.037', height: '98.4416', stdDeviation: '6.25234' },
    cx: '36.6225',
    cy: '43.0872',
    rx: '36.6225',
    ry: '43.0872',
    fill: '#FFE432',
    transform: 'matrix(-0.112784 0.99362 -0.99362 -0.112781 106.557 -26.4847)',
  },
  {
    kind: 'ellipse',
    filter: { x: '46.2974', y: '-53.0009', width: '217.731', height: '215.86', stdDeviation: '30.2268' },
    cx: '155.163',
    cy: '54.9292',
    rx: '47.4118',
    ry: '48.4541',
    fill: '#FC413D',
    transform: 'rotate(76.9243 155.163 54.9292)',
  },
  {
    kind: 'ellipse',
    filter: { x: '-100.018', y: '-36.7558', width: '229.238', height: '204.397', stdDeviation: '25.6957' },
    cx: '14.6006',
    cy: '65.4425',
    rx: '49.5515',
    ry: '64.192',
    fill: '#00B95C',
    transform: 'rotate(74.1257 14.6006 65.4425)',
  },
  {
    kind: 'ellipse',
    filter: { x: '-100.018', y: '-36.7558', width: '229.238', height: '204.397', stdDeviation: '25.6957' },
    cx: '14.6006',
    cy: '65.4425',
    rx: '49.5515',
    ry: '64.192',
    fill: '#00B95C',
    transform: 'rotate(74.1257 14.6006 65.4425)',
  },
  {
    kind: 'ellipse',
    filter: { x: '-84.3985', y: '-35.003', width: '205.042', height: '204.834', stdDeviation: '25.6957' },
    cx: '18.1226',
    cy: '67.414',
    rx: '48.5679',
    ry: '53.4688',
    fill: '#00B95C',
    transform: 'rotate(45.6065 18.1226 67.414)',
  },
  {
    kind: 'ellipse',
    filter: { x: '27.9915', y: '71.5493', width: '187.691', height: '190.791', stdDeviation: '24.4184' },
    cx: '121.837',
    cy: '166.945',
    rx: '46.6356',
    ry: '44.9084',
    fill: '#3186FF',
    transform: 'rotate(76.9243 121.837 166.945)',
  },
  {
    kind: 'ellipse',
    filter: { x: '-11.8808', y: '-98.7085', width: '201.38', height: '197.45', stdDeviation: '22.1301' },
    cx: '53.9456',
    cy: '56.8997',
    rx: '53.9456',
    ry: '56.8997',
    fill: '#FBBC04',
    transform: 'matrix(-0.409539 0.912293 -0.912294 -0.409537 162.811 -25.895)',
  },
  {
    kind: 'path',
    filter: { x: '-44.4432', y: '19.9522', width: '252.513', height: '260.404', stdDeviation: '19.7631' },
    d: 'M4.21557 239.063C-25.3231 227.467 25.1577 132.061 37.7105 100.085C50.2634 68.1097 84.3853 51.5888 113.924 63.1848C143.463 74.7809 178.474 138.65 165.921 170.626C153.368 202.601 33.7543 250.659 4.21557 239.063Z',
    fill: '#3186FF',
  },
  {
    kind: 'path',
    filter: { x: '81.1915', y: '25.7722', width: '140.46', height: '134.637', stdDeviation: '17.6843' },
    d: 'M183.197 120.315C175.289 129.545 154.652 124.839 137.102 109.803C119.553 94.7668 111.738 75.0955 119.646 65.8656C127.554 56.6357 148.191 61.3423 165.74 76.3782C183.289 91.414 191.105 111.085 183.197 120.315Z',
    fill: '#749BFF',
  },
  {
    kind: 'ellipse',
    filter: { x: '55.1499', y: '-47.2531', width: '187.555', height: '167.957', stdDeviation: '14.9365' },
    cx: '148.928',
    cy: '36.7252',
    rx: '71.1018',
    ry: '44.199',
    fill: '#FC413D',
    transform: 'rotate(34.0763 148.928 36.7252)',
  },
  {
    kind: 'ellipse',
    filter: { x: '-24.2633', y: '-27.1515', width: '124.223', height: '146.372', stdDeviation: '18.4865' },
    cx: '37.848',
    cy: '46.0346',
    rx: '38.1008',
    ry: '22.1575',
    fill: '#FFEE48',
    transform: 'rotate(112.516 37.848 46.0346)',
  },
]

let svgInstanceCounter = 0

function appendSvg<K extends keyof SVGElementTagNameMap>(
  parent: HTMLElement | SVGElement,
  tag: K,
  options?: SvgAttrs,
): SVGElementTagNameMap[K] {
  if (typeof parent.createSvg === 'function') {
    return parent.createSvg(tag, options)
  }
  const ownerWin = parent.ownerDocument?.defaultView
  const el =
    ownerWin && typeof ownerWin.createSvg === 'function'
      ? ownerWin.createSvg(tag, options)
      : createSvg(tag, options)
  parent.appendChild(el)
  return el
}

function renderAntigravityIcon(svg: SVGSVGElement): void {
  const suffix = ++svgInstanceCounter
  const maskId = `agy_mask_${suffix}`

  appendSvg(svg, 'path', {
    attr: { d: ANTIGRAVITY_BASE_PATH, fill: '#3186FF' },
  })

  const mask = appendSvg(svg, 'mask', {
    attr: {
      id: maskId,
      'mask-type': 'alpha',
      maskUnits: 'userSpaceOnUse',
      x: '22',
      y: '28',
      width: '136',
      height: '125',
    },
  })
  appendSvg(mask, 'path', {
    attr: { d: ANTIGRAVITY_BASE_PATH, fill: 'white' },
  })

  const group = appendSvg(svg, 'g', {
    attr: { mask: `url(#${maskId})` },
  })
  const defs = appendSvg(svg, 'defs')

  ANTIGRAVITY_LAYERS.forEach((layer, index) => {
    const filterId = `agy_filter${index}_${suffix}`
    const filterWrap = appendSvg(group, 'g', {
      attr: { filter: `url(#${filterId})` },
    })
    if (layer.kind === 'ellipse') {
      appendSvg(filterWrap, 'ellipse', {
        attr: {
          cx: layer.cx,
          cy: layer.cy,
          rx: layer.rx,
          ry: layer.ry,
          fill: layer.fill,
          transform: layer.transform,
        },
      })
    } else {
      appendSvg(filterWrap, 'path', {
        attr: { d: layer.d, fill: layer.fill },
      })
    }

    const filter = appendSvg(defs, 'filter', {
      attr: {
        id: filterId,
        x: layer.filter.x,
        y: layer.filter.y,
        width: layer.filter.width,
        height: layer.filter.height,
        filterUnits: 'userSpaceOnUse',
        'color-interpolation-filters': 'sRGB',
      },
    })
    appendSvg(filter, 'feGaussianBlur', {
      attr: {
        in: 'SourceGraphic',
        stdDeviation: layer.filter.stdDeviation,
      },
    })
  })
}

/**
 * Append the official SVG brand logo for `host` into `container`.
 * Keeps `container.textContent` empty (no `<title>` element).
 */
export function renderAiAgentIcon(
  container: HTMLElement,
  host: AiTaskHost,
  size = 20,
): SVGSVGElement {
  const viewBox =
    host === 'claude'
      ? '0 -.01 39.5 39.53'
      : host === 'codex'
        ? '-1 -.1 949.1 959.8'
        : host === 'cursor'
          ? '0 0 24 24'
          : '22 22.5 136 136'

  const sizeStr = String(size)
  const svg = appendSvg(container, 'svg', {
    cls: ['taskchute-ai-agent-svg', `taskchute-ai-agent-svg--${host}`],
    attr: {
      viewBox,
      width: sizeStr,
      height: sizeStr,
      fill: 'none',
      'aria-hidden': 'true',
      'data-ai-icon': host,
    },
  })

  if (host === 'claude') {
    appendSvg(svg, 'path', {
      attr: { d: CLAUDE_PATH, fill: '#D97757' },
    })
  } else if (host === 'codex') {
    appendSvg(svg, 'path', {
      attr: { d: CODEX_PATH, fill: 'currentColor' },
    })
  } else if (host === 'cursor') {
    appendSvg(svg, 'path', {
      attr: { d: CURSOR_PATH, fill: 'currentColor', 'fill-rule': 'evenodd' },
    })
  } else {
    renderAntigravityIcon(svg)
  }

  return svg
}
