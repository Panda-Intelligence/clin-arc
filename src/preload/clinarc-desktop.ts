import { contextBridge } from 'electron'
import { clinarcBridge } from './clinarc-bridge'

contextBridge.exposeInMainWorld('clinarc', clinarcBridge)
