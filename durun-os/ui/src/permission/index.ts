// 許可の確認のうち、描画を伴わない部分の入口。画面を読み込めないテストからも使えるよう、部品（view.tsx）と分ける。
export { allowBlock, createSettle, SETTLE_MS } from './guard.ts';
export { permissionPoint, permissionText, type PermissionText } from './text.ts';
