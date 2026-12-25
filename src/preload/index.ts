import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('panel', { ping: () => 'pong' })
