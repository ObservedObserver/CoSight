# CoSight

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語** · [Español](README.es.md)

**コーディングエージェントと一緒に、動画をフレーム単位でレビューできます。** 動画を一時停止し、直したい箇所を囲んでコメントを残します。CoSight がコメントを該当するショットとソースファイルに紐づけるので、エージェントはその箇所を修正して返信できます。修正前後の映像は並べて確認できます。

![5.32 秒の位置に「曲線上の青い点を大きくしてほしい」というコメントがあり、下のタイムラインに該当するショットとナレーションが表示されている画面](docs/review.png)

CoSight は Web ページとして作成した動画を扱います。付属の React と Vite のテンプレートでは、再生時刻に応じて各フレームを描画します。ブラウザーで映像と音声を同期して試写し、変更点を確認してから、確定した動画を MP4 に書き出せます。エージェントを使わずに CLI だけで操作することもできます。

## クイックスタート

Node.js 20.11 以上と npm をインストールしてください。`cosight setup` を実行すると、FFmpeg と Chromium がダウンロードされます。

新しいプロジェクトを作成するディレクトリで、次のコマンドを順に実行します。

```sh
npx cosight@latest init my-film
cd my-film
npm install
npx cosight setup
npx cosight doctor
npx cosight dev --detach
npx cosight check
npx cosight timeline
npx cosight review
```

最後のコマンドが出力した URL を開き、12 秒のサンプル動画を再生して、タイムライン上のナレーションのタイミングを確認します。

`SHOTS` のショットに `track: 'broll'` を追加すると、編集内容を変えずに B-roll トラックにまとめられます。

[cosight パッケージ](https://www.npmjs.com/package/cosight) には `cosight` コマンドとその短縮形 `vk` が含まれています。プロジェクトの依存関係をインストールすると、プロジェクトのディレクトリで `npx vk` を使えます。

## 実写素材を編集する

録画した動画も、エージェントが話し言葉を引用しながら編集できます。

```sh
npx cosight@latest cut new my-cut --from ~/Movies/shoot
cd my-cut
npm install
npx vk cut text talk
npx vk cut place intro talk --from "最初の言葉" --to "最後の言葉"
npx vk cut render
```

`talk` は読み込み一覧に表示された ID に置き換えてください。重ねた映像、タイトル、図は対応する言葉に固定されるため、前の部分を削ってもずれません。どの編集も取り消せます。macOS 26 では音声認識が手元のマシンで動きます。ほかの環境では文字起こしを読み込んでください。現在はコマンドラインのみの対応です。詳しくは[編集ガイド（英語）](docs/cutting-footage.md)を参照してください。

## ショットを修正してみる

1. 5.32 秒付近で一時停止し、**M** キーを押します。「青い点をもう少し大きくしてください」と入力し、**Enter** キーで保存します。
2. `npx vk notes` を実行します。コメントには `clock` ショットと、`src/scenes/c1_page.tsx` 内の `Clock` コンポーネントが表示されます。
3. エージェントに修正を依頼するか、自分で円の半径を `r={16}` から `r={28}` に変更します。`npx vk check` で結果を確認します。
4. 以下の `ID` を実際のコメント ID に置き換え、返信してから次のレビューを開始します。

```sh
npx vk notes --resolve ID --as done --reply "青い点を大きくしました"
npx vk review
npx vk diff
```

新しいリンクを開き、2 番目のショットだけが変わったことを確認します。レビューが終わったら `npx vk dev --stop` でプレビューを停止します。

## エージェントとの連携

コーディングエージェントは[エージェント向けガイド](docs/agent-guide.md)または [Skill](SKILL.md) を参照できます。以下の連携機能を使う場合は、先に[ソースリポジトリ](https://github.com/ObservedObserver/CoSight)をクローンしてください。

### Codex

動画プロジェクトの `AGENTS.md` に [CoSight 用の指示](adapters/codex/AGENTS.md)を追記します。既存の指示は残してください。

### Claude Code

CoSight リポジトリのルートで次のコマンドを実行します。ローカルのマーケットプレイスが参照するため、インストール後もこのディレクトリを残してください。

```sh
claude plugin marketplace add "$PWD"
claude plugin install cosight@cosight-local
```

動画プロジェクトのディレクトリで Claude Code の新しいセッションを開始し、`/cosight:film` を呼び出します。1 回のセッションだけで使う場合は、パスを実際の場所に置き換えて、動画プロジェクトのディレクトリで `claude --plugin-dir "/absolute/path/to/CoSight/adapters/claude-code"` を実行します。

## 既存のプロジェクトに導入する

新しいバージョンが出ると、レビューページに表示されます。**Update now** を押すか、エージェントに更新を頼んでください。すでに CoSight をお使いの場合は、[アップグレードガイド](docs/upgrading.md)をご覧ください。

`npm install -D cosight` を実行します。Vite の設定で `cosight/vite` から `videoKit` をインポートし、プラグインの一覧に `videoKit()` を追加すると、レビューのコメントがプロジェクトに保存されます。React ランタイムは `cosight/runtime` からインポートできます。詳しくは[ページの実装仕様](docs/page-contract.md)、[プロジェクト構成](docs/project-layout.md)、[設計ノート](docs/design-notes.md)をご覧ください。

ローカルの `video-kit` パッケージから移行する場合は、インポート先を更新し、`video-kit.json` と `.video-kit/` を残します。更新やプロジェクトの移動後は Vite を再起動し、`npx vk review` でリンクを再発行してください。複数のプロジェクトを同時にプレビューする場合は、`--port` でそれぞれ別のポートを指定します。

## ソースから開発する

次の手順で、ローカルのソースにリンクした動画プロジェクトを作成できます。すでに `my-film` が存在する場合は別の名前を指定してください。

```sh
git clone https://github.com/ObservedObserver/CoSight.git
cd CoSight
npm ci
./vk setup
./vk init ../my-film
cd ../my-film
npm install
npx vk doctor
```

クローン直後の CoSight ディレクトリで依存関係をインストールし、`npm test` を実行します。終了後に `sh tests/test-install.sh` を実行すると、ソースへのリンクとアーカイブからのインストールの両方を検証できます。アーカイブを試すには `npm pack` を実行し、実際のパスに置き換えた `--kit file:/absolute/path/to/cosight-VERSION.tgz` を `./vk init` に渡します。再インストールに備えてアーカイブを保管してください。

## プライバシーとフィードバック

プレビューはローカルホストだけで実行し、信頼できるプロジェクトだけを開いてください。CoSight は 1 日に 1 回、npm に最新バージョンを問い合わせます。動画に関する情報は送信しません。`VK_NO_UPDATE_CHECK=1` を設定すると無効になります。`.video-kit/` 内のコメントと録音は別途バックアップしてください。[問題を報告](https://github.com/ObservedObserver/CoSight/issues)する際は、OS、Node.js のバージョン、使用したエージェント、最小限の再現例を添えてください。共有前に非公開の素材、ローカルパス、認証情報を削除してください。

## ライセンス

[Apache License 2.0](LICENSE) · [サードパーティー製ソフトウェア](THIRD_PARTY.md)

Copyright 2026 CoSight contributors.
