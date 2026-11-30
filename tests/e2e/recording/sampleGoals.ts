// Goals that only fill the scene: several trees of different depth and status,
// so a recording shows how goals look in a real vault rather than one lonely
// branch. Scenarios add the goals they act on themselves. None of these names
// contains another scenario goal's name, so searches stay unambiguous.

type SampleGoal = { name: string; status: "todo" | "in-progress" | "done"; parent?: string; due?: string }

const SAMPLE_GOALS: readonly SampleGoal[] = [
  { name: "副業の売上を伸ばす", status: "in-progress", due: "2027-03-31" },
  { name: "単価を上げる", status: "in-progress", parent: "副業の売上を伸ばす" },
  { name: "実績のページを作る", status: "done", parent: "単価を上げる" },
  { name: "見積もりのひな形を見直す", status: "todo", parent: "単価を上げる" },
  { name: "新しいお客さんを増やす", status: "todo", parent: "副業の売上を伸ばす" },
  { name: "紹介をもらう仕組みを作る", status: "todo", parent: "新しいお客さんを増やす" },
  { name: "体力をつける", status: "in-progress" },
  { name: "毎朝 20 分歩く", status: "done", parent: "体力をつける" },
  { name: "10 km を走れるようになる", status: "todo", parent: "体力をつける", due: "2027-05-31" },
  { name: "英語を話せるようにする", status: "todo" },
  { name: "単語を 2000 語覚える", status: "in-progress", parent: "英語を話せるようにする" },
  { name: "オンライン英会話を週 2 回", status: "todo", parent: "英語を話せるようにする" },
  { name: "本を書く", status: "todo" },
  { name: "目次を決める", status: "todo", parent: "本を書く" },
  { name: "家を片づける", status: "done" },
  { name: "チームの採用を進める", status: "todo" },
]

/** Notes for `createNotes`, under the goals folder. */
export function sampleGoalNotes(folder: string): Record<string, string> {
  return Object.fromEntries(
    SAMPLE_GOALS.map((goal) => [
      `${folder}/${goal.name}.md`,
      [
        "---",
        ...(goal.parent ? [`parent_goal: "[[${goal.parent}]]"`] : []),
        `status: ${goal.status}`,
        ...(goal.due ? [`due: ${goal.due}`] : []),
        "---",
        "",
      ].join("\n"),
    ]),
  )
}

/** How many sample goals there are (for captions). */
export const SAMPLE_GOAL_COUNT = SAMPLE_GOALS.length
