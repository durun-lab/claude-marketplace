// 部品の見本。キットの全部品を 1 枚に並べ、スキンを替えたときの見た目を本物の画面写真と比べる。
import { render } from 'preact';
import './style.css';
import { useState } from 'preact/hooks';
import {
  AddressBar,
  type AppModule,
  Button,
  Checkbox,
  defineApp,
  Dialog,
  GroupBox,
  Heading,
  IconGrid,
  IconItem,
  LinkButton,
  ListBox,
  MarkdownView,
  MenuBar,
  type MenuEntry,
  MenuList,
  ProgressBar,
  Radio,
  Select,
  Slider,
  SplitView,
  StartButton,
  StartMenu,
  StatusBar,
  Tabs,
  TaskBox,
  TaskButton,
  Taskbar,
  TextArea,
  TextInput,
  Toolbar,
  Tooltip,
  Tray,
  Tree,
  Window,
} from '@durun-os/sdk';

const manifest = defineApp({ id: 'ui-gallery', title: '部品の見本', icon: '🧩', capabilities: [], stateVersion: 1, defaultSize: [880, 640] });

const FILE_MENU: MenuEntry[] = [
  { label: '新規作成', shortcut: 'Ctrl+N' },
  { label: '開く...', shortcut: 'Ctrl+O' },
  { label: '上書き保存', shortcut: 'Ctrl+S', disabled: true },
  'sep',
  { label: '最近使ったファイル', items: [{ label: 'a.txt' }] },
  'sep',
  { label: '終了' },
];
const VIEW_MENU: MenuEntry[] = [{ label: 'ツールバー', checked: true }, { label: 'ステータス バー', checked: true }, 'sep', { label: '大きいアイコン', checked: true, radio: true }, { label: '一覧' }];

const TREE = [
  { id: 'pc', label: 'マイ コンピュータ', icon: '🖥', children: [{ id: 'c', label: 'ローカル ディスク (C:)', icon: '💽', children: [{ id: 'win', label: 'WINDOWS', icon: '📁' }, { id: 'prog', label: 'Program Files', icon: '📁' }] }, { id: 'd', label: 'CD ドライブ (D:)', icon: '💿' }] },
  { id: 'net', label: 'マイ ネットワーク', icon: '🌐' },
];
const LIST = ['Tahoma', 'Trebuchet MS', 'MS UI Gothic', 'Meiryo UI', 'Courier New', 'Arial'].map((f) => ({ id: f, label: f }));

/** メニューバー・ツールバー・木・一覧・ステータスバーを持つ窓。 */
const ExplorerSample = () => {
  const [sel, setSel] = useState('c');
  const [font, setFont] = useState('Tahoma');
  return (
    <Window
      title="マイ コンピュータ"
      icon="🖥"
      menubar={<MenuBar menus={[{ label: 'ファイル(F)', items: FILE_MENU }, { label: '表示(V)', items: VIEW_MENU }, { label: 'ヘルプ(H)', items: [{ label: 'バージョン情報' }] }]} />}
      toolbar={<Toolbar items={[{ id: 'back', icon: '⬅', label: '戻る' }, { id: 'fwd', icon: '➡', disabled: true }, 'sep', { id: 'up', icon: '📂', label: '上へ' }, { id: 'search', icon: '🔍', label: '検索', on: true }]} />}
      status={<StatusBar fields={[{ text: '3 個のオブジェクト', fill: true }, { text: 'マイ コンピュータ', width: 140 }]} />}
      height={300}
    >
      <div class="gallery-explorer">
        <Tree nodes={TREE} selected={sel} onSelect={setSel} defaultExpanded={['pc', 'c']} />
        <ListBox items={LIST} selected={font} onSelect={setFont} />
      </div>
    </Window>
  );
};

/** プロパティシート。タブ・グループボックス・入力をまとめて見る。 */
const PropertiesSample = () => {
  const [tab, setTab] = useState('settings');
  const [checked, setChecked] = useState(true);
  const [radio, setRadio] = useState('a');
  const [level, setLevel] = useState(30);
  const [name, setName] = useState('durun');
  const [color, setColor] = useState('32');
  return (
    <Dialog title="画面のプロパティ" help buttons={[{ label: 'OK', primary: true }, { label: 'キャンセル' }, { label: '適用' }]}>
      <Tabs tabs={[{ id: 'theme', label: 'テーマ' }, { id: 'desk', label: 'デスクトップ' }, { id: 'settings', label: '設定' }]} active={tab} onSelect={setTab}>
        <div class="gallery-sheet">
          <div class="gallery-row">
            <GroupBox label="画面の解像度">
              <div class="gallery-slider">
                <span>小</span>
                <Slider value={level} onInput={setLevel} />
                <span>大</span>
              </div>
              <ProgressBar value={level / 100} label="進み具合" />
            </GroupBox>
            <GroupBox label="画面の色">
              <Select value={color} onChange={setColor} options={[{ value: '16', label: '中 (16 ビット)' }, { value: '32', label: '最高 (32 ビット)' }]} width="100%" />
            </GroupBox>
          </div>
          <div class="gallery-row">
            <div class="gallery-stack">
              <Checkbox label="チェックボックス" checked={checked} onChange={setChecked} />
              <Checkbox label="使えないチェック" checked disabled />
              <Radio label="ラジオ A" name="g" checked={radio === 'a'} onSelect={() => setRadio('a')} />
              <Radio label="ラジオ B" name="g" checked={radio === 'b'} onSelect={() => setRadio('b')} />
            </div>
            <div class="gallery-stack">
              <TextInput value={name} onInput={setName} />
              <TextInput value="使えない入力" disabled />
              <TextArea value={'複数行の\nテキスト'} rows={2} />
            </div>
          </div>
        </div>
      </Tabs>
    </Dialog>
  );
};

/** 単独で出すもの。メニュー・ボタン・ツールチップ・タスクバー。 */
const PartsSample = () => (
  <div class="gallery-parts">
    <MenuList items={VIEW_MENU.concat(['sep', ...FILE_MENU.slice(0, 3)])} openIndex={0} />
    <div class="gallery-stack">
      <div class="gallery-buttons">
        <Button primary>既定</Button>
        <Button>ボタン</Button>
        <Button disabled>使えない</Button>
        <Tooltip text="ツールチップの説明" shown>
          <Button compact>?</Button>
        </Tooltip>
      </div>
      <div class="gallery-scroll">{'スクロールバーの見本。'.repeat(40)}</div>
    </div>
    <div class="gallery-startmenu">
      <StartMenu
        user="Durun"
        brand={['Durun', 'OS']}
        pinned={[{ id: 'b', label: 'ブラウザ', icon: '🌐' }, { id: 'n', label: 'メモ', icon: '📝' }]}
        recent={[{ id: 'g', label: '部品の見本', icon: '🧩' }]}
        programs={{ lead: 'すべての', label: 'プログラム', items: [{ id: 'b', label: 'ブラウザ', icon: '🌐' }, { id: 'n', label: 'メモ', icon: '📝' }, { id: 'g', label: '部品の見本', icon: '🧩' }] }}
        places={[[{ id: 'c', label: 'コントロール パネル', icon: '🛠️' }], [{ id: 'd1', label: 'デスクトップ 1', icon: '🖥️', checked: true }, { id: 'd2', label: 'デスクトップ 2', icon: '🖥️' }]]}
        exit={{ label: '終了', onSelect: () => undefined }}
      />
    </div>
    <Taskbar className="gallery-taskbar">
      <StartButton />
      <TaskButton icon="🖥" label="マイ コンピュータ" active />
      <TaskButton icon="📝" label="メモ" />
      <TaskButton icon="💬" label="会話" flashing />
      <Tray>12:00</Tray>
    </Taskbar>
  </div>
);

/** エクスプローラー型の窓を組む部品。アドレス欄・作業ウィンドウ・アイコン・見出し・リンク。 */
const ExplorerPartsSample = () => (
  <div class="gallery-explorer-parts">
    <AddressBar label="アドレス" value="コントロール パネル" />
    <SplitView
      side={
        <TaskBox title="作業">
          <LinkButton>リンクの見本</LinkButton>
          <LinkButton disabled>使えないリンク</LinkButton>
        </TaskBox>
      }
    >
      <Heading icon="🗂">見出し</Heading>
      <IconGrid>
        <IconItem icon="🎨" label="デザイン" description="見た目を変える" />
        <IconItem icon="📝" label="メモ" description="メモの設定" />
      </IconGrid>
    </SplitView>
  </div>
);

const MARKDOWN = '## 見出し\n\n**太字**と`コード`と[リンク](https://example.com/)。\n\n- 項目\n- 項目\n\n| 名前 | 数 |\n|---|--:|\n| あ | 1 |\n';

/** 整形した Markdown。左が資料、右が会話の返答の大きさ。 */
const MarkdownSample = () => (
  <div class="gallery-row">
    {[false, true].map((compact) => (
      <GroupBox key={String(compact)} label={compact ? '会話の返答' : '資料'}>
        <MarkdownView body={MARKDOWN} compact={compact} open={() => undefined} />
      </GroupBox>
    ))}
  </div>
);

const View = () => (
  <div class="gallery">
    <div class="gallery-row">
      <ExplorerSample />
      <PropertiesSample />
    </div>
    <PartsSample />
    <ExplorerPartsSample />
    <MarkdownSample />
    <div class="gallery-row">
      <Window title="奥の窓" icon="📄" active={false} width={260} height={90}>
        <div class="gallery-pad">見出しが薄い色になる</div>
      </Window>
      <Window title="最大化した窓" icon="📄" controls={['min', 'restore', 'close']} width={260} height={90}>
        <div class="gallery-pad">元に戻すボタン</div>
      </Window>
    </div>
  </div>
);

export const uiGalleryApp: AppModule<typeof manifest, undefined> = {
  manifest,
  mount: (el) => {
    render(<View />, el);
    return { suspend: () => undefined, dispose: () => render(null, el) };
  },
};
