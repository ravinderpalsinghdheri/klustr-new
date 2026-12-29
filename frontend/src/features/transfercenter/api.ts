import * as bindings from '@/lib/wails/bindings/klustr/app/transfercenter'
import { call } from '@/lib/wailsCall'

export const centerApi = {
  openWindow: call(bindings.OpenWindow),
  openServer: call(bindings.OpenServer),
  takeWanted: call(bindings.TakeWanted),
  isOpen: call(bindings.IsOpen),
  setTransfersAtOnce: call(bindings.SetTransfersAtOnce),
}
