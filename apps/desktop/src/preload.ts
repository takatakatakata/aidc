import type { AidcBridge, AppCommand, ChangeEvent } from "@aidc/shared";
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";

const bridge: AidcBridge = {
  request: (method, path, body) => ipcRenderer.invoke("aidc:request", { method, path, body }),
  pickFile: () => ipcRenderer.invoke("aidc:pickFile"),
  pickFolder: () => ipcRenderer.invoke("aidc:pickFolder"),
  saveText: (fileName, text) => ipcRenderer.invoke("aidc:saveText", { fileName, text }),
  tryWindow: (a) => ipcRenderer.invoke("aidc:tryWindow", a),
  onChange: (listener) => {
    const fn = (_e: IpcRendererEvent, events: ChangeEvent[]) => listener(events);
    ipcRenderer.on("aidc:change", fn);
    return () => ipcRenderer.off("aidc:change", fn);
  },
  onCommand: (listener) => {
    // 頼まれた操作はメインが1つだけ覚えている。画面の用意ができる前に選ばれたものも、ここで受け取る
    const take = () =>
      void ipcRenderer.invoke("aidc:takeCommand").then((c: AppCommand | undefined) => c && listener(c));
    ipcRenderer.on("aidc:command", take);
    take();
    return () => ipcRenderer.off("aidc:command", take);
  },
};

contextBridge.exposeInMainWorld("aidc", bridge);
