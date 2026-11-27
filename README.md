# futari

ふたりの家事・買い物・予定を、無理のない担当と時間へ割り当てる、2人専用の日本語PWAです。iPhoneのSafariからホーム画面に追加して使うことを想定しています。

要件定義は [SPEC.md](SPEC.md)、実装上の調整記録は [DECISIONS.md](DECISIONS.md) を参照してください。

## できること

- 今日／タスク／買い物／予定／ふたりの5画面。家事の登録・繰り返し・完了・取り消し・延期・担当固定・お願いと承諾／辞退。
- 家事のアイコンを絵文字から変更可能。「毎週、土日のどちらかに1回」は、その週末の空いている日へ1回だけ配分。
- 生活時間・得意度・最近の労力・日次上限による30日分の配分。残業・外出・休暇・在宅・余裕なしの変更は、差分確認後に適用。
- 購入者と支払者の独立した記録。まとめ買いの労力は立ち寄り1回だけ計上。金額未入力と0円を区別。
- 補充の確認→買う／まだある／今回は不要→実購入→次回確認。重複する未購入品を作りません。
- 労力と共有の実支出の別グラフ、過去の家事・購入の記録と訂正。
- 2人のAccess認証、D1保存、前面30秒／復帰時／操作後の同期。PWA、Web Push、静音帯、Cron、重複抑止。

## 技術構成

- フロントエンド: React + TypeScript + Vite（`src/client/`）
- バックエンド: Cloudflare Workers（Static Assets + API Worker、`src/server/`）。配分エンジンは純粋TypeScript（`src/shared/planner.ts`）
- データベース: Cloudflare D1（マイグレーションは `migrations/`）
- 認証: Cloudflare Access（許可メール2件のみ）+ JWTのWorker側検証（署名・発行元・AUD・期限・許可メールを検査）
- 通知: Web Push（VAPID）+ Cron Trigger（5分間隔）で予約送信

## ローカル開発

前提: Node.js 24以降、pnpm（`packageManager` フィールドでバージョン固定）。

```sh
./scripts/app.sh install
./scripts/app.sh local-migrate
./scripts/app.sh dev
```

画面は `http://127.0.0.1:5187/`、開発APIは `http://127.0.0.1:8789/`。開発DBは `.wrangler/state/` に作られ、設定画面の開発用表示切替で利用者A/Bを切り替えられます。開発サーバーをトンネル等で外部公開しないでください。本番用エントリ（`src/server/index.ts`）は開発用ヘッダーを認証として受け付けません。

確認コマンド:

```sh
./scripts/app.sh check   # 型チェック + テスト
./scripts/app.sh build   # 型チェック + 本番ビルド
```

## デプロイ（Cloudflare）

自分のCloudflareアカウントに、専用のWorkerとD1を作成して配備します。無料枠での運用を想定していますが、無料であることを保証するものではありません。

### 1. Wranglerへログインし、D1を作成

```sh
pnpm exec wrangler login
pnpm exec wrangler d1 create futari-home-db
```

表示された `database_id` を `wrangler.jsonc` の `database_id`（プレースホルダ `YOUR-D1-DATABASE-ID`）へ記入してください。Worker名（`futari-home`）やDB名を変えた場合は、`wrangler.jsonc`、`wrangler.local.jsonc`、`wrangler.bootstrap.jsonc`、`package.json` のスクリプト、`scripts/app.sh` 内の名前も合わせて変更してください。

### 2. 初回は閉鎖状態のWorkerを先に作る

```sh
./scripts/app.sh bootstrap
```

全経路503を返すだけのWorker（`wrangler.bootstrap.jsonc`）が作られます。この状態でAccessを設定し、未認証でアプリが公開されないようにします。

### 3. Cloudflare Accessで2人だけに制限

Zero Trustを有効化し、このWorkerに対するAccessアプリケーションを作成します。

- PoliciesでAllowポリシーを作り、IncludeのEmailsには**実際に使う2人のメールアドレスだけ**を登録します。全Workerへの適用やドメイン全体のメール許可は使わないでください。
- メールのワンタイムPINでログインする場合は、Zero TrustのIntegrations→Identity providersでOne-time PINを追加し、このアプリのLogin methodsで有効化します。
- 設定後、アプリのURL（例: `https://futari-home.<あなたのサブドメイン>.workers.dev`）へ未ログインでアクセスし、Accessのログイン画面へ転送されることを確認します。

Accessのチームドメイン（`https://<team>.cloudflareaccess.com`）とApplication Audience（AUD）は、後で秘密値として登録します。`scripts/detect-access.mjs` は本番URLのAccessログイン転送を検証し、検出したチームドメインとAUDを `.local/production-input.json` へ保存できます（Cloudflareの設定は変更しません）。

```sh
FUTARI_APP_URL=https://futari-home.<あなたのサブドメイン>.workers.dev node scripts/detect-access.mjs
```

### 4. 秘密値を用意して登録

Git管理外の `.local/production-input.json`（パーミッション0600）を作成し、許可メール2件と、`TEAM_DOMAIN`（Accessのチームドメイン）、`POLICY_AUD`（Application Audience）を記入します。Workerはこの4つがそろっていない場合、全経路で503を返してUI/APIを提供しません（`TEAM_DOMAIN` と `POLICY_AUD` は `configure-secrets` 上はペアで任意扱いですが、アプリの動作には必須です）。

```json
{
  "ALLOW_EMAIL_A": "one@example.com",
  "ALLOW_EMAIL_B": "two@example.com",
  "TEAM_DOMAIN": "https://YOUR-TEAM.cloudflareaccess.com",
  "POLICY_AUD": "YOUR-ACCESS-APP-AUDIENCE"
}
```

実メールや鍵をソースコードへ直書きしないでください。次に、アプリのHTTPS URLを `FUTARI_APP_URL` に指定して秘密値を登録します。VAPID鍵は初回に生成され、`.local/vapid.json`（0600）に保存して再利用します。VAPIDの連絡先（subject）はアプリのHTTPS URLです。

```sh
FUTARI_APP_URL=https://futari-home.<あなたのサブドメイン>.workers.dev ./scripts/app.sh configure-secrets
```

### 5. マイグレーションと本番デプロイ

```sh
./scripts/app.sh migrate   # バックアップを取得してからリモートへ適用
FUTARI_ACCESS_READY=1 ./scripts/app.sh deploy
```

`FUTARI_ACCESS_READY=1` は、AccessがこのWorkerと本番／プレビューURLを保護していることを確認してから指定してください。本番は全アセットより先にJWTを検証し、設定不足時もUI/APIを返しません。プレビューURLは無効化しています。

## iPhoneで使う

本番配備後、SafariでアプリのURLを開きます。許可済みの自分のメールでログインし、右上のプロフィールから呼び名と生活時間を保存。Safariの共有→ホーム画面に追加し、追加したアイコンから起動してください。

通知を使う場合はPWAの設定画面で「この端末で通知を有効にする」を押し、テスト通知を送ります。通知を拒否しても保存・完了・予定確認は使えます。実際に閉じた状態で届くかは実機で確認が必要です。

## バックアップと復旧

```sh
./scripts/app.sh backup
```

バックアップは `.local/backups/` に0600のSQLファイルで保存します。migrationの前には自動でexportします。設定画面には認証や購読鍵を含まないJSONダウンロードもあります（JSONの自動復元は初期版にはありません）。

不具合時はCloudflare Worker→Deploymentsで直前のバージョンへ戻せます。閉鎖準備用バージョンへ戻すと全アクセス503です。DBの自動ダウングレード・削除はしません。

## トラブルシュート

- ログイン失敗時はチームURL・AUD・許可2メール・Accessのホスト保護を確認し、JWT検証を外さないでください。
- Pushはホーム画面起動、OS許可、購読、静音帯、VAPID、Cron、実機の順に確認します。
- 型・ビルド・ブラウザーでの成功と、実機2台でのログイン・別回線同期・閉じた状態でのPush受信は別の検証です。

## ライセンス

MIT License（[LICENSE](LICENSE) 参照）。
