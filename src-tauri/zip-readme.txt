originalCAD {version}（Windows 版・ZIP）

■ 使い方
ZIP を展開して、フォルダーの中の originalCAD.exe をダブルクリックすると起動します。
インストールは不要です。フォルダーごと好きな場所（USB メモリなど）に置いて使えます。
（ZIP を開いたまま中の exe を起動せず、展開してから使ってください）

■ できること
・DXF・DWG・JWW（Jw_cad）・JWS（Jw_cad の図形）・JWC（Jw_cad の DOS 版。読み込みのみ）・SXF（SFC・P21・SFZ・P2Z）の図面を開いて編集
・PDF の図面を開く（線と文字を CAD の図形にします。縮尺は図面の「S=1/100」などから選び、画面で変えられます。スキャンした画像の PDF は図形にできません）
・SVG の図面・画像を開く（線と文字を CAD の図形にします。圧縮した SVGZ も開けます）
・HPGL（プロッター用のファイル .plt）を開く（線と文字を CAD の図形にします）
・DGN（MicroStation V7 の図面）を開く・保存する（V8 は読めません）
・IGES（機械設計の受け渡し用の形式）の 2D の線を開く・保存する（面・立体は扱いません）
・DXF・JWW・JWS・SFC・P21・SFZ・P2Z・DGN・IGES で保存（DWG はこれらに変換して保存）
  DXF は R12 形式と、2000 以降の形式（AutoCAD 2000〜2018 形式から選ぶ。線の太さ・印刷スタイル・すべてのレイアウトも残ります）を選べます
・線の太さの表示（画面下の「線の太さ」かコマンド LWDISPLAY。AutoCAD と同じく図形の線の太さを画面に出します）
  レイヤーの線の太さは、レイヤー一覧の行の右の「既定」「0.50」などを押して変えられます
・印刷（「印刷」ボタンか Ctrl+P）と PDF・SVG・HPGL での保存（「PDF」ボタン。日本語の文字も入ります。SVG・HPGL は印刷の画面の「SVG で保存」「HPGL で保存」）
  印刷の画面でプリンターと部数を選ぶと、選んだ用紙（A3 など）のまま直接印刷します（Windows の印刷画面は出ません）
  一覧の「Windows の印刷画面で選ぶ…」にしたときは、Windows の印刷画面の「その他の設定」で、用紙サイズを図面の用紙に合わせてください
  AutoCAD・IJCAD の印刷スタイル表（CTB・STB）と、図形ごとの線の太さも使えます
  印刷スタイル表は、印刷画面の「新規作成…」「編集…」でその場で作る・直すこともできます（.ctb・.stb に書き出し可）
・複数の図面（PDF・SVG・HPGL・DGN・IGES も）を DXF（R12・2007）・JWW・JWS・SFC・P21・SFZ・P2Z・DGN・IGES・PDF・SVG・HPGL にまとめて変換（「まとめて変換」ボタン）
・図面のファイルは、画面にドロップしても開けます
・ハッチング（H。囲まれた所の内側をクリック）
・寸法記入（長さ DLI・平行 DAL・直列 DCO・半径 DRA・直径 DDI・角度 DAN、設定は D）
・寸法・ハッチングの編集（寸法値 ED・寸法線の移動 DIMTEDIT・寸法の更新 DIMUPDATE・ハッチング HE。ダブルクリックでも）
・外部参照（アタッチ XA・管理 XR。外部参照のある DXF・DWG を開くと参照先も読み込みます）
・レイアウト（作図領域の左下のタブ。ビューポート MV・用紙の設定 LAYOUT。用紙のまま印刷・PDF）
・AutoCAD と同じ短縮名のコマンド（L・C・M・TR・EX・F・CHA・AR・X・MA・DI・AA など）。HELP で一覧
・部分削除 BR・ストレッチ S・結合 J・長さ変更 LEN・等分割 DIV・計測 ME・ドーナツ DO
・ブロック作成 B・ブロック挿入 I・並列寸法 DBA・重複の削除 OVERKILL・類似選択 SELECTSIMILAR
・レイヤー操作 LAYOFF・LAYISO・LAYON・LAYFRZ・LAYLCK・LAYULK・LAYMCUR・LAYCUR
・窓で拡大 ZW・前の表示 ZP・コピー Ctrl+C・貼り付け Ctrl+V
・画面の英語表示（「オプション」ボタンか OP で「English」を選ぶ）
・起動したときと 30 分ごとに、お知らせ（応援のお願い）を出します。「閉じる」ですぐ消せます。作図の途中には出しません
  お知らせのボタンを押したときだけ、ふだんのブラウザで originalCAD のサイトを開きます（それ以外にネットにはつながりません）
・縦書きの文字（DXF・DWG の @ フォント・縦書きスタイル、JWW の縦字を表示。文字 T で V を入れると縦書き。プロパティ欄でも切り替え）

■ 動作環境
Windows 10・11（64 ビット）
画面の表示に Microsoft Edge WebView2 ランタイムを使います（Windows 11 には最初から入っています）。
Windows 10 で起動しないときは、Microsoft の Web サイトから「WebView2 ランタイム」を入れてください。

■ アプリが作るデータ
画面の表示用のデータを次の場所に作ります（図面のファイルは入りません）。
  %LOCALAPPDATA%\local.originalcad.desktop

■ 消すとき
このフォルダーと、上の「アプリが作るデータ」のフォルダーを消すだけです。

■ 新しい版に入れ替えるとき
古い originalCAD.exe を新しいものに置き換えてください。

■ ライセンス
originalCAD は無料のオープンソースソフトです（GNU GPL 第 3 版以降。全文は LICENSE.txt）。
無保証です。図面の表示や変換の結果が、元のソフトとまったく同じになることは保証しません。
大切な図面は、変換したあとに元のソフトでも確かめてください。
ソースコード: {repo}
組み込んでいる部品（DWG の読み込みに使う LibreDWG〔GPL-3.0〕など）のライセンスは THIRD-PARTY-NOTICES.txt にあります。
AutoCAD・DWG は Autodesk, Inc. の商標です。originalCAD は Autodesk や Jw_cad の作者とは関係のない、独立したソフトです。
