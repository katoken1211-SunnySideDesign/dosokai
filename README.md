# 鎌高38期生同窓会サイト

Firebase Hosting で公開ページと幹事専用画面を配信します。Cloud Functions が共有パスワードを検証し、Cloud Firestore のトランザクションで名簿・集金・履歴を保存します。ブラウザーの Firestore リスナーは変更通知だけを購読します。名簿の内容は、サーバーで認証を確認した API から取得します。

## ローカルで確認

Java 21 と Node.js 22 を使用します。`functions/.secret.local` に検証用の `ADMIN_PASSWORD` を設定してから起動します。

```sh
npm ci
npm --prefix functions ci
npm run dev
```

`http://127.0.0.1:5180/admin/` を開きます。空のエミュレーターで統合テストを実行する場合は、`TEST_BASE_URL` に上記URLのオリジン、`TEST_ADMIN_PASSWORD` に検証用パスワードを設定して `npm run test:integration` を実行します。

### 公開コンテンツのローカル確認

既存の公開CSVをローカルで確認する場合は、`functions/.env.local` に `PREVIEW_ATTENDEES_SHEET_ID` と `PREVIEW_QUIZ_SHEET_ID` を設定します。エミュレーターは公開表示に必要な列だけを返し、参加予定メンバーは掲載許可のある回答だけを使用します。本番では以下の専用フィードを指定します。既存の公開CSVから移行中は、サーバー側だけに `SOURCE_ATTENDEES_SHEET_ID` と `SOURCE_QUIZ_SHEET_ID` を設定でき、同じ列制限を適用します。元シートの共有は Google 側で管理します。

### 写真・動画リンク

`photo-links.private.json` に投稿用の `upload` と閲覧・保存用の `view` を HTTPS の共有 URL として設定します。このファイルは Git の管理対象外です。本番用ビルドは `npm run build -- --require-photo-links` で設定漏れを検出できます。リンクは公開サイトのボタンから利用できます。

## 公開前に行うこと

1. 元の出欠フォーム・クイズフォームの回答シートを所有者が確認し、共有範囲を幹事など必要な人に限定します。旧 GitHub Pages から参照していた元シートは、Google 側で共有を制限するまで既知の URL から取得できます。
2. 出欠とクイズに公開表示専用のスプレッドシートを用意します。自動更新を続ける場合は、所有者が `IMPORTRANGE` などで下記の掲載用項目だけを取り込みます。公開シートの編集者は信頼できる運用者に限定し、公開前に CSV で掲載対象と列を確認します。
3. Firebase で Blaze プラン、Web アプリ、Cloud Firestore のデフォルトデータベース（東京）、Firebase Authentication を設定します。既存 Firebase プロジェクトへ追加する場合は、このリポジトリの Firestore ルールで他のアプリのルールを置き換えないよう、先に既存ルールと統合します。
4. Cloud Functions の実行サービスアカウントに、自分自身のカスタムトークン署名を許可します。IAM Service Account Credentials API を有効にし、実行アカウント自身の IAM ポリシーに、そのアカウントをメンバーとして `roles/iam.serviceAccountTokenCreator` を付与します。全プロジェクトへのロール付与は不要です。
5. `npx firebase-tools@15.38.1 login` と `npx firebase-tools@15.38.1 functions:secrets:set ADMIN_PASSWORD --project PROJECT_ID` を実行します。値はプロンプトから入力します。`functions/.env.PROJECT_ID` に `PUBLIC_ATTENDEES_SHEET_ID` と `PUBLIC_QUIZ_SHEET_ID` を設定します。独自ドメインを使う場合は `ADMIN_ORIGIN` にその HTTPS オリジンも設定します。Firestore の `reunionSessions` コレクショングループに `expiresAt` の TTL ポリシーを設定すると期限切れセッションを自動削除できます。
6. `npm run deploy -- --project PROJECT_ID` を実行し、トップページ、参加予定者とクイズの表示、`/admin/`、複数端末での同期を確認します。費用は Cloud Functions と Firestore などの使用量に応じます。Blaze の予算アラートを設定し、利用状況を確認します。
7. 幹事ページへログインし「初期名簿を取り込む」から非公開の JSON を選びます。初期取り込みは一括トランザクションで一度だけ実行します。元の CSV、個別修正、取り込み JSON、エクスポートは非公開で管理します。再変換には `python3 scripts/prepare-roster.py 元のCSV 個別修正JSON 出力JSON` を使用します。修正用JSONは `add` と `update` に `[氏名, 一次会, 二次会]` の配列を入れ、出欠を `yes`、`pending`、`no` のいずれかで指定します。

### 公開表示用シートの列

出欠側は掲載許可済みの行だけを出力し、列は次の5つです。先頭のヘッダーは「掲載可否」の直後で改行します。クイズ側は公開を認められた `問題文` 列だけを出力します。Cloud Functions は列構成が一致する公開用フィードだけを返します。

- `同窓会サイトの参加予定メンバー欄へ掲載可否` ＋ 改行 ＋ `ご協力お願いします！`
- `【掲載内容】クラス`
- `【掲載内容】名前`
- `【掲載内容】部活　＊任意`
- `【掲載内容】ひとこと！意気込みなど　＊任意`

### 集金記録

参加のみ集金対象に含めます。集金済みの会を欠席・保留に変更する場合は、集金記録を取り消してから出欠を変更します。日時はサーバーで記録し、画面・CSV では日本時間で表示します。共通パスワード運用のため、履歴には変更内容と日時を記録します。

## 振り込み完了の報告

公開サイトの会費案内とメニューから transfer.html を開きます。口座情報はグループLINEで案内します。報告は公開フォームから送信でき、本人認証や銀行連携はありません。幹事は「入金確認待ち」で銀行明細と照合し、名簿上の対象者を確認してから確定します。未登録や出欠変更がある場合は先に名簿を修正します。重複・誤報の除外では集金額は変わりません。

同一の氏名・名義・振込日・金額は処理済みも含めて1件として扱います。除外や集金取消後は同一内容の再送で復元されません。誤処理時は幹事が名簿と集金メモで訂正してください。振込報告は非公開の reunionTransfers に保管します。自動削除は設定していません。送信制限は直近1分で送信元ごと10回、全体60回です。

公開時は既存の本番用環境変数・シークレットと写真リンクを維持し、Functions の reunion を先に、Hosting を後に反映します。静的サーバーのみでは送信できません。検証は空の demo-dosokai エミュレーターで実施してください。
