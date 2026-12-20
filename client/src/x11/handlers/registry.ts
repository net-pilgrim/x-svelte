import { decodeX11Request, type DecodedX11Request, type RequestMeta } from '../requests';
import type { IX11ServerContext, OpcodeAdapter, TypedHandlerMap, X11RequestContext } from './types';

export class OpcodeRegistry {
  private adapters = new Map<number, OpcodeAdapter>();
  private typedHandlers: Partial<TypedHandlerMap<DecodedX11Request>> = {};

  public registerTypedMap<R extends DecodedX11Request>(
    opcodeByKind: Record<R['kind'], number>,
    handlerMap: TypedHandlerMap<R>
  ): this {
    Object.assign(this.typedHandlers, handlerMap);
    for (const kind of Object.keys(opcodeByKind) as Array<R['kind']>) {
      const opcode = opcodeByKind[kind];
      this.adapters.set(opcode, {
        opcode,
        name: kind,
        execute: (server, ctx) => {
          const req = decodeX11Request(ctx.opcode, ctx.dataByte, ctx.reader, ctx.payload);
          if (req) {
            this.dispatchTyped(server, req, { client: ctx.client, seq: ctx.seq, isLE: ctx.isLE });
          }
        },
      });
    }
    return this;
  }

  public dispatchTyped(server: IX11ServerContext, req: DecodedX11Request, meta: RequestMeta): boolean {
    const fn = this.typedHandlers[req.kind] as
      | ((server: IX11ServerContext, req: DecodedX11Request, meta: RequestMeta) => void)
      | undefined;
    if (!fn) return false;
    fn(server, req, meta);
    return true;
  }

  public dispatch(server: IX11ServerContext, ctx: X11RequestContext): boolean {
    const decoded = decodeX11Request(ctx.opcode, ctx.dataByte, ctx.reader, ctx.payload);
    if (!decoded) return false;
    return this.dispatchTyped(server, decoded, { client: ctx.client, seq: ctx.seq, isLE: ctx.isLE });
  }

  public get(opcode: number): OpcodeAdapter | undefined {
    return this.adapters.get(opcode);
  }

  public has(opcode: number): boolean {
    return this.adapters.has(opcode);
  }

  public get count(): number {
    return this.adapters.size;
  }
}
