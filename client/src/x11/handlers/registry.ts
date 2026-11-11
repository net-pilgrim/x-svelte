import type { DiscriminatedOpcodeHandler, X11Opcode } from './types';

export class OpcodeRegistry {
  private handlers = new Map<number, DiscriminatedOpcodeHandler>();

  public register(handler: DiscriminatedOpcodeHandler): this {
    this.handlers.set(handler.opcode, handler);
    return this;
  }

  public registerAll(handlers: DiscriminatedOpcodeHandler[]): this {
    for (const handler of handlers) {
      this.register(handler);
    }
    return this;
  }

  public get(opcode: number): DiscriminatedOpcodeHandler | undefined {
    return this.handlers.get(opcode);
  }

  public has(opcode: number): boolean {
    return this.handlers.has(opcode);
  }

  public get count(): number {
    return this.handlers.size;
  }
}
