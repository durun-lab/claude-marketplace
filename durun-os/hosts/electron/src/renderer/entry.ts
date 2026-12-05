// 画面の入口。どのアプリを載せるかは、ここだけが決める。
import { browserApp } from '@durun-os/app-browser';
import { notesApp } from '@durun-os/app-notes';
import { sessionChatApp } from '@durun-os/app-session-chat';
import { uiGalleryApp } from '@durun-os/app-ui-gallery';
import type { AppModule } from '@durun-os/sdk';
import { startShell } from '@durun-os/shell';

const APPS = [sessionChatApp, browserApp, notesApp, uiGalleryApp] as unknown as AppModule[];

const root = document.getElementById('root');
if (root) void startShell(APPS, root);
