# TaskChute for Obsidian（TaskChute Plus）

[English](./README.md) | [日本語](./README.ja.md)

📖 **公式ドキュメント:** https://obsidian.levers.co.jp/ja/

**タスクを整理するだけでなく、実行するためのプラグイン。**

TaskChute for Obsidian（TaskChute Plus）は、大橋悦夫さんが考案したタスク管理メソッド「タスクシュート」を Obsidian で実践するための公式プラグインです。  
大橋さんが代表理事を務める一般社団法人タスクシュート協会の公認を受けています。

実行重視のタスク管理で、「今やること」を決めて実行し、実績ログを蓄積して改善につなげます。

## できること

- 日付ナビゲーション付きの TaskChute ビューで当日のタスクを管理
- タスクの開始/停止と実作業時間の記録
- カスタム可能な時間帯スロット + `時間指定なし` での表示
- ルーチン（毎日/毎週/毎月）の作成と運用
- タスクインスタンスの移動・複製・リセット・削除（day state 永続化）
- タスクとプロジェクトの紐づけ、およびプロジェクトボード表示
- 実行ログと年次ヒートマップの確認
- タスクごとのリマインダー設定
- 実行中のタスクへのコメント、その日のコメント（今日のコメント）
- レシピ（完了基準・手順・品質基準・制約をまとめた仕事の進め方）をタスクに設定
- Google Calendar URL スキームへのエクスポート
- AIタスク（Pro）: Claude Code・Codex・Cursor・Antigravity に仕事を任せ、右サイドバーのチャットでやり取りする（デスクトップ専用）
- 日本語/英語 UI（Obsidian の言語設定に追従）

## コマンド

Obsidian のコマンドパレットから利用できます。

- `Open TaskChute`
- `TaskChute settings`
- `Show today's tasks`
- `Reorganize idle tasks to current slot`
- `Duplicate selected task`（TaskChuteビューがアクティブ時）
- `Delete selected task`（TaskChuteビューがアクティブ時）
- `Reset selected task`（TaskChuteビューがアクティブ時）

## はじめ方

### Obsidian へのインストール

1. `Settings -> Community plugins` を開く
2. `TaskChute Plus` をインストールして有効化
3. `Open TaskChute` コマンドを実行

### 最初のタスク

TaskChute の UI から作成するか、タスクフォルダに手動でノートを作成します。

最小の手動例:

```md
---
tags:
  - task
target_date: "2026-04-16"
scheduled_time: "09:00"
---

# オンライン診療
```

互換性のため、本文中の `#task` タグ検出もサポートしています。

## 設定概要

`TaskChute settings` で次を設定できます。

- 保存先モード（`vaultRoot` / `specifiedFolder`）
- プロジェクトフォルダ（任意・独立パス）
- レビューテンプレートパスとファイル名パターン
- 今日のコメント（初期はオフ）、レシピ機能（初期はオフ）
- 既定リマインダー分数
- 実行ログスナップショットのバックアップ間隔/保持期間
- カスタム時間帯境界と時間帯折りたたみUI
- Google Calendar エクスポート既定値
- Pro設定：ライセンスの有効化、デバイスのシート管理、それによって使えるAIタスクの各種設定（デスクトップのみ）

現行コードのデフォルト値:

- `backupIntervalHours: 2`
- `backupRetentionDays: 1`
- `defaultReminderMinutes: 5`
- `locationMode: vaultRoot`

## デフォルトの保存パス

`vaultRoot` モードでは、TaskChute 管理フォルダは次になります。

- `TaskChute/Tasks`
- `TaskChute/Logs`
- `TaskChute/Reviews`
- `TaskChute/Projects` — プロジェクトのフォルダ。別のフォルダを選んでいない（`projectsFolder` が未設定の）ときに使います。最初のプロジェクトを作ったときにできます。

以前の版で使い始めたボールトは、単数形のフォルダ（`Task`・`Log`・`Review`・`Project`）をそのまま使います。ボールトにある方を使い、ファイルを動かすことはありません。

## AIタスク（Pro・デスクトップ専用）

タスクを AI エージェント（Claude Code / Codex / Cursor / Antigravity）に任せ、右サイドバーのチャットでやり取りします。タスクの指示は自動で送られます。いつでも続けて書けて、AI が許可を求めたことに答えたり、返事を止めたりできます。

使い方の詳細は公式ドキュメントを参照してください: [AIタスクとProライセンス](https://obsidian.levers.co.jp/ja/howto/pro-license)

- **Proライセンス**の有効化が必要です。`TaskChute settings` → `Pro 設定` でアクティベーションコードを入力し、`AIタスクを有効化` をオンにします。同じページで、使用中の端末の一覧と解除も行えます。アクティベーションコードは端末ごとに保存され、同期されません。送信内容は[ネットワーク通信について](#ネットワーク通信について)を参照してください。
- 動く環境: Windows・macOS・Linux。モバイルでは動作しません。
- プラグインは [Agent Client Protocol](https://agentclientprotocol.com)（ACP）で AI とやり取りし、各自がインストールしてログインしたプログラムだけを起動します。**Claude は Claude Code（`claude`）・Node.js 22 以降・`@agentclientprotocol/claude-agent-acp`、Codex は Node.js と `@agentclientprotocol/codex-acp`、Cursor（`cursor-agent`）と Antigravity（`agy`）は CLI だけが要ります。** 足りないものがあるとチャットに出て、セットアップの窓で、何が足りないかと、お使いの OS でインストールするコマンドが分かります。プラグインが自分で何かをインストールすることはありません。API キーは扱いません。AI は各自がログインしたアカウントで、それぞれの提供元と通信します。
- プログラムは自動で探します。CLI が見つからない場合だけ、`Pro 設定` の `モデル・パス設定` で絶対パスを指定してください。同じ所の `確かめる` で、その AI が使えるかが分かります。

### ネットワーク通信について

プラグインがネットワーク通信を行うのは、Proライセンスの検証のためだけです。通信先はライセンスAPI `https://taskchute-license.levers.workers.dev`、経路はHTTPSです。

- **通信のタイミング** — アクティベーションコードの登録時とデバイスのシート解放時、`Pro設定` ページでシート使用状況を一覧するとき（最短1分に1回まで）、そしてこのデバイスに保存された署名付きトークンの有効期限が近いとき（12時間ごとに確認、トークンの有効期間は7日）。更新の合間はトークンをオフラインで検証するため、接続がない環境でもそのまま利用できます。
- **送信する内容** — ライセンスコード、このプラグインが生成したランダムなデバイスID、デバイスの一覧でシートを見分けるためのラベル（マシンのホスト名、取得できない場合はプラットフォーム名と、Vault名）、プラットフォーム名、プラグインのバージョン。
- **送信しない内容** — タスク・ノート・ログ・プロンプトの内容は一切送信しません。テレメトリや利用状況の収集も行いません。上記以外にネットワーク通信を行う箇所はありません。

### Vault の外のファイルについて

AIタスクは、この端末の Vault の外にあるファイルをいくつか使います。モバイルと、Proライセンスがない時は、どれも行いません。行うのは AIタスクがオンの間だけです。どのファイルも、どこにも送信しません。プラグインのネットワーク通信は、上のライセンスの検証だけです。

- **CLI のセッションファイル** — 過去の会話を一覧・検索・再開するために、各 CLI がホームフォルダーに置くファイルを読みます。`~/.claude/projects/`（Claude Code）、`~/.codex/sessions/` と `~/.codex/session_index.jsonl`（Codex）、`~/.cursor/chats/`（Cursor）、`~/.gemini/antigravity-cli/`（Antigravity）です。読むだけです。Cursor と Antigravity は、その一部を SQLite のデータベースに置いていて、プラグインはそれを読み取り専用で開きます。その時、SQLite 自身が、データベースの隣に `-shm` と `-wal` という補助ファイルを作ることがあります。会話のデータは変えません。検索のために取り出した文は、この端末の Obsidian 自身の保存領域に置き、Vault には置きません。
- **CLI の設定ファイル** — CLI が既定で使うモデルを表示するために、`~/.claude/settings.json`・`~/.codex/config.toml`・`~/.cursor/cli-config.json`・`~/.gemini/antigravity-cli/settings.json` を読みます。読むだけです。
- **CLI・ACP アダプター・Node.js を探す** — よくあるインストール先で探します。Homebrew、`/usr/local/bin`、ホームフォルダーの Node.js のバージョン管理ツール、Windows では `%LOCALAPPDATA%`・`%APPDATA%`・`%ProgramFiles%`・`%USERPROFILE%` などです。インストール先では、ファイルがあって実行できるかを確かめるだけです。macOS と Linux では、`PATH` を知ってプログラムを探すために、ログインシェルを起動します。モデルの一覧を得るために、Codex・Cursor・Antigravity も起動します。その時、CLI は自分のサービスに一覧を問い合わせることがあります。設定で `確かめる` を押した時、セットアップの窓を開いている時、AI が始まらなかった時は、バージョンとログインしているかを知るために起動します。
- **ワーキングディレクトリ** — AIタスクは、ワーキングディレクトリで AI を動かします。この端末で許可すれば、Vault の外のフォルダーも使えます。そこで何を読み書きするかは、AI と、あなたの指示と、チャットで許可したことしだいです。

### タスクの作り方

AIタスクは、タスクの作成画面で `タスク種別` → `AIタスク` を選んで作ります（既存のタスクは … → `🔁 種別を変更`）。エージェント、指示（プロンプト）、実行モード（マニュアル / オートモード / 権限スキップ）、モデル、推論モード、ワーキングディレクトリ、レシピを画面で選べます。設定はタスクノートの frontmatter と `## Prompt` セクションに保存されます。

```markdown
---
ai_task: true
ai_task_host: claude        # claude（デフォルト）/ codex / cursor
ai_task_cwd: Projects/demo  # 任意: 作業ディレクトリ（Vault相対または絶対パス）
ai_task_args:               # 画面で選んだ実行モード・モデルなど
  - --permission-mode
  - auto
---

## Prompt

このプロジェクトの未解決の論点を要約し、次のステップを提案して。
```

- `ai_task_args` のうち、CLI に渡すのは作成画面で選べる引数だけです。それ以外の引数は使わず、お知らせを出します（同期・共有されたノートが、CLI の動きを勝手に変えないため）。
- 「権限スキップ」と、Vault の外の作業ディレクトリは、この端末での許可が必要です。▶ で初めて始めるときに確認が出て、許可はこの端末だけに保存されます（同期されません）。

### 実行のしかた

- タスク行の ▶ で始めると、右サイドバーにチャットが開きます。返事のあともチャットは開いたままなので、そのまま続けられます。タスクの ■ で終わります。`新しい会話` で、タスクのない会話を始められます。
- タスクの実行ごとにログノートが `TaskChute/AI/Logs/YYYY-MM/` に保存され、`実行ログの保持期間（日）`（デフォルト30日）より古いログノートは自動的にゴミ箱へ移動されます。会話そのものは、AI が自分のファイルに残します。
- **過去の会話**: Vault のフォルダで動かした Claude Code / Codex / Cursor / Antigravity の会話を一覧・検索できます（コマンド `AI の会話を開く`）。開くと読めて、メッセージを送ると続きから始まります。
- **自動実行**: ルーチンにした AIタスクは、開始予定時刻になると自動で始まります（1分ごとに確認、1日1回）。自動で始まるときは確認ができないため、「権限スキップ」は許可がなければオートモードで動き、許可していない作業ディレクトリでは始まりません。
- **人間のタスクとの連動**: ルーチンの設定の「Obsidian連携」で、決めた名前の人間のタスクを始めると AIタスクも始まるようにできます。止める・戻す・日付の移動も連動します。どちらかを削除するときは、つながっているもう一方も削除するかを、確認画面のチェックで選べます。チェックは最初から入っています。ただし、AIタスクを削除するときに人間のタスクがルーチンでなければ、人間のタスクのノートもごみ箱へ移動することになるので、最初は外れています。
- **レシピ**: AIタスクにレシピを設定すると、完了基準・手順・品質基準・制約が最初の指示に添えて渡されます。

### チャットが止まったとき

- **足りないものがある、ログインしていない**: チャットに `セットアップを開く` か `ログイン` のカードが出ます。解決すると、送ったメッセージがそのまま送られます。
- **AI が終わった、Obsidian を閉じた・再読み込みした**: それまでの会話は残り、`続ける` で続きから始まります。

## 開発

### 要件

- Node.js 18+
- npm

### セットアップ

```bash
npm install
```

### スクリプト

```bash
npm run dev       # esbuild watch
npm run build     # production bundle
npm run lint      # eslint for src/tests
npm run test:unit        # jest（ユニット）
npm run test:integration # jest（*.integration.test.ts / 実プロセスを起動）
```

### リリース成果物

Obsidian はプラグインルートの以下を読み込みます。

- `main.js`
- `manifest.json`
- `styles.css`

## ライセンス

MIT

## 作者

Hiroya Iizuka
