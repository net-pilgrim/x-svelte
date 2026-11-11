import { OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { createHandler } from './types';

export const handleChangeHosts = createHandler(OPCODES.ChangeHosts, 'ChangeHosts', () => {});

export const handleListHosts = createHandler(
  OPCODES.ListHosts,
  'ListHosts',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0); // mode
        w.writeCard16(seq);
        w.writeCard32(0); // extra words
        w.writeCard16(0); // nHosts
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleSetAccessControl = createHandler(OPCODES.SetAccessControl, 'SetAccessControl', () => {});

export const handleSetCloseDownMode = createHandler(OPCODES.SetCloseDownMode, 'SetCloseDownMode', () => {});

export const handleKillClient = createHandler(OPCODES.KillClient, 'KillClient', () => {});

export const handleSetScreenSaver = createHandler(OPCODES.SetScreenSaver, 'SetScreenSaver', () => {});

export const handleGetScreenSaver = createHandler(
  OPCODES.GetScreenSaver,
  'GetScreenSaver',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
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
  }
);

export const handleForceScreenSaver = createHandler(OPCODES.ForceScreenSaver, 'ForceScreenSaver', () => {});

export const handleChangeSaveSet = createHandler(OPCODES.ChangeSaveSet, 'ChangeSaveSet', () => {});

export const handleNoOperation = createHandler(OPCODES.NoOperation, 'NoOperation', () => {});

export const systemHandlers = [
  handleChangeHosts,
  handleListHosts,
  handleSetAccessControl,
  handleSetCloseDownMode,
  handleKillClient,
  handleSetScreenSaver,
  handleGetScreenSaver,
  handleForceScreenSaver,
  handleChangeSaveSet,
  handleNoOperation,
];
