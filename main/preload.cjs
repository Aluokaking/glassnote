"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const subscribe = (channel, handler) => {
  if (typeof handler !== "function")
    throw new TypeError("Event listener must be a function");
  const wrapped = (_event, value) => handler(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
};
contextBridge.exposeInMainWorld("glassnote", {
  api: (action, args = {}) => ipcRenderer.invoke("glassnote:api", action, args),
  loadState: (waitForLocal) => ipcRenderer.invoke("glassnote:state:load", waitForLocal === true),
  saveState: (state) => ipcRenderer.invoke("glassnote:state:save", state),
  savePosition: (position) => ipcRenderer.invoke("glassnote:state:position", position),
  login: () => ipcRenderer.invoke("glassnote:login"),
  logout: () => ipcRenderer.invoke("glassnote:logout"),
  importFiles: () => ipcRenderer.invoke("glassnote:import"),
  window: (action, fullscreen) =>
    ipcRenderer.invoke("glassnote:window", action, fullscreen),
  onMediaKey: (handler) => subscribe("glassnote:media-key", handler),
  onWindowState: (handler) => subscribe("glassnote:window-state", handler),
  desktopLyrics: {
    state: () => ipcRenderer.invoke("glassnote:desktop-lyrics:state"),
    toggle: (open) => ipcRenderer.invoke("glassnote:desktop-lyrics:toggle", open),
    setLocked: (locked) => ipcRenderer.invoke("glassnote:desktop-lyrics:setLocked", locked),
    resetPosition: () => ipcRenderer.invoke("glassnote:desktop-lyrics:resetPosition"),
    update: (payload) => ipcRenderer.send("glassnote:desktop-lyrics:update", payload),
    onState: (handler) => subscribe("glassnote:desktop-lyrics-state", handler),
    onCommand: (handler) => subscribe("glassnote:desktop-lyrics-command", handler),
  },
  onStateFlush: (handler) => {
    if (typeof handler !== "function")
      throw new TypeError("State flush listener must be a function");
    const wrapped = (_event, requestId) => {
      void Promise.resolve().then(handler).then(result => result !== false, () => false).then(success =>
        ipcRenderer.invoke("glassnote:state:flushed", requestId, success),
      ).catch(() => {});
    };
    ipcRenderer.on("glassnote:state:flush", wrapped);
    return () => ipcRenderer.removeListener("glassnote:state:flush", wrapped);
  },
  openExternal: (url) => ipcRenderer.invoke("glassnote:external", url),
  version:
    (typeof process !== "undefined" && Array.isArray(process.argv)
      ? process.argv.find((arg) => arg.startsWith("--glassnote-version="))?.slice("--glassnote-version=".length)
      : "") || "Dev",
});
