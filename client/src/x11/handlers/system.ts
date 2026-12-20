import { BinaryWriter } from '../buffer';
import type { SystemRequest } from '../requests';
import type { TypedHandlerMap } from './types';

export const systemHandlerMap: TypedHandlerMap<SystemRequest> = {
  ChangeHosts() {},

  ListHosts(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0); // mode
    w.writeCard16(seq);
    w.writeCard32(0); // extra words
    w.writeCard16(0); // nHosts
    for (let i = 0; i < 22; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  SetAccessControl() {},
  SetCloseDownMode() {},
  KillClient() {},
  SetScreenSaver() {},

  GetScreenSaver(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(0); // Timeout (disabled)
    w.writeCard16(0); // Interval
    w.writeCard8(0);  // Prefer blanking
    w.writeCard8(0);  // Allow exposures
    for (let i = 0; i < 18; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  ForceScreenSaver() {},
  ChangeSaveSet() {},
  NoOperation() {},
};
