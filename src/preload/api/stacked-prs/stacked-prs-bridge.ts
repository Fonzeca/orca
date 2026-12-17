import { ipcRenderer } from 'electron'
import type { StackedPrsApi } from '../../../shared/stacked-prs/stacked-prs'

export const stackedPrsApi = {
  list: (args) => ipcRenderer.invoke('stackedPrs:list', args),
  compare: (args) => ipcRenderer.invoke('stackedPrs:compare', args)
} satisfies StackedPrsApi
