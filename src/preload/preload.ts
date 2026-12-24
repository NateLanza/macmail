import { contextBridge, ipcRenderer } from 'electron';
import { type Bridge, channels } from '../shared/bridge.ts';

const bridge: Bridge = {
  version: () => ipcRenderer.invoke(channels.version),
  runCheck: (id) => ipcRenderer.invoke(channels.runCheck, id),
  copyResults: () => ipcRenderer.invoke(channels.copyResults),
};

contextBridge.exposeInMainWorld('macmail', bridge);
