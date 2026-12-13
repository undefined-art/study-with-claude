// Claude Code on desktop (subscription), the API on phones and tablets (key)
import { App, Platform } from "obsidian";
import * as api from "./api.ts";
import * as cli from "./claude.ts";

const KEY = "study-with-claude-api-key";

export const onDesktop = () => Platform.isDesktopApp;

// local storage stays on the device, data.json would sync the key with the vault
export const getApiKey = (app: App): string => app.loadLocalStorage(KEY) ?? "";
export const setApiKey = (app: App, value: string) => app.saveLocalStorage(KEY, value.trim() || null);

export const chat = (call: cli.Call, sessionId: string | undefined, on: cli.StreamHandlers) =>
  onDesktop() ? cli.chat(call, sessionId, on) : api.chat(call, on);

export const ask = <T = string>(call: cli.Call, schema?: object) => (onDesktop() ? cli.ask<T>(call, schema) : api.ask<T>(call, schema));
