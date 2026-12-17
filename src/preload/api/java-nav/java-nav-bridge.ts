import { ipcRenderer } from 'electron'
import type { JavaNavApi } from '../../../shared/java-nav/java-nav-ipc-types'

export const javaNavApi = {
  definition: (query) => ipcRenderer.invoke('javaNav:definition', query),
  references: (query) => ipcRenderer.invoke('javaNav:references', query),
  cancel: (requestToken) => ipcRenderer.invoke('javaNav:cancel', requestToken),
  status: () => ipcRenderer.invoke('javaNav:status'),
  restart: () => ipcRenderer.invoke('javaNav:restart'),
  reimport: () => ipcRenderer.invoke('javaNav:reimport')
} satisfies JavaNavApi
