// 部品。見た目は base.css（骨組み）と skins/*.css（色と縁）が持ち、アプリは class を書かずにこの部品を使う。
// スキンは <html data-skin="xp|98"> で切り替わる。属性が無ければ xp。
import './base.css';
import './markdown/style.css';
import './permission/style.css';
import './skins/xp.css';
import './skins/98.css';

export { AppBoundary } from './boundary.tsx';
export { Button, Checkbox, GroupBox, ProgressBar, Radio, Select, type SelectOption, Slider, TextArea, TextInput, Tooltip } from './controls.tsx';
export { ListBox, type ListItem, type TabItem, Tabs, Tree, type TreeNode } from './lists.tsx';
export { type MenuBarMenu, MenuBar, type MenuEntry, MenuList, type ToolItem, Toolbar } from './menus.tsx';
export { StartButton, StartMenu, type StartMenuItem, TaskButton, Taskbar, Tray } from './taskbar.tsx';
export { MarkdownSource, MarkdownView } from './markdown/view.tsx';
export { PermissionAsk, useSettled } from './permission/view.tsx';
export { visibleText } from './text.ts';
export { AddressBar, Heading, IconGrid, IconItem, LinkButton, SplitView, TaskBox } from './explorer.tsx';
export { Dialog, type DialogButton, StatusBar, type StatusField, TitleBar, TitleButton, type TitleButtonKind, Window } from './window.tsx';
