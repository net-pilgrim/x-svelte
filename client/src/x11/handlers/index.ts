import { OpcodeRegistry } from './registry';
import { windowHandlers } from './window';
import { propertyHandlers } from './property';
import { inputHandlers } from './input';
import { fontHandlers } from './font';
import { graphicsHandlers } from './graphics';
import { colormapHandlers } from './colormap';
import { extensionHandlers } from './extension';
import { glxHandlers } from './glx';
import { renderHandlers } from './render';
import { systemHandlers } from './system';

export * from './types';
export * from './registry';
export * from './window';
export * from './property';
export * from './input';
export * from './font';
export * from './graphics';
export * from './colormap';
export * from './extension';
export * from './glx';
export * from './render';
export * from './system';

export function createDefaultOpcodeRegistry(): OpcodeRegistry {
  const registry = new OpcodeRegistry();
  registry.registerAll(windowHandlers);
  registry.registerAll(propertyHandlers);
  registry.registerAll(inputHandlers);
  registry.registerAll(fontHandlers);
  registry.registerAll(graphicsHandlers);
  registry.registerAll(colormapHandlers);
  registry.registerAll(extensionHandlers);
  registry.registerAll(glxHandlers);
  registry.registerAll(renderHandlers);
  registry.registerAll(systemHandlers);
  return registry;
}
