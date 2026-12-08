import type { AidcBridge, ChangeEvent } from "@aidc/shared";
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";

const bridge: AidcBridge = {
  request: (method, path, body) => ipcRenderer.invoke("aidc:request", { method, path, body }),
  pickFile: () => ipcRenderer.invoke("aidc:pickFile"),
  pickFolder: () => ipcRenderer.invoke("aidc:pickFolder"),
  saveText: (fileName, text) => ipcRenderer.invoke("aidc:saveText", { fileName, text }),
  onChange: (listener) => {
    const fn = (_e: IpcRendererEvent, events: ChangeEvent[]) => listener(events);
    ipcRenderer.on("aidc:change", fn);
    return () => ipcRenderer.off("aidc:change", fn);
  },
};

contextBridge.exposeInMainWorld("aidc", bridge);
