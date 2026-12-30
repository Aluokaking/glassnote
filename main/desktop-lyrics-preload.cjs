"use strict";
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, handler) {
  if (typeof handler !== "function") throw new TypeError("Expected a listener");
  const listener = (_event, data) => handler(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("desktopLyrics", {
  onUpdate: (handler) => subscribe("glassnote:desktop-lyrics:update", handler),
  onState: (handler) => subscribe("glassnote:desktop-lyrics-state", handler),
  command: (action) => ipcRenderer.send("glassnote:desktop-lyrics:command", action),
  dragStart: () => ipcRenderer.send("glassnote:desktop-lyrics:dragStart"),
  dragMove: () => ipcRenderer.send("glassnote:desktop-lyrics:dragMove"),
  dragEnd: () => ipcRenderer.send("glassnote:desktop-lyrics:dragEnd"),
  moveBy: (dx, dy) => ipcRenderer.send("glassnote:desktop-lyrics:moveBy", dx, dy),
  getState: () => ipcRenderer.invoke("glassnote:desktop-lyrics:getState"),
});
