import type { AidcBridge } from "@aidc/shared";
import { contextBridge, ipcRenderer } from "electron";

const bridge: AidcBridge = {
  request: (method, path, body) => ipcRenderer.invoke("aidc:request", { method, path, body }),
};

contextBridge.exposeInMainWorld("aidc", bridge);
