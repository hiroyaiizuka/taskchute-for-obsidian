// Obsidian API のモック

// The modal and settings primitives come from the shared module so that this
// mock and the tests that declare their own `jest.mock('obsidian', ...)`
// factory agree on one behaviour: real jsdom trees matching Obsidian's own
// markup, a modal that opens on the active window, and a `Setting` whose
// controls actually land in the container. They keep the `__triggerChange` /
// `__triggerEvent` / `__click` helpers the settings suites drive them with.
const {
  ButtonComponent,
  DropdownComponent,
  ExtraButtonComponent,
  Modal,
  Setting,
  FuzzySuggestModal,
  SuggestModal,
  TextAreaComponent,
  TextComponent,
  ToggleComponent,
} = require('../tests/setup/obsidian-modal-mock')

const Plugin = jest.fn().mockImplementation(() => ({
  onload: jest.fn(),
  onunload: jest.fn(),
  addRibbonIcon: jest.fn(),
  addCommand: jest.fn(),
  addSettingTab: jest.fn(),
  registerView: jest.fn(),
  loadData: jest.fn(),
  saveData: jest.fn(),
}))

const ItemView = function () {
  this.getViewType = jest.fn()
  this.getDisplayText = jest.fn()
  this.onOpen = jest.fn()
  this.onClose = jest.fn()
  this.registerEvent = jest.fn()
  this.registerDomEvent = jest.fn()
}

class Component {
  load() {}
  unload() {}
  addChild(child) {
    return child
  }
  removeChild(child) {
    return child
  }
  register() {}
  registerEvent() {}
}

class WorkspaceSplit {}

const WorkspaceLeaf = jest.fn().mockImplementation(() => ({
  setViewState: jest.fn(),
  getViewState: jest.fn(),
}))

const TFile = jest.fn().mockImplementation(function (path = 'test-file.md') {
  if (!(this instanceof TFile)) {
    return new TFile(path)
  }

  this.path = typeof path === 'string' ? path : 'test-file.md'
  const dotIndex = this.path.lastIndexOf('.')
  this.basename = dotIndex > -1 ? this.path.substring(0, dotIndex) : this.path
  this.extension = dotIndex > -1 ? this.path.substring(dotIndex + 1) : ''
})

const Notice = jest.fn()


/**
 * A real class, so subclasses can call super() and inherit the declarative
 * settings surface. The previous jest.fn() stand-in forced every settings suite
 * to build tabs with Object.create() to dodge the constructor.
 *
 * getControlValue/setControlValue mirror PluginSettingTab's documented
 * behavior: read from and write to `plugin.settings`, persisting through the
 * plugin's own saveSettings().
 */
class SettingTab {
  constructor(app, plugin) {
    this.app = app
    this.plugin = plugin
    this.containerEl = createMockElement('div')
    this.settingItems = []
  }

  getSettingDefinitions() {
    return []
  }

  update() {
    this.settingItems = this.getSettingDefinitions()
  }

  refreshDomState() {}

  getControlValue(key) {
    return this.plugin?.settings?.[key]
  }

  async setControlValue(key, value) {
    if (this.plugin?.settings) {
      this.plugin.settings[key] = value
    }
    await this.plugin?.saveSettings?.()
  }

  display() {}

  hide() {}
}

const PluginSettingTab = SettingTab

/**
 * Enough of SettingGroup for a `render:` callback to mount into. Real
 * definitions receive one of these as their second argument.
 */
class SettingGroup {
  constructor(containerEl) {
    this.containerEl = containerEl ?? createMockElement('div')
    // Match the container's kind: a real DOM node cannot adopt a mock element,
    // and callers pass either depending on what the code under test builds.
    this.listEl =
      typeof Node !== 'undefined' && this.containerEl instanceof Node
        ? this.containerEl.ownerDocument.createElement('div')
        : createMockElement('div')
    this.containerEl.appendChild?.(this.listEl)
    this.heading = undefined
  }

  setHeading(text) {
    this.heading = text
    return this
  }

  addClass(...classes) {
    classes.forEach((cls) => this.containerEl.classList?.add?.(cls))
    return this
  }

  addSetting(cb) {
    const setting = new Setting(this.listEl)
    cb?.(setting)
    return this
  }

  addSearch() {
    return this
  }

  addExtraButton() {
    return this
  }
}

class AbstractInputSuggest {
  // Enough of Obsidian's dropdown to drive one: typing (an `input` event)
  // lists getSuggestions() as `.suggestion-item`s in a `.suggestion-container`
  // on the body; a click picks through selectSuggestion().
  constructor(app, inputEl) {
    this.app = app
    this.inputEl = inputEl
    this.onSelectCallback = null
    this.limit = 100
    this.suggestEl = null
    inputEl.addEventListener?.('input', () => {
      void this.updateSuggestions()
    })
  }

  async updateSuggestions() {
    if (typeof this.getSuggestions !== 'function' || typeof this.renderSuggestion !== 'function') return
    const values = (await this.getSuggestions(this.getValue())) ?? []
    if (values.length === 0) {
      this.close()
      return
    }
    this.open()
    this.suggestEl.replaceChildren()
    values.slice(0, this.limit).forEach((value) => {
      const item = this.inputEl.ownerDocument.createElement('div')
      item.className = 'suggestion-item'
      this.renderSuggestion(value, item)
      item.addEventListener('click', (event) => this.selectSuggestion(value, event))
      this.suggestEl.appendChild(item)
    })
  }

  setValue(value) {
    this.inputEl.value = value
  }

  getValue() {
    return this.inputEl.value
  }

  async selectSuggestion(value, evt = new MouseEvent('click')) {
    if (this.onSelectCallback) {
      await this.onSelectCallback(value, evt)
    }
  }

  onSelect(callback) {
    this.onSelectCallback = callback
    return this
  }

  open() {
    if (this.suggestEl) return
    const doc = this.inputEl.ownerDocument
    this.suggestEl = doc.createElement('div')
    this.suggestEl.className = 'suggestion-container'
    doc.body.appendChild(this.suggestEl)
  }

  close() {
    this.suggestEl?.remove()
    this.suggestEl = null
  }
}

const momentLib = require('moment')
const moment = (...args) => momentLib(...args)
Object.assign(moment, momentLib)

const requestUrl = jest.fn(async () => ({ status: 200, text: '', json: async () => ({}) }))

// DOM要素のモック関数
const createMockElement = (tag = 'div') => {
  const element = {
    tagName: tag.toUpperCase(),
    children: [],
    __attributes: {},
    style: {},
    textContent: "",
    innerHTML: "",
    value: "",
    checked: false,
    type: "",
    id: "",
    className: "",
    classList: {
      add: jest.fn(),
      remove: jest.fn(),
      contains: jest.fn(),
    },
    // Obsidian augments HTMLElement with these; code under test uses them
    // interchangeably with classList.
    addClass: jest.fn(function (...classes) {
      const present = this.className ? this.className.split(' ') : []
      classes.forEach((cls) => {
        if (cls && !present.includes(cls)) present.push(cls)
      })
      this.className = present.join(' ')
      return this
    }),
    removeClass: jest.fn(function (...classes) {
      const present = this.className ? this.className.split(' ') : []
      this.className = present.filter((cls) => !classes.includes(cls)).join(' ')
      return this
    }),
    hasClass: jest.fn(function (cls) {
      return this.className ? this.className.split(' ').includes(cls) : false
    }),
    setText: jest.fn(function (text) {
      this.textContent = text
      return this
    }),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    // Attributes are readable back: code under test sets aria-label and the
    // like through createEl's `attr`, and a test that cannot read them can
    // only assert against internals.
    setAttribute: jest.fn(function (name, value) {
      this.__attributes[name] = String(value)
    }),
    getAttribute: jest.fn(function (name) {
      return Object.hasOwn(this.__attributes, name)
        ? this.__attributes[name]
        : null
    }),
    appendChild: jest.fn(function(child) {
      this.children.push(child)
      return child
    }),
    removeChild: jest.fn(function(child) {
      const index = this.children.indexOf(child)
      if (index > -1) {
        this.children.splice(index, 1)
      }
      return child
    }),
    querySelector: jest.fn(function(selector) {
      // 簡単なセレクタ実装
      if (selector.startsWith('.')) {
        const className = selector.slice(1)
        const findInChildren = (el) => {
          if (el.className && el.className.includes(className)) return el
          for (const child of el.children || []) {
            const found = findInChildren(child)
            if (found) return found
          }
          return null
        }
        return findInChildren(this)
      }
      if (selector.startsWith('input[value="')) {
        const value = selector.match(/value="([^"]+)"/)?.[1]
        const findInput = (el) => {
          if (el.tagName === 'INPUT' && el.value === value) return el
          for (const child of el.children || []) {
            const found = findInput(child)
            if (found) return found
          }
          return null
        }
        return findInput(this)
      }
      return null
    }),
    querySelectorAll: jest.fn(function(selector) {
      const results = []
      if (selector === '.weekday-checkbox') {
        const findCheckboxes = (el) => {
          if (el.className && el.className.includes('weekday-checkbox')) {
            results.push(el)
          }
          for (const child of el.children || []) {
            findCheckboxes(child)
          }
        }
        findCheckboxes(this)
      }
      return results
    }),
    click: jest.fn(function() {
      if (this.type === 'checkbox') {
        this.checked = !this.checked
      }
      const changeEvent = new Event('change')
      this.dispatchEvent(changeEvent)
    }),
    dispatchEvent: jest.fn(function(event) {
      const listeners = this.addEventListener.mock.calls.filter(call => call[0] === event.type)
      listeners.forEach(([, handler]) => handler(event))
    }),
    createEl: jest.fn(function(tag, options = {}) {
      const el = createMockElement(tag)
      if (options.cls) el.className = options.cls
      if (options.text) el.textContent = options.text
      if (options.value) el.value = options.value
      if (options.type) el.type = options.type
      if (options.attr) {
        Object.entries(options.attr).forEach(([key, value]) => {
          el[key] = value
          el.setAttribute(key, value)
        })
      }
      this.appendChild(el)
      return el
    }),
    createDiv: jest.fn(function(options = {}) {
      return this.createEl('div', options)
    }),
    createSpan: jest.fn(function(options = {}) {
      return this.createEl('span', options)
    }),
    createSvg: jest.fn(function(tag, options = {}) {
      return this.createEl(tag, options)
    }),
    empty: jest.fn(function() {
      this.children = []
      this.innerHTML = ''
    }),
  }
  return element
}

const mockLeaf = {
  containerEl: {
    children: [
      {},
      createMockElement(),
    ],
  },
}

const mockApp = {
  vault: {
    getMarkdownFiles: jest.fn().mockReturnValue([]),
    getAllLoadedFiles: jest.fn().mockReturnValue([]),
    read: jest.fn().mockResolvedValue(""),
    create: jest.fn().mockResolvedValue(null),
    modify: jest.fn().mockResolvedValue(null),
    delete: jest.fn().mockResolvedValue(null),
    createFolder: jest.fn().mockResolvedValue(null),
    getAbstractFileByPath: jest.fn().mockReturnValue(null),
    on: jest.fn().mockReturnValue({ unload: jest.fn() }),
    adapter: {
      getFullPath: jest.fn().mockReturnValue(""),
      exists: jest.fn().mockResolvedValue(false),
      read: jest.fn().mockResolvedValue(""),
      write: jest.fn().mockResolvedValue(),
      mkdir: jest.fn().mockResolvedValue(),
    },
  },
  workspace: {
    openLinkText: jest.fn(),
    getLeavesOfType: jest.fn().mockReturnValue([]),
    onLayoutReady: jest.fn((cb) => cb()),
  },
  metadataCache: {
    getFileCache: jest.fn().mockReturnValue({ frontmatter: {} }),
  },
  fileManager: {
    processFrontMatter: jest.fn((file, cb) => {
      const frontmatter = {} // 空のfrontmatterで開始
      const newFrontmatter = cb(frontmatter)
      return Promise.resolve(newFrontmatter)
    }),
  },
  plugins: {
    plugins: {
      "taskchute-plus": {
        settings: {
          enableCelebration: true,
        },
      },
    },
  },
}

// The running app's API version; tests set what they need (`mockReturnValue`).
const requireApiVersion = jest.fn(() => true)

// Same shape as Obsidian's: the YAML between the leading --- lines, if any.
const getFrontMatterInfo = (content) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n?---(?:\r?\n|$)/.exec(content)
  if (!match) return { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 }
  const from = content.indexOf('\n') + 1
  return { exists: true, frontmatter: match[1], from, to: from + match[1].length, contentStart: match[0].length }
}

const parseYaml = (text) => require('yaml').parse(text)

const normalizePath = (path) => {
  // Normalize path by removing redundant slashes and dots
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/\.$/, '')
}

const createEl = (tag, options = {}) => createMockElement(tag).createEl
  ? (() => {
      const parent = createMockElement('div')
      return parent.createEl(tag, options)
    })()
  : createMockElement(tag)

const createDiv = (options = {}) => {
  const parent = createMockElement('div')
  return parent.createDiv(options)
}

const createSpan = (options = {}) => {
  const parent = createMockElement('div')
  return parent.createSpan(options)
}

const createSvg = (tag, options = {}) => {
  const parent = createMockElement('div')
  return parent.createSvg(tag, options)
}

const activeDocument = document
const activeWindow = window
const getLanguage = jest.fn(() => 'en')
const addIcon = jest.fn()

const setIcon = jest.fn((element, iconId) => {
  element?.setAttribute?.('data-icon', iconId)
})

if (typeof globalThis.createDiv === 'undefined') {
  Object.assign(globalThis, {
    activeDocument,
    activeWindow,
    createEl,
    createDiv,
    createSpan,
    createSvg,
  })
}

const TFolder = jest.fn().mockImplementation(() => ({
  path: "test-folder",
  name: "test-folder",
}))

// Suites that need a non-desktop runtime mock 'obsidian' locally; the shared
// mock stands in for the ordinary case, an Obsidian desktop app.
const Platform = { isDesktop: true, isMobile: false }

module.exports = {
  Platform,
  Plugin,
  Component,
  ItemView,
  WorkspaceLeaf,
  WorkspaceSplit,
  TFile,
  TFolder,
  Modal,
  FuzzySuggestModal,
  SuggestModal,
  TextComponent,
  ButtonComponent,
  ExtraButtonComponent,
  ToggleComponent,
  AbstractInputSuggest,
  Notice,
  PluginSettingTab,
  SettingTab,
  Setting,
  SettingGroup,
  moment,
  requestUrl,
  activeDocument,
  activeWindow,
  createEl,
  createDiv,
  createSpan,
  createSvg,
  getLanguage,
  setIcon,
  addIcon,
  normalizePath,
  getFrontMatterInfo,
  getLinkpath: (link) => link.split('#')[0].split('|')[0],
  parseYaml,
  requireApiVersion,
  mockApp,
  mockLeaf,
}
