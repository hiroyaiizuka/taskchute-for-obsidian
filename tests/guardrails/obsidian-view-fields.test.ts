import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const SRC_ROOT = path.resolve(__dirname, '../../src')

/**
 * What Obsidian 1.13.7 keeps on a view and its types do not tell of. Obsidian
 * and other plugins (Pane Relief, Hover Editor) use these, so a view of ours
 * with a member of the same name breaks when they are on.
 */
const OBSIDIAN_MEMBERS = new Set([
  'actionsEl',
  'backButtonEl',
  'canDropAnywhere',
  'clickableAreaEl',
  'close',
  'forwardButtonEl',
  'handleCopy',
  'handleCut',
  'handleDrop',
  'handlePaste',
  'headerEl',
  'leftSidebarToggleEl',
  'moreOptionsButtonEl',
  'onGroupChange',
  'onHeaderMenu',
  'onMoreOptions',
  'onMoreOptionsMenu',
  'onTabMenu',
  'open',
  'titleContainerEl',
  'titleEl',
  'titleParentEl',
  'updateNavButtons',
])

const VIEW_CLASSES = /^(?:View|ItemView|FileView|EditableFileView|TextFileView|MarkdownView|BasesView)$/u

function sourceFiles(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(root, name))
}

function clashesIn(fileName: string, text: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node) && node.heritageClauses?.some((clause) => clause.types.some((type) => VIEW_CLASSES.test(type.expression.getText())))) {
      for (const member of node.members) {
        const names = ts.isConstructorDeclaration(member)
          ? member.parameters.filter((parameter) => ts.isParameterPropertyDeclaration(parameter, member)).map((parameter) => parameter.name)
          : [member.name]
        for (const name of names) if (name && OBSIDIAN_MEMBERS.has(name.getText())) found.push(`${fileName}: ${name.getText()}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true))
  return found
}

describe('the names of the members of our views', () => {
  test('finds a member that Obsidian has too', () => {
    expect(clashesIn('a.ts', 'class A extends ItemView { private headerEl = null; constructor(private readonly titleEl: X) { super() } }')).toEqual(['a.ts: headerEl', 'a.ts: titleEl'])
    expect(clashesIn('b.ts', 'class B extends Modal { private headerEl = null }')).toEqual([])
  })

  test('no view of ours takes one', () => {
    const files = sourceFiles(SRC_ROOT)
    const views = files.filter((file) => /extends ItemView\b/u.test(fs.readFileSync(file, 'utf8')))
    expect(views.length).toBeGreaterThan(0)
    expect(files.flatMap((file) => clashesIn(path.relative(SRC_ROOT, file), fs.readFileSync(file, 'utf8')))).toEqual([])
  })
})
