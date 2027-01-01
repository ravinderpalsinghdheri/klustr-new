import * as bindings from '@/lib/wails/bindings/klustr/app/dedicatedshell'
import { call } from '@/lib/wailsCall'

export type { ShellInfo, ShellState } from '@/lib/api'

export const shellApi = {
  openWindow: call(bindings.OpenWindow),
  countActiveSessions: call(bindings.CountActiveSessions),
  startWindow: call(bindings.StartWindow),
  closeWindow: call(bindings.CloseWindow),
  toggleFullscreen: call(bindings.ToggleFullscreen),
  listSavedServers: call(bindings.ListSavedServers),
  openSession: call(bindings.OpenSession),
  openSavedSession: call(bindings.OpenSavedSession),
  connect: call(bindings.ConnectSession),
  disconnect: call(bindings.DisconnectSession),
  close: call(bindings.CloseSession),
  send: call(bindings.SendInput),
  resize: call(bindings.ResizeSession),
  setSecret: call(bindings.SetSessionSecret),
  trustHostKey: call(bindings.TrustSessionHostKey),
  setAutoReconnect: call(bindings.SetSessionAutoReconnect),
}
