# 東日本大震災ツイートマッピング

東日本大震災発生後24時間以内につぶやかれたジオタグ付きツイートを可視化するデジタルアーカイブです。

- 公開URL（地図版）: [https://tweet.mapping.jp/](https://tweet.mapping.jp/)
- 公開URL（AR版）: [https://tweet.mapping.jp/ar.html](https://tweet.mapping.jp/ar.html)
- 全ジオタグ付きツイートから @付き・BOT投稿などを除外した 5,765 件を利用
- 元コンテンツは 2012 年「[東日本大震災ビッグデータワークショップ](https://sites.google.com/site/prj311/)」成果物
- 運営: [東京大学大学院 渡邉英徳研究室](https://labo.wtnv.jp/)

## 開発者向け概要

このリポジトリはビルド工程をほぼ持たない静的サイトです。  
主な実装は次の 2 画面です。

- `index.html`: Cesium ベースの地図可視化（PC/モバイル）
- `ar.html`: A-Frame + AR.js ベースの AR 可視化（主にスマートフォン）

ツイートデータは `data/czml/tweets.json` を元に、表示性能のためタイル分割した  
`data/czml/tweet-tiles/*.json` を優先利用します。

## 必要環境

- Web サーバーで静的配信できる環境（ローカル検証時も `file://` 直開きは非推奨）
- Node.js（タイル再生成と描画テスト用。サイトの配信には不要）

## ローカル起動

任意の静的サーバーでこのディレクトリを配信してください。例:

```bash
cd /path/to/tweetMapping
python3 -m http.server 8080
```

アクセス先:

- 地図版: `http://localhost:8080/index.html`
- AR版: `http://localhost:8080/ar.html`

## ディレクトリ構成と役割

```text
tweetMapping/
├── index.html                 # 地図版エントリーポイント
├── ar.html                    # AR版エントリーポイント
├── js/
│   ├── main.js                # 地図版アプリ本体（Cesium描画・検索・位置追跡）
│   ├── ar.js                  # AR版アプリ本体（カメラ/位置情報/マーカー描画）
│   ├── app-config.js          # 地図版のAPIキー・トークン・初期視点設定
│   ├── ar-config.js           # AR版の設定（データURL・表示/デバッグ設定）
│   ├── analytics.js           # Google Analytics（UA）初期化
│   └── jquery-2.1.3.min.js    # 依存ライブラリ
├── css/
│   ├── style.css              # 地図版スタイル
│   ├── ar.css                 # AR版スタイル
│   ├── menubutton.css         # 共通ボタン系スタイル
│   └── cesium-widgets.css     # Cesium UI向け補助スタイル
├── data/
│   ├── czml/
│   │   ├── tweets.json        # 元データ（全ツイート）
│   │   └── tweet-tiles/       # 高速表示用のタイル分割データ
│   │       ├── index.json     # タイル索引（tile -> ファイル）
│   │       ├── search.json    # テキスト検索用索引
│   │       └── tiles/*.json   # タイルごとの簡略ツイートデータ
│   ├── icon/                  # アイコン画像
│   ├── og/                    # OGP画像
│   ├── logo.png               # タイトルロゴ
│   └── loading.gif            # ローディング画像
├── tools/
│   ├── build-tweet-tiles.js   # tweets.json から tile/search/index を再生成
│   └── check-map-rendering.js # 地図版の表示検証と描画時間の計測
├── font/                      # アイコンフォント
├── .htaccess                  # Apache向け gzip / cache ヘッダー設定
└── CNAME                      # GitHub Pages用カスタムドメイン設定
```

## 主要ファイル詳細

### `js/main.js`（地図版）

- `data/czml/tweet-tiles/index.json` から視野内と周辺1タイルのデータを取得し、同じページ内で再利用
- タイル内の投稿本文を検索し、移動先で取得した投稿にも検索条件を適用。`search.json` は引き続き生成するが、地図版での取得は不要
- 視野に入ったラベルをCanvasでまとめて画像化し、投稿ごとに1行をCesiumのビルボードとして描画。画面外の画像は直近の数枚を残して解放
- アイコンは読み込み時に一度だけ32pxに縮小し、16pxで表示。近景で投稿数が少ないときは、通常のラベルを表示しながら1.5倍または2倍の解像度の画像を準備し、同じ表示サイズで切り替え
- PC・スマホ共通で、カメラから各投稿までの距離に応じて文字サイズを連続的に変更（2kmで約16px、25kmで約15px、500km以遠で約10px）。全ラベルはアイコンの右側に固定
- アイコンとラベルの不透明度も距離に応じて連続的に下げ、3,000kmで透明にする。テキスト検索中は一致した投稿を距離によらず不透明に表示
- クリック・タップ位置を中心に、PCでは上下左右8px、スマホでは14pxの範囲で近いアイコンや文字を選択。画面の描画倍率が変わっても判定範囲はCSSピクセル基準で維持
- 高密度画面では近景の描画倍率を最大2倍とし、画面の総画素数に応じて制限。広域や投稿の密集時は等倍に戻し、近景用の画像を解放
- タイル索引が読めない場合は `data/czml/tweets.json` にフォールバック
- 端末判定によりスマホでは軽量寄り挙動（ベースレイヤー、表示文字数など）へ切り替え
- ARページから戻る際、クエリ/`sessionStorage` 経由で位置復元

### `js/ar.js`（AR版）

- カメラ権限・位置情報権限を取得し、近傍ツイートをオーバーレイ描画
- `js/ar-config.js` で表示パラメータ（サイズ、透明度、更新間隔など）を調整
- `DEBUG` モードや仮想位置の切り替えに対応
- 地図版へ戻るとき、現在地を `sessionStorage` に保存して引き継ぎ

### `js/app-config.js`

地図版の運用設定です。主に以下を保持します。

- Google Maps API Key
- Cesium Ion token / asset id
- Analytics tracking id
- 初期カメラ視点（`viewPoints`）

## データ更新フロー

`data/czml/tweets.json` を差し替えたら、タイル索引を再生成してください。

```bash
cd /path/to/tweetMapping
node tools/build-tweet-tiles.js
```

生成物:

- `data/czml/tweet-tiles/index.json`
- `data/czml/tweet-tiles/search.json`
- `data/czml/tweet-tiles/tiles/*.json`

## 地図版の描画テスト

Google Chrome と Node.js を使用します。リポジトリ直下で次を実行すると、テスト専用の依存関係を一時ディレクトリにインストールできます。

```bash
test_dir=$(mktemp -d)
npm install --prefix "$test_dir" --ignore-scripts --no-audit --no-fund cesium@1.138.0 playwright-core@1.62.1
NODE_PATH="$test_dir/node_modules" node tools/check-map-rendering.js
NODE_PATH="$test_dir/node_modules" node tools/check-map-rendering.js --mobile
NODE_PATH="$test_dir/node_modules" node tools/check-map-rendering.js --hidpi --screenshot="$test_dir/near.png"
NODE_PATH="$test_dir/node_modules" node tools/check-map-rendering.js --mobile --hidpi
NODE_PATH="$test_dir/node_modules" node tools/check-map-rendering.js --chiba --screenshot="$test_dir/chiba.png"
```

実データの投稿高度をテスト時だけ固定し、東京、皇居周辺、広域へのズーム、検索と解除でアイコンとラベルの件数・IDを照合します。データや初期視点の変更時は期待件数も確認してください。`--main=パス` で比較用の旧版の `main.js` を指定できます。

`--hidpi` は画面のピクセル比を2倍にします。`--chiba` は千葉周辺の中距離表示（420×722、ピクセル比3倍）で検索と解除を検証します。`--screenshot=パス` は千葉周辺（通常テストでは皇居周辺）の画面を保存します。

現行版ではラベルの位置、距離に応じた文字サイズと不透明度の連続性、近景への切り替え中の欠落・重複、文字画像の高さ（`labelHeights`）、描画倍率（`scale`）も検証します。また、アイコンと文字の少し外を押すと該当する投稿が開き、地図の余白を押すと閉じることを確認します。旧版との比較時は画質と選択の検証を省略します。

`readyMs` は投稿の表示開始から東京の全表示対象が描画可能になるまでの時間です。ズームは36フレーム分の所要時間と最長フレーム間隔を表示します。`labelMiB` は文字画像用テクスチャの合計です。背景地図の通信と起動演出は除外し、`--mobile` では同じPC上でスマホ幅とタッチ入力を再現します。

## 運用時の注意

- APIキーやトークンは `js/app-config.js` に平文で置かれるため、公開範囲を確認して運用する
- OGP/Twitter Card の画像URL・サイトURLを変更する場合は `index.html` / `ar.html` のメタタグを更新する
- Apache配信時は `.htaccess` のキャッシュ設定が有効になる
- `Cesium/` ディレクトリは現状実装で直接参照していないため、用途を確認してから整理する

## ライセンス / 連絡先

- ライセンス: `LICENSE` を参照
- お問い合わせ: `hwtnv(at)iii.u-tokyo.ac.jp`
