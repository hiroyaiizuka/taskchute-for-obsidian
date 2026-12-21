---
name: day-state
description: TaskChute の日別保存、月の読み込み、取り込み、タスク改名、バックアップ復元、タスク再利用を変えるときに、2画面の保存競合を検査する。
---

# 日別保存を検査する

読めなかった月を仮の画面から上書きせず、正常な保存、別日のコメント、一時削除を残す。月全体を明示的に復元した場合は、復元後の内容を次の保存で守る。

## 実行

Node 22.22.1 以降、Git の `merge-tree --write-tree`、npm、tar を使う。依存をインストールしたリポジトリのルートで実行する。対象製品はコミット済みの HEAD。検証ファイルは作業場所から読む。下記の固定コミットがローカルに必要。

```sh
env -u ZDOTDIR -u HISTFILE HOME="$(mktemp -d)" nice -n 15 node scripts/day-state/check.mjs
```

`scripts/day-state/checker.lock` から npm が SHA-512 を照合して一時領域だけに tla@0.0.24 を入れる。実処理は隔離した Jest と一時月ファイルを使う。実機は起動しない。通常の Jest は `tests/services/day-state.*.cjs` を収集しない。

`Day state` は [.github/workflows/day-state.yml](../../../.github/workflows/day-state.yml) の対象パスを変更した pull_request で走る。CI の HEAD は GitHub の PR 仮合流。month は通常検査を行う。candidate は同じ検証コードで固定した公開候補の実処理42件を独立に判定する。ログの検証・製品コミット、親、`Temporary merge parents`、各 `Read` の src ツリーを照合する。片方の合格で他方の失敗は解消しない。

## 製品だけを替えて5例を比べる

同じ検証コミットのルートから、ローカルにある製品の完全なコミット ID またはルートツリー ID を渡す。指定版から読むのは src だけ。検証側の npm 依存、モック、試験は共通。旧版の症状を要求する対照や形式検査は含めない。

```sh
env -u ZDOTDIR -u HISTFILE HOME="$(mktemp -d)" nice -n 15 node scripts/day-state/check.mjs --five 0edb7751a54a7ed994716b9c9e2fc229692d8968
```

- AFifo と BFifo は月の read、modify、バックアップ書込を1列にする。前者は改名の読取中に2日の追記を送信。後者は追記のバックアップ読取中に改名。1日の first と一時削除の新パス、2日の old と added を残す。旧パスに戻ることと削除解除を区別する。
- CqueueSlow は1日への編集を2回受け付けてから復元する。先の編集と復元の書込をそれぞれ待たせ、最後に1日の edited と2日の backup を期待する。復元中に新たな操作をしない。
- Cprior は1回編集してから復元し first と backup を期待する。Cserial は復元後の編集で edited と backup を期待する。いずれも一時削除を保持する。
- ディスク、新しいサービス、ログ表示用の読込を照合する。途中の古い書込順は合否の条件にしない。5件合格は終了値0、違反は1、5件の再読記録が揃わない場合は2。出力の Verifier と Read も照合する。

## 追加の4順を比べる

同じルートで `--five` を `--edges` に替える。製品IDの指定方法と終了値は同じ。通常検査にも4順を含め、取込2順は一度だけ実行する。

- releaseFirst と appendFirst は2画面の Store を使う。改名の月読取を解放して2日に追記する順と、追記して解放する順を、間に await を挟まず試す。書込を即時反映する Vault で、1日の一時削除の新パス、両日の既存値、追記を要求する。
- merge same month at read / write は取込の初回読取、または1日の保存の書込を止めて相手を開始する。trace の readsAtPause、readsAtRelease と各 read の afterWrites で、先行保存前の入力と確定後の再読を区別する。バックアップ用の読取も含む。1日の追記と一時削除、2日に届いた追記、両日の既存値を保つ。
- ファイルと新規サービスで両日を、LogView で両日のコメントを読む。判定は最終値で行う。操作中の特定の書込回数や旧版の損失は要求しない。

## 復元後の同値保存を比べる

`--retry` と製品IDを指定する。復元前に3回編集する。初回の書込を待たせて次の2件と復元を予約し、復元の書込も待たせる。Store が後の2件で同じ最新値を渡したことを確認する。retryClean は全件成功、retryAfterFailure は最新値の最初の書込だけを失敗させ、同じエラーの拒否と次の成功を別々に確認する。復元直後は restored と backup、最後の保存成功後にキャッシュを破棄して edited と backup、一時削除を要求する。自動再試行や画面のエラー表示は対象外。

## 同月取込中の変更を比べる

`--sync` と製品IDを指定する。renamePending は改名の月書込を止めて取込を開始する。新しいパスだけが非表示となり、別のタスクが旧名を使うときの Store.isHidden が false、一時削除が新パスだけであることを確認する。laterSync は取込の初回読取を止め、1日に追記してから2日に incoming と later のある月を置く。最初の読取を解放して再通知し、各コメントが1件ずつ残ることを確認する。比較するのは一時ディスク、新規サービス、LogView のコメント、キャッシュ破棄後の Store。実際の同期イベントの配送は模擬しない。

~~~sh
env -u ZDOTDIR -u HISTFILE HOME="$(mktemp -d)" nice -n 15 node scripts/day-state/check.mjs --arrival 381c135628122d4fed41acdbc2c02332bf9bedcf
~~~

`--arrival` は2画面で通知を受ける2件。renamePrior は改名の読取前に2日の incoming が届き、renameArrival は改名が月を文字列化して modify で待つ間に初めて届く。どちらも modify の保留中に変更通知を送り、両画面の自己書込判別と取込2本の開始を確認してから改名を解放する。両処理の後に取込をもう一度直接呼ぶ。1日の first、新パスだけの非表示と一時削除、旧名を使う別タスクの表示、2日の second と incoming 各1件を要求する。

出力の external.payload は改名書込の確定内容、incoming は到着した月。reads の添字は0始まり。detectionRead から2件が自己書込判別用、selfWrite が両画面の判定、started が解放前の取込開始数。取込本体の readMonthFile は body の readIndex と afterWrites で追う。先頭の initialReads 件が再通知前の分。writesAtRelease は改名解放前の別の書込数。試験用 Vault と仮想時計を使い、両画面の500msのタイマーを同一ターンで発火させる。画面の再描画は省く。

同じ製品IDで `--changes` を指定すると、改名の書込を止めたまま同じ ID の編集・削除と別 ID の追記を計5件で比べる。editSingle と deleteSingle は最新だけを通知する。editTwice と deleteTwice は先に incoming を通知してから、1000ms新しい編集または削除を通知する。appendTwice は2回目に second と incoming を残して別 ID の later を加える。この1件だけを調べるには `--append` を使う。通知ごとに2本の取込を開始し、改名を解放する前に両方の readMonthFile がその値を返したかを external.notices の completed で確認する。自己書込判別だけで取込本体が読めていない場合は UNREACHED。全件未到達も終了値2となる。

編集後は second と edited 各1件。削除後は月に deletedAt を残し、ログは second のみ。別 ID の追記後は second・incoming・later を各1件残す。再通知後のファイル、新規サービス、新規 Store と両日のログを確認する。1日のコメント、非表示、一時削除も `--arrival` と同じ条件で検査する。

`--updates` は同じ製品指定で3件を確認する。laterOnly は後から届く月に second と later だけがあり、先に読んだ incoming も残す。laterSync と同じく同時刻のコメントは順序を問わず、内容と件数を比較する。restoreRead は取込読取中に全月復元、restorePending は復元書込中に取込を開始し、どちらも復元前の入力を戻さない。

`--reread` は2日の incoming を含む初回読取を止め、1日の latest の保存後に解放する。rereadClean は通常どおり、rereadFailure は解放後の月の追加読取だけを1回失敗させる。次の通常通知で正常に読むまで書き込まず、両日とも既存値と追記が各1件、一時削除が残ることを要求する。出力の probe で初回とバックアップの読取数、追加読取数、失敗数、通知前後の書込数を区別する。追加読取がなければ故障検査は UNREACHED で単独実行の終了値は2。

### 別画面で保留中の追記を取り込む

~~~sh
env -u ZDOTDIR -u HISTFILE HOME="$(mktemp -d)" nice -n 15 node scripts/day-state/check.mjs --pending 39a567a7bb83dc5ff4726479f7217ac21aa12ff4
~~~

`--pending` は追加読取を1度失敗させ、別画面に通常通知を送り、元の画面にも同じ通知を送る。通常通知または明示的な全月復元まで書込0を要求する。ファイルと新サービス、再取得したストア、両日のログを比較する。

- pendingPeer は取得済みの incoming、pendingLater は後発の later も各1件保持する。
- pendingEdit と pendingDelete は同じ ID の新しい編集または削除を優先する。削除記録は保存し、ログには表示しない。タスクの一時削除とは区別する。
- pendingRestore は全月復元が成功した時点で保留が消え、旧記録を戻さない。

held は失敗直後、ready は変更後、remaining と repeated は各通知直後の月の保留内容。重複排除で残存が隠れるため、保存内容に加えて共有状態も直接確認する。旧版で追加読取がない、または保留を観測できない場合は UNREACHED とする。欠落があれば FAIL として残す。`--product` と同じ製品IDを指定すると直接試験12件と比較30件をまとめて走らせる。違反は終了値1、未到達だけの場合や未完走は2。

## 判定

1. [Month.tla](Month.tla) と [Month.cfg](Month.cfg) の探索は7初期、78生成、55状態。[Boundaries.tla](Boundaries.tla) と [Boundaries.cfg](Boundaries.cfg) は14初期、176生成、144状態。両方で残り0、初期と終端、必要な待ち位置を確認する。全到達状態の探索と各条件の検査は別々に走る。反例で止まった回の件数を完走件数に使わない。
2. `current product` と `unmodified merge` の全件を確認する。失敗した経路の `before`、順に記録した `writes`、再読した `final`、`reread`、`log` を比べる。直接呼び出しと画面の内部経路で同じ損失を二重計上しない。
3. `CONTROL` は検出力の確認に限る。固定旧版では裏画面起動後の上書きと別日保存の両順を再現する。仮合流の一時コピーでは世代判定、loadMonth 内の書込待ち、正常保存を個別に無効にする。該当する損失が起きなければ検査自体が失敗する。HEAD が旧版と同一でも通常判定に例外を設けない。
4. モデルで違反が出たら、同じ待ち位置と結果を実処理で照合する。再現できなければモデルと実経路の違いを調べる。実処理だけで失われても失敗。未対応の入力、比較不能、試験の例外も成功に数えない。

## 対応と限界

共有するのは同じ plugin の1か月。2画面、2日、各日1件の既存コメント、1件の一時削除を扱う。Month は1回の保存と相手の操作1回に限定する。集合の各要素は記録の有無。画面は別々のストアを持つ。次の待ち位置の間にモデルの他の動作が入る。無関係な UI、バックアップ作成とタイマーは独立した動作に数えない。

| 条件 | 実処理と待ち位置 |
| --- | --- |
| Guard / Background | `src/services/DayStatePersistenceService.ts` の loadMonth が readMonthFile で失敗。別画面の onOpen が全消去して再読し、保存。元の saveDay が writeDay の世代判定を通れるか検査。実処理では `src/features/core/services/TaskReuseService.ts` の reuseTaskAtDate による復元も検査。 |
| Fresh | writeMonthNow が保存内容を生成し vault.modify で待つ。別画面がキャッシュを消し、loadMonth が monthWrites を待って別日を保存する。両日を入れ替える。 |
| Import | mergeExternalChange が月を読んだ後か保存の modify の前で待つ。取り込む変更を保存完了前に読み取る順序に限定。共有月の編集と取り込みの両方を確認。 |
| KeepSave / KeepPath | `src/features/core/views/TaskChuteView.ts` の handleFileRename → `src/services/DayStateStoreService.ts` の renameTaskPath → 永続化の read と modify。改名が古い月を読み、保存後に書くと新コメントが消える。逆順では一時削除のパスが旧名に戻る。 |
| KeepBackup / Cold / Replace | `src/features/log/views/LogView.ts` の復元確認を代用した showConfirmation → `src/features/log/services/BackupRestoreService.ts` の restoreFromBackup → restoreMonth → reloadOpenTaskViews。復元の modify 前に別日を保存すると、キャッシュありでは復元が巻き戻る。消去後の待機、最後に復元する順序も比較。 |

`tests/services/day-state.routes.cjs` は当日を固定して `src/features/comments/CommentsController.ts` の submitDay と saveEdit から保存する。jsdom で内部入口を呼ぶ。実際のウィンドウでの操作可否、モーダル中の同時入力、Obsidian のイベント配信、別プロセス、下記以外の同一コメントの競合、外部で壊れたファイルの修復は検証外。有限モデルの全探索と実装の代表順序を区別する。

### Boundaries の追加範囲

同じ2日を使い、競合ごとに初期状態を分ける。disk は月ファイル、cache は共有月、input は取得した内容、loaded は操作開始時の値や共有月の同一性を示す。コメントの重複・属性・削除の種類は実処理の再読で検査する。

| 条件 | 切り分ける区間と故障対照 |
| --- | --- |
| Path / PreserveAppend | renameTaskPath の月読取完了から予約までと、別日の loadMonth から writeDay まで。改名が先なら古い月の保存、追記が先なら予約後の再確認漏れで失敗する。 |
| Incoming | mergeExternalChange が保存前に読み始める順と、先行書込中に読み始める順。readMonthFileAfterWrites で初回入力を捨てる場合と、先に待って入力を得られない場合を区別する。 |
| Visibility / WholeMonth | 改名が新パスをキャッシュに公開してから書込完了まで、または restoreMonth の前後。旧パスを再び非表示にする故障と、全月復元前の値が戻る故障を分ける。 |
| Arrival / NewPathOnly | PublishRename で共有月に新パスを公開し、SerializeRename で書込内容を loaded に固定する。Deliver は公開前または文字列化後に旧名の月へ追記する。DetectExternal は通知だけを予約する。StartArrival の先読みまたは待機、FlushRename の書込確定、ApplyArrival の取込、NotifyAgain の再通知を区別する。追記消失と旧名の非表示を別々に判定する。 |
| Revision | 改名の文字列化後、CaptureLatest 単独、または CaptureFirst に続けて CaptureLatest。WriteRenamed の後、2回通知では MergeOriginal が共有月を入れ替える。MergeLatest がこの入れ替えで取得済みの編集・削除・別 ID の追記を捨てる故障を検出し、再通知後にも確認する。意図した全月置換は WholeMonth と PeerResult が別に検査する。 |
| Later / BothInputs | 先読み、保存確定、後発更新1回、再読、再通知。共有月が同じでも直前の保存と異なる月を再読したら両方のコメントを残す。先読みだけ、後発だけを使う故障を分ける。 |
| Saved | 3回の編集、初回保存、復元、最新値の書込成功または失敗1回、次の同値保存。未保存キャッシュと一致して書込を省くと失敗する。 |
| NoEarlyWrite / AfterNotification | 保存後の追加読取だけが失敗し次の通知で読める。故障中のディスク改変、正常な先読みの破棄を別に検出する。同じ値の書込も実処理では回数で検査する。 |
| Consumed / PeerResult | FailAdditional で keepDisplacedComments が退避する追記を input に残す。PeerInput は追加変更なし、後発追記、新編集、削除、全月復元の5通り。ResolvePeer は mergeExternalChange が正常に月を読み、mergeDayComments で新しい値を優先し、必要な書込を終えてから保留を消すまでをまとめる。別画面の通知後と重複通知後の双方を調べる。 |

## Sync

固定旧版は `0edb7751a54a7ed994716b9c9e2fc229692d8968`。モデルの同期点は同版に `15afb530b0bf82cc6383e242923cf51312300bd5` を仮合流した src ツリー `13adea11ca172ffd03988fd09b0898d722b5fa2f`。この時点で KeepSave、KeepPath、KeepBackup は実装でも失敗する。

Boundaries は上表の保持条件を満たす処理と22個の故障を比較する。保留処理の同期点は `39a567a7bb83dc5ff4726479f7217ac21aa12ff4`。製品ごとの実装差は各コマンドの Read と再読結果で照合する。追加読取の失敗1回、同じ ID の新しい値または別の追記1件、通常通知と重複通知を各1回まで扱う。任意回数の再試行や経過時間は探索しない。

`39a567a7` の renameArrival は waitRename に対応し、取込が改名を待つ間に追記が失われる。replayOld は先読みした旧名まで非表示に戻す例、unqueued は先に終えた取込を改名が上書きする例。`381c1356` と正常モデルは改名後の月に先読みしたコメントだけを引き継ぐ。モデルは同じ入力を受ける2画面を1回の論理取込にまとめる。各取込の開始、読取や再読の回数、コメントの重複は実処理で確認する。製品の合否は実際の再読で決める。

Revision は改名中の同一 ID の通知を2回まで、別 ID の追記は2回目だけ扱う。各通知の2画面の読取を1遷移にまとめ、元の追記が先に取り込まれる順を調べる。編集と削除を同時には行わず、2通知の途中に全月復元を挟む順は未検査。`381c1356` では1回だけの通知は保持するが、2回目が読んだ更新は共有月の参照が変わると失われる。削除前の本文の再表示と別 ID の later 消失も失敗となる。

連続取込の同期点は `a929e6f137242f56aa3a87bfef2b995879132eec`。mergeExternalChange は先読み前と書込待ち後の restoreGeneration を照合する。restoreMonth は同月の書込成功時だけ世代を進める。通常の取込による共有月の置換や失敗した復元では世代が変わらない。モデルは世代番号や復元の書込失敗を表さない。

releaseFirst の既存モデルは最終保持を調べる。ReserveAppend は追記を loaded に置くため、先行する CommitRename には added がない。`39a567a7` は共有月を文字列化前に更新し、初回書込から added がある。この順の中間内容までは一致しない。

対象変更後は /maintain-formal-verification-skill で共有範囲、待ち位置、保存単位を再確認する。対応が確認できてから同期点を進める。モデルか道具を変更したら Java 17 と [TLC 1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) の `tla2tools.jar` を使う。`TLC_JAR` に絶対パスを設定し、上のコマンドに `--compare` を付ける。全状態、各判定、違反までの手順と状態が両処理系で一致することを確かめる。
