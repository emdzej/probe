/** Cable session: the implementation is shared by NCS and NFS (shared/ediabas-session.svelte.ts). */
import { createEdiabasSession } from "../../../shared/ediabas-session.svelte";
import { app } from "./state.svelte";

export type { EdiabasSession, ConnectionStatus } from "../../../shared/ediabas-session.svelte";

const session = createEdiabasSession("ncs", app);
export const connection = session.connection;
export const connect = session.connect;
export const disconnect = session.disconnect;
