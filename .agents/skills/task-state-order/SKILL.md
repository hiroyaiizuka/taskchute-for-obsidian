---
name: task-state-order
description: TaskChute の同日計測、AI 終了と中断、ログ復元、複製、日別保存の再操作、定時起動の順序を変更するときに、有限モデルと実処理で記録の消失、誤終了、二重起動を検査する。
---

# タスクの操作順を検査する

利用者の記録を別画面の保存や遅れた通知で失わないかを調べる。製品との対応を読んだ基準は `0edb7751a54a7ed994716b9c9e2fc229692d8968`、src ツリーは `000a0535740af1ccd38433828eb20a20dfe9353a`。新設時点で全検査が成功した同期版はない。下表の行番号はこの基準での位置。

## 再実行と判定

[Task state order](../../../.github/workflows/task-state-order.yml) は専用のスキル、スクリプト、試験、この workflow を変更する PR で動く。対象は GitHub の仮合流。ログ冒頭の HEAD と src を照合する。Actions の既存実行を再検査するときは対象の run ID を確認して `gh run rerun RUN_ID` を使う。通常 Jest は `*.order.cjs` を収集しない。全件、比較、故障注入は Actions に限る。

- `models` は隔離 HOME で `nice -n 15 node scripts/task-state-order/models.mjs` を実行する。TLC 1.8.0 の jar は SHA-256、tla 0.0.24 と TypeScript 6.0.2 は checker.lock の SHA-256 と npm の SHA-512 で確認する。工具は一時領域にだけ展開する。
- `replay` は Node 22.22.1、UTC、`npm ci --ignore-scripts` 後に隔離 HOME で `nice -n 15 node scripts/task-state-order/replay.mjs` を実行する。各番号で通常全件、正常例に対する製品の故障注入、復元後の全件を順に確認する。変更は一時コピー内だけで、注入ごとに元のファイルに戻して一致を確認する。UTC 以外で始めると `Run with TZ=UTC` を示し、判定を出さずに止まる。35試験で36判定。03 の旧回と次回を個別判定する。
- 軽い追試だけなら依存のある隔離コピーで次を実行する。ほかの番号も同様に1本ずつ流す。

```sh
env -u ZDOTDIR -u HISTFILE -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME \
  TZ=UTC HOME="$(mktemp -d)" nice -n 15 node node_modules/jest/bin/jest.js \
  --runInBand --testMatch='**/task-state-order/02.order.cjs'
```

各モデルの `Mode` は正常経路に絞る control、そこに故障を入れる broken、同じ control に戻す restored、全分岐を含む normal の順に試す。各設定で両エンジンに同一の .tla と .cfg を渡す。まず Safe を外して全状態を列挙し、変数の全値、重複、件数、途中段階、終端を検査する。次に Safe を検査し、反例は初期状態から動作名と全変数の列を比較する。結果は毎回 pstack の /statechart で読み、最短の操作列を下表と `ORDER` の実測に照らす。モデルの状態数は実機での発生頻度を表さない。

`MATCH` は両エンジンの一致を示す。通常の `VIOLATION` は一致しても失敗。実処理の `ORDER` は trace、actual、expected、verdict を出す。前提の未到達は比較値の代わりに reason を出す。故障例は指定の正常例で狙った失敗を検出し `CAUGHT` が出ること、復元後は `RESTORED` と元の失敗一覧が種別まで一致することを確認する。未到達は UNREACHED、試験例外は UNEXPECTED、検査器異常は ENGINE ERROR、比較差は MISMATCH。どれも通常の合格に含めない。ほかの番号は継続する。

### 途中の見落としを検出する対照

各番号1件の故障に加え、`scripts/task-state-order/review-faults.mjs` で次の6件を調べる。全13件に、狙った失敗が起きたことを保存値や起動数で確かめる関数を付ける。故障の置換箇所は、直す前と直した後の製品の両方にある行を選ぶ。

- 02 は指定削除直後とログ直後に B の ID と開始時刻を保存先から読み、最後に復活しても途中で消えれば違反。書込の回数は判定に使わない。モデルでも A が先の正常経路を使い、`removedOnly` と `loggedOnly` で各1状態の disk だけを空にする。全状態集合の差と最初の違反位置を照合する。
- 09 は各呼出しの子を全件数え、子のタスク ID と回 ID、画面の起動結果、管理中の回と対象行を照合する。起動前失敗と直後の待機は各0件、初回・同日再読・翌日は順に1・0・1件。初回だけ子2件、または起動結果のパス違いで違反。基本の故障は実行印と稼働状態の両方を無視させ、同日再読の二重起動を起こす。途中の実行印は trace に残すだけで、起動数と最後の印で判定する。
- 10 は初回から再処理後まで各段階のログを行 ID と開始時刻で照合する。初回の同じ完了2件は違反。再処理の前に次回の AI と連携相手の行 ID・開始時刻が保存先と画面で一致し、今回開始した時刻以降であることを確認する。次回の Write が消えた対照だけは `UNREACHED` と理由 `next partner timer` を要求する。

## 対応表

実処理は `tests/task-state-order/番号.order.cjs`。コード位置は `src/` 以下で、View は `features/core/views/TaskChuteView.ts`、Manager は `features/ai-task/services/AiTaskManager.ts`。各モデルは示した割込点で順序を変える。割込のない区間は記録の変化だけを残す。終端には自己遷移を置く。数は通常探索で要求する異なる状態数。

|番号とモデル|コードと割込点|初期から終端までの条件|
|---|---|---|
|02 Timers 23|features/core/services/TaskExecutionService.ts 141,218–232、View 4156、同 services/RunningTasksService.ts 104–168,313–344,438|同日2画面、2行。B 開始後の A の再読有無、または A 開始後に B が両行保存。A の指定削除、ログ、同日保存の各段階で B が残る。実測は両画面の ID・開始と A の完了1件まで。|
|03 Reconnect 11|features/ai-task/services/TerminalSessionBroker.ts 1818–1840、Manager 3288–3312,3477,3550,4012|再接続1回。CLI 7 の読取完了とシェル0の通知を入れ替える。欠落は0、有効なら CLI の時刻と失敗7を残す。同じ結果の並行読取は1回に集約。実測は重複、旧読取中の次回開始、次回終了の前後も再読する。|
|04 Restore 12|features/log/services/BackupRestoreService.ts 127–162,296–358、同 ExecutionLogDeltaWriter.ts 60–98、ExecutionLogService.ts 100–126,493–525|既存差分1件、空の復元先、同一端末の追記1件。退避コピー後の原本除去前後に追記を始める。復元が追記を待たせる直し方もあるため、追記の完了は復元の後に待つ。失敗時は両方、成功時は新規分だけを残す。自動再集計は月ロック解放後に待ち、ExecutionService.loadTodayExecutions で再読する。|
|07 Copies 10|features/core/services/TaskMutationService.ts 112–148、同 TaskLoaderService.ts 1040、RunningTasksService.ts 555–581|同一ノートの原本と複製1を計測、複製2は未着手。どちらを止めても完了と残る計測が各1行、複製2も残る。モデルは照合直前の行集合を扱い、実測は通常順と逆順も区別する。|
|08 Recovery 8|View 925–941,4545–4599、services/DayStatePersistenceService.ts 390–451,598–616,781–810|月の読取失敗、保護、監視開始前後の回復、通知有無、手動再操作。失敗中は書込ゼロ、回復後の複製を保存する。実測は1・2画面、新画面、親サービス再作成と別日の保持を含む。|
|09 Ambient 14|features/ai-task/AiTaskAmbientRuntime.ts 16–92、同 services/AiTaskAmbientScheduler.ts 161–205、同 AiTaskAmbientScheduleStateStore.ts 134–153、View 1361–1436|1予定の受理と記録の間に再読。実行印または再読後の稼働状態で同日再起動を防ぐ。起動前失敗の待機は1段、翌日は前回終了済み。実測で2件目の準備待ち、受理した子、60秒後と翌日を照合する。|
|10 Interrupt 17|Manager 2307–2372,3926–4065、View 2002–2041,2184–2257,5255|旧回1件、独立した人の計測1件。会話単独・連携・端末再接続・端末切断。中断処理後の次回が旧回の再処理で終了しない。接続維持なら旧回を保つ。実測では再読した回 ID、修復回数、両画面で再処理後の時刻とログを確認する。|

## 境界と保守

- Vault、画面イベントの配送、時計、AI、端末、シェルは模擬。実機の描画、OS の割込頻度、外部製品の動作は対象外。02 の裏画面は未更新一覧、外部入力は保存済み JSON。#432 の自然終了や TCO 実行を経由しない。
- 03 の基準には外部台帳がない。シェルの生の成功0と CLI の失敗7を分ける。[#405 の別版の証拠](https://github.com/hiroyaiizuka/taskchute-for-obsidian/pull/405#issuecomment-7830821014) と照合し、現行の実測はセッションとノートまでに限る。
- 08 は現在の assertWritable が通知や全再読まで書込を保護する。次の手動操作で復帰する目標との差をそのまま報告する。自動再試行や破損ファイル修復は求めない。日別候補 a929e6f1 は同一08で別途比較した版。#433 の検査は含めない。
- 10 では連携相手の初回中断時の完了と、後続の人・AI の計測を区別する。再開方法は判定しない。割込の配送は画面の中断処理を再度呼んで模擬する。
- 変更時は上記基準から関連ファイルと呼出側を比較する。待機位置、故障差分と対象例、状態数、到達点を実コードに合わせる。モデルの反例が実現できなければ対応付けを直す。実現できたら製品の検出結果に残し、条件を緩めない。両実行の比較、故障検出、復帰を再確認し、未検証または失敗中の版を成功済みの同期先に進めない。
