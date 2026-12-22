// 画面の入口。どのアプリを載せるかは、ここだけが決める。
import { browserApp } from '@durun-os/app-browser';
import { contextApp } from '@durun-os/app-context';
import { controlPanelApp } from '@durun-os/app-control-panel';
import { docApp } from '@durun-os/app-doc';
import { explorerApp } from '@durun-os/app-explorer';
import { inboxApp } from '@durun-os/app-inbox';
import { notesApp } from '@durun-os/app-notes';
import { reviewApp } from '@durun-os/app-review';
import { sessionChatApp } from '@durun-os/app-session-chat';
import { terminalApp } from '@durun-os/app-terminal';
import { uiGalleryApp } from '@durun-os/app-ui-gallery';
import type { AppModule } from '@durun-os/sdk';
import { startShell } from '@durun-os/shell';
import { loadDevApps, startDevReload } from '@durun-os/system';

const APPS = [sessionChatApp, inboxApp, contextApp, docApp, explorerApp, reviewApp, terminalApp, browserApp, notesApp, controlPanelApp, uiGalleryApp] as unknown as AppModule[];

const main = async (root: HTMLElement): Promise<void> => {
  // 開発のときは、ビルドした ESM からアプリを読み、以後の差し替えを聞く。普段はここに束ねた版を使う。
  const dev = await window.shell.dev.info();
  const apps = dev ? await loadDevApps(dev) : APPS;
  await startShell(apps, root);
  if (dev) startDevReload(window.shell.dev, dev);
};

const root = document.getElementById('root');
if (root) void main(root);
