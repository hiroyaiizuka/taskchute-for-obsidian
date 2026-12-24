// Codex が動かす命令の形。どれも一時の vault の中を読むだけ。1つの形を、1つの発言と1回の道具にする。
export const COMMANDS = [
  ['印なし', 'head -1 menu.md && ls notes'],
  ["' だけ", "sed -n '1,3p' menu.md && grep -n 焼き menu.md"],
  ['" だけ', 'sed -n "1,3p" menu.md && grep -n "焼き" menu.md'],
  ["' と \"", "sed -n '1,200p' menu.md && grep -rn \"袋\" notes | head -2"],
  ["' が2組と cd", "cd notes && sed -n '1,2p' plan.md && grep -c '-' plan.md"],
  ['^ が中（印なし）', 'grep -n a^b menu.md; head -1 menu.md'],
  ['^ が頭（印なし）', '^x; head -1 menu.md'],
  ['^ が " の中', 'grep -n "^| 深" menu.md && head -2 menu.md'],
  ["^ が ' の中", "grep -n '^| 深' menu.md && head -2 menu.md"],
  ["^ と ' と \"", "grep -n '^| 深' menu.md | sed \"s/^/> /\" && echo '^'"],
  ['$ だけ', 'f=menu.md; head -2 $f && head -1 "$f"'],
  ["$ と '", "f='menu.md'; head -2 \"$f\" | grep -n '書き$'"],
  ['` だけ', 'head -1 `echo menu.md` && ls notes'],
  ["` と '", "head -1 `echo 'menu.md'` && ls notes"],
  ['! だけ', 'test ! -e nai.md && head -1 menu.md'],
  ["! と '", "test ! -e 'nai.md' && head -1 menu.md; echo '!'"],
  ['\\ だけ', 'grep -n \\| menu.md | head -2'],
  ["\\ と '", "grep -n '\\|' menu.md | head -2; printf '%s\\n' a\\\\b"],
  ['改行だけ', 'head -1 menu.md\ntail -1 menu.md'],
  ["改行と '", "head -1 'menu.md'\ntail -1 menu.md\n"],
  ['空の引数', "grep -c '' menu.md && grep -c \"\" menu.md; echo ''"],
  ["入れ子の sh と '", "sh -c 'head -1 menu.md && ls notes' | head -2"],
  ["入れ子の sh と \" と '", "sh -c \"head -1 'menu.md'; echo \\\"\\$0\\\"\" && ls notes"],
  ["全部", "grep -n '^| 深' menu.md | sed \"s/\\$/!/\"; echo `echo 'a\\b'` | cat\necho '終わり'"],
]

const keyOf = (index) => `命令の形${String(index + 1).padStart(2, '0')}です。`

export const conversation = {
  name: 'commands',
  scenes: COMMANDS.map(([, cmd], index) => ({
    index: index + 1,
    key: keyOf(index),
    prompt: [{ type: 'text', text: keyOf(index) }],
    steps: [{ tools: [{ kind: 'shell', input: { cmd } }] }, { say: `形${index + 1}が終わりました。` }],
  })),
}
