export type {
  InterfaceMetadata,
  InterfaceOptionMetadata,
  InterfaceOptionType
} from "./registry.js";
export { getInterfaceMetadata, listInterfaces } from "./registry.js";
export { createInterface } from "./factory.js";
export type { InterfaceOptions } from "./factory.js";
export { GatewayServer } from "./gateway-server.js";
export type { GatewayServerOptions } from "./gateway-server.js";
export { GatewayClient } from "./gateway-client.js";
export type { GatewayClientOptions, GatewayClientTransport } from "./gateway-client.js";
