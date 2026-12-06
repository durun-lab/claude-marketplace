// 画面の入口。どのアプリを載せるかは、ここだけが決める。
import { browserApp } from '@durun-os/app-browser';
import { controlPanelApp } from '@durun-os/app-control-panel';
import { notesApp } from '@durun-os/app-notes';
import { sessionChatApp } from '@durun-os/app-session-chat';
import { terminalApp } from '@durun-os/app-terminal';
import { uiGalleryApp } from '@durun-os/app-ui-gallery';
import type { AppModule } from '@durun-os/sdk';
import { startShell } from '@durun-os/shell';

const APPS = [sessionChatApp, terminalApp, browserApp, notesApp, controlPanelApp, uiGalleryApp] as unknown as AppModule[];

const root = document.getElementById('root');
if (root) void startShell(APPS, root);
