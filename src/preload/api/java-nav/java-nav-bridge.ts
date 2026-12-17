import { ipcRenderer } from 'electron'
import type { JavaNavApi } from '../../../shared/java-nav/java-nav-ipc-types'
import type { JavaNavStatus } from '../../../shared/java-nav/java-nav-status'
import { subscribeToIpc } from '../subscribe-to-ipc'

export const javaNavApi = {
  definition: (query) => ipcRenderer.invoke('javaNav:definition', query),
  references: (query) => ipcRenderer.invoke('javaNav:references', query),
  cancel: (requestToken) => ipcRenderer.invoke('javaNav:cancel', requestToken),
  status: () => ipcRenderer.invoke('javaNav:status'),
  restart: () => ipcRenderer.invoke('javaNav:restart'),
  reimport: () => ipcRenderer.invoke('javaNav:reimport'),
  start: (rootPath) => ipcRenderer.invoke('javaNav:start', rootPath),
  logs: (rootPath) => ipcRenderer.invoke('javaNav:logs', rootPath),
  openLogs: (rootPath) => ipcRenderer.invoke('javaNav:openLogs', rootPath),
  onStatus: (listener) =>
    subscribeToIpc('javaNav:statusChanged', (_event, status: JavaNavStatus) => listener(status))
} satisfies JavaNavApi
